import { loadAnalysisCorpus } from "./analysisCorpus.js";
import { callDeepSeekChat } from "./deepseekClient.js";
import {
  prepareEvidenceCardInputs,
  validateEvidenceCardBatch,
  validateGapAnalysisResult
} from "./offlineAnalysisFlow.js";
import {
  EVIDENCE_CARD_PROMPT,
  GAP_ANALYSIS_PROMPT
} from "../prompts/analysisPrompts.js";

const MODEL = "deepseek-flash";
const CARD_MAX_TOKENS = 2000;
const GAP_MAX_TOKENS = 2500;
const CONFIDENCE_LABELS = Object.freeze({ high: "高", medium: "中", low: "低" });

function addUsage(target, usage) {
  if (!usage) return;
  target.calls += 1;
  if (Number.isFinite(usage.prompt_tokens)) target.prompt_tokens += usage.prompt_tokens;
  if (Number.isFinite(usage.completion_tokens)) target.completion_tokens += usage.completion_tokens;
  if (Number.isFinite(usage.total_tokens)) target.total_tokens += usage.total_tokens;
}

function emptyUsage() {
  return { calls: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
}

function parseModelJson(content) {
  if (typeof content !== "string" || !content.trim()) return null;
  const text = content.trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const firstArray = text.indexOf("[");
  const firstObject = text.indexOf("{");
  let start = -1;
  let close = "";
  if (firstArray >= 0 && (firstObject < 0 || firstArray < firstObject)) {
    start = firstArray;
    close = "]";
  } else if (firstObject >= 0) {
    start = firstObject;
    close = "}";
  }
  if (start < 0) return null;
  const end = text.lastIndexOf(close);
  if (end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function promptDocument(document) {
  if (document.evidenceStrength === "full") {
    return {
      documentId: document.documentId,
      displayName: document.displayName,
      evidenceStrength: "full",
      pages: document.pages.map(page => ({ page: page.page, text: page.text }))
    };
  }
  return {
    documentId: document.documentId,
    displayName: document.displayName,
    evidenceStrength: "abstract",
    abstractText: document.abstractText
  };
}

function normalizeCards(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object" && typeof parsed.documentId === "string") {
    return [parsed];
  }
  return null;
}

function findDocument(corpus, documentId) {
  return corpus.fullTextDocuments.find(item => item.documentId === documentId)
    || corpus.abstractDocuments.find(item => item.documentId === documentId)
    || null;
}

const EVIDENCE_CATEGORIES = Object.freeze([
  "claims",
  "methods",
  "samples",
  "contexts",
  "authorLimitations",
  "futureDirections"
]);

function compactEvidenceCards(cards) {
  const seen = new Set();
  return cards.map(card => {
    const evidence = [];
    for (const category of EVIDENCE_CATEGORIES) {
      for (const item of card[category] || []) {
        const key = `${card.documentId}\u0000${item.page}\u0000${item.quote}`;
        if (seen.has(key)) continue;
        seen.add(key);
        evidence.push({
          category,
          statement: item.statement,
          page: item.page,
          quote: item.quote
        });
      }
    }
    return { documentId: card.documentId, evidence };
  });
}

function formatGapsAndClues(corpus, gapValidation) {
  const gaps = gapValidation.formalGaps.map((gap, index) => {
    const strengths = new Set(gap.evidence.map(item => item.evidenceStrength));
    const strength = strengths.size > 1
      ? "全文/仅摘要"
      : strengths.has("abstract") ? "仅摘要" : "全文";
    return {
      id: gap.id || `G-${String(index + 1).padStart(2, "0")}`,
      title: gap.description.length > 60
        ? `${gap.description.slice(0, 60)}…`
        : gap.description,
      type: gap.type,
      description: gap.description,
      reasoning: gap.reasoning,
      confidence: CONFIDENCE_LABELS[gap.confidence],
      strength,
      evidence: gap.evidence.map((item, evidenceIndex) => {
        const document = findDocument(corpus, item.documentId);
        return {
          doc: document ? document.displayName : "未知文献",
          loc: item.page === "摘要" ? "摘要" : `第 ${item.page} 页`,
          quote: item.quote,
          side: gap.type === "B"
            ? (evidenceIndex === 0 ? "文献 A 的结论" : "文献 B 的结论")
            : undefined
        };
      })
    };
  });

  const clues = gapValidation.clues.map((clue, index) => ({
    ...clue,
    id: `F-${String(index + 1).padStart(2, "0")}`
  }));

  return { gaps, clues };
}

/**
 * 对真实任务执行一次逐篇证据卡抽取 + 跨文献缺口归纳。
 *
 * 仅在调用方已通过 LLM_MODE=real、外部发送授权和 Key 检查后调用。
 * 不重试；不返回全文、摘要全文、提示词或原始模型响应。
 */
export async function analyzeTaskWithDeepSeek({ taskId, apiKey }) {
  if (typeof apiKey !== "string" || !apiKey) {
    return { ok: false, error: "REAL_ANALYSIS_KEY_MISSING" };
  }

  let corpus;
  try {
    corpus = await loadAnalysisCorpus(taskId);
  } catch {
    return { ok: false, error: "REAL_ANALYSIS_CORPUS_FAILED" };
  }

  const prepared = prepareEvidenceCardInputs(corpus);
  if (!prepared.ok) {
    return { ok: false, error: "REAL_ANALYSIS_CORPUS_FAILED" };
  }

  const documents = [
    ...corpus.fullTextDocuments,
    ...corpus.abstractDocuments
  ];
  if (documents.length === 0) {
    return { ok: false, error: "REAL_ANALYSIS_NO_ELIGIBLE_DOCUMENTS" };
  }

  const usage = emptyUsage();
  const failures = [];
  const validCards = [];
  let verifiedEvidenceCount = 0;

  for (const document of documents) {
    const prompt = EVIDENCE_CARD_PROMPT.replace(
      "{{CORPUS_JSON}}",
      JSON.stringify(promptDocument(document))
    );
    const response = await callDeepSeekChat({
      apiKey,
      messages: [
        {
          role: "system",
          content: "你是证据卡格式抽取器。只返回要求的 JSON，不要输出解释。"
        },
        { role: "user", content: prompt }
      ],
      model: MODEL,
      maxTokens: CARD_MAX_TOKENS
    });

    addUsage(usage, response.usage);
    if (!response.ok) {
      failures.push({
        stage: "evidence_card",
        documentId: document.documentId,
        error: response.error,
        status: response.status ?? null
      });
      if (response.status === 402) {
        return {
          ok: false,
          error: "REAL_ANALYSIS_PAYMENT_REQUIRED",
          usage,
          failures
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          error: "REAL_ANALYSIS_AUTH_FAILED",
          usage,
          failures
        };
      }
      continue;
    }

    if (response.finishReason === "length") {
      failures.push({
        stage: "evidence_card",
        documentId: document.documentId,
        error: "REAL_ANALYSIS_CARD_OUTPUT_TRUNCATED"
      });
      continue;
    }

    const parsed = parseModelJson(response.content);
    const cards = normalizeCards(parsed);
    if (!cards || cards.length !== 1
      || cards[0]?.documentId !== document.documentId) {
      failures.push({
        stage: "evidence_card",
        documentId: document.documentId,
        error: "REAL_ANALYSIS_CARD_RESPONSE_INVALID"
      });
      continue;
    }

    const checked = validateEvidenceCardBatch(corpus, cards);
    if (!checked.ok || checked.summary.validCards !== 1) {
      const detail = Array.isArray(checked.failures) ? checked.failures[0] : null;
      failures.push({
        stage: "evidence_card",
        documentId: document.documentId,
        error: detail?.error || "REAL_ANALYSIS_CARD_VALIDATION_FAILED",
        cause: typeof detail?.cause === "string" ? detail.cause : null,
        issues: Array.isArray(detail?.issues) ? detail.issues : []
      });
      continue;
    }

    validCards.push(cards[0]);
    verifiedEvidenceCount += checked.summary.verifiedEvidenceCount;
  }

  if (validCards.length === 0) {
    const truncated = failures.some(
      item => item.error === "REAL_ANALYSIS_CARD_OUTPUT_TRUNCATED"
    );
    return {
      ok: false,
      error: truncated
        ? "REAL_ANALYSIS_CARD_OUTPUT_TRUNCATED"
        : "REAL_ANALYSIS_NO_VALID_CARDS",
      usage,
      failures
    };
  }

  const gapPrompt = GAP_ANALYSIS_PROMPT.replace(
    "{{EVIDENCE_CARDS_JSON}}",
    JSON.stringify(compactEvidenceCards(validCards))
  );
  const gapResponse = await callDeepSeekChat({
    apiKey,
    messages: [
      {
        role: "system",
        content: "你是跨文献缺口格式抽取器。只返回要求的 JSON，不要输出解释。"
      },
      { role: "user", content: gapPrompt }
    ],
    model: MODEL,
    maxTokens: GAP_MAX_TOKENS
  });

  addUsage(usage, gapResponse.usage);
  if (!gapResponse.ok) {
    const error = gapResponse.status === 402
      ? "REAL_ANALYSIS_PAYMENT_REQUIRED"
      : "REAL_ANALYSIS_GAP_REQUEST_FAILED";
    failures.push({
      stage: "gap_request",
      error,
      status: Number.isInteger(gapResponse.status) ? gapResponse.status : null
    });
    return { ok: false, error, usage, failures };
  }

  if (gapResponse.finishReason === "length") {
    failures.push({
      stage: "gap_request",
      error: "REAL_ANALYSIS_GAP_OUTPUT_TRUNCATED",
      status: Number.isInteger(gapResponse.status) ? gapResponse.status : null
    });
    return {
      ok: false,
      error: "REAL_ANALYSIS_GAP_OUTPUT_TRUNCATED",
      usage,
      failures
    };
  }

  const gapParsed = parseModelJson(gapResponse.content);
  if (!gapParsed || Array.isArray(gapParsed)) {
    failures.push({
      stage: "gap_request",
      error: "REAL_ANALYSIS_GAP_RESPONSE_INVALID",
      status: Number.isInteger(gapResponse.status) ? gapResponse.status : null
    });
    return {
      ok: false,
      error: "REAL_ANALYSIS_GAP_RESPONSE_INVALID",
      usage,
      failures
    };
  }

  const gapChecked = validateGapAnalysisResult(corpus, gapParsed);
  if (!gapChecked.ok) {
    failures.push({
      stage: "gap_validation",
      error: "REAL_ANALYSIS_GAP_VALIDATION_FAILED",
      cause: typeof gapChecked.error === "string" ? gapChecked.error : null
    });
    return {
      ok: false,
      error: "REAL_ANALYSIS_GAP_VALIDATION_FAILED",
      usage,
      failures
    };
  }

  const rawFormalGaps = gapChecked.formalGaps.slice(0, 5).map((gap, index) => ({
    ...gap,
    id: `G-${String(index + 1).padStart(2, "0")}`
  }));
  const { gaps, clues } = formatGapsAndClues(corpus, {
    ...gapChecked,
    formalGaps: rawFormalGaps
  });
  const gapFailures = gapChecked.failures.map(item => ({
    stage: item.kind === "gap" ? "formal_gap" : "clue",
    error: item.error,
    cause: typeof item.cause === "string" ? item.cause : null,
    issues: Array.isArray(item.issues) ? item.issues : []
  }));
  const allFailures = [...failures, ...gapFailures];

  return {
    ok: true,
    mode: "real",
    status: allFailures.length > 0 ? "partial" : "success",
    disclaimer: "真实模型分析：仅在你本次确认后向 DeepSeek 发送任务中的可分析文献。DeepSeek 可能将输入用于训练或留存，公开政策未明确留存期限；结果必须人工核对。",
    corpusDocumentCount: documents.length,
    evidenceCardCount: validCards.length,
    verifiedEvidenceCount,
    gaps,
    clues,
    rawFormalGaps,
    usage,
    failures: allFailures
  };
}
