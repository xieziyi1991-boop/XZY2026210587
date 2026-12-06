const results = new Map();

/**
 * 仅在当前进程内保存通过校验的正式缺口，不含全文或摘要全文。
 * 用于下一次选题请求重新校验缺口；进程重启后需重新分析。
 */
export function setAnalysisResult(taskId, gaps) {
  results.set(taskId, {
    gaps: Array.isArray(gaps) ? gaps : [],
    updatedAt: new Date().toISOString()
  });
}

export function getAnalysisResult(taskId) {
  return results.get(taskId) || null;
}

export function deleteAnalysisResult(taskId) {
  results.delete(taskId);
}
