import { loadAnalysisCorpus } from "./analysisCorpus.js";
import { callDeepSeekChat } from "./deepseekClient.js";
import { validateGapCandidate } from "./gapValidation.js";
import { topicCardsSchema } from "./analysisSchemas.js";
import { TOPIC_CARDS_PROMPT } from "../prompts/analysisPrompts.js";

const MODEL = "deepseek-flash";
const MAX_TOKENS = 1800;

export function areTopicReferencesAllowed(references, allowedReferences) {
  if (!Array.isArray(references) || !(allowedReferences instanceof Set)) return false;
  return references.every(reference =>
    typeof reference === "string" && allowedReferences.has(reference)
  );
}

function emptyUsage() {
  return { calls: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
}

function addUsage(target, usage) {
  if (!usage) return;
  target.calls += 1;
  if (Number.isFinite(usage.prompt_tokens)) target.prompt_tokens += usage.prompt_tokens;
  if (Number.isFinite(usage.completion_tokens)) target.completion_tokens += usage.completion_tokens;
  if (Number.isFinite(usage.total_tokens)) target.total_tokens += usage.total_tokens;
}

function parseJsonArray(content) {
  if (typeof content !== "string" || !content.trim()) return null;
  const text = content.trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function findDocument(corpus, documentId) {
  return corpus.fullTextDocuments.find(item => item.documentId === documentId)
    || corpus.abstractDocuments.find(item => item.documentId === documentId)
    || null;
}

/**
 * 从已选正式缺口生成真实选题卡。
 *
 * 服务端会重新读取当前任务语料并重验每个所选缺口的证据；
 * 只向模型发送缺口描述、推理、必要文献显示名和研究约束。
 * 不重试；不返回全文、摘要全文、提示词或原始模型响应。
 */
export async function generateTopicsWithDeepSeek({
  taskId,
  selectedGaps,
  constraints,
  apiKey
}) {
  if (typeof apiKey !== "string" || !apiKey) {
    return { ok: false, error: "REAL_TOPICS_KEY_MISSING" };
  }
  if (!Array.isArray(selectedGaps) || selectedGaps.length < 1 || selectedGaps.length > 3) {
    return { ok: false, error: "REAL_TOPICS_INVALID_SELECTION" };
  }

  let corpus;
  try {
    corpus = await loadAnalysisCorpus(taskId);
  } catch {
    return { ok: false, error: "REAL_TOPICS_CORPUS_FAILED" };
  }

  const revalidated = [];
  const allowedReferences = new Set();

  for (const storedGap of selectedGaps) {
    const checked = validateGapCandidate(corpus, storedGap);
    if (!checked.ok || !checked.formal) {
      return { ok: false, error: "REAL_TOPICS_STALE_GAP" };
    }
    const gap = {
      ...checked.gap,
      id: storedGap.id
    };
    revalidated.push(gap);
    for (const item of gap.evidence) {
      const document = findDocument(corpus, item.documentId);
      if (document?.displayName) allowedReferences.add(document.displayName);
    }
  }

  const prompt = TOPIC_CARDS_PROMPT
    .replace("{{SELECTED_GAPS_JSON}}", JSON.stringify(revalidated.map(gap => ({
      id: gap.id,
      type: gap.type,
      description: gap.description,
      reasoning: gap.reasoning,
      confidence: gap.confidence,
      references: [...new Set(gap.evidence
        .map(item => findDocument(corpus, item.documentId)?.displayName)
        .filter(Boolean))]
    }))))
    .replace("{{CONSTRAINTS_JSON}}", JSON.stringify(constraints))
    .replace("{{ALLOWED_REFERENCES_JSON}}", JSON.stringify([...allowedReferences].sort()));

  const usage = emptyUsage();
  const response = await callDeepSeekChat({
    apiKey,
    messages: [
      {
        role: "system",
        content: "你是选题卡格式生成器。只返回要求的 JSON 数组，不要输出解释。"
      },
      { role: "user", content: prompt }
    ],
    model: MODEL,
    maxTokens: MAX_TOKENS
  });
  addUsage(usage, response.usage);

  if (!response.ok) {
    return {
      ok: false,
      error: response.status === 402
        ? "REAL_TOPICS_PAYMENT_REQUIRED"
        : response.status === 401 || response.status === 403
          ? "REAL_TOPICS_AUTH_FAILED"
          : "REAL_TOPICS_REQUEST_FAILED",
      usage
    };
  }

  const parsed = parseJsonArray(response.content);
  const checked = topicCardsSchema.safeParse(parsed);
  if (!checked.success) {
    return { ok: false, error: "REAL_TOPICS_SCHEMA_INVALID", usage };
  }

  const selectedIds = new Set(revalidated.map(gap => gap.id));
  const ids = new Set();
  for (const topic of checked.data) {
    if (!selectedIds.has(topic.gapId)) {
      return { ok: false, error: "REAL_TOPICS_SELECTION_MISMATCH", usage };
    }
    if (ids.has(topic.id)) {
      return { ok: false, error: "REAL_TOPICS_DUPLICATE_ID", usage };
    }
    ids.add(topic.id);
    if (!areTopicReferencesAllowed(topic.references, allowedReferences)) {
      return { ok: false, error: "REAL_TOPICS_REFERENCE_INVALID", usage };
    }
  }

  const topics = checked.data.map(topic => ({
    ...topic,
    feasibility: {
      data: constraints.dataCase,
      time: constraints.time,
      interest: constraints.interest
    }
  }));

  return {
    ok: true,
    mode: "real",
    topics,
    usage,
    disclaimer: "真实选题卡：仅基于你本次勾选的正式缺口和研究约束生成；DeepSeek 可能训练/留存，结果需人工核对。"
  };
}
