import { readFile } from "node:fs/promises";
import path from "node:path";
import { getTask, getTaskPaths } from "../store/taskStore.js";

export const ANALYSIS_CORPUS_ERRORS = Object.freeze({
  INVALID_TASK: "ANALYSIS_CORPUS_INVALID_TASK",
  INVALID_EXTRACTION_FILE: "ANALYSIS_CORPUS_INVALID_EXTRACTION_FILE",
  EXTRACTED_FILE_READ_FAILED: "ANALYSIS_CORPUS_EXTRACTED_FILE_READ_FAILED",
  EXTRACTED_JSON_INVALID: "ANALYSIS_CORPUS_EXTRACTED_JSON_INVALID",
  EXTRACTED_DOCUMENT_MISMATCH: "ANALYSIS_CORPUS_EXTRACTED_DOCUMENT_MISMATCH",
  EXTRACTED_PAGE_INVALID: "ANALYSIS_CORPUS_EXTRACTED_PAGE_INVALID"
});

export class AnalysisCorpusError extends Error {
  constructor(code) {
    super(code);
    this.name = "AnalysisCorpusError";
    this.code = code;
  }
}

function corpusError(code) {
  return new AnalysisCorpusError(code);
}

function validateExtractedFile(directory, documentId, extractedFile) {
  if (typeof documentId !== "string" || documentId.length === 0) {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.INVALID_EXTRACTION_FILE);
  }
  if (typeof extractedFile !== "string" || extractedFile.length === 0) {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.INVALID_EXTRACTION_FILE);
  }
  if (extractedFile !== `${documentId}.json`) {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.INVALID_EXTRACTION_FILE);
  }

  const filePath = path.join(directory, extractedFile);
  const relative = path.relative(directory, filePath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.INVALID_EXTRACTION_FILE);
  }
  return filePath;
}

function validateExtractedPayload(payload, documentId) {
  if (!payload || typeof payload !== "object") {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.EXTRACTED_JSON_INVALID);
  }
  if (payload.documentId !== documentId) {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.EXTRACTED_DOCUMENT_MISMATCH);
  }
  if (!Number.isInteger(payload.pageCount) || payload.pageCount <= 0) {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.EXTRACTED_PAGE_INVALID);
  }
  if (!Array.isArray(payload.pages) || payload.pages.length !== payload.pageCount) {
    throw corpusError(ANALYSIS_CORPUS_ERRORS.EXTRACTED_PAGE_INVALID);
  }

  return payload.pages.map((page, index) => {
    if (!page || typeof page !== "object"
      || page.page !== index + 1
      || typeof page.text !== "string") {
      throw corpusError(ANALYSIS_CORPUS_ERRORS.EXTRACTED_PAGE_INVALID);
    }
    return {
      page: page.page,
      text: page.text
    };
  });
}

function documentMetadata(document) {
  return {
    documentId: document.documentId,
    displayName: typeof document.displayName === "string" && document.displayName
      ? document.displayName
      : "未命名文献",
    sourceType: document.sourceType || null,
    doi: typeof document.doi === "string" ? document.doi : null,
    title: typeof document.title === "string" ? document.title : "",
    authors: Array.isArray(document.authors) ? document.authors : [],
    year: Number.isInteger(document.year) ? document.year : null
  };
}

/**
 * 从任务记录和逐页提取文件组装本地分析语料。
 *
 * 该结果仅供服务端分析使用，不得直接返回浏览器或写入日志。
 * 不扫描 extracted 目录，不缓存，不写入分析结果。
 */
export async function loadAnalysisCorpus(taskId) {
  const paths = getTaskPaths(taskId);
  const task = await getTask(taskId);
  const documents = Array.isArray(task.documents) ? task.documents : [];
  const fullTextDocuments = [];
  const abstractDocuments = [];

  for (const document of documents) {
    if (document.status === "success") {
      if (!document.extractedFile) {
        throw corpusError(ANALYSIS_CORPUS_ERRORS.INVALID_EXTRACTION_FILE);
      }

      const extractedPath = validateExtractedFile(
        paths.extractedDir,
        document.documentId,
        document.extractedFile
      );

      let raw;
      try {
        raw = await readFile(extractedPath, "utf8");
      } catch {
        throw corpusError(ANALYSIS_CORPUS_ERRORS.EXTRACTED_FILE_READ_FAILED);
      }

      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw corpusError(ANALYSIS_CORPUS_ERRORS.EXTRACTED_JSON_INVALID);
      }

      const pages = validateExtractedPayload(payload, document.documentId);
      fullTextDocuments.push({
        ...documentMetadata(document),
        evidenceStrength: "full",
        evidenceLabel: "全文",
        pageCount: payload.pageCount,
        pages
      });
      continue;
    }

    if (document.status === "abstract") {
      const abstractText = typeof document.abstractText === "string"
        ? document.abstractText
        : "";
      if (abstractText.trim()) {
        abstractDocuments.push({
          ...documentMetadata(document),
          evidenceStrength: "abstract",
          evidenceLabel: "仅摘要",
          abstractText
        });
      }
    }
  }

  return {
    taskId,
    fullTextDocuments,
    abstractDocuments,
    summary: {
      fullTextCount: fullTextDocuments.length,
      abstractCount: abstractDocuments.length,
      totalCount: fullTextDocuments.length + abstractDocuments.length
    }
  };
}
