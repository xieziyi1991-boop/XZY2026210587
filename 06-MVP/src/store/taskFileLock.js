const taskFileLocks = new Map();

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
