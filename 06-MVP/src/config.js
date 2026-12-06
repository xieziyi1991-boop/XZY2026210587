import path from "node:path";

const MIB = 1024 * 1024;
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
      "DATA_ROOT 未设置且 LOCALAPPDATA 不可用。云端必须设置 DATA_ROOT；本机运行请修复 Windows 用户环境变量。"
    );
  }
  return localAppData;
}

function readDataRoot() {
  const raw = (process.env.DATA_ROOT || "").trim();
  if (raw) {
    if (!path.isAbsolute(raw)) {
      throw new Error("DATA_ROOT 必须是绝对路径；Railway Volume 通常挂载到 /data。");
    }
    return path.resolve(raw);
  }

  // 本机兼容路径；云端必须显式设置 DATA_ROOT，不会回退到项目目录。
  return path.join(readLocalAppData(), "AI缺口挖掘助手", "data");
}

function readPort() {
  const raw = (process.env.PORT || "3000").trim();
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT 无效：${raw}。应为 1–65535 的整数。`);
  }
  return port;
}

function readHost() {
  const raw = (process.env.HOST || "0.0.0.0").trim();
  if (!raw) {
    throw new Error("HOST 不能为空。");
  }
  return raw;
}

function readBytes(name, fallback) {
  const raw = (process.env[name] || "").trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} 必须是字节数（十进制整数）。`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} 超出安全范围。`);
  }
  return value;
}

function readPositiveInteger(name, fallback) {
  const raw = (process.env[name] || "").trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} 必须是正整数。`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} 超出安全范围。`);
  }
  return value;
}

const llmMode = readLlmMode();
const dataRoot = readDataRoot();
const isRailway = Boolean(
  process.env.RAILWAY_ENVIRONMENT
  || process.env.RAILWAY_PROJECT_ID
  || process.env.RAILWAY_SERVICE_ID
);

const accessPassword = (process.env.ACCESS_PASSWORD || "").trim();
const accessUser = (process.env.ACCESS_USER || "student").trim();
const authRequired = Boolean(accessPassword)
  || isRailway
  || process.env.NODE_ENV === "production"
  || process.env.REQUIRE_ACCESS_AUTH === "1";

if (authRequired && accessPassword.length < 12) {
  throw new Error(
    "ACCESS_PASSWORD 未设置或少于 12 个字符。公开部署必须设置足够长的访问密码；不要在代码或仓库中写入该密码。"
  );
}
if (!accessUser || accessUser.includes(":")) {
  throw new Error("ACCESS_USER 无效：不能为空且不能包含冒号。");
}

const dataQuotaBytes = readBytes("DATA_QUOTA_BYTES", 384 * MIB);
const maxTaskBytes = readBytes("MAX_TASK_BYTES", 150 * MIB);
const maxFileBytes = readBytes("MAX_FILE_BYTES", 30 * MIB);
const maxFiles = readPositiveInteger("MAX_FILES", 30);
const minFiles = readPositiveInteger("MIN_FILES", 10);

if (maxTaskBytes > dataQuotaBytes) {
  throw new Error("MAX_TASK_BYTES 不能大于 DATA_QUOTA_BYTES。");
}
if (maxFileBytes > maxTaskBytes) {
  throw new Error("MAX_FILE_BYTES 不能大于 MAX_TASK_BYTES。");
}
if (maxFiles < minFiles) {
  throw new Error("MAX_FILES 不能小于 MIN_FILES。");
}

const storageLabel = (process.env.DATA_LOCATION_LABEL || "").trim()
  || (isRailway ? "Railway 云端持久卷" : "本机数据目录");

const config = Object.freeze({
  llmMode,
  isMock: llmMode === "mock",
  isReal: llmMode === "real",
  isRailway,
  deployment: isRailway ? "railway" : "local",
  storageLabel,
  dataRoot,
  port: readPort(),
  host: readHost(),
  authRequired,
  accessUser,
  accessPassword,
  minFiles,
  maxFiles,
  maxFileBytes,
  maxTaskBytes,
  dataQuotaBytes
});

export { config };
export default config;
