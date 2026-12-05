import { validateEvidenceCandidate } from "./evidenceValidation.js";

const FORMAL_TYPES = new Set(["A", "B", "C", "D", "E"]);
const CONFIDENCE_LEVELS = new Set(["high", "medium", "low"]);
const SUPPORT_TYPES = new Set(["direct", "indirect"]);
const CONFIDENCE_RANK = Object.freeze({
  low: 1,
  medium: 2,
  high: 3
});

export const GAP_VALIDATION_ERRORS = Object.freeze({
  INVALID_CORPUS: "GAP_VALIDATION_INVALID_CORPUS",
  INVALID_CANDIDATE: "GAP_VALIDATION_INVALID_CANDIDATE",
  INVALID_TYPE: "GAP_VALIDATION_INVALID_TYPE",
  INVALID_FIELD: "GAP_VALIDATION_INVALID_FIELD",
  INVALID_CONFIDENCE: "GAP_VALIDATION_INVALID_CONFIDENCE",
  MISSING_EVIDENCE: "GAP_VALIDATION_MISSING_EVIDENCE",
  INVALID_EVIDENCE: "GAP_VALIDATION_INVALID_EVIDENCE",
  INVALID_SUPPORT_TYPE: "GAP_VALIDATION_INVALID_SUPPORT_TYPE",
  IDENTITY_UNCONFIRMED: "GAP_VALIDATION_IDENTITY_UNCONFIRMED",
  B_IDENTITY_UNCONFIRMED: "GAP_VALIDATION_B_IDENTITY_UNCONFIRMED",
  F_EVIDENCE_NOT_ALLOWED: "GAP_VALIDATION_F_EVIDENCE_NOT_ALLOWED"
});

function failure(error) {
  return { ok: false, error };
}

function normalizeDoi(value) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/^doi:\s*/i, "").toLowerCase();
}

function normalizeTitle(value) {
  if (typeof value !== "string") return "";
  return value.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

function identityOf(document) {
  const doi = normalizeDoi(document?.doi);
  const title = normalizeTitle(document?.title);
  const year = Number.isInteger(document?.year) ? String(document.year) : "";
  return {
    doi,
    titleYear: title && year ? `${title}|${year}` : null
  };
}

/**
 * 判断两篇文献是否可确认为同一文献。
 * 双方都有 DOI 时以 DOI 为准；否则尝试规范化标题 + 年份。
 * 返回 null 表示信息不足，无法确认是否同一文献。
 */
function sameDocument(left, right) {
  const a = identityOf(left);
  const b = identityOf(right);

  if (a.doi && b.doi) {
    return a.doi === b.doi;
  }
  if (a.titleYear && b.titleYear && a.titleYear === b.titleYear) {
    return true;
  }
  if (!a.doi && !b.doi) {
    if (!a.titleYear || !b.titleYear) return null;
    return false;
  }

  // 一篇有 DOI、另一篇没有：只有在双方标题+年份一致时才能确认同一，
  // 否则仅在双方都有标题+年份时确认不同；缺少任一侧信息则无法确认。
  if (!a.titleYear || !b.titleYear) return null;
  return false;
}

function findCorpusDocument(corpus, documentId) {
  return corpus.fullTextDocuments.find(document => document.documentId === documentId)
    || corpus.abstractDocuments.find(document => document.documentId === documentId);
}

function groupEvidenceDocuments(corpus, evidence) {
  const groups = [];

  for (const item of evidence) {
    const document = findCorpusDocument(corpus, item.documentId);
    if (!document) {
      return { ok: false, error: GAP_VALIDATION_ERRORS.INVALID_EVIDENCE };
    }

    let group = null;
    for (const existing of groups) {
      const same = sameDocument(document, existing.document);
      if (same === null) {
        return { ok: false, error: GAP_VALIDATION_ERRORS.IDENTITY_UNCONFIRMED };
      }
      if (same) {
        group = existing;
        break;
      }
    }

    if (!group) {
      group = { document, direct: false, indirect: false };
      groups.push(group);
    }

    if (item.supportType === "direct") {
      group.direct = true;
    } else {
      group.indirect = true;
    }
  }

  return { ok: true, groups };
}

function confidenceCap(directCount, indirectCount) {
  if (directCount >= 2) return "high";
  if (directCount >= 1 || indirectCount >= 2) return "medium";
  if (indirectCount >= 1) return "low";
  return null;
}

function validText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * 校验单个候选缺口/线索。
 *
 * supportType 是候选分析提供的语义标记，用来表示该引文对当前缺口是
 * 直接支持还是间接支持。本模块只能校验该字段的枚举值、按文献去重计数，
 * 不能确认“直接/间接”判断本身在学术语义上是否正确。
 *
 * 只使用传入的语料和候选对象，不读取任务文件、不调用模型、不写文件、
 * 不缓存、不记录日志。只执行字段和证据硬规则校验，不判断学术推理质量。
 */
export function validateGapCandidate(corpus, candidate) {
  if (!corpus || typeof corpus !== "object"
    || !Array.isArray(corpus.fullTextDocuments)
    || !Array.isArray(corpus.abstractDocuments)) {
    return failure(GAP_VALIDATION_ERRORS.INVALID_CORPUS);
  }
  if (!candidate || typeof candidate !== "object") {
    return failure(GAP_VALIDATION_ERRORS.INVALID_CANDIDATE);
  }

  const type = typeof candidate.type === "string"
    ? candidate.type.toUpperCase()
    : "";
  if (!FORMAL_TYPES.has(type) && type !== "F") {
    return failure(GAP_VALIDATION_ERRORS.INVALID_TYPE);
  }
  if (!validText(candidate.description) || !validText(candidate.reasoning)) {
    return failure(GAP_VALIDATION_ERRORS.INVALID_FIELD);
  }

  if (type === "F") {
    if (candidate.evidence !== undefined
      && (!Array.isArray(candidate.evidence) || candidate.evidence.length > 0)) {
      return failure(GAP_VALIDATION_ERRORS.F_EVIDENCE_NOT_ALLOWED);
    }
    return {
      ok: true,
      formal: false,
      clue: {
        type: "F",
        description: candidate.description.trim(),
        reasoning: candidate.reasoning.trim(),
        verificationSuggestion: candidate.verificationSuggestion,
        evidenceStrength: "none",
        evidenceLabel: "无文献依据"
      }
    };
  }

  const confidence = typeof candidate.confidence === "string"
    ? candidate.confidence.toLowerCase()
    : "";
  if (!CONFIDENCE_LEVELS.has(confidence)) {
    return failure(GAP_VALIDATION_ERRORS.INVALID_CONFIDENCE);
  }
  if (!Array.isArray(candidate.evidence) || candidate.evidence.length === 0) {
    return failure(GAP_VALIDATION_ERRORS.MISSING_EVIDENCE);
  }

  const evidence = [];
  for (const candidateEvidence of candidate.evidence) {
    if (!candidateEvidence || typeof candidateEvidence !== "object"
      || !SUPPORT_TYPES.has(candidateEvidence.supportType)) {
      return failure(GAP_VALIDATION_ERRORS.INVALID_SUPPORT_TYPE);
    }

    const validation = validateEvidenceCandidate(corpus, candidateEvidence);
    if (!validation.ok) {
      return failure(GAP_VALIDATION_ERRORS.INVALID_EVIDENCE);
    }

    evidence.push({
      ...validation.evidence,
      supportType: candidateEvidence.supportType
    });
  }

  const grouping = groupEvidenceDocuments(corpus, evidence);
  if (!grouping.ok) {
    if (type === "B" && grouping.error === GAP_VALIDATION_ERRORS.IDENTITY_UNCONFIRMED) {
      return failure(GAP_VALIDATION_ERRORS.B_IDENTITY_UNCONFIRMED);
    }
    return failure(grouping.error);
  }

  if (type === "B" && grouping.groups.length < 2) {
    return failure(GAP_VALIDATION_ERRORS.B_IDENTITY_UNCONFIRMED);
  }

  const directCount = grouping.groups.filter(group => group.direct).length;
  const indirectCount = grouping.groups.filter(
    group => !group.direct && group.indirect
  ).length;

  let allowedConfidence = confidenceCap(directCount, indirectCount);
  if (evidence.every(item => item.evidenceStrength === "abstract")
    && allowedConfidence === "high") {
    allowedConfidence = "medium";
  }

  const normalizedConfidence = CONFIDENCE_RANK[confidence] > CONFIDENCE_RANK[allowedConfidence]
    ? allowedConfidence
    : confidence;

  return {
    ok: true,
    formal: true,
    gap: {
      type,
      description: candidate.description.trim(),
      reasoning: candidate.reasoning.trim(),
      confidence: normalizedConfidence,
      evidence
    }
  };
}
