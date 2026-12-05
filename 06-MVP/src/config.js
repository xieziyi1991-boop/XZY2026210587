import path from "node:path";

const VALID_LLM_MODES = new Set(["mock", "real"]);

function readLlmMode() {
  const raw = (process.env.LLM_MODE || "mock").trim().toLowerCase();
  if (!VALID_LLM_MODES.has(raw)) {
    throw new Error(
      `LLM_MODE 无效：${raw}。允许值为 mock 或 real；默认必须是 mock。`
    );
  }
  return raw;
}

function readLocalAppData() {
  const localAppData = (process.env.LOCALAPPDATA || "").trim();
  if (!localAppData) {
    throw new Error(
      "LOCALAPPDATA 未设置，无法确定运行数据目录。拒绝回退到项目目录；请修复 Windows 用户环境变量后重试。"
    );
  }
  return localAppData;
}

function readPort() {
  const raw = (process.env.PORT || "3000").trim();
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT 无效：${raw}。应为 1–65535 的整数。`);
  }
  return port;
}

const llmMode = readLlmMode();
const localAppData = readLocalAppData();
const appRoot = path.join(localAppData, "AI缺口挖掘助手");

const config = Object.freeze({
  llmMode,
  isMock: llmMode === "mock",
  isReal: llmMode === "real",
  localAppData,
  appRoot,
  dataRoot: path.join(appRoot, "data"),
  secretsPath: path.join(appRoot, "secrets.env"),
  port: readPort(),
  minFiles: 10,
  maxFiles: 30,
  maxFileBytes: 30 * 1024 * 1024,
  maxTaskBytes: 200 * 1024 * 1024
});

export { config };
export default config;
