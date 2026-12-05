import { isIP } from "node:net";
import ipAddress from "ip-address";

const { Address4, Address6 } = ipAddress;

const MAX_URL_LENGTH = 2048;

export const DOI_PDF_URL_ERRORS = Object.freeze({
  INVALID_URL: "DOI_PDF_URL_INVALID",
  TOO_LONG: "DOI_PDF_URL_TOO_LONG",
  NOT_HTTPS: "DOI_PDF_URL_NOT_HTTPS",
  PORT_NOT_ALLOWED: "DOI_PDF_URL_PORT_NOT_ALLOWED",
  CREDENTIALS_NOT_ALLOWED: "DOI_PDF_URL_CREDENTIALS_NOT_ALLOWED",
  HOST_NOT_ALLOWED: "DOI_PDF_URL_HOST_NOT_ALLOWED",
  IP_NOT_GLOBAL: "DOI_PDF_URL_IP_NOT_GLOBAL"
});

function failure(error) {
  return { ok: false, error };
}

function stripIpv6Brackets(hostname) {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function normalizeHostname(hostname) {
  return hostname.toLowerCase().replace(/\.$/, "");
}

function isBlockedHostname(hostname) {
  // 单标签主机名（包括 localhost、local、internal）。
  if (!hostname || !hostname.includes(".")) return true;

  // localhost 及其子域名。
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;

  // 本地/内部使用的保留后缀。
  if (hostname.endsWith(".local") || hostname.endsWith(".internal")) return true;

  return false;
}

/**
 * 只判断 IP 字面量是否可全球路由。
 * IPv4-mapped / NAT64 地址先取出其中的 IPv4，再按 IPv4 规则检查。
 */
function isGlobalIpLiteral(ip) {
  const family = isIP(ip);

  if (family === 4) {
    try {
      return new Address4(ip).isGlobal();
    } catch {
      return false;
    }
  }

  if (family === 6) {
    try {
      const address = new Address6(ip);
      const embedded = address.embeddedIPv4();
      if (embedded && !embedded.isGlobal()) return false;
      return address.isGlobal();
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * DOI PDF 候选地址的本地预检。
 *
 * 只校验 URL 形状和 IP 字面量的全球可达性；不做 DNS 解析、不发起 HTTP 请求，
 * 也不处理重定向。通过本函数不代表完整 SSRF 防护已经完成。
 *
 * 失败时只返回固定错误类别，不返回原始 URL、凭据或任何本机路径。
 */
export function validateDoiPdfCandidateUrl(input) {
  if (typeof input !== "string") {
    return failure(DOI_PDF_URL_ERRORS.INVALID_URL);
  }
  if (input.length > MAX_URL_LENGTH) {
    return failure(DOI_PDF_URL_ERRORS.TOO_LONG);
  }

  const raw = input.trim();
  if (!raw || /[\u0000- \u007F]/.test(raw)) {
    return failure(DOI_PDF_URL_ERRORS.INVALID_URL);
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return failure(DOI_PDF_URL_ERRORS.INVALID_URL);
  }

  if (parsed.protocol !== "https:") {
    return failure(DOI_PDF_URL_ERRORS.NOT_HTTPS);
  }
  if (parsed.username || parsed.password) {
    return failure(DOI_PDF_URL_ERRORS.CREDENTIALS_NOT_ALLOWED);
  }
  if (parsed.port && parsed.port !== "443") {
    return failure(DOI_PDF_URL_ERRORS.PORT_NOT_ALLOWED);
  }
  if (parsed.href.length > MAX_URL_LENGTH) {
    return failure(DOI_PDF_URL_ERRORS.TOO_LONG);
  }

  const hostname = parsed.hostname;
  if (!hostname) {
    return failure(DOI_PDF_URL_ERRORS.INVALID_URL);
  }

  const ipLiteral = stripIpv6Brackets(hostname);
  if (isIP(ipLiteral)) {
    if (!isGlobalIpLiteral(ipLiteral)) {
      return failure(DOI_PDF_URL_ERRORS.IP_NOT_GLOBAL);
    }
  } else if (isBlockedHostname(normalizeHostname(hostname))) {
    return failure(DOI_PDF_URL_ERRORS.HOST_NOT_ALLOWED);
  }

  return { ok: true, url: parsed.href };
}
