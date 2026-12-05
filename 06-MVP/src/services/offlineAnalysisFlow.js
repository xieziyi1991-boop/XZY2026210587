import {
  evidenceCardSchema,
  formalGapSchema,
  gapClueSchema
} from "./analysisSchemas.js";
import { validateEvidenceCandidate } from "./evidenceValidation.js";
import { validateGapCandidate } from "./gapValidation.js";

export const OFFLINE_FLOW_ERRORS = Object.freeze({
  INVALID_CORPUS: "OFFLINE_FLOW_INVALID_CORPUS",
  INVALID_BATCH: "OFFLINE_FLOW_INVALID_BATCH",
  INVALID_GAP_BATCH: "OFFLINE_FLOW_INVALID_GAP_BATCH",
  CARD_SCHEMA_INVALID: "OFFLINE_FLOW_CARD_SCHEMA_INVALID",
  DOCUMENT_NOT_FOUND: "OFFLINE_FLOW_DOCUMENT_NOT_FOUND",
  DUPLICATE_DOCUMENT: "OFFLINE_FLOW_DUPLICATE_DOCUMENT",
  EVIDENCE_INVALID: "OFFLINE_FLOW_EVIDENCE_INVALID",
  GAP_SCHEMA_INVALID: "OFFLINE_FLOW_GAP_SCHEMA_INVALID",
  GAP_INVALID: "OFFLINE_FLOW_GAP_INVALID",
  CLUE_SCHEMA_INVALID: "OFFLINE_FLOW_CLUE_SCHEMA_INVALID",
  CLUE_INVALID: "OFFLINE_FLOW_CLUE_INVALID"
});

const CATEGORIES = Object.freeze([
  "claims",
  "methods",
  "samples",
  "contexts",
  "authorLimitations",
  "futureDirections"
]);

function failure(error) {
  return { ok: false, error };
}

function safeIssues(error) {
  if (!error || !Array.isArray(error.issues)) return [];
  return error.issues.slice(0, 5).map(issue => ({
    path: Array.isArray(issue.path)
      ? issue.path
        .filter(part => typeof part === "string" || typeof part === "number")
        .join(".")
      : "",
    code: typeof issue.code === "string" ? issue.code : "unknown"
  }));
}

function validCorpus(corpus) {
  return Boolean(corpus && typeof corpus === "object"
    && Array.isArray(corpus.fullTextDocuments)
    && Array.isArray(corpus.abstractDocuments));
}

function findCorpusDocument(corpus, documentId) {
  return corpus.fullTextDocuments.find(document => document.documentId === documentId)
    || corpus.abstractDocuments.find(document => document.documentId === documentId)
    || null;
}

function evidenceStrengthFor(corpus, document) {
  if (corpus.fullTextDocuments.includes(document)) return "full";
  if (corpus.abstractDocuments.includes(document)) return "abstract";
  return null;
}

/**
 * 准备逐篇证据卡阶段的本地输入描述。
 *
 * 只返回文献标识、来源类型、页码范围/摘要长度和所需类别；
 * 不返回任何页文本或摘要全文。
 */
export function prepareEvidenceCardInputs(corpus) {
  if (!validCorpus(corpus)) {
    return failure(OFFLINE_FLOW_ERRORS.INVALID_CORPUS);
  }

  const documents = [];
  let totalPages = 0;

  for (const document of corpus.fullTextDocuments) {
    const pages = Array.isArray(document.pages) ? document.pages : [];
    const pageNumbers = pages
      .map(page => page?.page)
      .filter(page => Number.isInteger(page) && page > 0);
    totalPages += pageNumbers.length;
    documents.push({
      documentId: document.documentId,
      displayName: document.displayName,
      sourceType: document.sourceType || null,
      evidenceStrength: "full",
      pageCount: pageNumbers.length,
      pageNumbers,
      abstractLength: null,
      categories: CATEGORIES,
      textIncluded: false
    });
  }

  for (const document of corpus.abstractDocuments) {
    documents.push({
      documentId: document.documentId,
      displayName: document.displayName,
      sourceType: document.sourceType || null,
      evidenceStrength: "abstract",
      pageCount: 1,
      pageNumbers: ["摘要"],
      abstractLength: typeof document.abstractText === "string"
        ? document.abstractText.length
        : 0,
      categories: CATEGORIES,
      textIncluded: false
    });
  }

  return {
    ok: true,
    stageInput: {
      stage: "evidence_cards",
      documents,
      summary: {
        documentCount: documents.length,
        fullTextCount: corpus.fullTextDocuments.length,
        abstractCount: corpus.abstractDocuments.length,
        totalPages
      }
    }
  };
}

/**
 * 校验显式传入的逐篇证据卡候选。
 *
 * 单篇 schema 或证据定位失败只记录为逐篇失败，不中断其他文献。
 * 返回结果只包含通过的卡片、引文片段和统计，不包含页文本或摘要全文。
 */
export function validateEvidenceCardBatch(corpus, candidates) {
  if (!validCorpus(corpus)) {
    return failure(OFFLINE_FLOW_ERRORS.INVALID_CORPUS);
  }
  if (!Array.isArray(candidates)) {
    return failure(OFFLINE_FLOW_ERRORS.INVALID_BATCH);
  }

  const cards = [];
  const failures = [];
  const seenDocuments = new Set();
  let verifiedEvidenceCount = 0;

  for (let index = 0; index < candidates.length; index += 1) {
    const parsed = evidenceCardSchema.safeParse(candidates[index]);
    if (!parsed.success) {
      failures.push({
        index,
        documentId: null,
        error: OFFLINE_FLOW_ERRORS.CARD_SCHEMA_INVALID,
        issues: safeIssues(parsed.error)
      });
      continue;
    }

    const card = parsed.data;
    if (seenDocuments.has(card.documentId)) {
      failures.push({
        index,
        documentId: card.documentId,
        error: OFFLINE_FLOW_ERRORS.DUPLICATE_DOCUMENT
      });
      continue;
    }

    const document = findCorpusDocument(corpus, card.documentId);
    if (!document) {
      failures.push({
        index,
        documentId: card.documentId,
        error: OFFLINE_FLOW_ERRORS.DOCUMENT_NOT_FOUND
      });
      continue;
    }

    const evidenceStrength = evidenceStrengthFor(corpus, document);
    const items = [];
    let cardFailed = false;
    let failureCause = null;

    for (const category of CATEGORIES) {
      for (const item of card[category]) {
        const checked = validateEvidenceCandidate(corpus, {
          documentId: card.documentId,
          evidenceStrength,
          page: item.page,
          quote: item.quote
        });
        if (!checked.ok) {
          cardFailed = true;
          failureCause = typeof checked.error === "string" ? checked.error : null;
          break;
        }
        items.push({
          category,
          statement: item.statement,
          page: checked.evidence.page,
          quote: checked.evidence.quote,
          start: checked.evidence.start,
          end: checked.evidence.end,
          evidenceStrength: checked.evidence.evidenceStrength,
          evidenceLabel: checked.evidence.evidenceLabel
        });
      }
      if (cardFailed) break;
    }

    if (cardFailed) {
      failures.push({
        index,
        documentId: card.documentId,
        error: OFFLINE_FLOW_ERRORS.EVIDENCE_INVALID,
        cause: failureCause
      });
      continue;
    }

    seenDocuments.add(card.documentId);
    verifiedEvidenceCount += items.length;
    cards.push({
      documentId: card.documentId,
      displayName: document.displayName,
      evidenceStrength,
      items
    });
  }

  return {
    ok: true,
    cards,
    summary: {
      submittedCards: candidates.length,
      validCards: cards.length,
      failedCards: failures.length,
      verifiedEvidenceCount
    },
    failures
  };
}

/**
 * 校验显式传入的跨文献缺口结果。
 *
 * 顶层结构错误视为整批失败；单条正式缺口/线索 schema 或硬规则失败
 * 只记录为该条失败，不中断其他候选。
 * 返回结果只包含通过校验的结构化缺口/线索和统计，不包含全文。
 */
export function validateGapAnalysisResult(corpus, rawResult) {
  if (!validCorpus(corpus)) {
    return failure(OFFLINE_FLOW_ERRORS.INVALID_CORPUS);
  }
  if (!rawResult || typeof rawResult !== "object" || Array.isArray(rawResult)
    || Object.keys(rawResult).some(key => key !== "formalGaps" && key !== "clues")
    || !Array.isArray(rawResult.formalGaps)
    || !Array.isArray(rawResult.clues)) {
    return failure(OFFLINE_FLOW_ERRORS.INVALID_GAP_BATCH);
  }

  const formalGaps = [];
  const clues = [];
  const failures = [];

  for (let index = 0; index < rawResult.formalGaps.length; index += 1) {
    const parsed = formalGapSchema.safeParse(rawResult.formalGaps[index]);
    if (!parsed.success) {
      failures.push({
        kind: "gap",
        index,
        error: OFFLINE_FLOW_ERRORS.GAP_SCHEMA_INVALID,
        issues: safeIssues(parsed.error)
      });
      continue;
    }

    const candidate = {
      ...parsed.data,
      evidence: parsed.data.evidence.map(item => {
        const document = findCorpusDocument(corpus, item.documentId);
        const evidenceStrength = document
          ? evidenceStrengthFor(corpus, document)
          : null;
        return evidenceStrength
          ? { ...item, evidenceStrength }
          : item;
      })
    };

    const checked = validateGapCandidate(corpus, candidate);
    if (!checked.ok || !checked.formal) {
      failures.push({
        kind: "gap",
        index,
        error: OFFLINE_FLOW_ERRORS.GAP_INVALID,
        cause: typeof checked.error === "string" ? checked.error : null
      });
      continue;
    }
    formalGaps.push(checked.gap);
  }

  for (let index = 0; index < rawResult.clues.length; index += 1) {
    const parsed = gapClueSchema.safeParse(rawResult.clues[index]);
    if (!parsed.success) {
      failures.push({
        kind: "clue",
        index,
        error: OFFLINE_FLOW_ERRORS.CLUE_SCHEMA_INVALID,
        issues: safeIssues(parsed.error)
      });
      continue;
    }
    const checked = validateGapCandidate(corpus, parsed.data);
    if (!checked.ok || checked.formal) {
      failures.push({ kind: "clue", index, error: OFFLINE_FLOW_ERRORS.CLUE_INVALID });
      continue;
    }
    clues.push(checked.clue);
  }

  return {
    ok: true,
    formalGaps,
    clues,
    summary: {
      submittedFormalGaps: rawResult.formalGaps.length,
      validFormalGaps: formalGaps.length,
      failedFormalGaps: failures.filter(item => item.kind === "gap").length,
      submittedClues: rawResult.clues.length,
      validClues: clues.length,
      failedClues: failures.filter(item => item.kind === "clue").length
    },
    failures
  };
}
