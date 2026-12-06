# Railway 部署说明

## 1. 部署范围

本说明部署 `06-MVP` 为可公网访问的 Node/Express 应用，保留真实 PDF 上传、文本提取、任务记录、导出和真实模式代码路径。初始部署使用 `LLM_MODE=mock`，只做合成数据验证，不调用 DeepSeek。

`05-原型` 是 GitHub Pages 上的静态模拟页面，不是本应用；本说明不修改它。

## 2. 0.5 GB 持久卷容量结论

Railway 试用/Free 的 0.5 GB Volume 不能按旧限制“30 × 30 MB”或“多个 200 MB 任务”来假设容量。

当前云端默认限制：

| 项目 | 默认值 | 说明 |
|---|---:|---|
| 单文件 | 30 MiB | `MAX_FILE_BYTES=31457280` |
| 单任务 | 150 MiB | `MAX_TASK_BYTES=157286400` |
| 数据总配额 | 384 MiB | `DATA_QUOTA_BYTES=402653184`，约为 0.5 GB 卷的 75%，预留卷元数据和临时文件空间 |
| 每任务文献数 | 30 | `MAX_FILES=30` |

因此：

- 30 篇文献时，平均每篇可用约 **5 MiB**；30 篇都是 30 MiB 的 PDF 会被拒绝。
- 最多约 **2 个满额 150 MiB 任务**；第 3 个满额任务会触发总配额限制。删除旧任务可释放空间。
- 0.5 GB 卷不足以支持旧版 200 MB/任务、30 × 30 MB 的假设，也不足以长期保留多个任务。
- 如果确实需要更多容量，安全方案是增加 Railway Volume（可能产生费用）或把 PDF/提取文本迁到外部对象存储；本次不启用付费资源，也不假设容量足够。

## 3. Railway 变量

在 Railway 控制台的服务 Variables 中设置；不要把值写进仓库或聊天。

| 变量 | 部署值/说明 |
|---|---|
| `LLM_MODE` | 验证阶段设为 `mock`；需要真实分析时由用户改为 `real` |
| `DATA_ROOT` | `/data`，必须是 Railway Volume 的挂载路径 |
| `DATA_LOCATION_LABEL` | `Railway 云端持久卷`，用于页面告知 |
| `ACCESS_USER` | 例如 `student` |
| `ACCESS_PASSWORD` | **至少 12 个字符的访问密码，只在控制台 Secret 中设置** |
| `REQUIRE_ACCESS_AUTH` | `1`，强制公开部署启用访问保护 |
| `DEEPSEEK_API_KEY` | **只在控制台 Secret 中设置；验证阶段不设置也可以** |
| `DATA_QUOTA_BYTES` | `402653184` |
| `MAX_TASK_BYTES` | `157286400` |
| `MAX_FILE_BYTES` | `31457280` |
| `MAX_FILES` | `30` |
| `MIN_FILES` | `10` |

`PORT` 由 Railway 注入，应用会读取它并监听 `HOST=0.0.0.0`。不要硬编码端口。

## 4. 部署步骤

以下控制台/登录操作应由用户完成；不要把 Secret 发给助手。

1. 登录 Railway，确认账号处于 **30 天试用**，不要升级 Hobby，不要绑定付费资源。
2. 创建 Project，服务 Root Directory 设为 `06-MVP`。
3. 添加 Volume，挂载到 `/data`。不要把它当成 0.5 GB 以外的容量。
4. 设置 §3 变量。验证阶段 `LLM_MODE=mock`，不要设置或使用真实 DeepSeek Key。
5. 用 GitHub 连接或 Railway CLI 部署当前 `main` 的 `06-MVP`。
6. 生成 Public Domain，得到 HTTPS URL。
7. 确认平台健康检查使用 `/healthz`；该路径不要求访问密码，且不返回目录或密钥。
8. 用浏览器打开 URL，输入 `ACCESS_USER` 和 `ACCESS_PASSWORD`。

CLI 参考（登录/项目创建需要用户本人完成）：

```text
npm i -g @railway/cli
railway login
cd 06-MVP
railway init
railway volume add --mount-path /data
railway up
railway domain
```

如果 CLI 版本菜单不同，以 Railway 控制台为准；不要为了部署绑定付费升级。

## 5. 上线后验证（只用合成材料）

1. `GET /healthz` 返回 `status: ok`、`mode: mock`，不包含 `DATA_ROOT`、`ACCESS_PASSWORD` 或 `DEEPSEEK_API_KEY`。
2. 不带凭据访问 `/` 或 `/api/config` 返回 `401`；带凭据访问返回页面/配置。
3. 新建任务，上传一个合成 PDF（例如只包含 `%PDF-` 头的测试文件），确认返回 `201`。
4. `GET /api/tasks/<taskId>` 能看到该文档记录，说明任务记录已写入 `/data`。
5. 上传超限文件/超过总配额时收到 `413`，不会静默写入。
6. 调用 `DELETE /api/tasks/<taskId>`，再用 `GET` 确认 `404`；任务目录中的 PDF、提取文本和 `task.json` 一并删除。
7. 不调用 DeepSeek；不验证真实论文；不把 Key 放入测试。

## 6. 数据保留与删除

- PDF、提取文本和 `task.json` 保存在 Railway Volume 的 `DATA_ROOT/tasks/<taskId>/`。
- 任务不会按 30 天自动删除；页面删除了“30 天自动保留”的旧说法。数据保留到用户点击“删除任务”。
- 删除任务会删除该任务目录及关联文件，并清除进程内分析结果；删除不可恢复。
- Railway 试用/Free 的 Volume 在账户到期或删除后是否保留，以 Railway 当前控制台策略为准；不要在唯一副本中保存不可恢复材料。

## 7. 访问保护与日志

- HTTP Basic Auth 覆盖网页、静态资源和所有 `/api/*` 路由；`/healthz` 是唯一公开健康检查。
- 全局限流 300 次/分钟/IP，API 120 次/分钟/IP，上传 10 次/分钟/IP，分析/选题 6 次/分钟/IP。
- 服务端日志只记录错误类别、任务 ID 和计数；不记录正文、引文、Key 或原始模型响应。
- 公开部署仍然需要用户自行确认上传材料的授权；Mock 验证只使用合成 PDF。

## 8. 真实模式

只有用户在 Railway 控制台设置 `DEEPSEEK_API_KEY`、把 `LLM_MODE` 改为 `real`，并在页面逐次勾选外部发送确认后，才会调用 DeepSeek。真实论文和真实 Key 不应在部署验证中使用。
