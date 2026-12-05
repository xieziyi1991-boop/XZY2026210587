import { Router } from "express";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { getTask, getTaskPaths, updateDocumentExtraction, TaskError } from "../store/taskStore.js";
import { extractPdfPages } from "../services/pdfText.js";

const router = Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORED_PDF_RE = /^[0-9a-f-]{36}\.pdf$/i;
const MIN_PAGES = 2;
const MIN_NON_EMPTY_CHARS = 500;
const MIN_HAN_RATIO = 0.5;

function evaluatePdfText(extracted) {
  const hanRatio = extracted.nonEmptyChars > 0
    ? extracted.hanChars / extracted.nonEmptyChars
    : 0;
  if (extracted.pageCount < MIN_PAGES) {
    return {
      status: "failed",
      reason: "页数不足，无法作为全文分析（疑似仅摘要或文本过少）。",
      hanRatio
    };
  }
  if (extracted.nonEmptyChars < MIN_NON_EMPTY_CHARS) {
    return {
      status: "failed",
      reason: "正文文本不足，无法作为全文分析（疑似仅摘要或文本过少）。",
      hanRatio
    };
  }
  if (hanRatio < MIN_HAN_RATIO) {
    return {
      status: "failed",
      reason: "未检测到足够的中文正文，首版仅支持中文文本型 PDF。",
      hanRatio
    };
  }
  return { status: "success", reason: null, hanRatio };
}

function isSafeStoredPdfName(name) {
  const value = String(name || "");
  return STORED_PDF_RE.test(value) && path.basename(value) === value;
}

function extractionFailure(documentId, displayName, reason) {
  return {
    documentId,
    displayName,
    status: "failed",
    extractionStatus: "failed",
    pageCount: 0,
    nonEmptyChars: 0,
    hanChars: 0,
    reason
  };
}

/**
 * 只根据错误 code/类别返回固定安全提示；绝不使用 error.message。
 * 文件系统错误可能包含本机绝对路径。
 */
function describeExtractionError(error) {
  switch (error?.code) {
    case "PDF_ENCRYPTED":
      return "PDF 已加密，无法提取文本。";
    case "PDF_INVALID":
      return "PDF 损坏或无法读取。";
    case "PDF_EXTRACT_FAILED":
      return "PDF 文本提取失败，请稍后重试。";
    case "NO_EXTRACTABLE_TEXT":
      return "未检测到可提取文本（可能是扫描件/图片型 PDF）。";
    case "PDF_NOT_FOUND":
      return "原始 PDF 不存在。";
    case "INVALID_DOCUMENT_ID":
      return "文档 ID 格式无效。";
    case "DOCUMENT_NOT_FOUND":
      return "文档记录不存在。";
    case "TASK_NOT_FOUND":
      return "任务不存在。";
    case "TASK_RECORD_INVALID":
      return "任务记录无效。";
    default:
      return "PDF 文本提取失败，请稍后重试。";
  }
}

router.post("/:taskId/extract", async (req, res) => {
  let task;
  let paths;
  try {
    paths = getTaskPaths(req.params.taskId);
    task = await getTask(req.params.taskId);
  } catch (error) {
    if (error instanceof TaskError && error.code === "TASK_NOT_FOUND") {
      return res.status(404).json({ error: "TASK_NOT_FOUND", message: "任务不存在。" });
    }
    if (error instanceof TaskError && (error.code === "INVALID_TASK_ID" || error.code === "INVALID_TASK_PATH")) {
      return res.status(400).json({ error: error.code, message: "任务 ID 或任务目录无效。" });
    }
    console.error("[extract] task load failed", error?.code || "UNKNOWN");
    return res.status(500).json({ error: "TASK_RECORD_ERROR", message: "任务记录读取失败。" });
  }

  const documents = Array.isArray(task.documents) ? task.documents : [];
  const pending = documents.filter(doc => {
    const isUploadedPdf = doc.sourceType === "pdf"
      || (!doc.sourceType && Boolean(doc.storedName));
    const isDownloadedDoiPdf = doc.sourceType === "doi"
      && doc.fullTextStatus === "downloaded"
      && isSafeStoredPdfName(doc.storedName);
    const isPdf = isUploadedPdf || isDownloadedDoiPdf;
    return isPdf && (doc.status === "pending_parse" || doc.status === "failed");
  });

  if (!pending.length) {
    return res.status(400).json({
      error: "NO_PENDING_DOCUMENTS",
      message: "没有待提取文本的真实 PDF。"
    });
  }

  try {
    await mkdir(paths.extractedDir, { recursive: true });
  } catch (error) {
    console.error("[extract] extracted dir failed", error?.code || "UNKNOWN");
    return res.status(500).json({
      error: "EXTRACT_DIR_FAILED",
      message: "无法创建本机提取目录。"
    });
  }
  const results = [];

  for (const doc of pending) {
    const documentId = doc.documentId;
    const displayName = typeof doc.displayName === "string" ? doc.displayName : "未命名文档";

    if (!UUID_RE.test(String(documentId || ""))) {
      results.push(extractionFailure(documentId, displayName, "文档 ID 格式无效。"));
      continue;
    }
    if (!isSafeStoredPdfName(doc.storedName)) {
      results.push(extractionFailure(documentId, displayName, "任务记录中的文件名无效。"));
      continue;
    }

    const uploadPath = path.join(paths.uploadsDir, doc.storedName);
    const relative = path.relative(paths.uploadsDir, uploadPath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      results.push(extractionFailure(documentId, displayName, "文件路径无效。"));
      continue;
    }

    try {
      const extracted = await extractPdfPages(uploadPath);
      if (!extracted.nonEmptyChars) {
        throw Object.assign(
          new Error("未检测到可提取文本（可能是扫描件/图片型 PDF）。"),
          { code: "NO_EXTRACTABLE_TEXT" }
        );
      }

      const decision = evaluatePdfText(extracted);
      const extractedFile = `${documentId}.json`;
      const extractedPath = path.join(paths.extractedDir, extractedFile);
      const tempFile = path.join(paths.extractedDir, `.${randomUUID()}.tmp`);
      const payload = {
        documentId,
        pageCount: extracted.pageCount,
        stats: {
          nonEmptyChars: extracted.nonEmptyChars,
          hanChars: extracted.hanChars,
          hanRatio: decision.hanRatio
        },
        pages: extracted.pages.map(page => ({
          page: page.page,
          text: page.text
        }))
      };

      try {
        await writeFile(tempFile, JSON.stringify(payload) + "\n", "utf8");
        await rename(tempFile, extractedPath);
      } catch (error) {
        await rm(tempFile, { force: true }).catch(() => {});
        throw error;
      }

      await updateDocumentExtraction(req.params.taskId, documentId, {
        status: decision.status,
        parseReason: decision.reason,
        parsedAt: new Date().toISOString(),
        extractionStatus: "extracted",
        extractionError: null,
        pageCount: extracted.pageCount,
        nonEmptyChars: extracted.nonEmptyChars,
        hanChars: extracted.hanChars,
        hanRatio: decision.hanRatio,
        extractedAt: new Date().toISOString(),
        extractedFile
      });

      results.push({
        documentId,
        displayName,
        status: decision.status,
        extractionStatus: "extracted",
        reason: decision.reason,
        pageCount: extracted.pageCount,
        nonEmptyChars: extracted.nonEmptyChars,
        hanChars: extracted.hanChars,
        hanRatio: decision.hanRatio,
        pages: extracted.pages.map(page => ({
          page: page.page,
          nonEmptyChars: page.nonEmptyChars,
          hanChars: page.hanChars
        }))
      });
    } catch (error) {
      // 只使用固定安全提示；不读取 error.message。
      const reason = describeExtractionError(error);
      console.error("[extract] document failed", error?.code || "UNKNOWN");
      try {
        await updateDocumentExtraction(req.params.taskId, documentId, {
          status: "failed",
          parseReason: reason,
          parsedAt: new Date().toISOString(),
          extractionStatus: "failed",
          extractionError: reason,
          pageCount: 0,
          nonEmptyChars: 0,
          hanChars: 0,
          hanRatio: 0,
          extractedAt: new Date().toISOString(),
          extractedFile: null
        });
      } catch (updateError) {
        console.error("[extract] status update failed", updateError?.code || "UNKNOWN");
      }
      results.push(extractionFailure(documentId, displayName, reason));
    }
  }

  const successCount = results.filter(result => result.status === "success").length;
  const failedCount = results.length - successCount;
  console.log(
    `[extract] task=${req.params.taskId} processed=${results.length} success=${successCount} failed=${failedCount}`
  );

  return res.status(200).json({
    taskId: req.params.taskId,
    summary: {
      processed: results.length,
      success: successCount,
      failed: failedCount
    },
    results
  });
});

export default router;
