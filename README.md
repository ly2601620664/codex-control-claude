# Codex Control Claude

一个 Codex 插件，让 Codex 通过 MCP 在指定项目目录中受控调用 Claude Code。

底层固定使用 `@leo000001/claude-code-mcp@2.8.3`，支持启动、轮询、续接、取消任务以及显式处理权限请求。

## 特性

- 在 Codex 中以 MCP 工具形式调用 Claude Code
- 支持只读分析模式和实现模式（通过 `allowedTools` 控制）
- 支持第三方 Anthropic Messages API 兼容接口（无需登录 Anthropic 官方账号）
- 凭证使用 Windows DPAPI 加密存储，不会出现在聊天或日志中
- 显式权限审批：Bash、网络工具、额外目录等敏感操作需用户授权

## 前置条件

- Node.js 18 或更高版本
- npm / npx
- Claude Code CLI（原生可执行文件）
- 支持 Anthropic Messages API 的第三方接口

## 安装

将本仓库克隆到本地，然后通过 Codex CLI 安装为个人插件：

```powershell
git clone https://github.com/ly2601620664/codex-control-claude.git C:\Users\<你>\plugins\codex-control-claude
codex plugin marketplace add C:\Users\<你>
codex plugin add codex-control-claude@personal
```

需要在用户主目录下存在 `.agents\plugins\marketplace.json`，其中声明 `personal` marketplace 并指向 `./plugins/codex-control-claude`。

## 配置第三方 API

本插件不要求、也不会触发 Anthropic 登录。首次使用前，在本地 PowerShell 中运行配置向导：

```powershell
powershell -ExecutionPolicy Bypass -File C:\Users\<你>\plugins\codex-control-claude\scripts\configure-provider.ps1
```

配置向导会依次询问 Base URL、模型名、认证方式和凭证，然后使用 Windows DPAPI 加密存储到：

```
C:\Users\<你>\.codex\plugin-data\codex-control-claude\provider.json
```

支持的字段：

| 字段 | 说明 |
|------|------|
| baseUrl | Anthropic Messages API 兼容的 HTTPS 端点（回环 HTTP 仅用于测试） |
| model | 模型名称，如 `glm-5.2` |
| authType | `Bearer` 或 `ApiKey` |
| encryptedCredential | DPAPI 加密后的凭证，由配置向导生成 |

## 使用方式

安装并配置完成后，在 Codex 任务中引用 `$codex-control-claude` 即可。插件暴露四个 MCP 生命周期工具：

| 工具 | 用途 |
|------|------|
| `claude_code` | 启动 Claude Code 会话，返回 sessionId |
| `claude_code_check` | 轮询会话状态，处理权限请求 |
| `claude_code_reply` | 在同一会话中追问 |
| `claude_code_session` | 查看、列出、取消会话 |

### 只读分析模式

```json
{
  "allowedTools": ["Read", "Glob", "Grep"],
  "strictAllowedTools": true,
  "maxTurns": 24
}
```

### 实现模式

```json
{
  "allowedTools": ["Read", "Glob", "Grep", "Edit", "Write"],
  "strictAllowedTools": false,
  "maxTurns": 24
}
```

始终传入绝对路径的 `cwd`。不要设置绕过权限的模式。

## 工作原理

1. Codex 调用 `claude_code` 工具，传入 prompt、cwd 和工具策略
2. 插件的 MCP 服务器（`start-mcp.ps1`）读取加密的 provider 配置
3. 启动本地 OpenAI 兼容桥（`openai-bridge.mjs`），把 Anthropic Messages 请求转换为 OpenAI Chat Completions 格式
4. 设置 `ANTHROPIC_BASE_URL` 指向本地桥，并用隔离的 `CLAUDE_CONFIG_DIR` 避免全局配置干扰
5. 通过 npx 启动 `@leo000001/claude-code-mcp` 作为 MCP 服务器子进程
6. Codex 通过 `claude_code_check` 轮询状态，通过 `claude_code_reply` 续接
7. 任务完成后返回结果、变更文件和验证信息

### OpenAI 兼容模式

部分第三方网关（如 opencode.ai/zen）对非 Claude 模型只暴露 OpenAI Chat Completions 协议。
插件内置的 `openai-bridge.mjs` 会自动完成协议转换：

- Anthropic `/v1/messages` 请求 → OpenAI `/v1/chat/completions` 请求（自动补充 `stream_options.include_usage` 和网关特征头）
- OpenAI 流式响应 → Anthropic SSE 事件（`message_start` / `content_block_delta` / `message_stop`）

因此可以通过配置向导选择任意 OpenAI 兼容模型，例如 opencode.ai/zen 的 `deepseek-v4-flash-free`。

## 安全说明

- 凭证使用 Windows DPAPI 加密，仅当前 Windows 用户可解密
- 插件不会在聊天、日志或输出中暴露凭证值
- 敏感工具（Bash、网络、额外目录）需要显式用户授权
- 每次调用都会清理和恢复环境变量

## 脚本

| 脚本 | 用途 |
|------|------|
| `scripts/configure-provider.ps1` | 配置第三方 API 凭证 |
| `scripts/doctor.ps1` | 诊断 CLI、provider 和 MCP 状态 |
| `scripts/start-mcp.ps1` | MCP 服务器启动入口（由 Codex 自动调用） |
| `scripts/openai-bridge.mjs` | 本地 Anthropic→OpenAI 协议转换桥 |
| `scripts/smoke-test.mjs` | 端到端冒烟测试 |

## 许可证

MIT
