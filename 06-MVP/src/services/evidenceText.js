const WHITESPACE_RE = /\s/u;
const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

export const EVIDENCE_PUNCTUATION_VARIANTS = Object.freeze({
  "，": ",",
  "。": ".",
  "、": ",",
  "；": ";",
  "：": ":",
  "？": "?",
  "！": "!",
  "（": "(",
  "）": ")",
  "【": "[",
  "】": "]",
  "“": "\"",
  "”": "\"",
  "‘": "'",
  "’": "'",
  "～": "~"
});

const PUNCTUATION_MAP = new Map(Object.entries(EVIDENCE_PUNCTUATION_VARIANTS));

export const EVIDENCE_TEXT_ERRORS = Object.freeze({
  INVALID_INPUT: "EVIDENCE_TEXT_INVALID_INPUT",
  EMPTY_QUOTE: "EVIDENCE_TEXT_EMPTY_QUOTE",
  NO_MATCH: "EVIDENCE_TEXT_NO_MATCH",
  MULTIPLE_MATCHES: "EVIDENCE_TEXT_MULTIPLE_MATCHES",
  WHOLE_PAGE: "EVIDENCE_TEXT_WHOLE_PAGE"
});

function failure(error) {
  return { ok: false, error };
}

function isWhitespace(char) {
  return WHITESPACE_RE.test(char);
}

/**
 * 构建用于匹配的 NFC 文本，同时保留每个规范化字符对应的原始字符范围。
 * 原始位置使用 Unicode code point 下标，end 为不包含端点的终点。
 */
function buildNormalizedPage(text) {
  const originalChars = Array.from(text);
  const baseUnits = [];
  let index = 0;

  while (index < originalChars.length) {
    const char = originalChars[index];

    if (isWhitespace(char)) {
      const start = index;
      index += 1;
      while (index < originalChars.length && isWhitespace(originalChars[index])) {
        index += 1;
      }
      baseUnits.push({ char: " ", start, end: index });
      continue;
    }

    const mapped = PUNCTUATION_MAP.get(char) || char;
    baseUnits.push({ char: mapped, start: index, end: index + 1 });
    index += 1;
  }

  const baseText = baseUnits.map(unit => unit.char).join("");
  const cpIndexByUtf16 = new Map();
  let utf16Offset = 0;
  for (let i = 0; i < baseUnits.length; i += 1) {
    cpIndexByUtf16.set(utf16Offset, i);
    utf16Offset += baseUnits[i].char.length;
  }
  cpIndexByUtf16.set(utf16Offset, baseUnits.length);

  const units = [];
  for (const part of graphemeSegmenter.segment(baseText)) {
    const startCp = cpIndexByUtf16.get(part.index);
    const segmentChars = Array.from(part.segment);
    const endCp = startCp + segmentChars.length;
    const start = baseUnits[startCp].start;
    const end = baseUnits[endCp - 1].end;

    for (const char of Array.from(part.segment.normalize("NFC"))) {
      units.push({ char, start, end });
    }
  }

  return {
    originalChars,
    units
  };
}

function normalizeText(text) {
  return buildNormalizedPage(text).units.map(unit => unit.char).join("");
}

/**
 * 在原始页文本中寻找唯一候选引文。
 *
 * - 归一化只用于匹配：统一空白、NFC、有限的中英文标点变体映射。
 * - 返回的 quote 是原始页文本中的片段。
 * - start/end 是原始页文本的 Unicode code point 下标，end 不包含。
 * - 无匹配、多匹配或覆盖整页时返回固定错误类别，不猜测位置。
 */
export function matchEvidenceQuote(pageText, candidateQuote) {
  if (typeof pageText !== "string" || typeof candidateQuote !== "string") {
    return failure(EVIDENCE_TEXT_ERRORS.INVALID_INPUT);
  }

  const page = buildNormalizedPage(pageText);
  const normalizedQuote = normalizeText(candidateQuote);
  if (!normalizedQuote) {
    return failure(EVIDENCE_TEXT_ERRORS.EMPTY_QUOTE);
  }

  const pageChars = page.units.map(unit => unit.char);
  const quoteChars = Array.from(normalizedQuote);
  if (quoteChars.length > pageChars.length) {
    return failure(EVIDENCE_TEXT_ERRORS.NO_MATCH);
  }

  const matches = [];
  const lastStart = pageChars.length - quoteChars.length;
  for (let start = 0; start <= lastStart; start += 1) {
    let matched = true;
    for (let offset = 0; offset < quoteChars.length; offset += 1) {
      if (pageChars[start + offset] !== quoteChars[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) matches.push(start);
  }

  if (matches.length === 0) {
    return failure(EVIDENCE_TEXT_ERRORS.NO_MATCH);
  }
  if (matches.length > 1) {
    return failure(EVIDENCE_TEXT_ERRORS.MULTIPLE_MATCHES);
  }

  const matchStart = matches[0];
  const matchEnd = matchStart + quoteChars.length;
  const start = page.units[matchStart].start;
  const end = page.units[matchEnd - 1].end;

  const firstContent = page.units.findIndex(unit => !isWhitespace(unit.char));
  const lastContent = page.units.findLastIndex(unit => !isWhitespace(unit.char));

  if (firstContent < 0
    || (matchStart <= firstContent && matchEnd - 1 >= lastContent)) {
    return failure(EVIDENCE_TEXT_ERRORS.WHOLE_PAGE);
  }

  return {
    ok: true,
    quote: page.originalChars.slice(start, end).join(""),
    start,
    end
  };
}
