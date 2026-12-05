# Phase 0 依赖兼容性验证记录

| 项目 | 内容 |
|---|---|
| 日期 | 2026-12-04 |
| 范围 | Phase 0：`pdfjs-dist` 中文 PDF 逐页取文本；`docx` 生成中文 Word |
| 状态 | 两项验证通过；未安装/升级依赖；未调用 API；未启动服务 |
| 依赖版本来源 | `06-MVP/package-lock.json`（lockfileVersion 3） |

## 1. 环境与依赖

| 项 | 版本/结果 |
|---|---|
| Node.js | v24.21.0 |
| pdfjs-dist | 6.5.438（`legacy/build/pdf.mjs`） |
| docx | 9.16.2 |
| 运行系统 | Windows（Edge 158 可用） |
| 网络/API | 未使用 |
| 真实 Key | 未读取 |

## 2. 验证一：中文 PDF 逐页文本提取

使用 `pdfjs-dist` 的 `getDocument` + `page.getTextContent()` 逐页读取；中文字符按 CJK 统一表意文字范围计数（仅统计汉字，不含标点/英文/数字）。**未保存、输出或发送任何 PDF 原文。**

| 输入 | 页数 | 有文本页数 | 中文字符数 | 耗时 |
|---|---:|---:|---:|---:|
| `AI缺口挖掘助手开发讲义(1).pdf`（本地测试数据） | 11 | 11 | 3,012 | 579 ms |
| Edge 生成的 `sample.pdf`（自拟中文短文） | 1 | 1 | 166 | 43 ms |

补充：

- Edge 成功生成临时 PDF（116,627 bytes），随后用 `pdfjs-dist` 成功读取。
- 讲义 PDF 的逐页汉字数（仅统计，不记录原文）：59、63、282、314、546、266、406、284、171、193、428。
- 未处理 `AI就业文献PDF` 目录中的任何文件。
- 未做 OCR；未证明扫描件/图片型 PDF 可解析。

## 3. 验证二：中文 Word 生成

使用 `docx` 的 `Document` + `Packer.toBuffer` 生成包含中文标题、段落和 2×2 表格的 `.docx`。

| 检查项 | 结果 |
|---|---|
| 生成调用 | 成功 |
| 文件大小 | 9,812 bytes（非空） |
| `Packer.toBuffer` 返回大小 | 9,812 bytes |
| ZIP/Word 结构 | 可展开；`word/document.xml` 存在，3,751 bytes |
| 中文标题 | `word/document.xml` 中可匹配到“Phase 0 依赖验证” |
| 表格 | `word/document.xml` 中可匹配到 `<w:tbl>` |

## 4. 遇到的问题与处理

1. **首次验证脚本报错 `doc.destroy is not a function`**：这是脚本使用了 pdfjs-dist 6.5.438 不提供的 API；改为 `loadingTask.destroy()` 后通过。**未更换依赖、未升级/降级版本。**
2. **首次运行出现大量 `Not enough parameters for hstem` 字体警告**：来自 PDF 字体解析，输出到 stderr；最终运行设置 `verbosity: 0` 后 stderr 为空，统计结果正常。该警告未影响页数/字符数/Word 生成。
3. **`.docx` 不能直接用 PowerShell `Expand-Archive`**：验证时复制为临时 `.zip` 后再展开检查；这是验证脚本操作，不是依赖问题。
4. 未发现安装层面的兼容性或网络问题；本轮未重新安装依赖。

## 5. 临时文件清理

以下内容均位于 `%TEMP%\phase0_dependency_spike`，验证后已删除：

- 自拟中文 `sample.html`；
- Edge 生成的 `sample.pdf`；
- 验证脚本 `spike.mjs`；
- 生成的 `sample.docx`；
- 运行日志/输出、`docx_check/` 与临时 `.zip`。

删除确认：`TEMP_CLEANED`。

## 6. 结论

- `pdfjs-dist` 6.5.438 在 Node.js 24 下可对两份中文文本型 PDF 逐页提取文本并统计页数/汉字数。
- `docx` 9.16.2 可生成非空、结构有效、含中文标题/段落/表格的 `.docx`。
- 本轮只验证“依赖能否在 Node 24 下完成最小任务”，**不代表**完整 MVP 的解析质量、版式鲁棒性、OCR/扫描件能力或端到端业务已验证。
- 未调用 DeepSeek 或其他 API；未读取 Key；未启动 MVP 服务；未安装新依赖；未部署。
