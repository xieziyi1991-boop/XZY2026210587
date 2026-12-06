import { Router } from "express";
import { config } from "../config.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { TaskError, getTask } from "../store/taskStore.js";
import { getAnalysisResult, setAnalysisResult } from "../store/analysisResultStore.js";
import {
  demoExportTextSchema,
  mockAnalysisRequestSchema,
  mockTopicsRequestSchema
} from "../services/analysisSchemas.js";
import { buildMockAnalysis, buildMockTopics } from "../services/mockAnalysis.js";
import { analyzeTaskWithDeepSeek } from "../services/realAnalysis.js";
import { generateTopicsWithDeepSeek } from "../services/realTopics.js";
import { createReportDocx } from "../services/reportExport.js";

const taskAnalysisRouter = Router();
const demoAnalysisRouter = Router();
const exportAnalysisRouter = Router();
const analysisLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 6,
  message: "分析或选题请求过于频繁，请稍后再试。"
});

demoAnalysisRouter.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

taskAnalysisRouter.post("/:taskId/analyze", analysisLimiter, async (req, res) => {
  try {
    await getTask(req.params.taskId);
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
      error: "ANALYSIS_UNAVAILABLE",
      message: "暂时无法开始分析。"
    });
  }

  if (config.isMock) {
    return res.status(409).json({
      error: "ANALYSIS_MOCK_MODE",
      message: "当前是固定示例演示模式，不会分析你上传的真实文献，也不会调用模型。"
    });
  }
  if (!config.isReal) {
    return res.status(503).json({
      error: "REAL_ANALYSIS_NOT_CONFIGURED",
      message: "真实分析引擎尚未配置；当前请求未发送到任何模型。"
    });
  }
  if (req.body?.externalSendConsent !== true
    || req.body?.acknowledgeTrainingRetention !== true) {
    return res.status(403).json({
      error: "EXTERNAL_SEND_CONSENT_REQUIRED",
      message: "需要本次外部发送确认，确认后方可调用模型。"
    });
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: "DEEPSEEK_KEY_MISSING",
      message: "未配置模型 API Key，未发起任何模型请求。"
    });
  }

  setAnalysisResult(req.params.taskId, []);

  try {
    const result = await analyzeTaskWithDeepSeek({
      taskId: req.params.taskId,
      apiKey
    });

    if (!result.ok) {
      const paymentRequired = result.error === "REAL_ANALYSIS_PAYMENT_REQUIRED";
      let message = paymentRequired
        ? "模型 API 余额不足，分析已停止。"
        : "真实分析失败，请稍后重试；不会自动重试。";
      if (result.error === "REAL_ANALYSIS_CARD_OUTPUT_TRUNCATED") {
        message = "单篇证据卡输出被截断，未形成可通过校验的结果；请重试或减少单次文献后重试。";
      } else if (result.error === "REAL_ANALYSIS_GAP_OUTPUT_TRUNCATED") {
        message = "缺口结果输出被截断；请重试或减少所选文献后重试。";
      } else if (result.error === "REAL_ANALYSIS_NO_VALID_CARDS") {
        message = "证据卡未能通过格式或引文校验，没有可用结果；请重试。";
      }
      return res.status(paymentRequired ? 402 : 502).json({
        error: result.error,
        message,
        usage: result.usage || null,
        failures: Array.isArray(result.failures) ? result.failures : []
      });
    }

    const { rawFormalGaps, ...publicResult } = result;
    setAnalysisResult(req.params.taskId, rawFormalGaps || []);
    return res.json(publicResult);
  } catch {
    return res.status(500).json({
      error: "REAL_ANALYSIS_FAILED",
      message: "真实分析失败；未返回原始异常信息。"
    });
  }
});

taskAnalysisRouter.post("/:taskId/topics", analysisLimiter, async (req, res) => {
  try {
    await getTask(req.params.taskId);
  } catch (error) {
    if (error instanceof TaskError && error.code === "TASK_NOT_FOUND") {
      return res.status(404).json({
        error: "TASK_NOT_FOUND",
        message: "任务不存在。"
      });
    }
    return res.status(400).json({
      error: "INVALID_TASK",
      message: "任务标识无效。"
    });
  }

  if (config.isMock) {
    return res.status(409).json({
      error: "ANALYSIS_MOCK_MODE",
      message: "当前是固定示例演示模式，不会生成真实选题卡。"
    });
  }
  if (!config.isReal) {
    return res.status(503).json({
      error: "REAL_TOPICS_NOT_CONFIGURED",
      message: "真实选题生成尚未配置。"
    });
  }
  if (req.body?.externalSendConsent !== true
    || req.body?.acknowledgeTrainingRetention !== true) {
    return res.status(403).json({
      error: "EXTERNAL_SEND_CONSENT_REQUIRED",
      message: "需要本次选题请求的外部发送确认。"
    });
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: "DEEPSEEK_KEY_MISSING",
      message: "未配置模型 API Key，未发起任何模型请求。"
    });
  }

  const parsed = mockTopicsRequestSchema.safeParse({
    gapIds: req.body?.gapIds,
    constraints: req.body?.constraints
  });
  if (!parsed.success || new Set(parsed.data.gapIds).size !== parsed.data.gapIds.length) {
    return res.status(400).json({
      error: "INVALID_TOPIC_REQUEST",
      message: "选题请求格式无效。"
    });
  }

  const stored = getAnalysisResult(req.params.taskId);
  if (!stored || !Array.isArray(stored.gaps) || stored.gaps.length === 0) {
    return res.status(409).json({
      error: "ANALYSIS_RESULT_NOT_FOUND",
      message: "没有可用的已校验缺口，请先完成真实分析。"
    });
  }

  const selected = [];
  for (const gapId of parsed.data.gapIds) {
    const gap = stored.gaps.find(item => item.id === gapId);
    if (!gap) {
      return res.status(400).json({
        error: "INVALID_GAP_SELECTION",
        message: "选择中包含无效或非正式缺口。"
      });
    }
    selected.push(gap);
  }

  try {
    const result = await generateTopicsWithDeepSeek({
      taskId: req.params.taskId,
      selectedGaps: selected,
      constraints: parsed.data.constraints,
      apiKey
    });

    if (!result.ok) {
      const paymentRequired = result.error === "REAL_TOPICS_PAYMENT_REQUIRED";
      return res.status(paymentRequired ? 402 : 502).json({
        error: result.error,
        message: paymentRequired
          ? "模型 API 余额不足，选题生成已停止。"
          : "真实选题生成失败，请稍后重试；不会自动重试。",
        usage: result.usage || null
      });
    }

    return res.json(result);
  } catch {
    return res.status(500).json({
      error: "REAL_TOPICS_FAILED",
      message: "真实选题生成失败；未返回原始异常信息。"
    });
  }
});

demoAnalysisRouter.post("/analyze", (req, res) => {
  if (!config.isMock) {
    return res.status(503).json({
      error: "MOCK_DEMO_DISABLED",
      message: "固定模拟演示只在 mock 模式下提供。"
    });
  }

  const parsed = mockAnalysisRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "INVALID_DEMO_REQUEST",
      message: "模拟分析请求格式无效。"
    });
  }

  try {
    return res.json(buildMockAnalysis(parsed.data.scenario));
  } catch (error) {
    const isBadScenario = error?.code === "MOCK_ANALYSIS_INVALID_SCENARIO";
    return res.status(isBadScenario ? 400 : 500).json({
      error: isBadScenario ? error.code : "MOCK_ANALYSIS_UNAVAILABLE",
      message: isBadScenario ? "模拟场景无效。" : "固定模拟分析暂时不可用。"
    });
  }
});

demoAnalysisRouter.post("/topics", (req, res) => {
  if (!config.isMock) {
    return res.status(503).json({
      error: "MOCK_DEMO_DISABLED",
      message: "固定模拟演示只在 mock 模式下提供。"
    });
  }

  const parsed = mockTopicsRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "INVALID_DEMO_REQUEST",
      message: "模拟选题请求格式无效。"
    });
  }

  try {
    const topics = buildMockTopics(parsed.data.gapIds, parsed.data.constraints);
    return res.json({ mode: "mock", topics });
  } catch (error) {
    const knownError = new Set([
      "MOCK_TOPICS_INVALID_SELECTION",
      "MOCK_TOPICS_INVALID_CONSTRAINTS"
    ]).has(error?.code);
    return res.status(knownError ? 400 : 500).json({
      error: knownError ? error.code : "MOCK_TOPICS_UNAVAILABLE",
      message: knownError ? error.message : "固定模拟选题暂时不可用。"
    });
  }
});

exportAnalysisRouter.post("/export-word", async (req, res) => {
  const parsed = demoExportTextSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "INVALID_EXPORT_REQUEST",
      message: "导出内容无效或超出长度限制。"
    });
  }

  try {
    const buffer = await createReportDocx(parsed.data.text);
    return res.status(200)
      .set("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
      .set("Content-Disposition", "attachment; filename=gap-report.docx; filename*=UTF-8''%E7%BC%BA%E5%8F%A3%E4%B8%8E%E9%80%89%E9%A2%98%E6%8A%A5%E5%91%8A.docx")
      .set("Cache-Control", "no-store")
      .send(buffer);
  } catch {
    return res.status(500).json({
      error: "WORD_EXPORT_FAILED",
      message: "Word 文件生成失败，请稍后重试。"
    });
  }
});

demoAnalysisRouter.post("/export-word", async (req, res) => {
  if (!config.isMock) {
    return res.status(503).json({
      error: "MOCK_DEMO_DISABLED",
      message: "固定模拟演示只在 mock 模式下提供。"
    });
  }

  const parsed = demoExportTextSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "INVALID_EXPORT_REQUEST",
      message: "导出内容无效或超出长度限制。"
    });
  }

  try {
    const buffer = await createReportDocx(parsed.data.text);
    return res.status(200)
      .set("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
      .set("Content-Disposition", "attachment; filename=gap-report-demo.docx; filename*=UTF-8''%E7%BC%BA%E5%8F%A3%E4%B8%8E%E9%80%89%E9%A2%98%E6%8A%A5%E5%91%8A_%E6%A8%A1%E6%8B%9F.docx")
      .set("Cache-Control", "no-store")
      .send(buffer);
  } catch {
    return res.status(500).json({
      error: "WORD_EXPORT_FAILED",
      message: "Word 文件生成失败，请稍后重试。"
    });
  }
});

export { taskAnalysisRouter, demoAnalysisRouter, exportAnalysisRouter };
