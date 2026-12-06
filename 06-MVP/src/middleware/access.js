import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";

const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILURES = 20;
const authFailures = new Map();

function digest(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

function safeEqual(left, right) {
  return timingSafeEqual(digest(left), digest(right));
}

function failureState(ip) {
  const now = Date.now();
  const current = authFailures.get(ip);
  if (!current || current.resetAt <= now) {
    const next = { count: 0, resetAt: now + AUTH_WINDOW_MS };
    authFailures.set(ip, next);
    return next;
  }
  return current;
}

function rejectAuthentication(req, res) {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  const state = failureState(ip);
  state.count += 1;
  res.set("Cache-Control", "no-store");
  res.set("WWW-Authenticate", 'Basic realm="AI Gap Mining Assistant", charset="UTF-8"');

  if (state.count > AUTH_MAX_FAILURES) {
    const retryAfter = Math.max(1, Math.ceil((state.resetAt - Date.now()) / 1000));
    res.set("Retry-After", String(retryAfter));
    return res.status(429).json({
      error: "AUTH_TOO_MANY_ATTEMPTS",
      message: "访问验证失败次数过多，请稍后再试。"
    });
  }

  return res.status(401).json({
    error: "AUTH_REQUIRED",
    message: "需要访问凭据。"
  });
}

/**
 * 覆盖网页和全部 API 的 HTTP Basic 访问保护。
 * /healthz 在 server.js 中单独放在本中间件之前。
 */
export function accessGuard(req, res, next) {
  if (!config.authRequired) return next();

  const header = req.get("authorization") || "";
  const match = header.match(/^Basic\s+(\S+)\s*$/i);
  if (!match) return rejectAuthentication(req, res);

  let decoded = "";
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return rejectAuthentication(req, res);
  }

  const separator = decoded.indexOf(":");
  if (separator < 0) return rejectAuthentication(req, res);
  const username = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);

  if (!safeEqual(username, config.accessUser)
    || !safeEqual(password, config.accessPassword)) {
    return rejectAuthentication(req, res);
  }

  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  authFailures.delete(ip);
  return next();
}
