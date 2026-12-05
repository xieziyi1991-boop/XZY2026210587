export const PROMPT_TEMPLATE_VERSION = "2026-12-05-draft";

/**
 * 逐篇证据卡提示词模板。
 *
 * 当前不接入任何模型调用。模板只包含合成示例和结构说明，
 * 不得把真实论文全文、摘要或未获准材料写入此文件。
 */
export const EVIDENCE_CARD_PROMPT = String.raw`你是建筑工程管理文献的证据抽取器。当前任务只处理服务端提供的候选文献内容，不要联网、不要补充文献、不要使用外部知识补写事实。

输入占位符：
{{CORPUS_JSON}}

对每一篇文献只生成一张证据卡。若输入没有某个类别，使用空数组。只返回一个 JSON 数组，不要 Markdown 代码围栏，不要解释。

每张卡必须严格使用：
{
  "documentId": "输入中的文献 ID",
  "claims": [],
  "methods": [],
  "samples": [],
  "contexts": [],
  "authorLimitations": [],
  "futureDirections": []
}

每个数组元素必须严格使用：
{
  "statement": "简短陈述",
  "quote": "输入原文中的连续片段",
  "page": 1
}

规则：
1. page 对全文文献使用输入中的整数页码；对仅摘要文献使用字符串 "摘要"。
2. quote 必须是输入对应页或摘要中唯一出现的连续原文片段，并包含足够上下文以保证唯一定位。
3. quote 不得改写、拼接、跨页、加省略号、覆盖整页或整段摘要；不得翻译。
4. 不要输出字符起止、evidenceStrength、evidenceLabel、文件路径、DOI 或本机元数据。
5. 不要输出 supportType；它不是证据卡的属性，只属于跨文献缺口的某条证据。
6. 没有证据的类别返回空数组，不要编造引文。
7. 保持紧凑：每个类别最多 2 条；statement 控制在 80 字以内，quote 控制在 200 字以内；只返回 JSON，不要解释。

合成格式示例（不是用户论文）：
[
  {
    "documentId": "synthetic-doc-001",
    "claims": [
      {
        "statement": "合成示例中的主要主张。",
        "quote": "合成示例主张原文",
        "page": 1
      }
    ],
    "methods": [],
    "samples": [],
    "contexts": [],
    "authorLimitations": [],
    "futureDirections": []
  }
]`;

/**
 * 跨文献缺口提示词模板。
 *
 * 只接收服务端已校验的证据卡；当前不接入任何模型调用。
 */
export const GAP_ANALYSIS_PROMPT = String.raw`你是建筑工程管理文献的跨文献缺口分析器。只依据服务端提供的证据卡归纳候选缺口；不要联网、不要补充文献、不要引入外部知识、不要编造引文。

输入占位符：
{{EVIDENCE_CARDS_JSON}}

输入证据卡格式：每张卡只有 documentId 和去重后的 evidence 数组；每个 evidence 条目包含 category、statement、page、quote。

只返回一个 JSON 对象，不要 Markdown 代码围栏，不要解释：
{
  "formalGaps": [],
  "clues": []
}

A–E 正式缺口的每条必须严格使用：
{
  "type": "A",
  "description": "缺口描述",
  "reasoning": "基于证据卡的推理说明",
  "confidence": "high",
  "evidence": [
    {
      "documentId": "证据卡中的文献 ID",
      "page": 1,
      "quote": "证据卡中的原文片段",
      "supportType": "direct"
    }
  ]
}

规则：
1. type 只能是 A、B、C、D、E。
2. confidence 只能是 high、medium、low。服务器会按直接/间接文献数和摘要限制重新计算上限。
3. evidence 至少一条，只能引用输入证据卡中存在的 documentId、page、quote。
4. evidence.quote 必须逐字复制对应证据卡中的 quote，不得改写、截断、拼接或跨页组合。
5. supportType 只能是 direct 或 indirect；它表示该引文对当前这个缺口的支持方式，不是证据卡的属性。
6. B 类必须有至少两篇可区分文献；无法确认两篇独立文献时不要生成 B 类正式缺口。
7. 仅摘要证据的 page 使用 "摘要"；置信度由服务端按规则处理。
8. 不要输出编号、目标数量、统计、失败记录、字符起止或 evidenceStrength。
9. 最多生成 5 条正式缺口候选；目标 3–5 条，证据不足时少输出，不要凑数。
10. 每条 description 控制在 120 字以内，reasoning 控制在 200 字以内，不要复述证据全文。
11. 每条缺口保留 1–2 条必要证据；B 类恰好保留两篇可区分文献的证据。不同缺口不得重复使用同一 quote。

F 类线索使用：
{
  "type": "F",
  "description": "待验证线索描述",
  "reasoning": "为什么值得继续检索",
  "verificationSuggestion": "建议补充检索或向导师确认的事项"
}

F 类规则：
1. 不得携带 evidence、supportType 或 confidence。
2. 必须标为无文献依据；不得混入 formalGaps。
3. F 类不能作为选题依据。
4. 最多返回 3 条 F 类线索，描述和理由保持简洁。

合成格式示例（不是用户论文）：
{
  "formalGaps": [
    {
      "type": "A",
      "description": "合成示例缺口",
      "reasoning": "两条合成证据共同提示该缺口。",
      "confidence": "medium",
      "evidence": [
        {
          "documentId": "synthetic-doc-001",
          "page": 1,
          "quote": "合成示例主张原文",
          "supportType": "direct"
        }
      ]
    }
  ],
  "clues": [
    {
      "type": "F",
      "description": "合成示例中值得继续检索的方向。",
      "reasoning": "当前示例没有可定位的直接证据。",
      "verificationSuggestion": "补充检索相关情境并确认边界。"
    }
  ]
}`;

/**
 * 真实选题卡提示词模板。
 *
 * 只接收用户勾选的正式缺口和研究约束，不接收全文或摘要全文。
 */
export const TOPIC_CARDS_PROMPT = String.raw`你是建筑工程管理选题卡生成器。只依据用户已勾选的正式缺口和研究约束生成候选选题卡，不要联网、不要补充文献、不要引用 F 类线索。

输入占位符：
SELECTED_GAPS_JSON = {{SELECTED_GAPS_JSON}}
CONSTRAINTS_JSON = {{CONSTRAINTS_JSON}}
ALLOWED_REFERENCES_JSON = {{ALLOWED_REFERENCES_JSON}}

只返回一个包含 2–3 张选题卡的 JSON 数组，不要 Markdown 代码围栏，不要解释。每张卡必须严格使用：
{
  "id": "T-01",
  "gapId": "所选正式缺口 ID",
  "name": "选题名称",
  "question": "一句话研究问题",
  "innovation": "相对本文献集的潜在创新点",
  "method": "研究思路与方法",
  "feasibility": {
    "data": "数据/案例条件",
    "time": "可用时间",
    "interest": "兴趣方向"
  },
  "contribution": "预期贡献",
  "risks": "风险与替代方案",
  "verificationSuggestion": "需进一步验证的事项",
  "references": ["所选缺口证据中的文献显示名"]
}

规则：
1. 只能使用 SELECTED_GAPS_JSON 中的正式缺口；不得使用 F 类线索。
2. gapId 必须来自所选缺口。
3. 每张卡的 feasibility 必须引用 CONSTRAINTS_JSON 中的数据/案例、时间和兴趣方向。
4. references 至少一项，且每个字符串必须逐字复制 ALLOWED_REFERENCES_JSON 中的某一项。
5. 不得改写文件名、去掉扩展名、使用论文标题、DOI、documentId、G 编号、[1] 或“文献一”等编号代替允许引用。
6. 只能引用所选缺口证据中的允许文献，不得引用未选文献或 F 类线索。
7. 不得输出全文、摘要全文、字符位置、supportType 或模型推理过程。
8. 不得为了凑数生成与所选缺口无关的卡片。`;

