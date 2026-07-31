#!/usr/bin/env node

import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(SCRIPT_DIR, "..");
const LAUNCHER = join(SCRIPT_DIR, "start-mcp.ps1");
const REQUIRED_TOOLS = [
  "claude_code",
  "claude_code_check",
  "claude_code_reply",
  "claude_code_session",
];

class McpClient {
  constructor() {
    this.child = null;
    this.buffer = "";
    this.stderr = "";
    this.nextId = 1;
    this.pending = new Map();
  }

  start(configPath) {
    const isWindows = process.platform === "win32";
    const executable = isWindows ? "powershell.exe" : "pwsh";
    const args = [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      LAUNCHER,
    ];
    if (configPath) args.push("-ConfigPath", resolve(configPath));
    this.child = spawn(executable, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1" },
      cwd: PLUGIN_ROOT,
      windowsHide: true,
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.consume(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-20_000);
    });
    this.child.on("error", (error) => this.rejectAll(error));
    this.child.on("exit", (code, signal) => {
      if (this.pending.size > 0) {
        const detail = this.stderr.trim();
        this.rejectAll(
          new Error(
            `MCP process exited before responding (code=${code}, signal=${signal})${detail ? `: ${detail}` : ""}`,
          ),
        );
      }
    });
  }

  consume(chunk) {
    this.buffer += chunk;
    while (true) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;

      let message;
      try {
        message = JSON.parse(line);
      } catch (error) {
        this.rejectAll(new Error(`Invalid MCP JSON: ${error.message}; line=${line}`));
        return;
      }

      if (message.id === undefined || message.id === null) continue;
      const waiter = this.pending.get(message.id);
      if (!waiter) continue;
      clearTimeout(waiter.timer);
      this.pending.delete(message.id);
      if (message.error) {
        waiter.reject(new Error(`MCP ${message.error.code}: ${message.error.message}`));
      } else {
        waiter.resolve(message.result);
      }
    }
  }

  request(method, params = {}, timeoutMs = 30_000) {
    if (!this.child?.stdin.writable) {
      return Promise.reject(new Error("MCP process stdin is not writable"));
    }
    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  rejectAll(error) {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  async close() {
    if (!this.child) return;
    this.child.stdin.end();
    await Promise.race([
      new Promise((resolve) => this.child.once("exit", resolve)),
      delay(2_000),
    ]);
    if (this.child.exitCode === null) this.child.kill();
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseToolResult(result) {
  const text = (result?.content ?? [])
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n")
    .trim();
  if (result?.isError) {
    throw new Error(`MCP tool failed: ${text || "unknown tool error"}`);
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`MCP tool returned non-JSON text: ${error.message}; text=${text}`);
  }
}

async function initialize(client) {
  await client.request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "codex-control-claude-smoke", version: "0.1.0" },
  }, 90_000);
  client.notify("notifications/initialized");
  const listed = await client.request("tools/list");
  const names = new Set((listed.tools ?? []).map((tool) => tool.name));
  const missing = REQUIRED_TOOLS.filter((name) => !names.has(name));
  if (missing.length > 0) {
    throw new Error(`MCP tools missing: ${missing.join(", ")}`);
  }
  console.log(`MCP tools: ${[...names].sort().join(", ")}`);
}

async function callTool(client, name, args, timeoutMs = 30_000) {
  const result = await client.request(
    "tools/call",
    { name, arguments: args },
    timeoutMs,
  );
  return parseToolResult(result);
}

async function runLiveSmoke(client) {
  const workdir = await mkdtemp(join(tmpdir(), "codex-control-claude-smoke-"));
  let sessionId;
  let terminal = false;
  try {
    const started = await callTool(
      client,
      "claude_code",
      {
        prompt: "Reply exactly READY. Do not use tools and do not create or modify files.",
        cwd: workdir,
        allowedTools: [],
        strictAllowedTools: true,
        maxTurns: 2,
      },
      60_000,
    );
    sessionId = started.sessionId;
    if (!sessionId) throw new Error(`Claude start returned no sessionId: ${JSON.stringify(started)}`);

    let cursor = 0;
    let finalPayload;
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await delay(1_000);
      const polled = await callTool(
        client,
        "claude_code_check",
        { action: "poll", sessionId, cursor },
        60_000,
      );
      if (Number.isInteger(polled.nextCursor)) cursor = polled.nextCursor;
      if ((polled.actions ?? []).length > 0 || polled.status === "waiting_permission") {
        throw new Error(`Unexpected permission request: ${JSON.stringify(polled.actions ?? [])}`);
      }
      if (["idle", "error", "cancelled"].includes(polled.status)) {
        terminal = true;
        finalPayload = polled;
        break;
      }
    }

    if (!terminal) throw new Error("Claude live smoke timed out");
    if (finalPayload.status !== "idle") {
      throw new Error(`Claude live smoke ended with ${finalPayload.status}: ${JSON.stringify(finalPayload)}`);
    }
    const rendered = JSON.stringify(finalPayload);
    if (!/READY/i.test(rendered)) {
      throw new Error(`Claude result did not contain READY: ${rendered}`);
    }
    const files = await readdir(workdir);
    if (files.length > 0) {
      throw new Error(`Claude live smoke wrote files: ${files.join(", ")}`);
    }
    console.log("Claude live smoke passed");
  } finally {
    if (sessionId && !terminal) {
      try {
        await callTool(client, "claude_code_session", { action: "cancel", sessionId });
      } catch {
        // Best-effort cleanup after the primary failure.
      }
    }
    await rm(workdir, { recursive: true, force: true });
  }
}

async function main() {
  let configPath;
  let live = false;
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--live") {
      live = true;
    } else if (args[index] === "--config" && args[index + 1]) {
      configPath = args[index + 1];
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${args[index]}`);
    }
  }

  const client = new McpClient();
  try {
    client.start(configPath);
    await initialize(client);
    console.log("MCP handshake passed");
    if (live) {
      await runLiveSmoke(client);
    }
  } finally {
    await client.close();
  }
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/PROVIDER_|auth|login|credential|api key|not logged in/i.test(message)) {
    console.error(`CLAUDE_PROVIDER_UNAVAILABLE: ${message}`);
    process.exitCode = 2;
  } else {
    console.error(message);
    process.exitCode = 1;
  }
}
