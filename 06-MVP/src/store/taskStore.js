import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORED_PDF_RE = /^[0-9a-f-]{36}\.pdf$/i;
const DOI_RE = /^10\.\d{4,9}\/\S+$/i;

export class TaskError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TaskError";
    this.code = code;
  }
}

function assertTaskId(taskId) {
  if (typeof taskId !== "string" || !UUID_RE.test(taskId)) {
    throw new TaskError("INVALID_TASK_ID", "任务 ID 格式无效。");
  }
}

/**
 * 返回任务相关路径，并再次确认任务目录在 config.dataRoot 之下。
 * 不创建目录；只做路径校验。
 */
export function getTaskPaths(taskId) {
  assertTaskId(taskId);
  const tasksRoot = path.resolve(config.dataRoot, "tasks");
  const taskDir = path.resolve(tasksRoot, taskId);
  const relative = path.relative(tasksRoot, taskDir);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new TaskError("INVALID_TASK_PATH", "任务目录不在允许的数据根目录下。");
  }
  return {
    tasksRoot,
    taskDir,
    taskFile: path.join(taskDir, "task.json"),
    uploadsDir: path.join(taskDir, "uploads"),
    extractedDir: path.join(taskDir, "extracted")
  };
}

// 单进程内按 taskId 串行化 task.json 的读-改-写。
// addDocuments 与 updateDocumentExtraction 共用，避免互相覆盖。
const taskWriteQueues = new Map();

function withTaskWriteLock(taskId, operation) {
  // 先按现有规则校验 taskId；无效时不进入队列。
  getTaskPaths(taskId);

  const previous = taskWriteQueues.get(taskId) || Promise.resolve();
  let releaseGate;
  const gate = new Promise(resolve => {
    releaseGate = resolve;
  });
  const tail = previous.then(() => gate);
  taskWriteQueues.set(taskId, tail);

  return previous.then(async () => {
    try {
      return await operation();
    } finally {
      // 无论成功/失败都放行下一个排队写入。
      releaseGate();
      if (taskWriteQueues.get(taskId) === tail) {
        taskWriteQueues.delete(taskId);
      }
    }
  });
}

export async function getTask(taskId) {
  const { taskFile } = getTaskPaths(taskId);
  try {
    const raw = await readFile(taskFile, "utf8");
    return JSON.parse(raw);
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new TaskError("TASK_NOT_FOUND", "任务不存在。");
    }
    if (error instanceof SyntaxError) {
      throw new TaskError("TASK_RECORD_INVALID", "任务记录无效。");
    }
    throw error;
  }
}

/**
 * 创建一个最小任务记录。
 * 只有 consentAccepted === true 才会创建目录并写入 task.json。
 * 目录固定在 config.dataRoot/tasks/<taskId>/，不会写入项目目录。
 */
export async function createTask({ consentAccepted } = {}) {
  if (consentAccepted !== true) {
    throw new TaskError("CONSENT_REQUIRED", "需要先确认使用前提示。");
  }

  const taskId = randomUUID();
  const taskDir = path.join(config.dataRoot, "tasks", taskId);
  const record = {
    schemaVersion: 1,
    taskId,
    status: "created",
    consentAccepted: true,
    llmMode: config.llmMode,
    createdAt: new Date().toISOString(),
    documents: []
  };

  await mkdir(taskDir, { recursive: true });
  await writeFile(path.join(taskDir, "task.json"), JSON.stringify(record, null, 2) + "\n", "utf8");

  // 只返回记录字段，不返回任务目录/绝对路径。
  return record;
}

/**
 * 追加文件记录；原子替换 task.json。
 * 不保存绝对路径；storedName 只是随机文件名。
 */
export async function addDocuments(taskId, documents) {
  if (!Array.isArray(documents) || documents.length === 0) {
    throw new TaskError("NO_DOCUMENTS", "没有可保存的文件。");
  }
  return withTaskWriteLock(taskId, async () => {
    const { taskDir, taskFile } = getTaskPaths(taskId);
    const task = await getTask(taskId);
    const existing = Array.isArray(task.documents) ? task.documents : [];
    const next = {
      ...task,
      documents: [...existing, ...documents],
      updatedAt: new Date().toISOString()
    };

    const tempFile = path.join(taskDir, `.task-${randomUUID()}.tmp`);
    try {
      await writeFile(tempFile, JSON.stringify(next, null, 2) + "\n", "utf8");
      await rename(tempFile, taskFile);
      return next;
    } catch (error) {
      await rm(tempFile, { force: true }).catch(() => {});
      throw error;
    }
  });
}

/**
 * 更新单个文档的提取状态；原子替换 task.json。
 * 只允许提取相关字段，不保存路径/全文。
 */
export async function updateDocumentExtraction(taskId, documentId, updates = {}) {
  if (typeof documentId !== "string" || !UUID_RE.test(documentId)) {
    throw new TaskError("INVALID_DOCUMENT_ID", "文档 ID 格式无效。");
  }

  return withTaskWriteLock(taskId, async () => {
    const { taskDir, taskFile } = getTaskPaths(taskId);
    const task = await getTask(taskId);
    const documents = Array.isArray(task.documents) ? task.documents : [];
    const index = documents.findIndex(doc => doc.documentId === documentId);
    if (index < 0) {
      throw new TaskError("DOCUMENT_NOT_FOUND", "文档不存在。");
    }

    const allowed = new Set([
      "status",
      "parseReason",
      "parsedAt",
      "extractionStatus",
      "extractionError",
      "pageCount",
      "nonEmptyChars",
      "hanChars",
      "hanRatio",
      "extractedAt",
      "extractedFile"
    ]);
    const safeUpdates = Object.fromEntries(
      Object.entries(updates).filter(([key]) => allowed.has(key))
    );
    const nextDocuments = documents.slice();
    nextDocuments[index] = { ...documents[index], ...safeUpdates };
    const next = {
      ...task,
      documents: nextDocuments,
      updatedAt: new Date().toISOString()
    };

    const tempFile = path.join(taskDir, `.task-${randomUUID()}.tmp`);
    try {
      await writeFile(tempFile, JSON.stringify(next, null, 2) + "\n", "utf8");
      await rename(tempFile, taskFile);
      return nextDocuments[index];
    } catch (error) {
      await rm(tempFile, { force: true }).catch(() => {});
      throw error;
    }
  });
}

/**
 * 删除整个任务目录，包括 task.json、PDF、提取文本和暂存文件。
 * 调用方应先取得任务文件锁，避免与上传/下载同时进行。
 */
export async function deleteTask(taskId) {
  return withTaskWriteLock(taskId, async () => {
    const { taskDir } = getTaskPaths(taskId);
    await getTask(taskId);
    await rm(taskDir, { recursive: true, force: true });
    return { taskId, deleted: true };
  });
}

/**
 * 保存本地上传 PDF 的手动书目信息。
 * 无 DOI 时必须同时提供标题和年份；不改变 PDF、提取状态或全文状态。
 */
export async function updateDocumentBibliographicInfo(taskId, documentId, {
  doi,
  title,
  year
} = {}) {
  if (typeof documentId !== "string" || !UUID_RE.test(documentId)) {
    throw new TaskError("INVALID_DOCUMENT_ID", "文档 ID 格式无效。");
  }

  const rawDoi = typeof doi === "string"
    ? doi.trim().replace(/^doi:\s*/i, "").trim()
    : "";
  const normalizedDoi = rawDoi.toLowerCase();
  if (normalizedDoi && (!DOI_RE.test(normalizedDoi) || normalizedDoi.length > 300)) {
    throw new TaskError("INVALID_BIBLIOGRAPHIC_INFO", "DOI 格式无效。");
  }

  const normalizedTitle = typeof title === "string" ? title.trim() : "";
  if (normalizedTitle.length > 300) {
    throw new TaskError("INVALID_BIBLIOGRAPHIC_INFO", "标题过长。");
  }

  let normalizedYear = null;
  if (year !== undefined && year !== null && year !== "") {
    const parsed = typeof year === "number" ? year : Number(year);
    const maxYear = new Date().getFullYear() + 1;
    if (!Number.isInteger(parsed) || parsed < 1000 || parsed > maxYear) {
      throw new TaskError("INVALID_BIBLIOGRAPHIC_INFO", "年份无效。");
    }
    normalizedYear = parsed;
  }

  if (!normalizedDoi && (!normalizedTitle || normalizedYear === null)) {
    throw new TaskError(
      "INVALID_BIBLIOGRAPHIC_INFO",
      "没有 DOI 时，标题和年份必须同时提供。"
    );
  }

  return withTaskWriteLock(taskId, async () => {
    const { taskDir, taskFile } = getTaskPaths(taskId);
    const task = await getTask(taskId);
    const documents = Array.isArray(task.documents) ? task.documents : [];
    const index = documents.findIndex(doc => doc.documentId === documentId);
    if (index < 0) {
      throw new TaskError("DOCUMENT_NOT_FOUND", "文档不存在。");
    }
    if (documents[index].sourceType !== "pdf") {
      throw new TaskError("DOCUMENT_NOT_PDF", "只有 PDF 文献可以补充书目信息。");
    }

    const updates = {
      doi: normalizedDoi || null,
      metadataSource: "manual",
      metadataUpdatedAt: new Date().toISOString()
    };
    if (normalizedTitle) updates.title = normalizedTitle;
    if (normalizedYear !== null) updates.year = normalizedYear;

    const nextDocuments = documents.slice();
    nextDocuments[index] = {
      ...documents[index],
      ...updates
    };
    const next = {
      ...task,
      documents: nextDocuments,
      updatedAt: new Date().toISOString()
    };

    const tempFile = path.join(taskDir, `.task-${randomUUID()}.tmp`);
    try {
      await writeFile(tempFile, JSON.stringify(next, null, 2) + "\n", "utf8");
      await rename(tempFile, taskFile);
      return nextDocuments[index];
    } catch (error) {
      await rm(tempFile, { force: true }).catch(() => {});
      throw error;
    }
  });
}

/**
 * 记录 DOI 文献已成功下载全文 PDF。
 * 只更新已有 DOI 记录，不新增文档；题录、摘要等未列入白名单的字段保持不变。
 */
export async function updateDocumentFullTextSuccess(taskId, documentId, {
  storedName,
  sizeBytes,
  mimeType = "application/pdf",
  downloadedAt = new Date().toISOString()
} = {}) {
  if (typeof documentId !== "string" || !UUID_RE.test(documentId)) {
    throw new TaskError("INVALID_DOCUMENT_ID", "文档 ID 格式无效。");
  }

  const safeStoredName = String(storedName || "");
  if (!STORED_PDF_RE.test(safeStoredName) || path.basename(safeStoredName) !== safeStoredName) {
    throw new TaskError("INVALID_STORED_NAME", "全文文件名无效。");
  }
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > config.maxFileBytes) {
    throw new TaskError("INVALID_SIZE_BYTES", "全文文件大小无效。");
  }
  if (mimeType !== "application/pdf") {
    throw new TaskError("INVALID_MIME_TYPE", "全文文件类型无效。");
  }
  if (typeof downloadedAt !== "string" || Number.isNaN(Date.parse(downloadedAt))) {
    throw new TaskError("INVALID_DOWNLOADED_AT", "全文下载时间无效。");
  }

  return withTaskWriteLock(taskId, async () => {
    const { taskDir, taskFile } = getTaskPaths(taskId);
    const task = await getTask(taskId);
    const documents = Array.isArray(task.documents) ? task.documents : [];
    const index = documents.findIndex(doc => doc.documentId === documentId);
    if (index < 0) {
      throw new TaskError("DOCUMENT_NOT_FOUND", "文档不存在。");
    }
    if (documents[index].sourceType !== "doi") {
      throw new TaskError("DOCUMENT_NOT_DOI", "该文档不是 DOI 文献记录。");
    }
    if (documents[index].fullTextStatus === "downloaded"
      || Boolean(documents[index].storedName)) {
      throw new TaskError("FULLTEXT_ALREADY_DOWNLOADED", "该 DOI 文献已有全文文件。");
    }

    const nextDocuments = documents.slice();
    nextDocuments[index] = {
      ...documents[index],
      status: "pending_parse",
      parseReason: null,
      fullTextStatus: "downloaded",
      storedName: safeStoredName,
      sizeBytes,
      mimeType,
      fullTextDownloadedAt: downloadedAt
    };
    const next = {
      ...task,
      documents: nextDocuments,
      updatedAt: new Date().toISOString()
    };

    const tempFile = path.join(taskDir, `.task-${randomUUID()}.tmp`);
    try {
      await writeFile(tempFile, JSON.stringify(next, null, 2) + "\n", "utf8");
      await rename(tempFile, taskFile);
      return nextDocuments[index];
    } catch (error) {
      await rm(tempFile, { force: true }).catch(() => {});
      throw error;
    }
  });
}
