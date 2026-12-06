import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { accessGuard } from "./middleware/access.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { ensureDataRoot, getStorageSummary } from "./services/storageQuota.js";
import tasksRouter from "./routes/tasks.js";
import documentsRouter from "./routes/documents.js";
import extractionRouter from "./routes/extraction.js";
import doiRouter from "./routes/doi.js";
import doiDownloadRouter from "./routes/doiDownload.js";
import { demoAnalysisRouter, exportAnalysisRouter, taskAnalysisRouter } from "./routes/analysis.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "..", "public");

await ensureDataRoot();

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

const globalLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 300,
  message: "访问过于频繁，请稍后再试。"
});
const apiLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  message: "API 请求过于频繁，请稍后再试。"
});

// Railway 健康检查必须能在访问保护之前完成，且不能返回数据目录或密钥。
app.get("/healthz", async (_req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const storage = await getStorageSummary();
    return res.json({
      status: storage.availableBytes > 0 ? "ok" : "degraded",
      mode: config.llmMode,
      deployment: config.deployment,
      authRequired: config.authRequired,
      storage: {
        usedBytes: storage.usedBytes,
        quotaBytes: storage.quotaBytes,
        availableBytes: storage.availableBytes
      }
    });
  } catch {
    return res.status(503).json({ status: "storage_unavailable" });
  }
});

// 访问保护覆盖网页、静态资源和全部 API；healthz 已在上面单独放行。
app.use(globalLimiter);
app.use(accessGuard);

app.use(express.static(publicDir, { extensions: ["html"] }));
app.use(express.json({ limit: "64kb" }));

app.get("/api/config", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    llmMode: config.llmMode,
    realAnalysisEnabled: config.isReal,
    deployment: config.deployment,
    storageLabel: config.storageLabel,
    authRequired: config.authRequired,
    limits: {
      minFiles: config.minFiles,
      maxFiles: config.maxFiles,
      maxFileBytes: config.maxFileBytes,
      maxTaskBytes: config.maxTaskBytes,
      dataQuotaBytes: config.dataQuotaBytes
    }
  });
});

// API 路由必须放在静态 404 之前。
app.use("/api", apiLimiter);
app.use("/api/tasks", documentsRouter);
app.use("/api/tasks", extractionRouter);
app.use("/api/tasks", doiRouter);
app.use("/api/tasks", doiDownloadRouter);
app.use("/api/tasks", taskAnalysisRouter);
app.use("/api/tasks", tasksRouter);
app.use("/api/demo", demoAnalysisRouter);
app.use("/api", exportAnalysisRouter);

// 未注册的路径统一返回 404。
app.use((req, res) => {
  res.status(404).type("text/plain").send("Not found");
});

// 不向客户端返回堆栈/路径；日志只记录错误类别。
app.use((err, req, res, next) => {
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "INVALID_JSON",
      message: "请求体不是有效 JSON。"
    });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({
      error: "PAYLOAD_TOO_LARGE",
      message: "请求体过大。"
    });
  }
  console.error("[server] unhandled error", err?.code || "UNKNOWN");
  return res.status(500).json({
    error: "INTERNAL_ERROR",
    message: "服务器错误，请稍后重试。"
  });
});

const server = app.listen(config.port, config.host, () => {
  console.log(
    `[MVP] listening on ${config.host}:${config.port} (LLM_MODE=${config.llmMode}; deployment=${config.deployment}; auth=${config.authRequired ? "on" : "off"})`
  );
});

export { app, server };
