import { validateDoiPdfCandidateUrl } from "./doiPdfUrl.js";

const CROSSREF_HOST = "api.crossref.org";
const CROSSREF_BASE = `https://${CROSSREF_HOST}/works/`;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const DOI_RE = /^10\.\d{4,9}\/\S+$/i;

function fixedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function normalizeDoi(input) {
  if (typeof input !== "string") return null;
  const value = input.trim().replace(/^doi:\s*/i, "").trim();
  if (!value || value.includes("://") || /\s/.test(value)) return null;
  if (!DOI_RE.test(value)) return null;
  return value.toLowerCase();
}

function decodeEntities(input) {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : " ";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : " ";
    });
}

export function stripMarkup(value) {
  if (typeof value !== "string") return "";
  return decodeEntities(value)
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanTitle(value) {
  const title = Array.isArray(value) ? value[0] : value;
  return stripMarkup(title).slice(0, 300);
}

function cleanAuthors(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(author => stripMarkup([author?.given, author?.family].filter(Boolean).join(" ")))
    .filter(Boolean)
    .slice(0, 20);
}

function pickYear(message) {
  const date = message?.issued
    || message?.["published-print"]
    || message?.["published-online"]
    || message?.published;
  const year = date?.["date-parts"]?.[0]?.[0];
  return Number.isInteger(year) ? year : null;
}

function extractPdfCandidates(message) {
  const links = Array.isArray(message?.link) ? message.link : [];
  const candidates = [];
  const seen = new Set();

  for (const link of links) {
    if (!link || typeof link.URL !== "string") continue;

    const contentType = String(link["content-type"] || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (contentType !== "application/pdf") continue;

    const validation = validateDoiPdfCandidateUrl(link.URL);
    if (!validation.ok) continue;
    if (seen.has(validation.url)) continue;

    seen.add(validation.url);
    candidates.push(validation.url);
  }

  return candidates;
}

async function readLimitedBody(response) {
  if (!response.body) {
    throw fixedError("DOI_SERVICE_ERROR", "元数据服务暂时不可用，请稍后重试。");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw fixedError("DOI_RESPONSE_TOO_LARGE", "元数据响应过大，请稍后重试。");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(buffer);
}

export async function fetchDoiMetadata(doi) {
  const url = new URL(`${CROSSREF_BASE}${encodeURIComponent(doi)}`);
  // 只允许固定 Crossref 域名；不跟随 DOI 指向的任意 URL。
  if (url.protocol !== "https:" || url.hostname !== CROSSREF_HOST) {
    return { ok: false, reason: "DOI 元数据服务地址无效。" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "Accept": "application/json",
        "User-Agent": "AI-Gap-Mining-Assistant/0.1 (DOI metadata lookup)"
      },
      redirect: "error",
      signal: controller.signal
    });

    if (response.status === 404) {
      return { ok: false, reason: "未找到该 DOI 的元数据。" };
    }
    if (!response.ok) {
      return { ok: false, reason: "元数据服务暂时不可用，请稍后重试。" };
    }

    const text = await readLimitedBody(response);
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return { ok: false, reason: "元数据服务返回了无效响应。" };
    }

    const message = payload?.message;
    if (!message || typeof message !== "object") {
      return { ok: false, reason: "未找到该 DOI 的可用元数据。" };
    }

    const title = cleanTitle(message.title);
    const authors = cleanAuthors(message.author);
    const year = pickYear(message);
    const abstractText = stripMarkup(message.abstract);
    const pdfCandidates = extractPdfCandidates(message);

    if (!abstractText) {
      return {
        ok: false,
        reason: "未获取到可用摘要。",
        title,
        authors,
        year,
        pdfCandidates
      };
    }

    return {
      ok: true,
      title,
      authors,
      year,
      abstractText,
      pdfCandidates
    };
  } catch (error) {
    if (error?.name === "AbortError" || error?.code === "ABORT_ERR") {
      return { ok: false, reason: "元数据服务请求超时，请稍后重试。" };
    }
    if (error?.code === "DOI_RESPONSE_TOO_LARGE") {
      return { ok: false, reason: error.message };
    }
    return { ok: false, reason: "元数据服务暂时不可用，请稍后重试。" };
  } finally {
    clearTimeout(timeout);
  }
}
