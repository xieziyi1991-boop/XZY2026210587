import test from "node:test";
import assert from "node:assert/strict";

import {
  EVIDENCE_TEXT_ERRORS,
  matchEvidenceQuote
} from "../src/services/evidenceText.js";
import {
  GAP_VALIDATION_ERRORS,
  validateGapCandidate
} from "../src/services/gapValidation.js";
import {
  OFFLINE_FLOW_ERRORS,
  prepareEvidenceCardInputs,
  validateEvidenceCardBatch,
  validateGapAnalysisResult
} from "../src/services/offlineAnalysisFlow.js";
import {
  evidenceCardSchema,
  gapAnalysisResultSchema
} from "../src/services/analysisSchemas.js";
import { buildMockAnalysis } from "../src/services/mockAnalysis.js";
import { areTopicReferencesAllowed } from "../src/services/realTopics.js";

const corpus = {
  fullTextDocuments: [
    {
      documentId: "fixture-doc-a",
      displayName: "fixture A",
      doi: "10.1000/fixture-a",
      title: "Fixture A",
      year: 2020,
      evidenceStrength: "full",
      pages: [
        {
          page: 1,
          text: "虚构研究指出样本有限，需要更多长期跟踪。第二句用于上下文。"
        }
      ]
    },
    {
      documentId: "fixture-doc-b",
      displayName: "fixture B",
      doi: "10.1000/fixture-b",
      title: "Fixture B",
      year: 2021,
      evidenceStrength: "full",
      pages: [
        {
          page: 1,
          text: "另一项虚构研究未发现显著差异。"
        }
      ]
    }
  ],
  abstractDocuments: []
};

const unidentifiedCorpus = {
  fullTextDocuments: [
    {
      documentId: "fixture-pdf-1",
      displayName: "fixture PDF 1",
      pages: [{ page: 1, text: "第一份无书目信息虚构片段。" }]
    },
    {
      documentId: "fixture-pdf-2",
      displayName: "fixture PDF 2",
      pages: [{ page: 1, text: "第二份无书目信息虚构片段。" }]
    }
  ],
  abstractDocuments: []
};

const card = {
  documentId: "fixture-doc-a",
  claims: [
    {
      statement: "样本有限",
      quote: "样本有限",
      page: 1
    }
  ],
  methods: [],
  samples: [],
  contexts: [],
  authorLimitations: [],
  futureDirections: []
};

const gap = {
  type: "B",
  description: "虚构结论存在差异",
  reasoning: "两项虚构研究给出不同结论。",
  confidence: "high",
  evidence: [
    {
      documentId: "fixture-doc-a",
      page: 1,
      quote: "样本有限",
      supportType: "direct"
    },
    {
      documentId: "fixture-doc-b",
      page: 1,
      quote: "未发现显著差异",
      supportType: "direct"
    }
  ]
};

test("evidence quote matches uniquely and returns original positions", () => {
  const result = matchEvidenceQuote(
    "前文。样本有限，需要更多长期跟踪。后文。",
    "样本有限，需要更多长期跟踪"
  );
  assert.equal(result.ok, true);
  assert.equal(result.quote, "样本有限，需要更多长期跟踪");
  assert.equal(result.start, 3);
  assert.equal(result.end, 16);
});

test("evidence quote rejects multiple and whole-page matches", () => {
  assert.equal(
    matchEvidenceQuote("重复短语。重复短语。", "重复短语").error,
    EVIDENCE_TEXT_ERRORS.MULTIPLE_MATCHES
  );
  assert.equal(
    matchEvidenceQuote("只有这一整页内容。", "只有这一整页内容。").error,
    EVIDENCE_TEXT_ERRORS.WHOLE_PAGE
  );
});

test("evidence card batch isolates a failed card and records cause", () => {
  const invalidCard = {
    ...card,
    documentId: "fixture-doc-b",
    claims: [{ statement: "不存在", quote: "不存在的原文", page: 1 }]
  };
  const result = validateEvidenceCardBatch(corpus, [card, invalidCard]);
  assert.equal(result.ok, true);
  assert.equal(result.summary.validCards, 1);
  assert.equal(result.summary.failedCards, 1);
  const failure = result.failures.find(item => item.documentId === "fixture-doc-b");
  assert.equal(failure.error, OFFLINE_FLOW_ERRORS.EVIDENCE_INVALID);
  assert.equal(failure.cause, EVIDENCE_TEXT_ERRORS.NO_MATCH);
});

test("unidentified PDF evidence fails closed with identity cause", () => {
  const unidentifiedGap = {
    ...gap,
    type: "A",
    evidence: [
      {
        documentId: "fixture-pdf-1",
        page: 1,
        quote: "无书目信息",
        supportType: "direct"
      },
      {
        documentId: "fixture-pdf-2",
        page: 1,
        quote: "无书目信息",
        supportType: "direct"
      }
    ]
  };
  const result = validateGapAnalysisResult(unidentifiedCorpus, {
    formalGaps: [unidentifiedGap],
    clues: []
  });
  assert.equal(result.ok, true);
  assert.equal(result.formalGaps.length, 0);
  assert.equal(result.summary.failedFormalGaps, 1);
  assert.equal(result.failures[0].error, OFFLINE_FLOW_ERRORS.GAP_INVALID);
  assert.equal(result.failures[0].cause, GAP_VALIDATION_ERRORS.IDENTITY_UNCONFIRMED);
});

test("valid formal gap returns normalized structure and clue remains separate", () => {
  const result = validateGapAnalysisResult(corpus, {
    formalGaps: [gap],
    clues: [
      {
        type: "F",
        description: "虚构线索",
        reasoning: "没有直接文献依据。",
        verificationSuggestion: "继续检索。"
      }
    ]
  });
  assert.equal(result.ok, true);
  assert.equal(result.formalGaps.length, 1);
  assert.equal(result.clues.length, 1);
  assert.equal(result.failures.length, 0);
});

test("evidence card stage input contains no full text", () => {
  const result = prepareEvidenceCardInputs(corpus);
  assert.equal(result.ok, true);
  assert.equal(result.stageInput.documents.length, 2);
  for (const document of result.stageInput.documents) {
    assert.equal(document.textIncluded, false);
    assert.equal("pages" in document, false);
    assert.equal("abstractText" in document, false);
  }
});

test("schemas reject unknown fields", () => {
  assert.equal(evidenceCardSchema.safeParse({ ...card, unexpected: true }).success, false);
  assert.equal(
    gapAnalysisResultSchema.safeParse({
      formalGaps: [gap],
      clues: [],
      unexpected: true
    }).success,
    false
  );
});

test("topic references require exact allowed display names", () => {
  const allowed = new Set([
    "fixture A.pdf",
    "fixture B.pdf"
  ]);
  assert.equal(areTopicReferencesAllowed(["fixture A.pdf"], allowed), true);
  assert.equal(areTopicReferencesAllowed(["fixture A"], allowed), false);
  assert.equal(areTopicReferencesAllowed(["Fixture A.pdf"], allowed), false);
  assert.equal(areTopicReferencesAllowed(["unselected.pdf"], allowed), false);
});

test("mock analysis remains synthetic and keeps expected counts", () => {
  const normal = buildMockAnalysis("normal");
  const few = buildMockAnalysis("few");
  const none = buildMockAnalysis("none");
  assert.equal(normal.mode, "mock");
  assert.equal(normal.gaps.length, 4);
  assert.equal(normal.clues.length, 1);
  assert.equal(few.gaps.length, 2);
  assert.equal(none.gaps.length, 0);
});
