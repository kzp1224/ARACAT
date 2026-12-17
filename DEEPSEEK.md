# DeepSeek Harness 适配

CodeBuddy/WorkBuddy 路线暂停，原文件留存但后台不再自动发现或启动它。Codex 接入保留。

连接结构：Android WebView → 现有 ARACAT HTTPS 入口 → ARACAT 后台 → DeepSeek 桌面自己的 Host。插件提供认证、本机发现和已有会话的工作区关联修复，任务、工具及权限策略由原桌面 Host 执行。不会新开一个 CLI 智能体进程。

## 安装

1. 在项目目录执行 `pnpm install --frozen-lockfile`。
2. 在 DeepSeek Harness 的插件管理中安装本项目 `plugins/deepseek-aracat` 本地目录，或使用桌面自带的管理命令：

   ```powershell
   dsh plugin --profile desktop add "link:C:\Users\Administrator\Desktop\手机控制电脑ai\ARACAT\plugins\deepseek-aracat"
   ```

   这是插件管理命令，不执行 CLI 智能体任务。更新插件后请完全退出并重开 DeepSeek Harness，以加载新的插件代码。
3. 插件生成 `%USERPROFILE%\.aracat\deepseek-harness.json`，包含动态本机端口和独立密钥。不要把它发给手机或提交 Git。可在两个插件条目上配置相同的 `discoveryFile`，并用后台变量 `DEEPSEEK_BRIDGE_FILE` 指定同一路径。
4. 重启 `node server.mjs`；手机重新进入，智能体选择 `DeepSeek Harness`。手机仍用原 ARACAT 私有 HTTPS 地址与连接码，不填 DeepSeek 的本机地址。
5. 「接续电脑会话」读取所选智能体的会话。底部模型菜单读取桌面 `models/catalog`，支持按提供商选择模型，通过 `session/selectModel` 应用于下一轮。新对话先解析或创建项目工作区，再通过 `workspaceId` 创建会话，使记录进入电脑侧栏。旧版手机创建的未归组会话在续聊时补入原目录对应的工作区，已有分组和归档状态保留。

安装插件不需要更新 Android APK。卸载插件后停止后台并重启，DeepSeek 不再出现在可选引擎中。

## 协议与边界

开发依据为官方仓库 `deepseek-ai/deepseek-harness` 提交 `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`：

- `packages/client/connection/src/client/rpc.ts`：`client-request` / `server-response` HTTP 协议。
- `packages/api/gateway/src/stream-protocol.ts`：`/api/remote.mux`、`$events` 与 `$events/result`。
- `packages/api/session-controller/src/index.ts` 与 `types.ts`：创建、列表、队列提示、停止、快照和实时事件。
- `packages/host/authentication-desktop/src/index.ts`：官方 Provider 注册模式；本插件使用自己的凭据。
- `packages/interaction/user-approval/src/types.ts`：单次允许/拒绝/取消。
- `packages/interaction/user-questions/src/types.ts`：结构化问题。

实现支持普通文本消息、桌面会话列表与接续、公开文本增量、工具状态、停止、单次审批及普通单选/自由文本问题。私有推理不转发、不保存。未识别交互、限时问题及多选问题委托电脑处理，不自动批准。权限事件是官方 waterfall（依次委托）协议，不能保证电脑与手机同时显示两个审批弹窗。

导入历史当前最多读取最近 100 条用户/助手消息；存在更早记录会保留截断标记，尚未实现 DeepSeek 的“加载更早”。附件上传和推理强度选择暂不在此适配中。文件下载保留项目 outputs 目录，并接收 DeepSeek 成功的 `deliverables/presented` 事件。聊天内显示“保存到手机”，文件列表显示当前会话明确交付的文件及项目 outputs；只处理事件声明的普通本机文件，不扫描会话目录或桌面。列表、票据申请仍需连接码，下载继续使用 10 分钟票据；不跟随链接，单文件上限 100 MB。历史同步会恢复已交付卡片，超过当前 100 条消息窗口的旧交付仍需在电脑重新交付。

连接断开时使申请失效并显示错误；不会自动重新发送可能已被桌面接收的消息。重新同步读取桌面历史后再决定是否重发。官方协议变化可能需要升级插件或适配器。

## 验证

`pnpm test:deepseek` 运行真实 HTTP/WebSocket 传输夹具与文件交付下载测试；Codex 回归使用项目已有测试。

2026-12-18 本机 `0.3.0-rc.2` 联调：官方插件管理器已安装本地 bundle，现有桌面 Host 自动加载；认证、会话列表、新会话、逐字输出、历史读取均已通过。验证会话名称为「ARACAT 桌面连接验证」。审批和断线分支已通过协议夹具，但尚未逐项完成真实桌面审批、Android 真机验收。当前不宣称所有电脑申请均可在手机处理。

模型与工作区修复验证：新增提供商隔离的模型 ID、模型选择 API 和运行中切换拒绝测试，当前回归共 14 项通过。本机真实 HTTP 入口已列出桌面配置的 7 个模型；测试任务返回“同步修复验证成功。”，对应会话已存在于 ARACAT 工作区的 sessionIds 中。真实 session/selectModel 已验证切换至另一模型并恢复原模型。既有手机会话已补入原目录工作区。浏览器登录验证由用户选择跳过，Android 页面待用户验收。
