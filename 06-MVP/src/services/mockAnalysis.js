import { topicCardsSchema } from "./analysisSchemas.js";
import {
  prepareEvidenceCardInputs,
  validateEvidenceCardBatch,
  validateGapAnalysisResult
} from "./offlineAnalysisFlow.js";

const MOCK_CORPUS = Object.freeze({
  fullTextDocuments: [
    {
      documentId: "mock-doc-bim-large",
      displayName: "01_BIM协同管理在大型公共项目中的应用.pdf",
      doi: "10.9999/mock-bim-large",
      title: "大型公共项目中的 BIM 协同管理",
      year: 2022,
      pages: [
        {
          page: 6,
          text: "研究发现：BIM 投入与大型项目成本绩效呈显著正相关，但该结论仍需在其他项目类型中验证。"
        },
        {
          page: 8,
          text: "现有研究多以大型公共项目为样本，缺少对中小型施工企业项目层的长期跟踪。"
        }
      ]
    },
    {
      documentId: "mock-doc-prefab-cost",
      displayName: "03_装配式建筑成本管理研究.pdf",
      doi: "10.9999/mock-prefab-cost",
      title: "装配式建筑项目成本管理研究",
      year: 2023,
      pages: [
        {
          page: 6,
          text: "样本企业规模以特级、一级资质为主，中小施工企业在研究样本中的占比不足。"
        }
      ]
    },
    {
      documentId: "mock-doc-project-risk",
      displayName: "04_工程项目风险预警研究.pdf",
      doi: "10.9999/mock-project-risk",
      title: "工程项目风险预警与成本绩效研究",
      year: 2024,
      pages: [
        {
          page: 11,
          text: "在中小项目样本中，BIM 投入与成本绩效未发现显著正相关。"
        }
      ]
    },
    {
      documentId: "mock-doc-green",
      displayName: "05_绿色施工评价体系研究.pdf",
      doi: "10.9999/mock-green",
      title: "绿色施工评价体系研究",
      year: 2021,
      pages: [
        {
          page: 4,
          text: "本文采用横截面问卷，难以识别施工阶段绿色投入的长期效应。"
        }
      ]
    }
  ],
  abstractDocuments: [
    {
      documentId: "mock-doc-smart-construction",
      displayName: "02_智能建造技术采纳研究.pdf",
      doi: "10.9999/mock-smart-construction",
      title: "大型企业智能建造技术采纳研究",
      year: 2025,
      abstractText: "本研究旨在探讨智能建造技术的组织采纳。本文聚焦大型企业智能建造技术采纳，未讨论中小施工企业的组织条件。研究结果显示组织支持具有重要作用。"
    }
  ]
});

const MOCK_EVIDENCE_CARDS = [
  {
    documentId: "mock-doc-bim-large",
    claims: [
      {
        statement: "大型项目样本中的 BIM 投入与成本绩效呈正相关。",
        page: 6,
        quote: "BIM 投入与大型项目成本绩效呈显著正相关"
      }
    ],
    methods: [],
    samples: [],
    contexts: [],
    authorLimitations: [],
    futureDirections: [
      {
        statement: "研究指出样本集中于大型公共项目，长期跟踪不足。",
        page: 8,
        quote: "现有研究多以大型公共项目为样本，缺少对中小型施工企业项目层的长期跟踪"
      }
    ]
  },
  {
    documentId: "mock-doc-prefab-cost",
    claims: [],
    methods: [],
    samples: [
      {
        statement: "样本中的中小施工企业占比较低。",
        page: 6,
        quote: "中小施工企业在研究样本中的占比不足"
      }
    ],
    contexts: [],
    authorLimitations: [],
    futureDirections: []
  },
  {
    documentId: "mock-doc-project-risk",
    claims: [
      {
        statement: "中小项目样本中未发现 BIM 投入与成本绩效显著正相关。",
        page: 11,
        quote: "BIM 投入与成本绩效未发现显著正相关"
      }
    ],
    methods: [],
    samples: [],
    contexts: [],
    authorLimitations: [],
    futureDirections: []
  },
  {
    documentId: "mock-doc-green",
    claims: [],
    methods: [
      {
        statement: "研究采用横截面问卷。",
        page: 4,
        quote: "本文采用横截面问卷"
      }
    ],
    samples: [],
    contexts: [],
    authorLimitations: [
      {
        statement: "横截面设计难以识别长期效应。",
        page: 4,
        quote: "难以识别施工阶段绿色投入的长期效应"
      }
    ],
    futureDirections: []
  },
  {
    documentId: "mock-doc-smart-construction",
    claims: [],
    methods: [],
    samples: [],
    contexts: [
      {
        statement: "摘要聚焦大型企业，未讨论中小企业组织条件。",
        page: "摘要",
        quote: "未讨论中小施工企业的组织条件"
      }
    ],
    authorLimitations: [],
    futureDirections: []
  }
];

const MOCK_GAP_CANDIDATES = [
  {
    type: "A",
    description: "中小施工企业 BIM 协同研究缺少项目层长期跟踪",
    reasoning: "样本集中于大型公共项目的证据与中小企业样本不足的证据共同提示研究对象和跟踪周期存在空白。",
    confidence: "high",
    evidence: [
      {
        documentId: "mock-doc-bim-large",
        page: 8,
        quote: "现有研究多以大型公共项目为样本，缺少对中小型施工企业项目层的长期跟踪",
        supportType: "direct"
      },
      {
        documentId: "mock-doc-prefab-cost",
        page: 6,
        quote: "中小施工企业在研究样本中的占比不足",
        supportType: "indirect"
      }
    ]
  },
  {
    type: "B",
    description: "BIM 投入与项目成本绩效的研究结论存在差异",
    reasoning: "一项研究报告大型项目中呈显著正相关，另一项研究在中小项目样本中未发现显著正相关；该差异可能与项目情境有关。",
    confidence: "high",
    evidence: [
      {
        documentId: "mock-doc-bim-large",
        page: 6,
        quote: "BIM 投入与大型项目成本绩效呈显著正相关",
        supportType: "direct"
      },
      {
        documentId: "mock-doc-project-risk",
        page: 11,
        quote: "BIM 投入与成本绩效未发现显著正相关",
        supportType: "direct"
      }
    ]
  },
  {
    type: "C",
    description: "绿色施工评价研究的横截面设计难以解释长期效应",
    reasoning: "该文献明确指出横截面问卷无法识别绿色投入的长期效应，可作为方法与数据局限的示例。",
    confidence: "high",
    evidence: [
      {
        documentId: "mock-doc-green",
        page: 4,
        quote: "本文采用横截面问卷，难以识别施工阶段绿色投入的长期效应",
        supportType: "direct"
      }
    ]
  },
  {
    type: "E",
    description: "中小施工企业智能建造政策响应仍缺少讨论",
    reasoning: "现有摘要聚焦大型企业，未讨论中小施工企业组织条件；该线索仅有摘要依据，结论范围有限。",
    confidence: "high",
    evidence: [
      {
        documentId: "mock-doc-smart-construction",
        page: "摘要",
        quote: "未讨论中小施工企业的组织条件",
        supportType: "direct"
      }
    ]
  }
];

const MOCK_CLUES = [
  {
    type: "F",
    description: "智能建造技术采纳与中小施工企业组织能力之间的关系可能值得进一步检索。",
    reasoning: "这是基于示例材料的模型式推断，当前没有可定位的直接文献证据。",
    verificationSuggestion: "补充检索中小施工企业智能建造采纳研究，并与导师确认研究范围。"
  }
];

const GAP_TITLES = [
  "中小企业 BIM 协同的长期跟踪不足",
  "BIM 投入与成本绩效的结论差异",
  "绿色施工评价的长期效应证据不足",
  "智能建造政策的中小企业情境研究不足"
];

const CONFIDENCE_LABELS = Object.freeze({ high: "高", medium: "中", low: "低" });

function findDocument(corpus, documentId) {
  return corpus.fullTextDocuments.find(item => item.documentId === documentId)
    || corpus.abstractDocuments.find(item => item.documentId === documentId)
    || null;
}

function failFixture() {
  const error = new Error("固定模拟分析数据未通过内部校验。");
  error.code = "MOCK_ANALYSIS_FIXTURE_INVALID";
  return error;
}

export function buildMockAnalysis(scenario = "normal") {
  if (!new Set(["normal", "few", "none"]).has(scenario)) {
    const error = new Error("模拟场景无效。");
    error.code = "MOCK_ANALYSIS_INVALID_SCENARIO";
    throw error;
  }

  const prepared = prepareEvidenceCardInputs(MOCK_CORPUS);
  if (!prepared.ok
    || prepared.stageInput.summary.documentCount
      !== MOCK_CORPUS.fullTextDocuments.length + MOCK_CORPUS.abstractDocuments.length) {
    throw failFixture();
  }

  const cardValidation = validateEvidenceCardBatch(MOCK_CORPUS, MOCK_EVIDENCE_CARDS);
  if (!cardValidation.ok
    || cardValidation.summary.failedCards !== 0
    || cardValidation.summary.validCards !== MOCK_EVIDENCE_CARDS.length) {
    throw failFixture();
  }

  const rawResult = {
    formalGaps: scenario === "none"
      ? []
      : scenario === "few"
        ? MOCK_GAP_CANDIDATES.slice(0, 2)
        : MOCK_GAP_CANDIDATES,
    clues: MOCK_CLUES
  };
  const gapValidation = validateGapAnalysisResult(MOCK_CORPUS, rawResult);
  if (!gapValidation.ok
    || gapValidation.summary.failedFormalGaps !== 0
    || gapValidation.summary.failedClues !== 0
    || gapValidation.formalGaps.length !== rawResult.formalGaps.length
    || gapValidation.clues.length !== rawResult.clues.length) {
    throw failFixture();
  }

  const gaps = gapValidation.formalGaps.map((checkedGap, index) => {
    const strengthKinds = new Set(checkedGap.evidence.map(item => item.evidenceStrength));
    const strength = strengthKinds.size > 1
      ? "全文/仅摘要"
      : strengthKinds.has("abstract") ? "仅摘要" : "全文";

    return {
      id: `G-${String(index + 1).padStart(2, "0")}`,
      title: GAP_TITLES[index],
      type: checkedGap.type,
      description: checkedGap.description,
      reasoning: checkedGap.reasoning,
      confidence: CONFIDENCE_LABELS[checkedGap.confidence],
      strength,
      evidence: checkedGap.evidence.map((item, evidenceIndex) => {
        const document = findDocument(MOCK_CORPUS, item.documentId);
        return {
          doc: document.displayName,
          loc: item.page === "摘要" ? "摘要" : `第 ${item.page} 页`,
          quote: item.quote,
          side: checkedGap.type === "B"
            ? (evidenceIndex === 0 ? "文献 A 的结论" : "文献 B 的结论")
            : undefined
        };
      })
    };
  });

  const clues = gapValidation.clues.map((checkedClue, index) => ({
    ...checkedClue,
    id: `F-${String(index + 1).padStart(2, "0")}`,
    verificationSuggestion: rawResult.clues[index].verificationSuggestion
  }));

  return {
    mode: "mock",
    disclaimer: "固定模拟夹具：本报告不基于当前上传的 PDF 或 DOI 文献，不代表真实文献分析。",
    corpusDocumentCount: MOCK_CORPUS.fullTextDocuments.length + MOCK_CORPUS.abstractDocuments.length,
    evidenceCardCount: cardValidation.cards.length,
    verifiedEvidenceCount: cardValidation.summary.verifiedEvidenceCount,
    gaps,
    clues
  };
}

const TOPIC_BLUEPRINTS = Object.freeze({
  "G-01": {
    name: "中小施工企业 BIM 协同的纵向案例研究",
    question: "在中小施工企业项目层，BIM 协同如何影响成本与进度绩效，并能否在中长期持续？",
    innovation: "将研究对象从大型公共项目扩展到中小施工企业，并关注协同效果的时间变化。",
    method: "选择 2–3 家企业开展纵向多案例研究，结合项目文档、成本记录与半结构访谈。",
    contribution: "补充中小施工企业项目层 BIM 协同的情境化证据。",
    risks: "企业样本和长期数据可能难以获取；可改用已完工项目的回顾性资料。",
    verificationSuggestion: "补充检索中小施工企业 BIM 长期跟踪研究，并与导师确认企业案例来源。"
  },
  "G-02": {
    name: "BIM 投入与成本绩效差异的情境因素研究",
    question: "项目规模和组织条件如何影响 BIM 投入与成本绩效之间的关系？",
    innovation: "从判断 BIM 是否有效转向识别不同研究结论产生的项目情境。",
    method: "比较不同规模项目的案例与问卷资料，并用访谈解释差异。",
    contribution: "为不同项目情境下的 BIM 投入决策提供更细化的证据。",
    risks: "不同研究的测量口径可能不一致；可先限定同一项目类型与绩效指标。",
    verificationSuggestion: "核对两类研究的项目规模、样本和绩效指标后再确定比较范围。"
  },
  "G-03": {
    name: "绿色施工投入长期效应的阶段性研究",
    question: "施工阶段绿色投入如何影响成本、进度与环境绩效的长期变化？",
    innovation: "用项目阶段和时间维度补充横截面评价的观察范围。",
    method: "选取 1–2 个项目开展阶段性资料分析，并访谈项目管理人员。",
    contribution: "形成适用于项目阶段比较的绿色投入与绩效分析框架。",
    risks: "连续数据可能缺失；可先开展回顾性文档分析并明确资料边界。",
    verificationSuggestion: "与导师确认可获取的项目记录、时间跨度和评价指标。"
  },
  "G-04": {
    name: "智能建造政策在中小施工企业的组织响应研究",
    question: "中小施工企业如何理解并回应智能建造相关政策与技术要求？",
    innovation: "将智能建造研究的观察对象扩展到中小企业组织条件。",
    method: "结合政策文本分析与企业访谈，比较不同企业的准备度和实际行动。",
    contribution: "补充智能建造政策落地的中小企业情境证据。",
    risks: "政策实践可能仍在变化；可限定政策范围和访谈时间。",
    verificationSuggestion: "先确认政策文件范围、企业样本来源和导师认可的研究边界。"
  }
});

function buildTopic(gap, index, constraints, alternative = false) {
  const blueprint = TOPIC_BLUEPRINTS[gap.id];
  const number = index + 1;
  return {
    id: `T-${String(number).padStart(2, "0")}`,
    gapId: gap.id,
    name: alternative ? `${blueprint.name}（替代方法路径）` : blueprint.name,
    question: blueprint.question,
    innovation: blueprint.innovation,
    method: alternative
      ? `先采用可获取的项目文档与 ${constraints.method || "半结构访谈"}开展探索性研究，再按资料情况决定是否扩展样本。`
      : blueprint.method,
    feasibility: {
      data: constraints.dataCase,
      time: constraints.time,
      interest: constraints.interest
    },
    contribution: blueprint.contribution,
    risks: blueprint.risks,
    verificationSuggestion: blueprint.verificationSuggestion,
    references: [...new Set(gap.evidence.map(item => item.doc))]
  };
}

export function buildMockTopics(gapIds, constraints) {
  if (!Array.isArray(gapIds) || gapIds.length < 1 || gapIds.length > 3
    || gapIds.some(id => typeof id !== "string")
    || new Set(gapIds).size !== gapIds.length) {
    const error = new Error("请选择 1–3 条有效的正式缺口。");
    error.code = "MOCK_TOPICS_INVALID_SELECTION";
    throw error;
  }
  if (!constraints || typeof constraints !== "object"
    || [constraints.interest, constraints.dataCase, constraints.time]
      .some(value => typeof value !== "string" || !value.trim())) {
    const error = new Error("兴趣方向、可获取的数据/案例和可用时间不能为空。");
    error.code = "MOCK_TOPICS_INVALID_CONSTRAINTS";
    throw error;
  }

  const allGaps = buildMockAnalysis("normal").gaps;
  const allSelectedGaps = gapIds.map(id => allGaps.find(gap => gap.id === id));
  if (allSelectedGaps.some(gap => !gap)) {
    const error = new Error("选择中包含无效或非正式缺口。");
    error.code = "MOCK_TOPICS_INVALID_SELECTION";
    throw error;
  }

  const selectedGaps = allSelectedGaps;
  const topics = selectedGaps.map((gap, index) => buildTopic(gap, index, constraints));
  if (topics.length === 1) {
    topics.push(buildTopic(selectedGaps[0], 1, constraints, true));
  }
  return topicCardsSchema.parse(topics);
}
