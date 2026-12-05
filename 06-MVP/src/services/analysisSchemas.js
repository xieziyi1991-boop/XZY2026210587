import { z } from "zod";

const nonEmptyText = z.string().min(1);
const pageSchema = z.union([
  z.number().int().positive(),
  z.literal("摘要")
]);

/**
 * 证据卡中的单条引文。
 * 模型只提供陈述、原文引文和页码/摘要；起止位置和证据强度由服务端计算。
 */
export const evidenceCardItemSchema = z.object({
  statement: nonEmptyText,
  quote: nonEmptyText,
  page: pageSchema
}).strict();

const evidenceCardCategorySchema = z.array(evidenceCardItemSchema);

/**
 * 每篇文献一张证据卡。六类条目均必须存在，但允许为空数组。
 * 不包含字符起止、evidenceStrength、文件路径等本机元数据。
 */
export const evidenceCardSchema = z.object({
  documentId: nonEmptyText,
  claims: evidenceCardCategorySchema,
  methods: evidenceCardCategorySchema,
  samples: evidenceCardCategorySchema,
  contexts: evidenceCardCategorySchema,
  authorLimitations: evidenceCardCategorySchema,
  futureDirections: evidenceCardCategorySchema
}).strict();

/**
 * 证据抽取阶段的输出。每篇文献最多一张卡。
 */
export const evidenceCardsSchema = z.array(evidenceCardSchema).refine(
  cards => new Set(cards.map(card => card.documentId)).size === cards.length,
  { message: "每篇文献只能有一张证据卡。" }
);

const supportTypeSchema = z.enum(["direct", "indirect"]);
const confidenceSchema = z.enum(["high", "medium", "low"]);
const formalTypeSchema = z.enum(["A", "B", "C", "D", "E"]);

/**
 * 正式缺口中的一条证据。
 * supportType 表示该证据对当前缺口的支持方式，不是逐篇证据卡的属性。
 * 字符起止和 evidenceStrength 由服务端根据页码/摘要和语料计算。
 */
export const gapEvidenceSchema = z.object({
  documentId: nonEmptyText,
  page: pageSchema,
  quote: nonEmptyText,
  supportType: supportTypeSchema
}).strict();

/**
 * A–E 正式缺口。证据列表至少一条；B 类的多文献要求由服务端校验。
 */
export const formalGapSchema = z.object({
  type: formalTypeSchema,
  description: nonEmptyText,
  reasoning: nonEmptyText,
  confidence: confidenceSchema,
  evidence: z.array(gapEvidenceSchema).min(1)
}).strict();

/**
 * F 类待验证线索。严格禁止文献证据、置信度和 supportType。
 */
export const gapClueSchema = z.object({
  type: z.literal("F"),
  description: nonEmptyText,
  reasoning: nonEmptyText,
  verificationSuggestion: nonEmptyText
}).strict();

/**
 * 跨文献缺口归纳阶段的输出。
 * 目标数量、统计和失败记录由服务端计算，不属于模型输出。
 */
export const gapAnalysisResultSchema = z.object({
  formalGaps: z.array(formalGapSchema),
  clues: z.array(gapClueSchema)
}).strict();

const topicFeasibilitySchema = z.object({
  data: nonEmptyText,
  time: nonEmptyText,
  interest: nonEmptyText
}).strict();

/**
 * 一张模拟/模型生成的候选选题卡。服务器还需检查 gapId 属于用户勾选项。
 */
export const topicCardSchema = z.object({
  id: nonEmptyText,
  gapId: nonEmptyText,
  name: nonEmptyText,
  question: nonEmptyText,
  innovation: nonEmptyText,
  method: nonEmptyText,
  feasibility: topicFeasibilitySchema,
  contribution: nonEmptyText,
  risks: nonEmptyText,
  verificationSuggestion: nonEmptyText,
  references: z.array(nonEmptyText).min(1)
}).strict();

export const topicCardsSchema = z.array(topicCardSchema).min(2).max(3);

export const demoExportTextSchema = z.object({
  text: z.string().trim().min(1).max(12000)
}).strict();

export const mockAnalysisRequestSchema = z.object({
  scenario: z.enum(["normal", "few", "none"])
}).strict();

export const mockTopicsRequestSchema = z.object({
  gapIds: z.array(nonEmptyText).min(1).max(3),
  constraints: z.object({
    interest: nonEmptyText,
    dataCase: nonEmptyText,
    time: nonEmptyText,
    mentor: z.string().optional(),
    method: z.string().optional()
  }).strict()
}).strict();
