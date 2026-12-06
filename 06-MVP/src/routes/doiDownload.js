import { Router } from "express";
import { config } from "../config.js";
import { getTask, TaskError } from "../store/taskStore.js";
import {
  downloadDoiPdfCandidate,
  DOI_PDF_DOWNLOAD_ERRORS
} from "../services/doiPdfDownload.js";

const router = Router();

const ERROR_STATUS = Object.freeze({
  "DOI_PDF_DOWNLOAD_INVALID_INPUT": 400,
  "DOI_PDF_DOWNLOAD_TASK_BUSY": 409,
  "DOI_PDF_DOWNLOAD_TASK_NOT_FOUND": 404,
  "DOI_PDF_DOWNLOAD_DOCUMENT_NOT_FOUND": 404,
  "DOI_PDF_DOWNLOAD_NOT_DOI": 400,
  "DOI_PDF_DOWNLOAD_ALREADY_DOWNLOADED": 409,
  "DOI_PDF_DOWNLOAD_NO_SPACE": 413,
  "DOI_PDF_DOWNLOAD_FILE_TOO_LARGE": 413,
  "DOI_PDF_DOWNLOAD_TASK_SIZE_LIMIT": 413,
  "DOI_PDF_DOWNLOAD_INVALID_PDF": 422,
  "DOI_PDF_DOWNLOAD_BAD_STATUS": 502,
  "DOI_PDF_DOWNLOAD_BAD_CONTENT_TYPE": 502,
  "DOI_PDF_DOWNLOAD_BAD_CONTENT_ENCODING": 502,
  "DOI_PDF_DOWNLOAD_BAD_CONTENT_LENGTH": 502,
  "DOI_PDF_DOWNLOAD_STREAM_FAILED": 502,
  "DOI_PDF_DOWNLOAD_RECORD_FAILED": 500,
  "DOI_PDF_DOWNLOAD_FAILED": 502
});

const ERROR_MESSAGES = Object.freeze({
  "DOI_PDF_DOWNLOAD_INVALID_INPUT": "请求参数无效。",
  "DOI_PDF_DOWNLOAD_TASK_BUSY": "该任务已有文件操作正在进行，请稍后再试。",
  "DOI_PDF_DOWNLOAD_TASK_NOT_FOUND": "任务不存在。",
  "DOI_PDF_DOWNLOAD_DOCUMENT_NOT_FOUND": "DOI 文献不存在。",
  "DOI_PDF_DOWNLOAD_NOT_DOI": "该文档不是 DOI 文献记录。",
  "DOI_PDF_DOWNLOAD_ALREADY_DOWNLOADED": "该 DOI 文献已有全文文件。",
  "DOI_PDF_DOWNLOAD_NO_SPACE": "本任务或云端持久卷剩余空间不足。",
  "DOI_PDF_DOWNLOAD_FILE_TOO_LARGE": `PDF 超过 ${Math.round(config.maxFileBytes / (1024 * 1024))} MB。`,
  "DOI_PDF_DOWNLOAD_TASK_SIZE_LIMIT": `本任务或云端持久卷剩余空间不足（任务上限 ${Math.round(config.maxTaskBytes / (1024 * 1024))} MB）。`,
  "DOI_PDF_DOWNLOAD_INVALID_PDF": "下载内容不是有效的 PDF 文件。",
  "DOI_PDF_DOWNLOAD_BAD_STATUS": "出版商返回了不可用的响应状态。",
  "DOI_PDF_DOWNLOAD_BAD_CONTENT_TYPE": "出版商返回的不是 PDF 响应。",
  "DOI_PDF_DOWNLOAD_BAD_CONTENT_ENCODING": "不支持该响应内容编码。",
  "DOI_PDF_DOWNLOAD_BAD_CONTENT_LENGTH": "响应长度无效。",
  "DOI_PDF_DOWNLOAD_STREAM_FAILED": "PDF 正文读取失败。",
  "DOI_PDF_DOWNLOAD_RECORD_FAILED": "全文记录保存失败。",
  "DOI_PDF_DOWNLOAD_FAILED": "全文下载失败，请稍后重试。"
});

function sendRouteError(res, status, error, message) {
  return res.status(status).json({ error, message });
}

function downloadErrorStatus(error) {
  return ERROR_STATUS[error] || 502;
}

function downloadErrorMessage(error) {
  return ERROR_MESSAGES[error] || "全文下载失败，请稍后重试。";
}

router.post("/:taskId/dois/:documentId/fulltext", async (req, res) => {
  let task;
  try {
    task = await getTask(req.params.taskId);
  } catch (error) {
    if (error instanceof TaskError && error.code === "TASK_NOT_FOUND") {
      return sendRouteError(res, 404, "DOI_PDF_DOWNLOAD_TASK_NOT_FOUND", "任务不存在。");
    }
    if (error instanceof TaskError
      && (error.code === "INVALID_TASK_ID" || error.code === "INVALID_TASK_PATH")) {
      return sendRouteError(res, 400, "DOI_PDF_DOWNLOAD_INVALID_INPUT", "任务 ID 或任务目录无效。");
    }
    return sendRouteError(res, 500, "DOI_PDF_DOWNLOAD_FAILED", "任务记录读取失败。");
  }

  const documents = Array.isArray(task.documents) ? task.documents : [];
  const document = documents.find(doc => doc.documentId === req.params.documentId);
  if (!document) {
    return sendRouteError(
      res,
      404,
      DOI_PDF_DOWNLOAD_ERRORS.DOCUMENT_NOT_FOUND,
      "DOI 文献不存在。"
    );
  }
  if (document.sourceType !== "doi") {
    return sendRouteError(
      res,
      400,
      DOI_PDF_DOWNLOAD_ERRORS.NOT_DOI,
      "该文档不是 DOI 文献记录。"
    );
  }

  const candidates = Array.isArray(document.pdfCandidates) ? document.pdfCandidates : [];
  if (candidates.length === 0) {
    return sendRouteError(
      res,
      400,
      "DOI_PDF_NO_CANDIDATES",
      "该 DOI 没有可用的 PDF 候选链接。"
    );
  }

  const candidateIndex = req.body?.candidateIndex;
  if (!Number.isInteger(candidateIndex)
    || candidateIndex < 0
    || candidateIndex >= candidates.length) {
    return sendRouteError(
      res,
      400,
      "DOI_PDF_INVALID_CANDIDATE_INDEX",
      "候选索引无效。"
    );
  }

  const url = candidates[candidateIndex];
  if (typeof url !== "string" || url.length === 0) {
    return sendRouteError(
      res,
      400,
      "DOI_PDF_INVALID_CANDIDATE",
      "候选链接无效。"
    );
  }

  const result = await downloadDoiPdfCandidate({
    taskId: req.params.taskId,
    documentId: req.params.documentId,
    url
  });

  if (!result.ok) {
    return sendRouteError(
      res,
      downloadErrorStatus(result.error),
      result.error,
      downloadErrorMessage(result.error)
    );
  }

  return res.status(200).json({
    taskId: req.params.taskId,
    documentId: req.params.documentId,
    status: "pending_parse",
    fullTextStatus: "downloaded",
    sizeBytes: result.sizeBytes
  });
});

export default router;
