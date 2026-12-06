import { Router } from "express";
import multer from "multer";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { config } from "../config.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { acquireGlobalFileLock, acquireTaskFileLock } from "../store/taskFileLock.js";
import { getStorageSummary } from "../services/storageQuota.js";
import {
  addDocuments,
  getTask,
  getTaskPaths,
  TaskError,
  updateDocumentBibliographicInfo
} from "../store/taskStore.js";

const router = Router();
const PDF_MAGIC = Buffer.from("%PDF-");
const MAX_BATCH_FILES = config.maxFiles;
const uploadLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  message: "上传请求过于频繁，请稍后再试。"
});

function formatMb(bytes) {
  return Math.round(bytes / (1024 * 1024));
}

function sizeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 自定义流式存储：在文件流进入暂存目录时立即检查
 * 单文件限制、本任务剩余空间和 DATA_ROOT 总配额。
 * 超出时立刻中断该文件流，不把整批文件完整写入后再拒绝。
 */
const streamingStorage = {
  _handleFile(req, file, cb) {
    if (!req.uploadStagingDir) {
      return cb(sizeError("UPLOAD_STAGING_NOT_READY", "上传暂存目录未就绪。"));
    }

    const storedName = `${randomUUID()}.pdf`;
    const destination = path.join(req.uploadStagingDir, storedName);
    const output = createWriteStream(destination, { flags: "wx" });
    let fileBytes = 0;

    const limiter = new Transform({
      transform(chunk, encoding, callback) {
        fileBytes += chunk.length;
        if (fileBytes > config.maxFileBytes) {
          return callback(sizeError(
            "FILE_TOO_LARGE",
            `单个文件超过 ${formatMb(config.maxFileBytes)} MB。`
          ));
        }
        if (req.uploadBytesReceived + chunk.length > req.taskRemainingBytes) {
          return callback(sizeError(
            "TASK_SIZE_LIMIT",
            `本任务剩余可用空间不足 ${formatMb(config.maxTaskBytes)} MB。`
          ));
        }
        if (req.uploadBytesReceived + chunk.length > req.storageRemainingBytes) {
          return callback(sizeError(
            "GLOBAL_STORAGE_LIMIT",
            "Railway 云端持久卷剩余空间不足，请删除旧任务后重试。"
          ));
        }
        req.uploadBytesReceived += chunk.length;
        callback(null, chunk);
      }
    });

    const streamPipeline = req.uploadAbort
      ? pipeline(file.stream, limiter, output, { signal: req.uploadAbort.signal })
      : pipeline(file.stream, limiter, output);

    streamPipeline
      .then(() => {
        cb(null, {
          destination: req.uploadStagingDir,
          filename: storedName,
          path: destination,
          size: fileBytes
        });
      })
      .catch(async error => {
        output.destroy();
        await rm(destination, { force: true }).catch(() => {});
        cb(error);
      });
  },

  _removeFile(req, file, cb) {
    if (!file?.path) return cb(null);
    rm(file.path, { force: true }).then(() => cb(null)).catch(cb);
  }
};

const upload = multer({
  storage: streamingStorage,
  limits: {
    files: MAX_BATCH_FILES,
    fields: 10
  }
});

const uploadMiddleware = upload.array("files", MAX_BATCH_FILES);

function isPdfName(name) {
  return path.extname(String(name || "")).toLowerCase() === ".pdf";
}

function sanitizeDisplayName(name) {
  const base = path.basename(String(name || "document.pdf"));
  const cleaned = base
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .trim();
  return (cleaned || "document.pdf").slice(0, 160);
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

async function cleanupUpload(req, movedFiles = []) {
  if (req.uploadStagingDir) {
    await rm(req.uploadStagingDir, { recursive: true, force: true }).catch(() => {});
  }
  if (movedFiles.length) {
    await Promise.all(movedFiles.map(file => rm(file, { force: true }).catch(() => {})));
  }
}

// 单进程内的同任务文件操作互斥锁。不同 taskId 互不影响。
// 锁的取得/释放由 taskFileLock.js 共享，PDF 上传与后续 DOI 下载共用同一把锁。
function acquireTaskUploadLock(req, res, next) {
  const taskId = req.params.taskId;
  const globalLock = acquireGlobalFileLock();
  if (!globalLock) {
    return sendErrorResponse(req, res, 409, {
      error: "GLOBAL_UPLOAD_IN_PROGRESS",
      message: "已有文件上传或下载正在进行，请稍后再试。"
    });
  }

  const lock = acquireTaskFileLock(taskId);
  if (!lock) {
    globalLock.release();
    return sendErrorResponse(req, res, 409, {
      error: "TASK_UPLOAD_IN_PROGRESS",
      message: "该任务已有上传正在进行，请稍后再试。"
    });
  }

  req.taskFileLock = lock;
  req.globalFileLock = globalLock;
  req.uploadFinalized = false;
  req.uploadAbort = new AbortController();
  req.releaseTaskUploadLock = () => lock.release();
  req.releaseGlobalUploadLock = () => globalLock.release();

  const onClose = () => {
    if (!req.uploadFinalized && !res.writableEnded) {
      req.uploadAbort.abort(sizeError("CLIENT_ABORTED", "客户端已断开上传。"));
    }
  };
  res.on("close", onClose);
  req.removeUploadCloseListener = () => res.off("close", onClose);

  next();
}

async function finalizeUpload(req, movedFiles = []) {
  if (req.uploadFinalized) return;
  req.uploadFinalized = true;
  if (req.removeUploadCloseListener) req.removeUploadCloseListener();
  try {
    await cleanupUpload(req, movedFiles);
  } finally {
    if (req.releaseTaskUploadLock) req.releaseTaskUploadLock();
    if (req.releaseGlobalUploadLock) req.releaseGlobalUploadLock();
  }
}

async function loadTask(req, res, next) {
  try {
    const { taskDir, uploadsDir } = getTaskPaths(req.params.taskId);
    const task = await getTask(req.params.taskId);
    const existing = Array.isArray(task.documents) ? task.documents : [];
    const existingBytes = existing.reduce((sum, doc) => sum + (Number(doc.sizeBytes) || 0), 0);
    const storage = await getStorageSummary();
    req.taskRecord = task;
    req.existingDocuments = existing;
    req.existingBytes = existingBytes;
    req.taskRemainingBytes = Math.max(0, config.maxTaskBytes - existingBytes);
    req.storageRemainingBytes = storage.availableBytes;
    req.uploadBytesReceived = 0;
    req.taskDir = taskDir;
    req.uploadsDir = uploadsDir;
    req.uploadStagingDir = path.join(uploadsDir, ".staging", randomUUID());
    await mkdir(req.uploadStagingDir, { recursive: true });
    next();
  } catch (error) {
    next(error);
  }
}

function runUpload(req, res, next) {
  uploadMiddleware(req, res, error => {
    if (error) {
      finalizeUpload(req).finally(() => next(error));
      return;
    }
    next();
  });
}

router.post("/:taskId/documents", uploadLimiter, acquireTaskUploadLock, loadTask, runUpload, async (req, res, next) => {
  let movedFiles = [];
  try {
    if (req.uploadAbort?.signal.aborted) {
      await finalizeUpload(req);
      return sendErrorResponse(req, res, 400, {
        error: "UPLOAD_ABORTED",
        message: "上传已中断。"
      });
    }
    const files = Array.isArray(req.files) ? req.files : [];
    if (!files.length) {
      await finalizeUpload(req);
      return sendErrorResponse(req, res, 400, {
        error: "NO_FILES",
        message: "请选择至少一个 PDF 文件。"
      });
    }
    if (files.length > MAX_BATCH_FILES) {
      await finalizeUpload(req);
      return sendErrorResponse(req, res, 400, {
        error: "TOO_MANY_FILES",
        message: `每次最多上传 ${MAX_BATCH_FILES} 个文件，请分批上传。`
      });
    }

    const existing = req.existingDocuments;
    const existingBytes = req.existingBytes;
    const newBytes = files.reduce((sum, file) => sum + file.size, 0);
    const totalCount = existing.length + files.length;

    for (const file of files) {
      if (!isPdfName(file.originalname)) {
        await finalizeUpload(req);
        return sendErrorResponse(req, res, 400, {
          error: "NON_PDF",
          message: `《${sanitizeDisplayName(file.originalname)}》不是 PDF 文件。`
        });
      }
      if (file.size > config.maxFileBytes) {
        await finalizeUpload(req);
        return sendErrorResponse(req, res, 413, {
          error: "FILE_TOO_LARGE",
          message: `《${sanitizeDisplayName(file.originalname)}》超过 ${formatMb(config.maxFileBytes)} MB。`
        });
      }
      if (!(await hasPdfMagic(file.path))) {
        await finalizeUpload(req);
        return sendErrorResponse(req, res, 400, {
          error: "NON_PDF",
          message: `《${sanitizeDisplayName(file.originalname)}》不是有效的 PDF 文件。`
        });
      }
    }

    if (totalCount > MAX_BATCH_FILES) {
      await finalizeUpload(req);
      return sendErrorResponse(req, res, 400, {
        error: "TOO_MANY_FILES",
        message: `每个任务最多 ${MAX_BATCH_FILES} 篇文献，请删除旧任务或分批处理。`,
        currentCount: existing.length,
        batchCount: files.length,
        totalCount
      });
    }

    const documents = [];
    for (const file of files) {
      const storedName = path.basename(file.filename);
      const target = path.join(req.uploadsDir, storedName);
      await rename(file.path, target);
      movedFiles.push(target);
      documents.push({
        documentId: randomUUID(),
        sourceType: "pdf",
        displayName: sanitizeDisplayName(file.originalname),
        storedName,
        sizeBytes: file.size,
        mimeType: "application/pdf",
        status: "pending_parse",
        uploadedAt: new Date().toISOString()
      });
    }

    try {
      await addDocuments(req.params.taskId, documents);
    } catch (error) {
      await finalizeUpload(req, movedFiles);
      throw error;
    }

    await finalizeUpload(req);
    const warnings = [];
    if (totalCount < config.minFiles) {
      warnings.push(`当前累计 ${totalCount} 篇，少于建议的 ${config.minFiles} 篇；缺口判断可能不可靠。`);
    }
    return res.status(201).json({
      taskId: req.params.taskId,
      documents: documents.map(doc => ({
        documentId: doc.documentId,
        sourceType: doc.sourceType,
        displayName: doc.displayName,
        sizeBytes: doc.sizeBytes,
        status: doc.status
      })),
      summary: {
        existingCount: existing.length,
        batchCount: files.length,
        totalCount,
        existingBytes,
        newBytes,
        totalBytes: existingBytes + newBytes
      },
      warnings
    });
  } catch (error) {
    await finalizeUpload(req, movedFiles);
    next(error);
  }
});

function canSendErrorResponse(req, res) {
  if (!res || res.headersSent || res.writableEnded || res.destroyed || res.writable === false) {
    return false;
  }
  if (req?.socket?.destroyed || res.socket?.destroyed) {
    return false;
  }
  return true;
}

function sendErrorResponse(req, res, status, payload) {
  if (!canSendErrorResponse(req, res)) return;
  try {
    res.status(status).json(payload);
  } catch {
    // 连接在检查后关闭时，忽略写入错误；清理/解锁已在 finalizeUpload 完成。
  }
}

router.post("/:taskId/documents/:documentId/bibliographic", async (req, res) => {
  try {
    const document = await updateDocumentBibliographicInfo(
      req.params.taskId,
      req.params.documentId,
      {
        doi: req.body?.doi,
        title: req.body?.title,
        year: req.body?.year
      }
    );
    return res.status(200).json({
      taskId: req.params.taskId,
      documentId: document.documentId,
      doi: document.doi || null,
      title: document.title || "",
      year: Number.isInteger(document.year) ? document.year : null,
      metadataSource: document.metadataSource || "manual"
    });
  } catch (error) {
    if (error instanceof TaskError) {
      if (error.code === "TASK_NOT_FOUND") {
        return sendErrorResponse(req, res, 404, {
          error: "TASK_NOT_FOUND",
          message: "任务不存在。"
        });
      }
      if (error.code === "INVALID_TASK_ID" || error.code === "INVALID_TASK_PATH") {
        return sendErrorResponse(req, res, 400, {
          error: error.code,
          message: "任务 ID 或任务目录无效。"
        });
      }
      if (error.code === "DOCUMENT_NOT_FOUND") {
        return sendErrorResponse(req, res, 404, {
          error: "DOCUMENT_NOT_FOUND",
          message: "文档不存在。"
        });
      }
      if (error.code === "DOCUMENT_NOT_PDF") {
        return sendErrorResponse(req, res, 400, {
          error: "DOCUMENT_NOT_PDF",
          message: "只有 PDF 文献可以补充书目信息。"
        });
      }
      if (error.code === "INVALID_DOCUMENT_ID"
        || error.code === "INVALID_BIBLIOGRAPHIC_INFO") {
        return sendErrorResponse(req, res, 400, {
          error: error.code,
          message: error.message
        });
      }
    }
    return sendErrorResponse(req, res, 500, {
      error: "BIBLIOGRAPHIC_UPDATE_FAILED",
      message: "书目信息保存失败，请稍后重试。"
    });
  }
});

router.use(async (error, req, res, next) => {
  // 无论连接是否可写，先完成暂存清理与任务锁释放。
  await finalizeUpload(req);
  if (!canSendErrorResponse(req, res)) return;

  if (error?.code === "FILE_TOO_LARGE") {
    return sendErrorResponse(req, res, 413, {
      error: "FILE_TOO_LARGE",
      message: `单个文件超过 ${formatMb(config.maxFileBytes)} MB。`
    });
  }
  if (error?.code === "TASK_SIZE_LIMIT") {
    return sendErrorResponse(req, res, 413, {
      error: "TASK_SIZE_LIMIT",
      message: `本任务剩余可用空间不足 ${formatMb(config.maxTaskBytes)} MB，请分批或压缩后重试。`
    });
  }
  if (error?.code === "GLOBAL_STORAGE_LIMIT") {
    return sendErrorResponse(req, res, 413, {
      error: "GLOBAL_STORAGE_LIMIT",
      message: "Railway 云端持久卷剩余空间不足，请删除旧任务后重试。"
    });
  }
  if (error?.code === "CLIENT_ABORTED" || error?.code === "ABORT_ERR" || error?.name === "AbortError") {
    return sendErrorResponse(req, res, 400, {
      error: "UPLOAD_ABORTED",
      message: "上传已中断。"
    });
  }
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return sendErrorResponse(req, res, 413, {
        error: "FILE_TOO_LARGE",
        message: `单个文件超过 ${formatMb(config.maxFileBytes)} MB。`
      });
    }
    if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") {
      return sendErrorResponse(req, res, 400, {
        error: "TOO_MANY_FILES",
        message: `每次最多上传 ${MAX_BATCH_FILES} 个文件，请分批上传。`
      });
    }
    return sendErrorResponse(req, res, 400, {
      error: "UPLOAD_ERROR",
      message: "上传失败，请检查文件后重试。"
    });
  }
  if (error instanceof TaskError) {
    if (error.code === "INVALID_TASK_ID" || error.code === "INVALID_TASK_PATH") {
      return sendErrorResponse(req, res, 400, {
        error: error.code,
        message: "任务 ID 或任务目录无效。"
      });
    }
    if (error.code === "TASK_NOT_FOUND") {
      return sendErrorResponse(req, res, 404, {
        error: "TASK_NOT_FOUND",
        message: "任务不存在。"
      });
    }
    return sendErrorResponse(req, res, 500, {
      error: "TASK_RECORD_ERROR",
      message: "任务记录读取失败。"
    });
  }
  console.error("[documents] upload failed", error?.code || "UNKNOWN");
  return sendErrorResponse(req, res, 500, {
    error: "UPLOAD_FAILED",
    message: "上传失败，请稍后重试。"
  });
});

export default router;
