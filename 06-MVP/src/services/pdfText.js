import { readFile } from "node:fs/promises";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const HAN_RE = new RegExp("[\\u3400-\\u4DBF\\u4E00-\\u9FFF]", "g");

export function describePdfError(error) {
  const name = error?.name || "";
  if (name === "PasswordException") {
    return { code: "PDF_ENCRYPTED", message: "PDF 已加密，无法提取文本。" };
  }
  if (name === "InvalidPDFException" || name === "MissingPDFException") {
    return { code: "PDF_INVALID", message: "PDF 损坏或无法读取。" };
  }
  return { code: "PDF_EXTRACT_FAILED", message: "PDF 文本提取失败。" };
}

/**
 * 只做本地逐页文本提取；不判断中文比例、不写日志、不返回全文给调用方以外的地方。
 */
export async function extractPdfPages(filePath) {
  let data;
  try {
    data = new Uint8Array(await readFile(filePath));
  } catch (error) {
    if (error?.code === "ENOENT") {
      const missing = new Error("原始 PDF 不存在。");
      missing.code = "PDF_NOT_FOUND";
      throw missing;
    }
    throw error;
  }

  const loadingTask = getDocument({
    data,
    isEvalSupported: false,
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0
  });

  try {
    const doc = await loadingTask.promise;
    const pages = [];
    let nonEmptyChars = 0;
    let hanChars = 0;

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items.map(item => item.str || "").join("");
      const pageNonEmptyChars = text.replace(/\s+/g, "").length;
      const pageHanChars = (text.match(HAN_RE) || []).length;
      nonEmptyChars += pageNonEmptyChars;
      hanChars += pageHanChars;
      pages.push({
        page: pageNumber,
        text,
        nonEmptyChars: pageNonEmptyChars,
        hanChars: pageHanChars
      });
    }

    return {
      pageCount: doc.numPages,
      pages,
      nonEmptyChars,
      hanChars
    };
  } catch (error) {
    const described = describePdfError(error);
    const wrapped = new Error(described.message);
    wrapped.code = described.code;
    throw wrapped;
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
