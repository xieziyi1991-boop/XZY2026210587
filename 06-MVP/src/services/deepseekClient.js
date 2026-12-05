const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
const DEFAULT_MODEL = "deepseek-flash";
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * 最小 DeepSeek Chat Completions 客户端。
 *
 * 只供显式的一次性脚本调用；不读取环境变量、不写文件、不记录请求/响应。
 * 调用方负责从进程环境变量取得 Key，并且只传入合成材料。
 */
export async function callDeepSeekChat({
  apiKey,
  messages,
  model = DEFAULT_MODEL,
  maxTokens = 160,
  timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  if (typeof apiKey !== "string" || !apiKey) {
    return { ok: false, error: "DEEPSEEK_API_KEY_MISSING" };
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: "DEEPSEEK_MESSAGES_INVALID" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(DEEPSEEK_ENDPOINT, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0,
        stream: false,
        thinking: { type: "disabled" }
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, error: "DEEPSEEK_HTTP_ERROR", status: response.status };
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, error: "DEEPSEEK_RESPONSE_INVALID", status: response.status };
    }

    const usage = payload?.usage || null;
    const content = payload?.choices?.[0]?.message?.content;
    return {
      ok: true,
      status: response.status,
      usage: usage ? {
        prompt_tokens: usage.prompt_tokens ?? null,
        completion_tokens: usage.completion_tokens ?? null,
        total_tokens: usage.total_tokens ?? null
      } : null,
      content: typeof content === "string" ? content : "",
      finishReason: payload?.choices?.[0]?.finish_reason || null,
      hasChoices: Array.isArray(payload?.choices) && payload.choices.length > 0
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, error: "DEEPSEEK_REQUEST_TIMEOUT" };
    }
    return { ok: false, error: "DEEPSEEK_REQUEST_FAILED" };
  } finally {
    clearTimeout(timeout);
  }
}
