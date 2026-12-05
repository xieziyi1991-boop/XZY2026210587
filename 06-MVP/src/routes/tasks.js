import { Router } from "express";
import { createTask, TaskError } from "../store/taskStore.js";

const router = Router();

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
    return res.status(201).json({ task });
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

export default router;
