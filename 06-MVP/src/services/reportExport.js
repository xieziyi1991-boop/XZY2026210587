import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";

function paragraphForLine(line) {
  if (line.startsWith("### ")) {
    return new Paragraph({ text: line.slice(4), heading: HeadingLevel.HEADING_3 });
  }
  if (line.startsWith("## ")) {
    return new Paragraph({ text: line.slice(3), heading: HeadingLevel.HEADING_2 });
  }
  if (line.startsWith("# ")) {
    return new Paragraph({ text: line.slice(2), heading: HeadingLevel.HEADING_1 });
  }
  if (line.startsWith("- ")) {
    return new Paragraph({ text: line.slice(2), bullet: { level: 0 } });
  }
  if (line.startsWith("> ")) {
    return new Paragraph({
      children: [new TextRun({ text: line.slice(2), italics: true })]
    });
  }
  return new Paragraph({ text: line });
}

/** 将本地模拟报告文本转换为真正的 DOCX，不落盘。 */
export async function createReportDocx(reportText) {
  if (typeof reportText !== "string" || !reportText.trim()) {
    throw new TypeError("导出内容无效。");
  }

  const document = new Document({
    sections: [{
      properties: {},
      children: reportText.split(/\r?\n/u).map(paragraphForLine)
    }]
  });
  return Packer.toBuffer(document);
}
