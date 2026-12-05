import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import tasksRouter from "./routes/tasks.js";
import documentsRouter from "./routes/documents.js";
import extractionRouter from "./routes/extraction.js";
import doiRouter from "./routes/doi.js";
import doiDownloadRouter from "./routes/doiDownload.js";
import { demoAnalysisRouter, exportAnalysisRouter, taskAnalysisRouter } from "./routes/analysis.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "..", "public");

const app = express();
app.disable("x-powered-by");
app.use(express.static(publicDir, { extensions: ["html"] }));
app.use(express.json({ limit: "64kb" }));

app.get("/api/config", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    llmMode: config.llmMode,
    realAnalysisEnabled: config.isReal
  });
});

// API 路由必须放在静态 404 之前。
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

const server = app.listen(config.port, "127.0.0.1", () => {
  console.log(`[MVP] local UI: http://127.0.0.1:${config.port}/ (LLM_MODE=${config.llmMode}; PDF receive enabled)`);
});

export { app, server };
