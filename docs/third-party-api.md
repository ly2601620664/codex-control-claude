# 第三方 API 配置

Codex Control Claude 直接让 Claude Code 连接第三方网关，不使用 Anthropic 登录。第三方接口必须兼容 Anthropic Messages API；只有 OpenAI Chat Completions 兼容性的接口不能直接使用。

## 配置

在普通 PowerShell 中运行：

```powershell
powershell -ExecutionPolicy Bypass -File C:\Users\ASUS\plugins\codex-control-claude\scripts\configure-provider.ps1
```

向导要求四项信息：

- Base URL：第三方服务提供的 Anthropic 兼容地址。远程地址必须使用 HTTPS；本机回环地址可使用 HTTP。
- 模型名：第三方服务要求的准确模型标识。
- 鉴权方式：Bearer 或 `x-api-key`。
- API 密钥：使用安全输入，不会回显。

Bearer 会映射到 `ANTHROPIC_AUTH_TOKEN`；`x-api-key` 会映射到 `ANTHROPIC_API_KEY`。两种凭据不会同时注入。启动器还会设置 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`，减少登录、遥测和其他非必要流量。

## 密钥存储

配置保存在：

```text
C:\Users\ASUS\.codex\plugin-data\codex-control-claude\provider.json
```

密钥字段由 Windows DPAPI 按当前 Windows 用户加密。它不能在另一台电脑或另一 Windows 用户下解密，也不会写入插件源码、`.mcp.json`、Claude settings 或 Codex `config.toml`。重新运行向导可原地轮换地址、模型、鉴权方式和密钥。

不要把 `provider.json` 发给他人，也不要把密钥粘贴到 Codex 对话中。DPAPI 保护静态文件；Claude Code 运行时仍必须在自身子进程环境中取得明文凭据。

## 验证

先运行只读诊断和 MCP 握手：

```powershell
powershell -ExecutionPolicy Bypass -File C:\Users\ASUS\plugins\codex-control-claude\scripts\doctor.ps1
node C:\Users\ASUS\plugins\codex-control-claude\scripts\smoke-test.mjs
```

再运行不允许工具和文件写入的真实请求：

```powershell
node C:\Users\ASUS\plugins\codex-control-claude\scripts\smoke-test.mjs --live
```

成功时输出 `Claude live smoke passed`。若出现 `Not logged in`，不要执行 `/login`：这通常说明 Base URL 没有被网关接受、鉴权变量类型选错，或第三方接口不完整兼容 Anthropic Messages API。

## 权限边界

第三方 API 配置只替换模型网络端点，不改变工具权限。Claude Code 仍以与 Codex 相同的 Windows 用户运行；`Bash`、网络工具、额外目录和未预授权工具仍需显式批准。
