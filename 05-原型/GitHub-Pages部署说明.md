# GitHub Pages 部署说明

## 公开地址

https://xieziyi1991-boop.github.io/XZY2026210587/

## 功能范围

本页面是 **交互原型，使用模拟数据，不调用 API 或模型**。

- 不解析真实 PDF 正文；
- 不上传真实论文内容；
- 不调用 DeepSeek 或其他模型 API；
- 不读取、保存或要求输入 API Key；
- 文献、解析状态、缺口、原文证据和选题卡均为模拟数据；
- 刷新页面后不保留任务；
- 导出的 Markdown 和 `.doc` 为模拟文件，不是真实分析结果。

本页面不是 `06-MVP` 的完整分析应用，不能作为真实文献缺口分析、真实模型调用或真实 Word 导出的验收依据。

## 部署方式

GitHub Actions workflow：`.github/workflows/pages.yml`

- 只上传 `05-原型/` 目录；
- 不包含 `06-MVP`、任务数据、上传文件、提取文本、日志、真实论文或任何 Key；
- Pages 的构建类型为 GitHub Actions，不使用整仓分支直接发布。

## 更新方式

修改 `05-原型/` 后推送到 `main`，或手动运行该 workflow。不要为了更新页面把 `06-MVP` 的数据目录或真实材料加入提交。
