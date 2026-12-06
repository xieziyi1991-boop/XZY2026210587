import { createWriteStream } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "../config.js";
import { acquireGlobalFileLock, acquireTaskFileLock } from "../store/taskFileLock.js";
import { getStorageSummary } from "./storageQuota.js";
import {
  getTask,
  getTaskPaths,
  updateDocumentFullTextSuccess,
  TaskError
} from "../store/taskStore.js";
import { followDoiPdfRedirects } from "./doiPdfRedirect.js";

const PDF_MAGIC = Buffer.from("%PDF-");
const ACCEPTED_CONTENT_TYPES = new Set([
  "application/pdf",
  "application/octet-stream"
]);

export const DOI_PDF_DOWNLOAD_ERRORS = Object.freeze({
  INVALID_INPUT: "DOI_PDF_DOWNLOAD_INVALID_INPUT",
  TASK_BUSY: "DOI_PDF_DOWNLOAD_TASK_BUSY",
  TASK_NOT_FOUND: "DOI_PDF_DOWNLOAD_TASK_NOT_FOUND",
  DOCUMENT_NOT_FOUND: "DOI_PDF_DOWNLOAD_DOCUMENT_NOT_FOUND",
  NOT_DOI: "DOI_PDF_DOWNLOAD_NOT_DOI",
  ALREADY_DOWNLOADED: "DOI_PDF_DOWNLOAD_ALREADY_DOWNLOADED",
  NO_SPACE: "DOI_PDF_DOWNLOAD_NO_SPACE",
  BAD_STATUS: "DOI_PDF_DOWNLOAD_BAD_STATUS",
  BAD_CONTENT_TYPE: "DOI_PDF_DOWNLOAD_BAD_CONTENT_TYPE",
  BAD_CONTENT_ENCODING: "DOI_PDF_DOWNLOAD_BAD_CONTENT_ENCODING",
  BAD_CONTENT_LENGTH: "DOI_PDF_DOWNLOAD_BAD_CONTENT_LENGTH",
  FILE_TOO_LARGE: "DOI_PDF_DOWNLOAD_FILE_TOO_LARGE",
  TASK_SIZE_LIMIT: "DOI_PDF_DOWNLOAD_TASK_SIZE_LIMIT",
  INVALID_PDF: "DOI_PDF_DOWNLOAD_INVALID_PDF",
  STREAM_FAILED: "DOI_PDF_DOWNLOAD_STREAM_FAILED",
  RECORD_FAILED: "DOI_PDF_DOWNLOAD_RECORD_FAILED",
  FAILED: "DOI_PDF_DOWNLOAD_FAILED"
});

function failure(error) {
  return { ok: false, error };
}

function downloadError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function mapDownloadError(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (code.startsWith("DOI_PDF_")) return code;

  if (error instanceof TaskError) {
    switch (error.code) {
      case "TASK_NOT_FOUND":
        return DOI_PDF_DOWNLOAD_ERRORS.TASK_NOT_FOUND;
      case "DOCUMENT_NOT_FOUND":
        return DOI_PDF_DOWNLOAD_ERRORS.DOCUMENT_NOT_FOUND;
      case "DOCUMENT_NOT_DOI":
        return DOI_PDF_DOWNLOAD_ERRORS.NOT_DOI;
      case "FULLTEXT_ALREADY_DOWNLOADED":
        return DOI_PDF_DOWNLOAD_ERRORS.ALREADY_DOWNLOADED;
      default:
        return DOI_PDF_DOWNLOAD_ERRORS.RECORD_FAILED;
    }
  }

  return DOI_PDF_DOWNLOAD_ERRORS.FAILED;
}

async function hasPdfMagic(filePath) {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(5);
    const { bytesRead } = await handle.read(buffer, 0, 5, 0);
    return bytesRead === 5 && buffer.equals(PDF_MAGIC);
  } finally {
    await handle.close();
  }
}

function parseContentLength(value) {
  if (value === undefined) return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.BAD_CONTENT_LENGTH);
  }
  const length = Number(text);
  if (!Number.isSafeInteger(length)) {
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.BAD_CONTENT_LENGTH);
  }
  return length;
}

async function streamPdfResponse(response, meta, {
  stagedPath,
  maxFileBytes,
  remainingBytes
}) {
  if (meta.statusCode !== 200) {
    response.destroy();
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.BAD_STATUS);
  }

  const contentType = String(response.headers["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!ACCEPTED_CONTENT_TYPES.has(contentType)) {
    response.destroy();
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.BAD_CONTENT_TYPE);
  }

  const contentEncoding = response.headers["content-encoding"];
  if (contentEncoding !== undefined
    && String(contentEncoding).trim().toLowerCase() !== "identity") {
    response.destroy();
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.BAD_CONTENT_ENCODING);
  }

  const declaredLength = parseContentLength(response.headers["content-length"]);
  if (declaredLength !== null && declaredLength > maxFileBytes) {
    response.destroy();
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.FILE_TOO_LARGE);
  }
  if (declaredLength !== null && declaredLength > remainingBytes) {
    response.destroy();
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.TASK_SIZE_LIMIT);
  }

  let fileBytes = 0;
  let output;
  try {
    output = createWriteStream(stagedPath, { flags: "wx" });
  } catch {
    response.destroy();
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.STREAM_FAILED);
  }

  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      fileBytes += chunk.length;
      if (fileBytes > maxFileBytes) {
        callback(downloadError(DOI_PDF_DOWNLOAD_ERRORS.FILE_TOO_LARGE));
        return;
      }
      if (fileBytes > remainingBytes) {
        callback(downloadError(DOI_PDF_DOWNLOAD_ERRORS.TASK_SIZE_LIMIT));
        return;
      }
      callback(null, chunk);
    }
  });

  try {
    await pipeline(response, limiter, output);
  } catch (error) {
    output.destroy();
    response.destroy();
    await rm(stagedPath, { force: true }).catch(() => {});
    const code = mapDownloadError(error);
    throw downloadError(code === DOI_PDF_DOWNLOAD_ERRORS.FAILED
      ? DOI_PDF_DOWNLOAD_ERRORS.STREAM_FAILED
      : code);
  }

  let validPdf = false;
  try {
    validPdf = fileBytes > 0 && await hasPdfMagic(stagedPath);
  } catch {
    validPdf = false;
  }
  if (!validPdf) {
    await rm(stagedPath, { force: true }).catch(() => {});
    throw downloadError(DOI_PDF_DOWNLOAD_ERRORS.INVALID_PDF);
  }

  return { sizeBytes: fileBytes };
}

/**
 * 下载单个 DOI 候选 PDF，并在共享任务文件锁内完成额度检查、暂存、校验、
 * 正式移动和成功记录更新。
 *
 * 只更新已有 DOI 记录，不新增 PDF 文献记录；失败时不删除题录或摘要。
 * 不返回 URL、主机名、本机路径或响应正文。
 */
export async function downloadDoiPdfCandidate({ taskId, documentId, url } = {}) {
  if (typeof taskId !== "string" || typeof documentId !== "string") {
    return failure(DOI_PDF_DOWNLOAD_ERRORS.INVALID_INPUT);
  }

  const lock = acquireTaskFileLock(taskId);
  if (!lock) {
    return failure(DOI_PDF_DOWNLOAD_ERRORS.TASK_BUSY);
  }

  const globalLock = acquireGlobalFileLock();
  if (!globalLock) {
    lock.release();
    return failure(DOI_PDF_DOWNLOAD_ERRORS.TASK_BUSY);
  }

  let stagingDir = null;
  let stagedPath = null;
  let finalPath = null;
  let committed = false;

  try {
    const paths = getTaskPaths(taskId);
    const task = await getTask(taskId);
    const documents = Array.isArray(task.documents) ? task.documents : [];
    const target = documents.find(doc => doc.documentId === documentId);

    if (!target) {
      return failure(DOI_PDF_DOWNLOAD_ERRORS.DOCUMENT_NOT_FOUND);
    }
    if (target.sourceType !== "doi") {
      return failure(DOI_PDF_DOWNLOAD_ERRORS.NOT_DOI);
    }
    if (target.fullTextStatus === "downloaded" || Boolean(target.storedName)) {
      return failure(DOI_PDF_DOWNLOAD_ERRORS.ALREADY_DOWNLOADED);
    }

    const usedBytes = documents.reduce(
      (sum, doc) => sum + (Number(doc.sizeBytes) || 0),
      0
    );
    const storage = await getStorageSummary();
    const remainingBytes = Math.min(
      Math.max(0, config.maxTaskBytes - usedBytes),
      storage.availableBytes
    );
    if (remainingBytes <= 0) {
      return failure(DOI_PDF_DOWNLOAD_ERRORS.NO_SPACE);
    }

    const downloadId = randomUUID();
    const storedName = `${randomUUID()}.pdf`;
    stagingDir = path.join(paths.uploadsDir, ".staging", downloadId);
    stagedPath = path.join(stagingDir, storedName);
    await mkdir(stagingDir, { recursive: true });

    const result = await followDoiPdfRedirects(url, {
      onFinalResponse: (response, meta) => streamPdfResponse(response, meta, {
        stagedPath,
        maxFileBytes: config.maxFileBytes,
        remainingBytes
      })
    });

    if (!result.ok) {
      return result;
    }
    if (result.statusCode !== 200 || !result.data
      || !Number.isInteger(result.data.sizeBytes)
      || result.data.sizeBytes <= 0
      || result.data.sizeBytes > config.maxFileBytes
      || result.data.sizeBytes > remainingBytes) {
      return failure(DOI_PDF_DOWNLOAD_ERRORS.INVALID_PDF);
    }

    finalPath = path.join(paths.uploadsDir, storedName);
    await rename(stagedPath, finalPath);

    try {
      await updateDocumentFullTextSuccess(taskId, documentId, {
        storedName,
        sizeBytes: result.data.sizeBytes,
        mimeType: "application/pdf",
        downloadedAt: new Date().toISOString()
      });
    } catch (error) {
      await rm(finalPath, { force: true }).catch(() => {});
      finalPath = null;
      return failure(mapDownloadError(error));
    }

    committed = true;
    return { ok: true, sizeBytes: result.data.sizeBytes };
  } catch (error) {
    return failure(mapDownloadError(error));
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
    if (!committed && finalPath) {
      await rm(finalPath, { force: true }).catch(() => {});
    }
    globalLock.release();
    lock.release();
  }
}
