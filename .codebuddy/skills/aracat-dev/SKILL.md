---
name: aracat-dev
description: 开发、维护和排查 ARACAT，包括 Android 手机端、本机服务、Codex 接入，以及后续 WorkBuddy Harness 适配。
---
# ARACAT 项目开发指南
## 项目目标
ARACAT 让用户通过 Android 手机访问电脑上的 AI Harness。Android 应用和浏览器测试入口共用同一套 Web 界面，由电脑上的 Node.js 服务负责会话、任务、审批和文件交付。
当前项目已接入 Codex。Ollama 已删除，不要添加或引用 Ollama 配置。
项目的目标是让用户连接 ARACAT 后，能够选择 Codex 或 WorkBuddy 来运行会话。当前代码是否已实现 Harness 选择和 WorkBuddy 接入，必须以实际代码为准；不要把计划中的能力描述成已完成。
## 开始处理任务
开始修改前：
1. 阅读 `README.md`，查看 `git status`，了解当前代码和未提交的修改。
2. 检查与本次任务相关的实现和测试，再决定修改方案。
3. 保留工作区已有改动，不要覆盖、回滚或清理用户未提交的工作。
4. 先确认需求影响的模块，只修改完成任务所需的范围。
如果需要联网查 WorkBuddy 接口，优先核对 WorkBuddy 官方文档和当前安装版本。区分 WorkBuddy 的本地接口、云端接口和 MCP Connector；MCP Connector 能调用外部工具，不代表 ARACAT 已能把 WorkBuddy 当作 Harness 执行任务。
## 主要模块
- `server.mjs`：本机 HTTP 服务、任务队列、Harness 执行器入口和路由。
- `codex.mjs`、`codex-rpc.mjs`：Codex App Server 协议、任务执行和电脑端会话通信。
- `sessions.mjs`、`storage.mjs`：会话同步、消息队列和本地持久化。
- `approvals.mjs`：统一审批队列。
- `native-approvals.mjs`、`native-hook.mjs`：原生 Codex 审批转发。
- `files.mjs`：`outputs` 目录中的交付文件列表和下载。
- `index.html`：手机端和浏览器测试共用的界面。
- `src/main/`：Android 应用。
- `model-selection.test.mjs`：Codex 模型选择相关测试。
- 其他 `*.test.mjs` 和 `test.mjs`：任务、审批、会话、文件及协议测试。
修改前应通过代码确认模块职责；如果代码已调整，以实际实现为准。
## Harness 接入原则
保持 Harness 专属协议与 ARACAT 通用功能分离。新增 WorkBuddy 时，优先放在独立适配器中，并复用现有的任务调度、会话界面、消息记录、审批展示和文件交付机制。
统一调用层应能表达当前项目实际需要的能力，例如：
- 创建或接续 Harness 会话。
- 发送任务并接收输出或事件。
- 停止任务。
- 转发用户提问和审批请求。
- 查询任务状态和结果。
不要假设不同 Harness 的协议、会话 ID、消息流、停止语义或审批机制相同。逐项核对 WorkBuddy 官方接口和当前版本；某项能力没有受支持的接口时，应明确说明并保持不可用，不要伪造成功状态。
用户选择的 Harness 应绑定到对应会话。Codex 和 WorkBuddy 的会话 ID、消息、审批和任务状态应分别管理，不能把一个 Harness 的会话直接当成另一个 Harness 的会话。Harness 选择与 Codex 模型选择是两个不同设置；不要把 WorkBuddy 当成 Codex 模型选项。
## 任务与审批行为
修改队列或任务执行逻辑时，保持会话之间的状态隔离，并检查重复提交、停止、服务重启和提交状态不明等情况。不要在无法确认任务是否已提交时自动重发，避免产生重复执行。
需要用户授权的操作必须通过对应 Harness 的真实审批协议处理：
- 展示具体操作、原因和授权范围。
- 将用户的决定关联到对应会话、任务和审批请求。
- 未回复、过期、重复或无法识别的审批请求不得自动放行。
- 不得扩大用户实际批准的范围。
- 不支持的审批请求应明确呈现，不得伪装为已获批准。
秘密输入、连接码、密钥和授权凭据不得写入普通任务历史、测试输出或仓库。
## 网络与本地数据
当前服务设计为只监听电脑本机地址；Android 远程连接通过配置好的私有 HTTPS 转发访问。不要直接将服务端口开放到公网，也不要在代码、日志、示例配置或提交内容中加入真实连接码、密钥或个人数据。
会话存档默认位于 `%USERPROFILE%\.aupaat\sessions.json`，可通过 `HUB_DATA_DIR` 更改。修改存储格式时，保留现有数据并考虑兼容；不要在未确认的情况下删除用户会话存档。
交付文件通过项目 `outputs` 目录提供。不要扩大可下载目录的范围。
## 本地开发与验证
项目使用 Node.js 24。README 中的启动方式为：
```powershell
$env:HUB_PROJECT = (Get-Location).Path
$env:CODEX_BIN = (Get-Command codex).Source
node server.mjs
```
运行服务前需确认 Codex CLI 已安装并登录，且支持项目使用的 app-server 协议。不要在 Skill 或代码里加入 Ollama 启动配置。
根据改动运行相关测试。需要全面验证时运行：
```
node test.mjs
node model-selection.test.mjs
node permissions.test.mjs
node sessions.test.mjs
node native-approvals.test.mjs
node files.test.mjs
```
测试通过只表示相应测试覆盖的行为通过。报告时应区分模拟 Harness 测试和真实 WorkBuddy 或 Codex 联调结果。
完成任务时的说明
简要说明：
- 改了什么，以及对应的用户可见行为。
- 实际运行了哪些测试及结果。
- 是否进行真实 Harness 联调；如果没有，明确说明尚未验证的部分。
如果按之前讨论的项目级目录配置，可以放在 `.codebuddy/skills/aracat-dev/SKILL.md`。
