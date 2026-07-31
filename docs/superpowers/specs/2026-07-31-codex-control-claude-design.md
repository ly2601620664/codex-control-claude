# Codex Control Claude Codex Plugin Design

Status: Approved by the user on 2026-07-31

## Goal

Create and globally install a personal Codex plugin named `codex-control-claude` that lets Codex delegate coding tasks to Claude Code while keeping execution user-controlled. The plugin must work on this Windows 11 machine, connect Claude Code to an Anthropic-compatible third-party API without Anthropic login, avoid embedding credentials, and expose a repeatable workflow that Codex can follow reliably.

Success means a new Codex task can discover the plugin, start a Claude Code job in an explicitly selected workspace, poll it, handle permission requests, continue or cancel the session, and obtain the final result. A smoke test must prove MCP discovery and a no-write Claude Code call.

## Non-Goals

- Publishing the plugin to GitHub or the public Codex plugin directory.
- Running Claude Code as a remote service.
- Providing an operating-system sandbox, container, or VM boundary.
- Enabling unattended permission bypass or `--dangerously-skip-permissions`.
- Storing Anthropic credentials in plugin files or Codex configuration.
- Using Anthropic account login or `/login`.
- Translating an OpenAI-only API into the Anthropic Messages API.
- Automatically granting access outside the active project directory.

## Selected Approach

Build a thin Codex plugin around the maintained MIT-licensed package `@leo000001/claude-code-mcp` pinned to version `2.8.3`.

This approach was selected because it already provides Windows path handling, Git Bash detection, asynchronous jobs, session continuation, cancellation, explicit permission responses, turn limits, and budget controls. The older `@steipete/claude-code-mcp` project is archived and historically defaulted to bypassed permissions. `Shiyao-Huang/claude-code-mcp-server` calls the Anthropic Messages API for chat and review rather than running a coding agent that can work in a repository.

The exact package version is pinned in the secure launcher. Installation prewarms the npm cache so first use does not depend on discovering a newer release. Upgrades are explicit plugin maintenance operations.

Claude Code receives the third-party Base URL, model, and exactly one supported credential variable only in its child-process environment. A local configuration wizard encrypts the credential with Windows current-user DPAPI. This avoids Anthropic login and keeps the secret out of plugin files, Codex configuration, command-line arguments, and logs.

## Distribution Layout

The auditable source repository lives at:

`C:\Users\ASUS\Documents\Codex\2026-07-31\qin\outputs\codex-control-claude`

The globally installed personal-marketplace copy lives at:

`C:\Users\ASUS\plugins\codex-control-claude`

The personal marketplace file is:

`C:\Users\ASUS\.agents\plugins\marketplace.json`

The source repository contains:

```text
codex-control-claude/
  .codex-plugin/plugin.json
  .mcp.json
  README.md
  LICENSE
  THIRD_PARTY_NOTICES.md
  skills/
    codex-control-claude/
      SKILL.md
      agents/openai.yaml
  scripts/
    configure-provider.ps1
    start-mcp.ps1
    doctor.ps1
    smoke-test.mjs
  docs/
    third-party-api.md
  docs/superpowers/specs/
```

The global marketplace is created through the official `plugin-creator` scaffold flow. Existing marketplace entries are preserved, and the new entry is appended with installation policy `AVAILABLE`, authentication policy `ON_INSTALL`, and category `Developer Tools`.

## Components

### Plugin Manifest

`.codex-plugin/plugin.json` supplies a stable name, semantic version, Chinese-facing display metadata, the bundled skill path, and the `.mcp.json` reference. It advertises interactive and write capabilities without claiming an OS sandbox.

### MCP Server Configuration

`.mcp.json` defines one stdio server and launches `scripts/start-mcp.ps1` from the plugin root. The launcher decrypts the current-user DPAPI credential, injects `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, and either `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY`, sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, and starts exactly `@leo000001/claude-code-mcp@2.8.3`. No API key or authentication token is present in `.mcp.json`.

`scripts/configure-provider.ps1` gathers the Base URL, model, auth type, and secret locally. It accepts only HTTPS remote URLs or HTTP loopback URLs and atomically saves the encrypted configuration at `C:\Users\ASUS\.codex\plugin-data\codex-control-claude\provider.json`.

### Delegation Skill

The bundled skill teaches Codex the four-tool lifecycle:

1. Start a job with `claude_code` and retain `sessionId`.
2. Poll with `claude_code_check`, advancing `nextCursor` without replaying events.
3. Respond to permission requests only within the policy below.
4. Continue with `claude_code_reply`, inspect or cancel with `claude_code_session`, and report the final result.

The skill also defines concise Chinese invocation copy in `agents/openai.yaml` and is validated with the global Chinese description audit.

### Diagnostics

`doctor.ps1` checks Node.js, npm/npx, Claude Code, Git Bash, the personal plugin installation, marketplace visibility, the pinned npm package, MCP configuration syntax, provider fields, and whether the current Windows user can decrypt the credential. It never converts the credential to printable text.

`smoke-test.mjs` performs an MCP initialize and tool-list handshake. When authentication is available, it starts one no-write Claude Code task in a temporary directory, polls to completion, and cancels/cleans up any unfinished session. It does not modify a user repository.

## Permission Model

There are two approval layers.

First, Codex keeps all four plugin MCP tools in `prompt` approval mode. This makes job starts, continuation, polling, session management, and child permission responses visible to the user. The plugin does not silently relax this policy; the user may tune it later in global Codex configuration.

Second, the Claude Code MCP server runs with `permissionMode=default`:

- Analysis jobs pre-approve only `Read`, `Glob`, and `Grep`.
- A modification job may pre-approve `Edit` and `Write` only after the user explicitly delegates implementation.
- `Bash`, network-capable tools, access to additional directories, and other unlisted tools require an explicit permission decision.
- The skill must not respond with `allow` or `allow_for_session` for those requests without user authorization.
- `cwd` must be an existing absolute directory selected from the active task context.
- `advanced.additionalDirectories` is empty unless the user names another directory.
- Delegated jobs default to `maxTurns: 24`. The user can request a different limit or a `maxBudgetUsd` cap.

The MCP server and Claude Code run as child processes under the same Windows user. This design prevents silent approval bypass but is not a hard filesystem or process sandbox. Environment variables inherited by the child may contain secrets, so the workflow does not grant terminal access automatically and never echoes environment contents for diagnostics.

## Data Flow

```text
User request
  -> Codex selects the codex-control-claude skill
  -> Codex calls the plugin MCP server
  -> pinned Claude Code MCP package starts a Claude Code session
  -> Claude Code operates under cwd and tool permission limits
  -> Codex polls events and surfaces permission requests
  -> user authorizes or denies sensitive actions
  -> Codex returns the verified result and session status
```

## Error Handling

- Missing Node.js, npm, Git Bash, or Claude configuration produces an actionable diagnostic and no job start.
- Provider configuration and authentication failures are reported without exposing tokens; the user is directed to the local configuration wizard, never Claude Code login.
- A missing or inaccessible `cwd` is rejected before delegation.
- Permission requests time out to denial rather than approval.
- Session IDs and cursors are retained during a task to prevent duplicated work.
- Long-running work can be cancelled; smoke tests always clean up started sessions.
- MCP startup or protocol failures include the exact failed layer: launcher, server initialization, tool discovery, authentication, or Claude session.

## Installation

1. Scaffold the source plugin and validate its manifest.
2. Add the skill, DPAPI provider configurator, secure launcher, diagnostics, documentation, and pinned MCP definition.
3. Run the plugin validator and skill validator.
4. Run the Chinese skill-description audit.
5. Prewarm the exact npm package version.
6. Scaffold/update the default personal marketplace and synchronize the validated source into `C:\Users\ASUS\plugins\codex-control-claude`.
7. Install with `codex plugin add codex-control-claude@personal`.
8. Confirm the installed path and enabled status with `codex plugin list`.
9. Configure the third-party provider locally, then run diagnostics, MCP handshake, and the no-write smoke test.

A new Codex task is required after installation so the plugin's skill and MCP tools are loaded into a fresh task context.

## Verification Criteria

- `validate_plugin.py` passes.
- The bundled skill passes `quick_validate.py`.
- The Chinese UI-description audit reports no issue for the new skill.
- `codex plugin list` reports `codex-control-claude@personal` as installed and enabled.
- The MCP server initializes and exposes `claude_code`, `claude_code_check`, `claude_code_reply`, and `claude_code_session`.
- Diagnostics do not print secret values.
- A no-write Claude Code prompt completes in a temporary directory, or missing third-party provider details are the only clearly reported external blocker.
- No bypass-permissions flag appears in plugin files or runtime arguments.

## Maintenance

Dependency upgrades are deliberate: review the upstream changelog and security policy, change the single pinned version, rerun all validation and smoke tests, update the plugin cachebuster with the official helper, and reinstall from the personal marketplace. Marketplace JSON is not hand-edited during updates.
