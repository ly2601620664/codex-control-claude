# Codex Control Claude Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build, validate, and globally install a personal Codex plugin that delegates controlled coding work to Claude Code.

**Architecture:** Package the pinned `@leo000001/claude-code-mcp@2.8.3` stdio server in a thin Codex plugin. A PowerShell launcher reads a current-user DPAPI-encrypted third-party provider configuration and injects it only into the Claude Code child process, without Anthropic login. Add one concise skill that governs job lifecycle and child permissions, plus deterministic doctor and MCP smoke-test scripts. Keep the auditable source in `outputs/codex-control-claude` and install a synchronized copy through the default personal marketplace.

**Tech Stack:** Codex plugin manifest, MCP stdio JSON-RPC, Node.js 24, PowerShell 5.1+, npm/npx, Markdown/YAML/JSON.

---

## File Map

- `.codex-plugin/plugin.json`: Codex identity, UI metadata, skill and MCP references.
- `.mcp.json`: Pinned stdio MCP launch command.
- `scripts/configure-provider.ps1`: Interactive third-party provider setup and DPAPI encryption.
- `scripts/start-mcp.ps1`: Secret-minimizing child environment and pinned MCP launch.
- `.gitignore`: Ignore transient npm and smoke-test output.
- `skills/codex-control-claude/SKILL.md`: Delegation, polling, and permission workflow.
- `skills/codex-control-claude/agents/openai.yaml`: Chinese skill-list metadata and MCP dependency.
- `scripts/doctor.ps1`: Read-only environment and installation diagnostics.
- `scripts/smoke-test.mjs`: MCP initialize/tools-list test and optional live no-write Claude call.
- `README.md`: User-facing setup, invocation, safety boundary, and maintenance.
- `docs/third-party-api.md`: Third-party API compatibility, setup, storage, and troubleshooting.
- `LICENSE`: MIT license for original plugin files.
- `THIRD_PARTY_NOTICES.md`: Upstream package and license attribution.
- `docs/superpowers/specs/2026-07-31-codex-control-claude-design.md`: Approved design.

### Task 1: Scaffold and Manifest

**Files:**
- Create: `.codex-plugin/plugin.json`
- Create: `.mcp.json`
- Create: `.gitignore`

- [ ] **Step 1: Scaffold the plugin structure**

Run from the official plugin-creator skill root:

```powershell
python scripts/create_basic_plugin.py codex-control-claude `
  --path C:\Users\ASUS\Documents\Codex\2026-07-31\qin\outputs `
  --with-skills --with-scripts --with-mcp
```

Expected: the existing design repository gains `.codex-plugin`, `skills`, `scripts`, and `.mcp.json` without changing the approved spec.

- [ ] **Step 2: Replace the generated manifest**

Use this complete `.codex-plugin/plugin.json`:

```json
{
  "name": "codex-control-claude",
  "version": "0.1.0",
  "description": "Delegate controlled coding tasks from Codex to Claude Code.",
  "author": { "name": "Local developer" },
  "license": "MIT",
  "keywords": ["claude-code", "delegation", "mcp", "coding-agent"],
  "skills": "./skills/",
  "mcpServers": "./.mcp.json",
  "interface": {
    "displayName": "Codex Control Claude",
    "shortDescription": "让 Codex 受控调用 Claude Code 完成编码任务。",
    "longDescription": "在指定项目目录中启动、轮询、续接和取消 Claude Code 任务，并保留显式权限审批。",
    "developerName": "Local developer",
    "category": "Developer Tools",
    "capabilities": ["Interactive", "Write"],
    "defaultPrompt": [
      "让 Claude Code 在当前项目中分析这个问题。",
      "委派 Claude Code 实现这项修改，并保留命令审批。",
      "查看或取消当前 Claude Code 任务。"
    ]
  }
}
```

- [ ] **Step 3: Pin the MCP server**

Use this complete `.mcp.json`:

```json
{
  "mcpServers": {
    "codex-control-claude": {
      "command": "npx",
      "args": ["-y", "@leo000001/claude-code-mcp@2.8.3"]
    }
  }
}
```

- [ ] **Step 4: Add transient-file ignores**

```gitignore
node_modules/
.smoke/
*.log
```

- [ ] **Step 5: Run early manifest validation**

Run:

```powershell
python C:\Users\ASUS\.codex\skills\.system\plugin-creator\scripts\validate_plugin.py .
```

Expected: validation passes with no placeholder or schema error.

- [ ] **Step 6: Commit the scaffold**

```powershell
git add .codex-plugin/plugin.json .mcp.json .gitignore
git commit -m "feat: scaffold claude code worker plugin"
```

### Task 2: Delegation Skill

**Files:**
- Create: `skills/codex-control-claude/SKILL.md`
- Create: `skills/codex-control-claude/agents/openai.yaml`

- [ ] **Step 1: Initialize the skill metadata**

Run `init_skill.py` with `--interface` values for display name, Chinese short description, and a default prompt that mentions `$codex-control-claude`. Do not create example or resource files.

- [ ] **Step 2: Write the workflow contract**

Use this complete `SKILL.md`:

```markdown
---
name: codex-control-claude
description: Delegate coding analysis, implementation, review, and debugging tasks from Codex to a local Claude Code worker through MCP. Use when the user asks Codex to call, consult, hand work to, or continue work with Claude Code.
---

# Codex Control Claude

Delegate only the task the user placed in scope. Keep the Claude session inside the selected project and preserve explicit approval for sensitive tools.

## Preflight

1. Resolve `cwd` to an existing absolute project directory.
2. If MCP startup readiness is uncertain, run `scripts/doctor.ps1` from the plugin root.
3. Do not print environment-variable values or Claude credential files.

## Choose A Mode

For analysis, review, or diagnosis, start `claude_code` with:

```json
{
  "allowedTools": ["Read", "Glob", "Grep"],
  "strictAllowedTools": true,
  "maxTurns": 24
}
```

For implementation explicitly requested by the user, start with:

```json
{
  "allowedTools": ["Read", "Glob", "Grep", "Edit", "Write"],
  "strictAllowedTools": false,
  "maxTurns": 24
}
```

Always include the absolute `cwd`. Do not set a bypass permission mode. Do not add `advanced.additionalDirectories` unless the user names them.

## Run The Session

1. Call `claude_code` with a self-contained prompt, `cwd`, and the selected policy.
2. Retain the returned `sessionId`; initialize `cursor` to `0`.
3. Poll with `claude_code_check(action="poll")`. Pass the last `nextCursor` on every subsequent poll and follow the returned poll interval.
4. If status is `waiting_permission`, inspect every action. Do not approve `Bash`, network-capable tools, additional directories, or tools outside the selected policy without user authorization.
5. Resume polling until status is `idle`, `error`, or `cancelled`.
6. Report the final result, files changed, verification performed, and any denied or timed-out action.

Do not turn a failed or incomplete Claude run into an unreported Codex-side implementation. State which worker layer failed before deciding the next in-scope step.

## Continue Or Stop

- Use `claude_code_reply` with the same `sessionId` for a user-requested follow-up.
- Use `claude_code_session(action="get")` to inspect state.
- Use `claude_code_session(action="cancel")` when the user cancels, the task exceeds scope, or cleanup is required.
- Never resume a session from another project without confirming its `cwd` and task scope.
```

- [ ] **Step 3: Generate Chinese UI metadata**

Use:

```yaml
interface:
  display_name: "Codex Control Claude"
  short_description: "让 Codex 受控委派 Claude Code 执行编码任务。"
  default_prompt: "Use $codex-control-claude to delegate this coding task to Claude Code with controlled permissions."
dependencies:
  tools:
    - type: "mcp"
      value: "codex-control-claude"
      description: "本地 Claude Code 任务与会话控制工具。"
      transport: "stdio"
policy:
  allow_implicit_invocation: true
```

- [ ] **Step 4: Validate the skill**

Run:

```powershell
python C:\Users\ASUS\.codex\skills\.system\skill-creator\scripts\quick_validate.py skills\codex-control-claude
```

Expected: `Skill is valid!`

- [ ] **Step 5: Commit the skill**

```powershell
git add skills/codex-control-claude
git commit -m "feat: add controlled claude delegation skill"
```

### Task 3: Read-Only Doctor

**Files:**
- Create: `scripts/doctor.ps1`

- [ ] **Step 1: Write diagnostics with explicit checks**

Implement a PowerShell script that records `{Name, Required, Passed, Detail}` objects and never prints environment-variable values. Its checks are:

```powershell
param(
  [string]$PluginRoot = (Split-Path -Parent $PSScriptRoot),
  [switch]$SkipNetwork
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$checks = [System.Collections.Generic.List[object]]::new()

function Add-Check([string]$Name, [bool]$Required, [bool]$Passed, [string]$Detail) {
  $checks.Add([pscustomobject]@{
    Name = $Name; Required = $Required; Passed = $Passed; Detail = $Detail
  })
}

function Find-Command([string[]]$Names) {
  foreach ($name in $Names) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
  }
  return $null
}

$node = Find-Command @('node.exe', 'node')
$npm = Find-Command @('npm.cmd', 'npm')
$npx = Find-Command @('npx.cmd', 'npx')
$codex = Find-Command @('codex.cmd', 'codex')
$gitBash = 'C:\Program Files\Git\bin\bash.exe'

Add-Check 'Node.js' $true ([bool]$node) $(if ($node) { & $node --version } else { 'not found' })
Add-Check 'npm' $true ([bool]$npm) $(if ($npm) { $npm } else { 'not found' })
Add-Check 'npx' $true ([bool]$npx) $(if ($npx) { $npx } else { 'not found' })
Add-Check 'Git Bash' $true (Test-Path -LiteralPath $gitBash) $gitBash
Add-Check 'Claude settings' $true (Test-Path -LiteralPath "$env:USERPROFILE\.claude\settings.json") 'settings file present'
Add-Check 'Anthropic API key env' $false (-not [string]::IsNullOrWhiteSpace($env:ANTHROPIC_API_KEY)) 'presence only'
Add-Check 'Anthropic auth token env' $false (-not [string]::IsNullOrWhiteSpace($env:ANTHROPIC_AUTH_TOKEN)) 'presence only'

$manifest = Join-Path $PluginRoot '.codex-plugin\plugin.json'
$mcp = Join-Path $PluginRoot '.mcp.json'
Add-Check 'Plugin manifest' $true (Test-Path -LiteralPath $manifest) $manifest
Add-Check 'MCP configuration' $true (Test-Path -LiteralPath $mcp) $mcp

foreach ($jsonPath in @($manifest, $mcp)) {
  if (Test-Path -LiteralPath $jsonPath) {
    try {
      Get-Content -LiteralPath $jsonPath -Raw -Encoding UTF8 | ConvertFrom-Json | Out-Null
      Add-Check "JSON: $(Split-Path -Leaf $jsonPath)" $true $true 'valid JSON'
    } catch {
      Add-Check "JSON: $(Split-Path -Leaf $jsonPath)" $true $false $_.Exception.Message
    }
  }
}

if (-not $SkipNetwork -and $npm) {
  $version = & $npm view '@leo000001/claude-code-mcp@2.8.3' version --json 2>$null
  Add-Check 'Pinned npm package' $true ($LASTEXITCODE -eq 0 -and ($version -join '') -match '2\.8\.3') 'expected 2.8.3'
}

if ($codex) {
  $pluginList = & $codex plugin list 2>&1 | Out-String
  Add-Check 'Global plugin installation' $false ($pluginList -match 'codex-control-claude@personal') 'personal marketplace'
}

$checks | Format-Table -AutoSize
$failed = @($checks | Where-Object { $_.Required -and -not $_.Passed })
if ($failed.Count -gt 0) { exit 1 }
```

- [ ] **Step 2: Verify failure behavior before installation**

Run:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\doctor.ps1 -SkipNetwork
```

Expected before global install: all required source checks pass; the optional global-installation check may be false.

- [ ] **Step 3: Verify secret redaction**

Set sentinel values in a child PowerShell process, run the doctor, and assert the sentinel strings do not appear in captured output. Only `presence only` may be printed.

- [ ] **Step 4: Commit diagnostics**

```powershell
git add scripts/doctor.ps1
git commit -m "feat: add plugin environment doctor"
```

### Task 4: MCP Protocol Smoke Test

**Files:**
- Create: `scripts/smoke-test.mjs`

- [ ] **Step 1: Implement request correlation and line parsing**

Use Node built-ins only. Spawn `npx.cmd` on Windows and `npx` elsewhere with `-y @leo000001/claude-code-mcp@2.8.3`. Maintain an incrementing request ID and a `Map` of pending promises. Parse one JSON-RPC object per stdout line; send logs to stderr so protocol output remains clean.

```javascript
const executable = process.platform === "win32" ? "npx.cmd" : "npx";
const child = spawn(executable, ["-y", "@leo000001/claude-code-mcp@2.8.3"], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, NO_COLOR: "1" },
  windowsHide: true,
});

function send(method, params = {}) {
  const id = nextId++;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
```

Reject malformed protocol responses, JSON-RPC errors, process exit with pending requests, and individual requests that exceed their timeout.

- [ ] **Step 2: Implement MCP discovery**

Send the following initialize request, then `notifications/initialized`, then `tools/list`:

```json
{
  "protocolVersion": "2024-11-05",
  "capabilities": {},
  "clientInfo": { "name": "codex-control-claude-smoke", "version": "0.1.0" }
}
```

Assert that the tool-name set equals or contains:

```javascript
const requiredTools = [
  "claude_code",
  "claude_code_check",
  "claude_code_reply",
  "claude_code_session",
];
```

Default invocation stops after discovery, closes stdin, terminates the child, and prints `MCP handshake passed`.

- [ ] **Step 3: Add optional `--live` no-write test**

Create a temporary directory and call `tools/call` for `claude_code` with:

```javascript
{
  prompt: "Reply exactly READY. Do not use tools and do not create or modify files.",
  cwd: temporaryDirectory,
  allowedTools: [],
  strictAllowedTools: true,
  maxTurns: 2,
}
```

Parse the returned text as JSON, retain `sessionId`, and poll `claude_code_check` with `{action:"poll", sessionId, cursor}`. Advance to `nextCursor` until status is `idle`, `error`, or `cancelled`. Fail if permission actions appear, if the final result is not successful, or if any file appears in the temporary directory. On timeout or failure, call `claude_code_session` with `{action:"cancel", sessionId}` before process cleanup.

- [ ] **Step 4: Run the handshake test**

```powershell
node scripts\smoke-test.mjs
```

Expected: tool discovery lists all four required tools and prints `MCP handshake passed`.

- [ ] **Step 5: Run the live no-write test**

```powershell
node scripts\smoke-test.mjs --live
```

Expected: `Claude live smoke passed`, no permission request, and an empty temporary directory. If authentication is unavailable, report that as the only external blocker and keep the handshake result.

- [ ] **Step 6: Commit the smoke test**

```powershell
git add scripts/smoke-test.mjs
git commit -m "test: add claude mcp smoke test"
```

### Task 5: Documentation and Attribution

**Files:**
- Create: `README.md`
- Create: `LICENSE`
- Create: `THIRD_PARTY_NOTICES.md`

- [ ] **Step 1: Write README sections**

Document the exact global install location, natural-language and `$codex-control-claude` invocation examples, analysis versus implementation permissions, the four-tool lifecycle, `doctor.ps1`, `smoke-test.mjs`, authentication setup, the pinned dependency, and the same-user-process boundary. Include this warning verbatim:

```text
This plugin does not provide a container or OS sandbox. Claude Code runs as the same Windows user as Codex. Do not approve Bash, network access, or additional directories unless the requested task requires them.
```

- [ ] **Step 2: Add the MIT license**

Use the standard MIT license text with copyright `2026 Local developer` for original plugin files.

- [ ] **Step 3: Add upstream notice**

Attribute `xihuai18/claude-code-mcp`, package `@leo000001/claude-code-mcp` version `2.8.3`, repository URL, and MIT license. State that the dependency is launched as a separate npm-distributed MCP process and its source is not copied into this repository.

- [ ] **Step 4: Check docs and commit**

```powershell
rg -n "dangerously-skip-permissions|ANTHROPIC_API_KEY=|ANTHROPIC_AUTH_TOKEN=" .
git diff --check
git add README.md LICENSE THIRD_PARTY_NOTICES.md
git commit -m "docs: document claude worker usage and licensing"
```

Expected: the bypass string appears only in a prohibition, and no secret assignment appears.

### Task 6: Validate and Install Globally

**Files:**
- Create: `C:\Users\ASUS\.agents\plugins\marketplace.json` through the scaffold helper.
- Create: `C:\Users\ASUS\plugins\codex-control-claude\` as the installed source copy.

- [ ] **Step 1: Run all source validators**

```powershell
python C:\Users\ASUS\.codex\skills\.system\plugin-creator\scripts\validate_plugin.py .
python C:\Users\ASUS\.codex\skills\.system\skill-creator\scripts\quick_validate.py skills\codex-control-claude
powershell -ExecutionPolicy Bypass -File C:\Users\ASUS\.codex\skills\chinese-skill-descriptions\scripts\audit_skill_ui_descriptions.ps1
powershell -ExecutionPolicy Bypass -File scripts\doctor.ps1
node scripts\smoke-test.mjs
```

Expected: plugin and skill validators pass, the new skill has a Chinese short description, required doctor checks pass, and MCP discovery passes.

- [ ] **Step 2: Prewarm the exact npm dependency**

```powershell
npm.cmd cache add @leo000001/claude-code-mcp@2.8.3
npm.cmd cache ls @leo000001/claude-code-mcp@2.8.3
```

Expected: the exact package tarball is present in the npm cache. Do not change the pinned version.

- [ ] **Step 3: Create the personal marketplace entry**

```powershell
python C:\Users\ASUS\.codex\skills\.system\plugin-creator\scripts\create_basic_plugin.py codex-control-claude `
  --with-skills --with-scripts --with-mcp --with-marketplace `
  --category "Developer Tools"
```

Expected: `C:\Users\ASUS\.agents\plugins\marketplace.json` is created with marketplace name `personal`, and its source path is `./plugins/codex-control-claude`.

- [ ] **Step 4: Synchronize validated source into the global path**

Copy all source files except `.git` into `C:\Users\ASUS\plugins\codex-control-claude`, preserving the helper-created marketplace. Verify the resolved destination starts with `C:\Users\ASUS\plugins\codex-control-claude` before copying.

- [ ] **Step 5: Install from the personal marketplace**

```powershell
C:\Users\ASUS\.codex\cli-npm\codex.cmd plugin add codex-control-claude@personal --json
C:\Users\ASUS\.codex\cli-npm\codex.cmd plugin list
```

Expected: `codex-control-claude@personal` reports `installed, enabled` and version `0.1.0`.

- [ ] **Step 6: Confirm approval policy is not relaxed**

Inspect `C:\Users\ASUS\.codex\config.toml` for `plugins."codex-control-claude"`. Fail verification if any of the four tools has `approval_mode = "approve"` or if the server has `default_tools_approval_mode = "approve"`. The default prompt policy is retained; no automatic approval override is added.

- [ ] **Step 7: Re-run post-install diagnostics**

```powershell
powershell -ExecutionPolicy Bypass -File C:\Users\ASUS\plugins\codex-control-claude\scripts\doctor.ps1
node C:\Users\ASUS\plugins\codex-control-claude\scripts\smoke-test.mjs
node C:\Users\ASUS\plugins\codex-control-claude\scripts\smoke-test.mjs --live
```

Expected: global installation is detected, handshake passes, and the live no-write task passes. Authentication may be reported as the only external blocker.

### Task 7: Final Audit and Release Commit

**Files:**
- Modify only files already listed in this plan if validation finds a defect.

- [ ] **Step 1: Scan for unsafe or stale content**

```powershell
rg -n --hidden --glob '!.git/**' --glob '!docs/superpowers/**' `
  'dangerously-skip-permissions|@leo000001/claude-code-mcp@(?!2\.8\.3)|sk-ant-' .
git diff --check
```

Expected: no bypass flag in runtime files, no unpinned MCP version, no credential-shaped text, and no whitespace errors. Validators separately reject generated placeholders.

- [ ] **Step 2: Verify repository and installed copy match**

Compare SHA-256 hashes for manifest, MCP config, skill, metadata, scripts, README, license, and notice between the source repository and `C:\Users\ASUS\plugins\codex-control-claude`.

- [ ] **Step 3: Commit final validation changes**

```powershell
git add .
git commit -m "chore: finalize global claude worker installation"
git status --short --branch
```

Expected: a clean `main` branch. If there are no final source changes, do not create an empty commit.

- [ ] **Step 4: Record handoff facts**

Report the installed plugin selector, source path, global path, pinned upstream version, validator results, live-test result, and the requirement to start a new Codex task before first use.
