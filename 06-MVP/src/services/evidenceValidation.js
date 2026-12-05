import { matchEvidenceQuote } from "./evidenceText.js";

export const EVIDENCE_VALIDATION_ERRORS = Object.freeze({
  INVALID_CORPUS: "EVIDENCE_VALIDATION_INVALID_CORPUS",
  INVALID_CANDIDATE: "EVIDENCE_VALIDATION_INVALID_CANDIDATE",
  DOCUMENT_NOT_FOUND: "EVIDENCE_VALIDATION_DOCUMENT_NOT_FOUND",
  PAGE_NOT_FOUND: "EVIDENCE_VALIDATION_PAGE_NOT_FOUND"
});

function failure(error) {
  return { ok: false, error };
}

function findFullTextDocument(corpus, documentId) {
  return corpus.fullTextDocuments.find(document => document.documentId === documentId);
}

function findAbstractDocument(corpus, documentId) {
  return corpus.abstractDocuments.find(document => document.documentId === documentId);
}

/**
 * 校验单个候选证据。
 *
 * 只使用传入的语料和候选对象，不读取任务文件、不调用模型、不写文件、
 * 不缓存、不记录日志。
 *
 * 候选格式：
 *   { documentId, evidenceStrength: "full", page, quote }
 *   { documentId, evidenceStrength: "abstract", quote }
 */
export function validateEvidenceCandidate(corpus, candidate) {
  if (!corpus || typeof corpus !== "object"
    || !Array.isArray(corpus.fullTextDocuments)
    || !Array.isArray(corpus.abstractDocuments)) {
    return failure(EVIDENCE_VALIDATION_ERRORS.INVALID_CORPUS);
  }
  if (!candidate || typeof candidate !== "object"
    || typeof candidate.documentId !== "string"
    || typeof candidate.quote !== "string") {
    return failure(EVIDENCE_VALIDATION_ERRORS.INVALID_CANDIDATE);
  }

  if (candidate.evidenceStrength === "full") {
    if (!Number.isInteger(candidate.page) || candidate.page <= 0) {
      return failure(EVIDENCE_VALIDATION_ERRORS.INVALID_CANDIDATE);
    }

    const document = findFullTextDocument(corpus, candidate.documentId);
    if (!document) {
      return failure(EVIDENCE_VALIDATION_ERRORS.DOCUMENT_NOT_FOUND);
    }

    const pages = Array.isArray(document.pages) ? document.pages : [];
    const page = pages.find(item => item && item.page === candidate.page);
    if (!page || typeof page.text !== "string") {
      return failure(EVIDENCE_VALIDATION_ERRORS.PAGE_NOT_FOUND);
    }

    const match = matchEvidenceQuote(page.text, candidate.quote);
    if (!match.ok) {
      return match;
    }

    return {
      ok: true,
      evidence: {
        documentId: document.documentId,
        page: page.page,
        quote: match.quote,
        start: match.start,
        end: match.end,
        evidenceStrength: "full",
        evidenceLabel: "全文"
      }
    };
  }

  if (candidate.evidenceStrength === "abstract") {
    const document = findAbstractDocument(corpus, candidate.documentId);
    if (!document) {
      return failure(EVIDENCE_VALIDATION_ERRORS.DOCUMENT_NOT_FOUND);
    }
    if (typeof document.abstractText !== "string") {
      return failure(EVIDENCE_VALIDATION_ERRORS.INVALID_CORPUS);
    }

    const match = matchEvidenceQuote(document.abstractText, candidate.quote);
    if (!match.ok) {
      return match;
    }

    return {
      ok: true,
      evidence: {
        documentId: document.documentId,
        page: "摘要",
        quote: match.quote,
        start: match.start,
        end: match.end,
        evidenceStrength: "abstract",
        evidenceLabel: "仅摘要"
      }
    };
  }

  return failure(EVIDENCE_VALIDATION_ERRORS.INVALID_CANDIDATE);
}
