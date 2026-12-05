import { Router } from "express";
import { randomUUID } from "node:crypto";
import { addDocuments, getTask, TaskError } from "../store/taskStore.js";
import { fetchDoiMetadata, normalizeDoi } from "../services/doiMetadata.js";

const router = Router();
const MAX_DOIS = 30;

function failedRecord(doi, reason, metadata = {}) {
  const title = typeof metadata.title === "string" ? metadata.title : "";
  return {
    documentId: randomUUID(),
    sourceType: "doi",
    doi,
    displayName: title || `DOI: ${doi}`,
    title,
    authors: Array.isArray(metadata.authors) ? metadata.authors : [],
    year: Number.isInteger(metadata.year) ? metadata.year : null,
    abstractText: null,
    status: "failed",
    parseReason: reason,
    metadataSource: "crossref",
    metadataFetchedAt: new Date().toISOString(),
    pdfCandidates: Array.isArray(metadata.pdfCandidates) ? metadata.pdfCandidates : [],
    sizeBytes: null,
    mimeType: null
  };
}

router.post("/:taskId/dois", async (req, res) => {
  const rawDois = req.body?.dois;
  if (!Array.isArray(rawDois) || rawDois.length === 0) {
    return res.status(400).json({
      error: "NO_DOIS",
      message: "请提供至少一个 DOI。"
    });
  }
  if (rawDois.length > MAX_DOIS) {
    return res.status(400).json({
      error: "TOO_MANY_DOIS",
      message: "每次最多提交 30 个 DOI，请分批。"
    });
  }

  const normalized = [];
  for (let i = 0; i < rawDois.length; i++) {
    const doi = normalizeDoi(rawDois[i]);
    if (!doi) {
      return res.status(400).json({
        error: "INVALID_DOI",
        message: `第 ${i + 1} 行不是有效 DOI；只接受 DOI，不接受网址。`
      });
    }
    normalized.push(doi);
  }

  try {
    await getTask(req.params.taskId);
  } catch (error) {
    if (error instanceof TaskError && error.code === "TASK_NOT_FOUND") {
      return res.status(404).json({ error: "TASK_NOT_FOUND", message: "任务不存在。" });
    }
    if (error instanceof TaskError && (error.code === "INVALID_TASK_ID" || error.code === "INVALID_TASK_PATH")) {
      return res.status(400).json({ error: error.code, message: "任务 ID 或任务目录无效。" });
    }
    console.error("[doi] task load failed", error?.code || "UNKNOWN");
    return res.status(500).json({ error: "TASK_RECORD_ERROR", message: "任务记录读取失败。" });
  }

  const records = [];
  for (const doi of normalized) {
    const result = await fetchDoiMetadata(doi);
    if (result.ok) {
      records.push({
        documentId: randomUUID(),
        sourceType: "doi",
        doi,
        displayName: result.title || `DOI: ${doi}`,
        title: result.title,
        authors: result.authors,
        year: result.year,
        abstractText: result.abstractText,
        status: "abstract",
        parseReason: null,
        metadataSource: "crossref",
        metadataFetchedAt: new Date().toISOString(),
        pdfCandidates: Array.isArray(result.pdfCandidates) ? result.pdfCandidates : [],
        sizeBytes: null,
        mimeType: null
      });
    } else {
      records.push(failedRecord(doi, result.reason, {
        title: result.title,
        authors: result.authors,
        year: result.year,
        pdfCandidates: result.pdfCandidates
      }));
    }
  }

  try {
    await addDocuments(req.params.taskId, records);
  } catch (error) {
    console.error("[doi] task update failed", error?.code || "UNKNOWN");
    return res.status(500).json({
      error: "DOI_SAVE_FAILED",
      message: "DOI 元数据保存失败，请稍后重试。"
    });
  }

  const abstractCount = records.filter(record => record.status === "abstract").length;
  const failedCount = records.length - abstractCount;
  console.log(
    `[doi] task=${req.params.taskId} processed=${records.length} abstract=${abstractCount} failed=${failedCount}`
  );

  return res.status(200).json({
    taskId: req.params.taskId,
    summary: {
      processed: records.length,
      abstract: abstractCount,
      failed: failedCount
    },
    results: records.map(record => ({
      documentId: record.documentId,
      doi: record.doi,
      displayName: record.displayName,
      title: record.title,
      authors: record.authors,
      year: record.year,
      abstractText: record.abstractText,
      status: record.status,
      reason: record.parseReason,
      pdfCandidateCount: Array.isArray(record.pdfCandidates)
        ? record.pdfCandidates.length
        : 0
    }))
  });
});

export default router;
