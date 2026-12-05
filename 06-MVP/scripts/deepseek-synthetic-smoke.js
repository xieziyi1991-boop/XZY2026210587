import { callDeepSeekChat } from "../src/services/deepseekClient.js";

const SYNTHETIC_PAPER_EXCERPT = [
  "虚构研究片段：某沿海城市一项虚构的装配式学校项目采用了预制叠合板和模块化围护体系。",
  "研究仅跟踪该项目一个建设周期，作者在虚构结论中指出，样本尚未覆盖三四线城市的同类项目，也缺少使用后的长期成本记录。",
  "以上文字为合成示例，不对应任何真实论文、项目或企业。"
].join("");

const SYNTHETIC_TASK = [
  "只依据下面这段虚构论文片段完成一个虚构证据卡任务。",
  "不要联网，不要补充外部文献，不要引用真实论文。",
  "请返回一个最小 JSON 对象，包含 documentId（固定为 synthetic-doc-001）、claims 数组（一项）、",
  "claims[0] 包含 statement、quote、page（固定为 1）。",
  "quote 必须逐字来自虚构片段。",
  "",
  "虚构片段：",
  SYNTHETIC_PAPER_EXCERPT
].join("\n");

async function main() {
  if (!process.env.DEEPSEEK_API_KEY) {
    console.error("CALL_STATUS=stopped");
    console.error("ERROR=DEEPSEEK_API_KEY_MISSING");
    process.exitCode = 2;
    return;
  }

  const result = await callDeepSeekChat({
    apiKey: process.env.DEEPSEEK_API_KEY,
    messages: [
      {
        role: "system",
        content: "你是证据卡格式校验助手。只处理用户提供的虚构片段和虚构任务，不引入外部材料。"
      },
      {
        role: "user",
        content: SYNTHETIC_TASK
      }
    ],
    model: "deepseek-flash",
    maxTokens: 160
  });

  if (!result.ok) {
    console.error(`CALL_STATUS=failed`);
    console.error(`ERROR=${result.error}`);
    if (Number.isInteger(result.status)) {
      console.error(`HTTP_STATUS=${result.status}`);
    }
    process.exitCode = 1;
    return;
  }

  const usage = result.usage || {};
  console.log("CALL_STATUS=success");
  console.log(`HTTP_STATUS=${result.status}`);
  console.log(`PROMPT_TOKENS=${usage.prompt_tokens ?? "unknown"}`);
  console.log(`COMPLETION_TOKENS=${usage.completion_tokens ?? "unknown"}`);
  console.log(`TOTAL_TOKENS=${usage.total_tokens ?? "unknown"}`);
  console.log(`RESPONSE_CHOICES=${result.hasChoices ? "yes" : "no"}`);
}

main().catch(() => {
  console.error("CALL_STATUS=failed");
  console.error("ERROR=DEEPSEEK_SCRIPT_ERROR");
  process.exitCode = 1;
});
