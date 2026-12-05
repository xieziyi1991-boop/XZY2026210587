import https from "node:https";
import { isIP } from "node:net";
import { validateDoiPdfCandidateUrl } from "./doiPdfUrl.js";
import { resolveDoiPdfHost } from "./doiPdfHost.js";

// 本轮已确认的单次请求时限：90 秒。覆盖连接、响应头以及后续正文读取。
const REQUEST_TIMEOUT_MS = 90_000;

export const DOI_PDF_REQUEST_ERRORS = Object.freeze({
  INVALID_URL: "DOI_PDF_REQUEST_INVALID_URL",
  NO_APPROVED_IP: "DOI_PDF_REQUEST_NO_APPROVED_IP",
  PINNED_LOOKUP_MISMATCH: "DOI_PDF_REQUEST_PINNED_LOOKUP_MISMATCH",
  TIMEOUT: "DOI_PDF_REQUEST_TIMEOUT",
  FAILED: "DOI_PDF_REQUEST_FAILED"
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

function handlerErrorCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return code.startsWith("DOI_PDF_") ? code : DOI_PDF_REQUEST_ERRORS.FAILED;
}

function createPinnedLookup(expectedHostname, approvedIp) {
  const family = isIP(approvedIp);

  return (hostname, options, callback) => {
    if (normalizeHostname(hostname) !== normalizeHostname(expectedHostname)) {
      const error = new Error("Pinned lookup hostname mismatch.");
      error.code = DOI_PDF_REQUEST_ERRORS.PINNED_LOOKUP_MISMATCH;
      callback(error);
      return;
    }

    if (options?.all) {
      callback(null, [{ address: approvedIp, family }]);
      return;
    }

    callback(null, approvedIp, family);
  };
}

/**
 * 对 DOI PDF 候选执行一次 HTTPS 请求，并把实际连接固定到 DNS 核查通过的 IP。
 *
 * - 先校验 URL，再核查主机；不通过时不会发起连接。
 * - 域名连接使用自定义 lookup 返回已核准 IP，保留原始域名用于 SNI 和证书校验。
 * - 不自动跟随重定向；3xx 的 Location 只交给调用方处理。
 * - 默认只读取响应状态和 Location，立即销毁正文。
 * - 传入 onResponse 时，由调用方接管正文；90 秒时限会一直持续到该回调完成，
 *   因此流式下载的正文读取也受该跳 90 秒限制。
 * - 不创建文件、不写日志、不返回 URL、主机名或凭据。
 */
export async function requestDoiPdfCandidate(input, { onResponse } = {}) {
  let candidateUrl;
  if (typeof input === "string") {
    candidateUrl = input;
  } else if (input instanceof URL) {
    candidateUrl = input.href;
  } else {
    return failure(DOI_PDF_REQUEST_ERRORS.INVALID_URL);
  }

  const validation = validateDoiPdfCandidateUrl(candidateUrl);
  if (!validation.ok) {
    return failure(validation.error);
  }

  const host = await resolveDoiPdfHost(validation.url);
  if (!host.ok) {
    return failure(host.error);
  }

  const approvedIp = Array.isArray(host.addresses) ? host.addresses[0] : null;
  if (!approvedIp || !isIP(approvedIp)) {
    return failure(DOI_PDF_REQUEST_ERRORS.NO_APPROVED_IP);
  }

  let parsed;
  try {
    parsed = new URL(validation.url);
  } catch {
    return failure(DOI_PDF_REQUEST_ERRORS.INVALID_URL);
  }

  const originalHostname = parsed.hostname;
  if (!originalHostname) {
    return failure(DOI_PDF_REQUEST_ERRORS.INVALID_URL);
  }

  const isIpLiteral = Boolean(isIP(stripIpv6Brackets(originalHostname)));
  const connectionHostname = isIpLiteral ? approvedIp : originalHostname;
  const lookup = isIpLiteral
    ? undefined
    : createPinnedLookup(originalHostname, approvedIp);
  const responseHandler = typeof onResponse === "function" ? onResponse : null;

  return new Promise(resolve => {
    let settled = false;
    let timedOut = false;
    let request;
    let activeResponse;
    let handlerPromise;

    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const settleFailureAfterHandler = code => {
      if (!handlerPromise) {
        finish(failure(code));
        return;
      }
      handlerPromise.catch(() => {}).finally(() => finish(failure(code)));
    };

    const timer = setTimeout(() => {
      timedOut = true;
      request?.destroy();
      activeResponse?.destroy();
      settleFailureAfterHandler(DOI_PDF_REQUEST_ERRORS.TIMEOUT);
    }, REQUEST_TIMEOUT_MS);

    const options = {
      protocol: "https:",
      hostname: connectionHostname,
      port: 443,
      path: `${parsed.pathname}${parsed.search}`,
      method: "GET",
      agent: false,
      rejectUnauthorized: true,
      headers: {
        "Accept": "application/pdf, application/octet-stream",
        "Connection": "close",
        "User-Agent": "AI-Gap-Mining-Assistant/0.1 (DOI PDF single request)"
      }
    };

    if (lookup) {
      options.lookup = lookup;
    }
    if (!isIpLiteral) {
      // 域名场景：SNI 和证书校验仍使用原始域名，而不是核准 IP。
      options.servername = originalHostname;
    }

    try {
      request = https.request(options, response => {
        activeResponse = response;
        const statusCode = response.statusCode;
        const location = typeof response.headers.location === "string"
          ? response.headers.location
          : null;

        response.once("error", () => {});

        if (!responseHandler) {
          // 不读取正文；只拿到状态和 Location 后立即结束连接。
          response.destroy();
          finish({
            ok: true,
            statusCode: typeof statusCode === "number" ? statusCode : null,
            location
          });
          return;
        }

        handlerPromise = Promise.resolve()
          .then(() => responseHandler(response, { statusCode, location }))
          .then(data => {
            if (timedOut) return;
            finish({
              ok: true,
              statusCode: typeof statusCode === "number" ? statusCode : null,
              location,
              data
            });
          })
          .catch(error => {
            if (timedOut) return;
            response.destroy();
            request?.destroy();
            finish(failure(handlerErrorCode(error)));
          });
      });

      request.once("error", error => {
        if (timedOut) return;
        const code = error?.code === DOI_PDF_REQUEST_ERRORS.PINNED_LOOKUP_MISMATCH
          ? DOI_PDF_REQUEST_ERRORS.PINNED_LOOKUP_MISMATCH
          : DOI_PDF_REQUEST_ERRORS.FAILED;
        if (handlerPromise) {
          activeResponse?.destroy();
          settleFailureAfterHandler(code);
          return;
        }
        finish(failure(code));
      });
      request.end();
    } catch {
      finish(failure(DOI_PDF_REQUEST_ERRORS.FAILED));
    }
  });
}
