const taskFileLocks = new Map();
let globalFileLock = null;

/**
 * 全进程上传/文件写入互斥锁。
 * 用于在 DATA_ROOT 总配额检查期间避免多个上传同时写入而超额。
 * 返回 null 表示已有文件写入；调用方必须 release。
 */
export function acquireGlobalFileLock() {
  if (globalFileLock) return null;

  const token = Symbol("global-file-lock");
  globalFileLock = token;
  let released = false;

  return {
    release() {
      if (released) return;
      released = true;
      if (globalFileLock === token) {
        globalFileLock = null;
      }
    }
  };
}

/**
 * 尝试取得按 taskId 区分的进程内文件操作锁。
 * 返回 null 表示该任务已有文件操作；调用方必须在所有结束路径 release 一次。
 */
export function acquireTaskFileLock(taskId) {
  if (taskFileLocks.has(taskId)) {
    return null;
  }

  const token = Symbol(taskId);
  taskFileLocks.set(taskId, token);
  let released = false;

  return {
    release() {
      if (released) return;
      released = true;
      if (taskFileLocks.get(taskId) === token) {
        taskFileLocks.delete(taskId);
      }
    }
  };
}
