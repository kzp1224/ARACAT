# ARACAT DeepSeek 桌面桥接

在 DeepSeek Harness 桌面个人配置中安装此 bundle。它在当前 Host 内注册独立认证 Provider，发布本机发现文件，复用官方会话 HTTP RPC 和 WebSocket；不启动第二个 Host，不读取桌面私有登录凭据，不改变模型权限策略。

插件只接受回环 Host。每次加载生成新密钥，写入 `~/.aracat/deepseek-harness.json`，不要分享该文件。关闭/卸载插件会撤销 Provider 并清理其发现文件。ARACAT 后台与插件应以同一系统用户运行。

支持的桥接协议版本：1。开发依据：官方源码提交 `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`。完整安装步骤和已知限制见 ARACAT 的 `DEEPSEEK.md`。
