import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipAddress from "ip-address";
import { validateDoiPdfCandidateUrl } from "./doiPdfUrl.js";

const { Address4, Address6 } = ipAddress;

export const DOI_PDF_HOST_ERRORS = Object.freeze({
  INVALID_URL: "DOI_PDF_HOST_INVALID_URL",
  IP_NOT_GLOBAL: "DOI_PDF_HOST_IP_NOT_GLOBAL",
  DNS_FAILED: "DOI_PDF_HOST_DNS_FAILED",
  DNS_NO_RESULTS: "DOI_PDF_HOST_DNS_NO_RESULTS",
  RESULT_NOT_GLOBAL: "DOI_PDF_HOST_RESULT_NOT_GLOBAL"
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

/**
 * 只接受全球可达地址；返回规范化后的 IP，失败返回 null。
 * IPv4-mapped / NAT64 地址先检查内嵌 IPv4，再检查 IPv6 包装地址。
 */
function normalizeGlobalIp(ip) {
  if (typeof ip !== "string") return null;
  const family = isIP(ip);

  if (family === 4) {
    try {
      const address = new Address4(ip);
      return address.isGlobal() ? address.correctForm() : null;
    } catch {
      return null;
    }
  }

  if (family === 6) {
    try {
      const address = new Address6(ip);
      const embedded = address.embeddedIPv4();
      if (embedded && !embedded.isGlobal()) return null;
      return address.isGlobal() ? address.correctForm() : null;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * 核查 DOI PDF 候选主机。
 *
 * 字符串输入先交给 validateDoiPdfCandidateUrl；URL 对象使用其 href 校验。
 * 校验失败时不查询 DNS。后续解析和 DNS 查询只使用校验器返回的规范化 URL。
 * - IP 字面量：直接分类并返回规范化 IP。
 * - 域名：使用 Node.js DNS 同时取得全部 IPv4/IPv6 结果；任一结果不可全球
 *   访问、DNS 失败或无结果时失败关闭。
 *
 * 成功时只返回 addresses；不返回 URL、主机名或 DNS 原始结果。
 * 本函数不发起 HTTP 请求、不建立连接。后续连接必须使用返回的 IP，
 * 不能再次自行解析域名。
 */
export async function resolveDoiPdfHost(input) {
  let candidateUrl;
  if (typeof input === "string") {
    candidateUrl = input;
  } else if (input instanceof URL) {
    candidateUrl = input.href;
  } else {
    return failure(DOI_PDF_HOST_ERRORS.INVALID_URL);
  }

  const validation = validateDoiPdfCandidateUrl(candidateUrl);
  if (!validation.ok) {
    return failure(validation.error);
  }

  let parsed;
  try {
    parsed = new URL(validation.url);
  } catch {
    return failure(DOI_PDF_HOST_ERRORS.INVALID_URL);
  }

  const hostname = parsed.hostname;
  if (!hostname) {
    return failure(DOI_PDF_HOST_ERRORS.INVALID_URL);
  }

  const ipLiteral = stripIpv6Brackets(hostname);
  if (isIP(ipLiteral)) {
    const normalized = normalizeGlobalIp(ipLiteral);
    if (!normalized) {
      return failure(DOI_PDF_HOST_ERRORS.IP_NOT_GLOBAL);
    }
    return { ok: true, addresses: [normalized] };
  }

  let results;
  try {
    results = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    return failure(DOI_PDF_HOST_ERRORS.DNS_FAILED);
  }

  if (!Array.isArray(results) || results.length === 0) {
    return failure(DOI_PDF_HOST_ERRORS.DNS_NO_RESULTS);
  }

  const addresses = [];
  const seen = new Set();

  for (const result of results) {
    const normalized = normalizeGlobalIp(result?.address);
    if (!normalized) {
      return failure(DOI_PDF_HOST_ERRORS.RESULT_NOT_GLOBAL);
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      addresses.push(normalized);
    }
  }

  if (addresses.length === 0) {
    return failure(DOI_PDF_HOST_ERRORS.DNS_NO_RESULTS);
  }

  return { ok: true, addresses };
}
