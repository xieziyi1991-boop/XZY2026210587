import { requestDoiPdfCandidate } from "./doiPdfRequest.js";

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const DOI_PDF_REDIRECT_ERRORS = Object.freeze({
  INVALID_URL: "DOI_PDF_REDIRECT_INVALID_URL",
  MISSING_LOCATION: "DOI_PDF_REDIRECT_MISSING_LOCATION",
  TOO_MANY_REDIRECTS: "DOI_PDF_REDIRECT_TOO_MANY",
  LOOP: "DOI_PDF_REDIRECT_LOOP",
  INVALID_RESPONSE: "DOI_PDF_REDIRECT_INVALID_RESPONSE"
});

function failure(error) {
  return { ok: false, error };
}

function requestIdentity(value) {
  const url = new URL(value);
  url.hash = "";
  return url.href;
}

/**
 * 逐跳处理 DOI PDF 候选的 HTTP 重定向。
 *
 * - 初始 URL 及每个重定向目标都交给 requestDoiPdfCandidate；本模块不自行
 *   发请求，也不自动跟随请求器内部的重定向。
 * - 只跟随 301/302/303/307/308，最多跟随 5 次，即最多 6 次 HTTPS 请求。
 * - 每一跳都会由 requestDoiPdfCandidate 重新执行 URL 校验、DNS 全地址核查
 *   和固定 IP 请求；不使用上一跳的 DNS 结果或 IP。
 * - 90 秒时限由 requestDoiPdfCandidate 按单次 HTTPS 请求执行，最终响应正文
 *   也包含在该跳时限内；本模块不另设链路总时限，DNS 耗时也不计入。
 * - 可传 onFinalResponse 接管最终响应正文；只返回最终状态码、其处理结果或
 *   固定错误类别，不返回 URL、主机名或本机路径。
 */
export async function followDoiPdfRedirects(input, { onFinalResponse } = {}) {
  let currentUrl;
  if (typeof input === "string") {
    currentUrl = input;
  } else if (input instanceof URL) {
    currentUrl = input.href;
  } else {
    return failure(DOI_PDF_REDIRECT_ERRORS.INVALID_URL);
  }

  let redirects = 0;
  const visited = new Set();

  while (true) {
    const result = await requestDoiPdfCandidate(currentUrl, {
      onResponse: async (response, meta) => {
        if (REDIRECT_STATUSES.has(meta.statusCode)) {
          // 重定向响应不需要正文；销毁后由本模块处理 Location。
          response.destroy();
          return undefined;
        }

        if (typeof onFinalResponse !== "function") {
          response.destroy();
          return undefined;
        }

        return onFinalResponse(response, meta);
      }
    });
    if (!result.ok) {
      return result;
    }

    if (typeof result.statusCode !== "number") {
      return failure(DOI_PDF_REDIRECT_ERRORS.INVALID_RESPONSE);
    }

    let currentIdentity;
    try {
      currentIdentity = requestIdentity(currentUrl);
    } catch {
      return failure(DOI_PDF_REDIRECT_ERRORS.INVALID_URL);
    }
    visited.add(currentIdentity);

    if (!REDIRECT_STATUSES.has(result.statusCode)) {
      return {
        ok: true,
        statusCode: result.statusCode,
        data: result.data
      };
    }

    if (typeof result.location !== "string" || result.location.trim() === "") {
      return failure(DOI_PDF_REDIRECT_ERRORS.MISSING_LOCATION);
    }

    if (redirects >= MAX_REDIRECTS) {
      return failure(DOI_PDF_REDIRECT_ERRORS.TOO_MANY_REDIRECTS);
    }

    let nextUrl;
    try {
      nextUrl = new URL(result.location, currentIdentity);
    } catch {
      return failure(DOI_PDF_REDIRECT_ERRORS.INVALID_URL);
    }

    let nextIdentity;
    try {
      nextIdentity = requestIdentity(nextUrl.href);
    } catch {
      return failure(DOI_PDF_REDIRECT_ERRORS.INVALID_URL);
    }

    if (visited.has(nextIdentity)) {
      return failure(DOI_PDF_REDIRECT_ERRORS.LOOP);
    }

    currentUrl = nextIdentity;
    redirects += 1;
  }
}
