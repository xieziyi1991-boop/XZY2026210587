import { Router } from "express";
import { deleteTask, createTask, getTask, TaskError } from "../store/taskStore.js";
import { deleteAnalysisResult } from "../store/analysisResultStore.js";
import { acquireTaskFileLock } from "../store/taskFileLock.js";

const router = Router();

function publicTask(task) {
  return {
    ...task,
    documents: Array.isArray(task.documents)
      ? task.documents.map(({ storedName, ...document }) => document)
      : []
  };
}

// POST /api/tasks
// 只有请求体明确包含 consentAccepted: true 才创建任务。
router.post("/", async (req, res) => {
  const consentAccepted = req.body?.consentAccepted;
  if (consentAccepted !== true) {
    return res.status(400).json({
      error: "CONSENT_REQUIRED",
      message: "需要先勾选使用前确认，才能创建任务。"
    });
  }

  try {
    const task = await createTask({ consentAccepted: true });
    return res.status(201).json({ task: publicTask(task) });
  } catch (error) {
    if (error instanceof TaskError && error.code === "CONSENT_REQUIRED") {
      return res.status(400).json({
        error: "CONSENT_REQUIRED",
        message: "需要先勾选使用前确认，才能创建任务。"
      });
    }
    // 不输出路径、正文或密钥；只记录错误类别。
    console.error("[tasks] create failed", error?.code || "UNKNOWN");
    return res.status(500).json({
      error: "TASK_CREATE_FAILED",
      message: "任务创建失败，请稍后重试。"
    });
  }
});

// GET /api/tasks/:taskId
// 用于恢复页面状态和部署后核验；只返回任务记录，不返回文件正文或绝对路径。
router.get("/:taskId", async (req, res) => {
  try {
    const task = await getTask(req.params.taskId);
    return res.json({ task: publicTask(task) });
  } catch (error) {
    if (error instanceof TaskError && error.code === "TASK_NOT_FOUND") {
      return res.status(404).json({
        error: "TASK_NOT_FOUND",
        message: "任务不存在。"
      });
    }
    if (error instanceof TaskError) {
      return res.status(400).json({
        error: "INVALID_TASK",
        message: "任务标识无效。"
      });
    }
    return res.status(500).json({
      error: "TASK_READ_FAILED",
      message: "任务读取失败，请稍后重试。"
    });
  }
});

// DELETE /api/tasks/:taskId
// 删除 task.json、上传的 PDF、提取文本和暂存文件，并清除内存中的分析结果。
router.delete("/:taskId", async (req, res) => {
  const lock = acquireTaskFileLock(req.params.taskId);
  if (!lock) {
    return res.status(409).json({
      error: "TASK_DELETE_BUSY",
      message: "该任务正在上传或下载文件，请稍后再删除。"
    });
  }

  try {
    await deleteTask(req.params.taskId);
    deleteAnalysisResult(req.params.taskId);
    return res.status(204).end();
  } catch (error) {
    if (error instanceof TaskError && error.code === "TASK_NOT_FOUND") {
      return res.status(404).json({
        error: "TASK_NOT_FOUND",
        message: "任务不存在。"
      });
    }
    if (error instanceof TaskError) {
      return res.status(400).json({
        error: "INVALID_TASK",
        message: "任务标识无效。"
      });
    }
    console.error("[tasks] delete failed", error?.code || "UNKNOWN");
    return res.status(500).json({
      error: "TASK_DELETE_FAILED",
      message: "任务删除失败，请稍后重试。"
    });
  } finally {
    lock.release();
  }
});

export default router;
