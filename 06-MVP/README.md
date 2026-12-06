# 06-MVP · Phase 1 基础能力与 Mock 演示

| 项目 | 内容 |
|---|---|
| 阶段 | 讲义阶段六 · Phase 1（PDF / DOI 基础能力） |
| 日期 | 2026-12-05 |
| 状态 | **本地任务、PDF/DOI 接入与处理已实现；固定 Mock 缺口/选题与导出已完成本机验收；本地 Node 测试 14/14 通过（纯服务 + HTTP 集成）；2026-12-05 用户报告真实分析、真实选题卡和下载成功，并确认下载文件可打开、引用对应原文、支持缺口判断（具体篇数/卡片数/token/格式/抽查覆盖率未提供）；自动化 E2E 未运行；AC-8 未完成** |
| 依据 | `06-MVP实施计划.md` v1.1；`04-PRD.md` v1.2；`01-需求确认清单.md` v0.5；`05-原型/README.md` v1.0 |

## 1. 本步骤做了什么

在最小目录与基础配置上安装运行依赖，用 Express 托管五页界面，并逐步接入本机文献处理与固定 Mock 演示流程：

```text
06-MVP/
├── package.json          # 运行依赖 + npm start
├── package-lock.json     # 锁定运行依赖
├── node_modules/         # 已安装的运行依赖（不提交 Git）
├── .gitignore            # 忽略本地配置/依赖；不能阻止 OneDrive 同步
├── .env.example          # 占位；不含真实 Key
├── README.md             # 本文件
├── public/
│   └── index.html        # 复用 05 原型的五页静态界面（保留 mock 标识）
├── src/
│   ├── config.js         # 基础配置：LLM_MODE / 运行数据目录 / 限制
│   ├── server.js         # Express 静态托管 + 任务/PDF/DOI/Mock 分析与导出接口（无模型 API）
│   ├── routes/
│   │   ├── tasks.js      # 最小任务创建路由
│   │   ├── documents.js  # PDF 接收/校验/保存（不解析）
│   │   ├── extraction.js # 本机逐页文本提取与 success/failed 判定
│   │   ├── doi.js        # DOI 元数据接入（仅摘要）
│   │   └── analysis.js   # 固定 Mock、真实任务分析入口（需 real + 本次授权）与 DOCX 导出
│   ├── services/
│   │   ├── pdfText.js       # pdfjs-dist 逐页文本
│   │   ├── doiMetadata.js   # 固定 Crossref 元数据查询
│   │   ├── analysisSchemas.js # 证据卡、缺口、线索、选题及导出请求校验
│   │   ├── mockAnalysis.js  # 合成语料、证据定位、缺口验证与模拟选题
│   │   └── reportExport.js  # 生成真正的 DOCX 文件，不落盘
│   ├── store/
│   │   └── taskStore.js  # UUID + 任务记录写入 dataRoot/tasks/<taskId>/
│   ├── middleware/       # 占位（.gitkeep）
│   └── prompts/          # 占位（.gitkeep）
└── docs/                 # 占位（.gitkeep）
```

**已安装运行依赖**（准确版本来自 `package-lock.json`，lockfileVersion 3）：

| 依赖 | package.json 范围 | package-lock 准确版本 |
|---|---|---|
| express | ^5.3.0 | **5.3.0** |
| multer | ^2.5.0 | **2.5.0** |
| pdfjs-dist | ^6.5.438 | **6.5.438** |
| docx | ^9.16.2 | **9.16.2** |
| zod | ^4.6.7 | **4.6.7** |

- 只安装了运行依赖；**未安装** `vitest`、`supertest`、`puppeteer-core` 等开发测试依赖。
- **没有**创建项目内运行数据目录 `data/`；已实现本地任务创建、PDF 接收与提取判定、DOI 元数据和手动全文获取，以及使用合成语料的 Mock 缺口/选题演示、Markdown 和 DOCX 导出。
- `public/index.html` 由 `05-原型/index.html` 复制而来；**未修改 `05-原型/`**。
- `node_modules/` 与 `package-lock.json` 已生成；`node_modules/` 不提交 Git，但仍位于 OneDrive 项目目录，需注意同步体积（不涉及运行数据/Key）。

### 1.1 静态页面接入与冒烟

```bash
cd 06-MVP
npm start
# http://127.0.0.1:3000/
```

- 页面采用五页界面；真实文献接入与本机提取已实现，缺口/选题页面通过固定合成语料演示，不能据此声称分析了用户上传的论文。
- 静态托管本身不处理业务；任务/接收/提取/DOI 接口见 §1.2–§1.5 与 §1.6；单纯打开静态页面不会请求 Crossref。
- **Phase 0 静态冒烟验证已完成**：用 Edge 打开 `http://127.0.0.1:3000/`，页面与 mock 标识正常加载；确认后已停止本地服务。
- **本地 Node 测试已运行**：14/14 通过，包括纯服务和 HTTP 集成；未执行浏览器 E2E 自动化测试。固定 Mock 的本机浏览器验收已完成。
- 本地服务已停止，未部署、未公开链接。

### 1.2 本地任务创建（Phase 1 第一小步）

- 新增 `POST /api/tasks`；只有请求体明确包含 `consentAccepted: true` 才创建任务。
- 未确认/缺失时返回 400，且**不创建任何目录**。
- 任务 ID 使用 Node 内置 `crypto.randomUUID()`。
- 任务目录与最小记录固定写入 `%LOCALAPPDATA%\AI缺口挖掘助手\data\tasks\<taskId>\task.json`；**不写入项目目录/OneDrive**。
- 服务启动时**不自动创建**运行数据目录；只有成功创建任务时才写入。
- 前端“新建任务”按钮改为调用该接口；成功后任务 ID 只保存在当前页面内存，**不写 localStorage/sessionStorage**。
- 页面顶部/底部已标明：本地任务、PDF/DOI 接入与提取为真实功能；缺口/选题目前只使用固定模拟语料演示，不分析真实上传文献。
- 本小步未运行自动化测试、未读取 Key、未调用模型/API；后续已完成固定 Mock 浏览器验收。

### 1.3 PDF 接收（Phase 1 第二小步）

- 新增 `POST /api/tasks/:taskId/documents`；只接受已创建任务。
- 校验 `taskId` 为 UUID，并确认任务目录在 `config.dataRoot` 之下。
- 只接受 PDF：校验扩展名、大小与 `%PDF-` 文件头；非 PDF 整批拒绝。
- 单文件 ≤30 MB；单任务累计 ≤200 MB；每次批次 ≤30 篇。
- 累计少于 10 篇返回提示但允许；累计超过 30 篇需前端确认 `confirmOver30=true`，否则 409 且不保存；超过 30 不是整个任务硬上限，可继续分批上传到同一任务。
- 文件保存为服务器随机名称，写到 `%LOCALAPPDATA%\AI缺口挖掘助手\data\tasks\<taskId>\uploads\`；原始文件名经安全清理后仅作为 `displayName` 写入任务记录。
- 使用 `uploads/.staging/<batchId>/` 暂存；校验失败或写入失败会清理暂存与已移动文件，避免失败批次留下半截文件。
- 任务记录中的文件状态为 `pending_parse`；**未解析 PDF 正文**，不生成成功/仅摘要/失败解析状态。
- 前端选择文件后调用本地接口，文件列表显示文件名、大小和“待解析”；未显示为解析成功。
- 本小步只接收文件，不解析；文本提取见 §1.4。
- 本小步只处理 PDF；DOI 元数据与全文获取见 §1.5；本小步未实现链接题录、OCR、缺口/选题、删除或部署；未增加依赖。
- 本小步未运行自动化测试、未读取 Key、未调用模型/API；后续已完成固定 Mock 浏览器验收。

### 1.4 本机逐页文本提取与 PDF 判定（Phase 1 第三/四小步）

- 新增 `POST /api/tasks/:taskId/extract`；处理当前任务记录中真实上传、状态为 `pending_parse` 或 `failed`（可重试）的 PDF。
- 校验 `taskId`、`documentId`；文件路径由任务记录中的随机 `storedName` 构造，不接受客户端路径。
- 使用已安装的 `pdfjs-dist` 在本机逐页提取文本；不调用模型/API。
- 原始 PDF 保留在 `uploads/`；逐页文本写入 `%LOCALAPPDATA%\AI缺口挖掘助手\data\tasks\<taskId>\extracted\<documentId>.json`。
- 记录页数、非空字符数、汉字数、汉字比例和逐页统计；接口与日志只返回/记录统计，不返回或记录全文。
- **PDF 流程只产生 `success` / `failed`**；`abstract` 只来自 DOI 元数据中的摘要，不会由 PDF 产生。
- 判定规则：`hanRatio = hanChars / nonEmptyChars`；**同时满足** `pageCount >= 2`、`nonEmptyChars >= 500`、`hanRatio >= 0.5` → `success`；否则 `failed`。
- 页数不足（`pageCount < 2`）时固定提示：页数不足，无法作为全文分析（疑似仅摘要或文本过少）。
- 只有摘要的 PDF 暂按 `failed`（页数/正文不足）；不伪造 `abstract`。
- 文件损坏、加密、缺失或无可提取文本时记录固定安全原因；单篇失败不影响其他文件。
- 任务记录字段：`status: success|failed`、`extractionStatus: extracted|failed`、`parseReason`、`pageCount`、`nonEmptyChars`、`hanChars`、`hanRatio`；界面显示“成功/解析成功（全文）”或“解析失败：原因”。
- 未删除原始 PDF；仍为 `LLM_MODE=mock`；未增加依赖；未运行自动化测试、未调用 API；后续已完成固定 Mock 浏览器验收。

### 1.5 DOI 元数据接入（仅摘要）

- 新增 `POST /api/tasks/:taskId/dois`；前端每行一个 DOI，每批最多 30 个；只接受 DOI，不接受网址。
- 使用固定 HTTPS 服务 `https://api.crossref.org/works/{doi}`；请求目标锁定 `api.crossref.org`，不跟随 DOI 指向的任意 URL；元数据查询本身不下载全文 PDF。
- 查询标题、作者、年份、摘要；摘要中的 JATS/XML 标记转换为纯文本后保存。
- 有可用摘要 → `status: "abstract"`；查不到 DOI、无可用摘要、服务失败/超时/响应过大 → `status: "failed"` + 固定安全提示。DOI 流程**不产生 `success`**。
- DOI 记录带 `sourceType: "doi"`、`doi`、`title`、`authors`、`year`、`abstractText`、`status`、`parseReason`、`metadataSource`、`metadataFetchedAt`、`pdfCandidates`（仅服务端保存）；无 `storedName`，`sizeBytes`/`mimeType` 为 `null`。
- DOI 记录通过 `addDocuments` 写入，沿用同任务写入串行保护；PDF 提取筛选接受本地上传 PDF，以及 `sourceType: "doi"`、`fullTextStatus: "downloaded"` 且 `storedName` 合法的 DOI 全文记录。
- **接口返回**：DOI 接口会把必要的题录字段（标题、作者、年份）、纯文本摘要、状态和 `pdfCandidateCount` 返回前端；**不返回 `pdfCandidates` URL 列表**。
- **日志**：只记录任务 ID、处理数、成功/失败数和错误类别；不记录摘要全文、原始响应或本机路径。
- **只有用户提交 DOI 时才会请求 Crossref**；单纯托管或打开静态页面不会发出该请求。
- 本步骤**未实际发出外部网络请求**验证 DOI 查询。
- 本步骤**未调用 DeepSeek/其他模型 API**；仍为 `LLM_MODE=mock`。

### 1.5.1 DOI 全文手动获取

- DOI 接口只返回 `pdfCandidateCount`，不把 `pdfCandidates` URL 返回浏览器。
- 文献列表中，只有 `sourceType === "doi"` 且候选数大于 0 的记录显示“获取全文”按钮；不会自动下载。
- 点击按钮调用 `POST /api/tasks/:taskId/dois/:documentId/fulltext`，请求体只传 `candidateIndex`。
- 每次点击只尝试一个候选；失败后显示固定安全提示，用户需再次点击尝试下一个候选；所有候选失败后停止。
- 成功后界面显示“全文已下载，等待解析”，接口返回实际 `sizeBytes`；任务记录更新为 `status: "pending_parse"`、`parseReason: null`、`fullTextStatus: "downloaded"`，并保留 DOI 题录、作者、年份和摘要；本步不自动触发 PDF 提取。
- 下载失败不删除已有题录或摘要；响应不返回候选 URL、本机路径、响应正文或原始异常。
- 本步骤未运行自动化测试、未实际发起外部网络请求；后续已完成固定 Mock 浏览器验收。

### 1.6 服务路由与接口清单

| 方法与路径 | 作用 | 请求 / 返回 | 日志 |
|---|---|---|---|
| `GET /` 及静态文件 | 五页静态界面 | 无业务请求 | 无 |
| `POST /api/tasks` | 创建本地任务 | JSON `{ consentAccepted: true }`；返回任务 ID/状态 | 任务 ID/错误类别 |
| `POST /api/tasks/:taskId/documents` | 接收/校验/保存 PDF | multipart `files`；返回文件名、大小、状态 | 任务 ID/数量/错误类别 |
| `POST /api/tasks/:taskId/extract` | 本机逐页提取并判定 PDF | 无请求体；返回页数/字符统计/状态，不返回全文 | 任务 ID/成功失败数/错误类别 |
| `POST /api/tasks/:taskId/dois` | 查询 DOI 元数据（仅摘要） | JSON `{ dois: [...] }`；返回题录字段、纯文本摘要、状态、`pdfCandidateCount` | 任务 ID/处理数/成功失败数/错误类别 |
| `POST /api/tasks/:taskId/dois/:documentId/fulltext` | 手动尝试一个已保存的 PDF 候选 | JSON `{ candidateIndex: 0 }`；返回 `status: pending_parse`、`fullTextStatus: downloaded`、`sizeBytes` 或固定错误类别 | 无 |
| `POST /api/tasks/:taskId/documents/:documentId/bibliographic` | 为本地上传 PDF 补充书目信息 | JSON 可含 `doi` 或 `title`+`year`；没有 DOI 时后两者必填；只更新书目字段 | 无 |
| `GET /api/config` | 前端读取运行模式 | 返回 `llmMode` 与 `realAnalysisEnabled`；不含 Key | 无 |
| `POST /api/tasks/:taskId/analyze` | 真实任务分析入口 | Mock 模式 409；Real 模式还要求本次 `externalSendConsent` 与 `acknowledgeTrainingRetention`，然后逐篇抽取、归纳并校验 | 无 |
| `POST /api/tasks/:taskId/topics` | 真实选题卡生成 | Mock 模式 409；Real 模式只接收已选正式缺口 ID 和约束，并重新校验证据；需本次外部发送确认 | 无 |
| `POST /api/demo/analyze` | 固定合成语料缺口演示 | JSON `{ scenario: normal\|few\|none }`；返回带演示声明的固定缺口与线索 | 无 |
| `POST /api/demo/topics` | 固定模拟选题 | JSON 含 1–3 个已选缺口 ID 和约束；返回 2–3 张选题卡 | 无 |
| `POST /api/export-word` | 本地生成 DOCX | JSON `{ text }`，最多 12,000 字符；返回 `.docx`，只在内存中生成，Mock/Real 共用 | 无 |
| `POST /api/demo/export-word` | 旧版 Mock DOCX 入口 | 仅 Mock 模式；保留兼容 | 无 |
| 其他未注册路径 | 返回 404 | `Not found` | 无 |

- DOI 接口返回摘要给前端是产品需要；日志不记录摘要全文、原始响应或本机路径。
- 静态页面托管不会请求 Crossref；只有用户提交 DOI 时才请求。
- 未注册的路径统一返回 404；当前已注册的任务/PDF/DOI 接口不受影响。

### 1.7 固定语料的缺口、选题与报告导出

- `POST /api/demo/analyze` 使用服务端内置的 5 篇**合成示例文献**，不读取任务目录、上传 PDF、DOI 摘要或逐页文本。
- 证据卡按 `analysisSchemas.js` 校验；每条引文再由 `evidenceValidation.js` 对固定语料定位；A–E 缺口通过 `gapValidation.js` 检查文献身份、证据数量及置信度上限；F 类线索不带文献证据。
- 返回结果会明确标注“固定模拟夹具”，页面与导出报告也标注模型调用为 0 次。固定示例不能说明用户自己的论文得出了这些结论。
- `/api/tasks/:taskId/analyze` 在 Mock 模式下明确拒绝真实任务分析；在 Real 模式下还要求本次外部发送确认和服务端进程环境变量 Key。
- 前端在 Mock 模式使用 `/api/demo/*`；在 Real 模式且已有任务时，分析和选题分别显示独立的本次外部发送确认，确认后才调用对应任务接口。
- Mock 选题仅接受 1–3 条正式缺口，并按请求中的兴趣、数据/案例和时间约束生成 2–3 张固定模拟卡；页面最多允许勾选 3 条。Real 选题先用服务端已保存且重新校验的正式缺口生成，F 类不可选。
- Markdown 在浏览器本地生成；Word 导出由本机路由生成真正的 `.docx`。报告文本只在生成请求期间经过本机服务，不落盘、不缓存、不记录日志。
- 导出内容仍是固定模拟演示，不是对当前上传文献的分析结果；需在结果页确认模拟提示后再作为演示材料使用。

### 1.8 2026-12-04 本机 Mock 浏览器验收

- 使用隔离的临时数据根目录启动服务，设置 `LLM_MODE=mock`；未使用或清理平时的 `%LOCALAPPDATA%\AI缺口挖掘助手` 数据。
- 因 `127.0.0.1:3000` 已有 node 进程占用，本次使用 `127.0.0.1:3001` 验收；未停止或改动原进程。
- 已通过：页面打开、创建临时任务、载入页面自带示例文献和示例约束、已有任务 ID 时仍调用 `/api/demo/analyze` 并进入缺口页、勾选 1–3 条正式缺口并生成选题卡。
- 缺口页明确提示结果来自固定模拟语料，不是刚才的文献；选题卡关联所选缺口，并显示数据/案例、可用时间和兴趣方向约束。
- Markdown 和 `.docx` 导出通过；`.docx` 文件包含 `word/document.xml`。F 类线索明确标为“无文献依据”，不可勾选、不可用于选题。
- 验收结束后已停止临时服务与 Headless Edge，释放临时端口，并仅清理经核对的临时目录。
- 验收期间未上传真实论文、未访问外网、未查询 DOI、未调用模型或读取 Key；未运行自动化测试套件，未修改 01–05。

### 1.9 真实分析提示词模板

- 已新增 `src/prompts/analysisPrompts.js` 和 `src/prompts/README.md`，仅包含逐篇证据卡与跨文献缺口的格式模板和合成示例。
- 模板文件本身不包含真实论文全文、摘要或未获准材料；`realAnalysis.js` 只会在用户页面逐次确认后，把本次任务文本填入运行时提示词，不写入提示词文件或日志。
- 应用运行时默认不启用模型；真实模式必须同时满足 `LLM_MODE=real`、本次外部发送确认和服务端进程环境变量 Key。
- 用户已明确授权真实论文全文、摘要、脱敏片段及项目/企业/访谈敏感信息发送给 DeepSeek，并接受训练和留存不确定性；本地任务创建时的确认仍不能替代每次分析的外部发送确认。

### 1.10 离线分析流程层

- 新增 `src/services/offlineAnalysisFlow.js`，提供逐篇证据卡阶段输入描述、证据卡批量校验和跨文献缺口结果校验。
- `prepareEvidenceCardInputs(corpus)` 只返回文献标识、来源类型、页码范围/摘要长度、所需类别和 `textIncluded: false`，不返回页文本或摘要全文。
- 证据卡批量校验对每篇独立使用 `evidenceCardSchema` 和 `evidenceValidation`；单篇失败记录为逐篇失败，不影响其他文献。输入不是数组或语料无效时才是整批失败。
- 跨文献结果先检查顶层 `formalGaps`/`clues` 结构；单条缺口或线索的 schema/硬规则失败只记录为该条失败，其他候选继续。
- 固定 Mock 的 `buildMockAnalysis` 和真实服务 `realAnalysis` 都使用 `prepareEvidenceCardInputs`、`validateEvidenceCardBatch` 和 `validateGapAnalysisResult`。
- 返回给后续服务层的只有统计、通过校验的引文片段和结构化缺口/线索；不返回整页文本、摘要全文或本机文件内容。
- 该模块自身没有模型客户端、HTTP 请求、Key 读取或运行路由。

### 1.11 2026-12-05 合成数据 DeepSeek API 冒烟

- 新增一次性脚本 `scripts/deepseek-synthetic-smoke.js` 和最小客户端 `src/services/deepseekClient.js`；脚本本身没有被网页或 Mock 路由导入。
- 合规边界：
  - 请求只包含硬编码的虚构建筑项目论文片段和虚构证据卡任务；
  - 未读取或发送本机 PDF、DOI 摘要、任务记录、用户约束或其他真实材料；
  - 只从进程环境变量 `DEEPSEEK_API_KEY` 检查 Key 是否存在，未输出、记录或保存 Key，未读取 `secrets.env`；
  - 只发起一次请求，不自动重试；未保存请求或响应，未记录提示词或模型输出。
- 官方文档依据：DeepSeek OpenAI-compatible `POST https://api.deepseek.com/chat/completions`，模型 `deepseek-flash`。
- 调用结果：HTTP 200，成功；`prompt_tokens=182`、`completion_tokens=62`、`total_tokens=244`。
- 用户已授权本次仅针对硬编码合成示例进行调用，并接受合成输入可能被训练或留存的风险；预算暂不设上限。
- 用户随后已明确授权真实论文全文、摘要、脱敏片段及敏感信息发送给 DeepSeek；应用默认仍为 `LLM_MODE=mock`，真实任务分析仍要求页面逐次确认。

### 1.12 真实文献分析与选题入口（默认关闭）

- 新增 `src/services/realAnalysis.js`。只有 `LLM_MODE=real`、请求同时包含 `externalSendConsent: true` 和 `acknowledgeTrainingRetention: true`，且进程环境变量 `DEEPSEEK_API_KEY` 存在时，`POST /api/tasks/:taskId/analyze` 才会执行真实调用。
- 页面在 Real 模式下新增独立的“外部发送确认”，显示拟发送文献数量、全文/摘要范围，并说明 DeepSeek 可能用于训练、请求留存期限未明确；不复用任务创建确认。
- 真实流程逐篇调用 `deepseek-flash` 抽取证据卡，单篇失败继续其他文献；再用通过校验的卡片归纳 A–E 缺口和 F 线索，并执行现有 schema/引文/缺口校验。基于当前文档，不自动重试模型请求。
- 全文、摘要全文、提示词和原始模型响应不返回浏览器、不写日志、不缓存、不落盘；页面只接收通过校验的缺口、线索、必要引文、失败类别和 token 用量。
- 真实选题卡生成已接入 `POST /api/tasks/:taskId/topics`：页面只提交已勾选正式缺口 ID 和研究约束；服务端从当前任务重新加载语料、重验每个缺口的证据，再从服务端保存的已校验缺口生成 2–3 张选题卡。
- F 类线索不会进入真实选题；选题请求另有一个独立的外部发送确认，要求 `externalSendConsent` 与 `acknowledgeTrainingRetention`。模型只收到所选缺口的描述、推理、必要文献显示名和研究约束，不收到全文或摘要全文。
- `topicCardsSchema` 校验选题卡字段，服务端额外检查 `gapId` 属于已选项、引用文献来自所选缺口证据、ID 不重复；可行性字段最终用用户约束回填。
- 真实分析结果在进程内存中只保存通过校验的正式缺口（无全文/摘要全文），用于选题时重验；进程重启后需重新分析。没有自动重试。
- 真实分析/选题的 token 用量返回页面；不虚报金额。缺口报告仍可通过 Markdown/`.docx` 导出。
- **开发过程中未用真实文献触发分析或选题**；本次仅完成代码和 Mock/合成材料验收。真实材料由用户在页面逐次确认后再发送。
- P-04 预算暂不设上限但账户余额未单独核对；Q-01 的公开政策不确定性已由用户接受，真实材料发送授权已由用户明确提供。

### 1.13 本地上传 PDF 的手动书目信息

- 文献页的每条 `sourceType: "pdf"` 记录提供“补充书目信息”：
  - 可填写 DOI；有 DOI 时可只填 DOI；
  - 没有 DOI 时必须同时填写标题和年份；
  - 不使用文件名、作者或 `documentId` 作为身份替代。
- 保存通过 `POST /api/tasks/:taskId/documents/:documentId/bibliographic`，使用 `taskStore` 的写入锁和临时文件原子替换 `task.json`。
- 只更新该 PDF 记录的 `doi`、`title`、`year`、`metadataSource`、`metadataUpdatedAt`；不新增 DOI 文献，不修改原 PDF、逐页提取文本、解析状态或全文状态。
- 后续分析从任务记录读取这些字段；没有 DOI 或同时缺少标题和年份时，仍需按“身份无法确认”失败关闭。
- 本功能只做本机字段校验和保存；不请求 Crossref、不访问网络、不调用模型。

### 1.14 本地测试与验收材料

- 新增 `test/local-services.test.js` 和 `test/http-integration.test.js`，使用 Node 内置测试运行器，不新增测试依赖。
- 执行：
  ```bash
  npm test
  ```
  结果：14 个测试全部通过，0 失败。
- 覆盖：引文唯一匹配/整页拒绝、证据卡失败隔离、无书目 PDF 身份失败关闭、缺口/F 类分离、证据卡输入不含正文、schema 严格字段、选题 references 精确匹配、固定 Mock 数量、任务创建、配置接口、Mock 分析/选题、真实任务接口 Mock 拒绝、DOCX 二进制导出、页面 Markdown/DOCX 控件。
- Markdown 下载是浏览器本地生成；自动测试只验证页面控件存在，实际浏览器点击下载仍属于手工验收。
- 新增：
  - `docs/test-plan.md`
  - `docs/test-report.md`
  - `docs/acceptance.md`
- 当前明确未覆盖：真实模型自动化 E2E、真实论文 10–30 篇完整指标、浏览器 E2E、Markdown 实际下载自动化、公网链接、同学试用。

### 1.15 2026-12-05 真实端到端验收（用户报告）

- 用户在本机页面完成一次真实分析，并成功生成选题卡和下载。
- 用户确认下载文件可打开，引用对应原文，并支持缺口判断。
- 未提供本次真实分析的文献篇数、选题卡数量、token 用量或下载文件格式；本 README 不补填这些数字。
- 未记录抽查数量、覆盖率或所有缺口核验；不能推断所有缺口均已核验。
- 该验收由用户手动操作，不是自动化 E2E。
- 因此可记录“真实分析/选题/下载用户报告成功，引用可对应原文”，但不能据此宣称 AC-1 的 10–30 篇条件、AC-2 全部通过或所有阶段六交付项已经完成。
- AC-8 公网链接仍未完成，同学试用仍为按用户决定跳过。

## 2. 基础配置（`src/config.js`）

- `LLM_MODE`：默认 `mock`；允许 `mock` / `real`。只有 `real` 且页面逐次授权、服务端存在进程环境变量 Key 时才允许真实调用。
- `LOCALAPPDATA`：**必须存在**。
  - 默认运行数据根目录：`%LOCALAPPDATA%\AI缺口挖掘助手\data`
  - 如果 `LOCALAPPDATA` 缺失，`config.js` 会抛出明确错误，**不会回退到项目目录**。
  - 本步骤只计算路径，不创建目录，也不写入任何运行数据。
- 其他配置：`PORT`（默认 3000）、文献数量 10–30、单文件 30 MB、单任务 200 MB。
- `secretsPath`：`%LOCALAPPDATA%\AI缺口挖掘助手\secrets.env`（仅计算路径，不读取）。

示例（不需要在本步骤运行）：

```js
import { config } from "./src/config.js";
// config.llmMode -> "mock"
// config.dataRoot -> C:\Users\<用户>\AppData\Local\AI缺口挖掘助手\data
```

## 3. 真实 API Key 的约定

- 本步骤**不创建、不读取、不输出**任何真实 Key。
- 以后真实 Key 只从以下位置读取（二选一）：
  1. Windows **用户环境变量** `DEEPSEEK_API_KEY`；
  2. `%LOCALAPPDATA%\AI缺口挖掘助手\secrets.env`（由用户自行创建/维护）。
- 不把真实 Key 写入项目目录、OneDrive、`.env.example`、文档、命令输出或日志。
- `.env.example` 只含占位/注释，不含真实 Key。

## 4. OneDrive 与 `.gitignore`

- 本项目位于 OneDrive 桌面目录。
- `.gitignore` 可以防止 Git 收录 `.env`/本地配置，但**不能阻止 OneDrive 同步**。
- 因此：运行数据只放 `%LOCALAPPDATA%\AI缺口挖掘助手\data`；真实 Key 不放入项目目录/OneDrive。
- 项目目录只保留代码、文档和不含敏感材料的测试夹具；本步骤未创建任何测试夹具或真实文献。

## 5. 本步骤没有做的事

- 运行依赖已安装（见 §1）；未安装开发/测试依赖。
- 静态页面已接入；任务创建、PDF 接收、逐页文本提取与 PDF success/failed 判定代码已加入；2026-12-04 已完成固定 Mock 的本机浏览器验收。
- 已实现 PDF 接收/校验/本地保存、逐页文本提取、PDF `success/failed` 判定、DOI 元数据与 DOI 全文手动逐候选获取。
- 真实分析、真实选题和下载已由用户在本机页面完成一次操作验收；未提供篇数、卡片数、token 用量和下载格式，未做独立证据抽查。
- **本地 Node 测试 14/14 通过**（纯服务 + HTTP 集成）；未运行浏览器 E2E 自动化测试。固定 Mock 的本机浏览器验收已完成，包括 Markdown 和 `.docx` 下载验证。
- 真实分析代码已实现，但默认 `LLM_MODE=mock`；开发过程中未调用真实文献分析。真实模式仅由用户在页面逐次确认后触发。
- 2026-12-05 仅有一次性硬编码合成数据脚本调用；未用真实论文/摘要/任务记录触发模型。
- 仅检查并使用进程环境变量 `DEEPSEEK_API_KEY` 完成一次合成调用；未输出、记录或保存 Key，未读取 `secrets.env`。
- 未部署、未公开链接、未购买任何资源。
- 未在项目内创建 `data/`、上传目录、提取目录或导出目录；任务/PDF 只写 `%LOCALAPPDATA%`。

## 6. 后续验收与条件

1. 新增的 Mock 路由、DOCX 文件和完整页面流程已于 2026-12-04 完成本机浏览器验收；本地 Node 测试当前 17/17 通过（纯服务 + HTTP 集成，含访问保护、健康检查、PDF 上传和删除）；浏览器 E2E 自动化测试仍未运行。
2. 真实文献分析代码已实现但默认关闭；开发过程中未触发真实材料调用。真实模式需要 `LLM_MODE=real`、页面逐次外部发送确认和服务端进程环境变量 Key。P-04 预算暂不设上限但余额未单独核对；Q-01 不确定性已由用户接受。
3. OCR、链接题录、浏览器 E2E 和公网部署验收仍属于后续工作。

## 7. Railway 部署

部署所需的 `railway.json`、`.env.example` 和容量/访问保护说明见 `docs/railway-deployment.md`。

- 服务读取平台 `PORT`，默认监听 `0.0.0.0`；`DATA_ROOT` 指向 Railway Volume（通常 `/data`）。
- 网页和全部 API 使用 HTTP Basic Auth；`/healthz` 公开用于平台健康检查。
- 0.5 GB Volume 的默认安全上限为 384 MiB 总配额、150 MiB/任务、30 MiB/文件，不能支持旧版 200 MB/任务假设。
- 初始验证必须使用 `LLM_MODE=mock` 和合成 PDF；`DEEPSEEK_API_KEY` 只能由用户在 Railway 控制台设置。
