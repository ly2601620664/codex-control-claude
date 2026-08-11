#!/usr/bin/env node
/**
 * OpenAI-compatible bridge for codex-control-claude.
 *
 * Claude Code CLI speaks the Anthropic Messages protocol. Some third-party
 * gateways (e.g. opencode.ai/zen) expose non-Claude models only through the
 * OpenAI Chat Completions API. This bridge terminates the Anthropic protocol
 * locally, translates each /v1/messages request into /v1/chat/completions,
 * forwards it to the configured provider, and translates the streaming
 * response back into Anthropic SSE events.
 *
 * Environment:
 *   CCW_BRIDGE_PORT      local listen port (default 15723)
 *   CCW_PROVIDER_CONFIG  path to provider.json (optional; default derived)
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = Number(process.env.CCW_BRIDGE_PORT || 15723);
const PROVIDER_CONFIG =
  process.env.CCW_PROVIDER_CONFIG ||
  path.join(os.homedir(), ".codex", "plugin-data", "codex-control-claude", "provider.json");

function loadProvider() {
  const raw = fs.readFileSync(PROVIDER_CONFIG, "utf8");
  const cfg = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (cfg.schemaVersion !== 1) throw new Error("unsupported provider schemaVersion");
  return cfg;
}

function decryptCredential(cfg) {
  const secure = spawnSyncSecure(cfg.encryptedCredential);
  return secure;
}

function spawnSyncSecure(encrypted) {
  // Decrypt a DPAPI-protected SecureString inside a temp .ps1 file so command
  // line quoting cannot corrupt the PowerShell parse tree.
  const scriptPath = path.join(os.tmpdir(), `ccw-decrypt-${process.pid}.ps1`);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$s = ConvertTo-SecureString -String $env:CCW_ENC -ErrorAction Stop",
    "$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)",
    "try { [Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)) }",
    "finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b); $s.Dispose() }",
  ].join("\r\n");
  fs.writeFileSync(scriptPath, script, "utf8");
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.ComSpec || "cmd.exe",
      ["/c", "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { windowsHide: true, env: { ...process.env, CCW_ENC: encrypted } },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      try { fs.unlinkSync(scriptPath); } catch { /* best effort */ }
      if (code !== 0) return reject(new Error(`credential decrypt failed (${code}): ${err.trim()}`));
      resolve(out.trim());
    });
  });
}

function normalizeTextBlock(block) {
  if (typeof block === "string") return block;
  if (Array.isArray(block)) return block.map(normalizeTextBlock).join("");
  if (block && block.type === "text") return block.text ?? "";
  if (block && block.type === "image") return "[image]";
  return "";
}

function toOpenAIContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content ?? "");
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text") parts.push({ type: "text", text: block.text ?? "" });
    else if (block.type === "image") {
      const source = block.source || {};
      if (source.type === "base64" && source.media_type && source.data) {
        parts.push({
          type: "image_url",
          image_url: { url: `data:${source.media_type};base64,${source.data}` },
        });
      }
    } else if (block.type === "tool_use") {
      parts.push({ type: "text", text: `[tool_use ${block.name}: ${JSON.stringify(block.input ?? {})}]` });
    } else if (block.type === "tool_result") {
      const inner = Array.isArray(block.content)
        ? block.content.map((b) => normalizeTextBlock(b)).join("\n")
        : normalizeTextBlock(block.content);
      parts.push({ type: "text", text: `[tool_result: ${inner}]` });
    }
  }
  return parts.length ? parts : "";
}

function toOpenAITools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return tools
    .map((tool) => {
      if (!tool || typeof tool !== "object") return null;
      return {
        type: "function",
        function: {
          name: tool.name || "unknown",
          description: tool.description || "",
          parameters: tool.input_schema || tool.inputSchema || { type: "object", properties: {} },
        },
      };
    })
    .filter(Boolean);
}

function buildOpenAIBody(anthropicBody, cfg) {
  const messages = [];
  const system = anthropicBody.system;
  if (system) {
    const systemText = Array.isArray(system)
      ? system.map((b) => normalizeTextBlock(b)).join("\n")
      : normalizeTextBlock(system);
    if (systemText) messages.push({ role: "system", content: systemText });
  }
  for (const msg of anthropicBody.messages ?? []) {
    if (!msg || typeof msg !== "object") continue;
    const content = toOpenAIContent(msg.content);
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      // Keep tool_use blocks visible to the upstream model as text; a real
      // OpenAI-style tool_calls round-trip is added only for the response path.
      messages.push({ role: "assistant", content });
    } else {
      messages.push({ role: msg.role === "assistant" ? "assistant" : "user", content });
    }
  }

  const body = {
    model: anthropicBody.model || cfg.model,
    messages,
    stream: anthropicBody.stream !== false,
    stream_options: { include_usage: true },
  };
  if (Number.isInteger(anthropicBody.max_tokens)) body.max_tokens = anthropicBody.max_tokens;
  if (typeof anthropicBody.temperature === "number") body.temperature = anthropicBody.temperature;
  if (typeof anthropicBody.top_p === "number") body.top_p = anthropicBody.top_p;
  const tools = toOpenAITools(anthropicBody.tools);
  if (tools) body.tools = tools;
  return body;
}

function anthropicError(status, message) {
  return JSON.stringify({
    type: "error",
    error: { type: status === 401 ? "authentication_error" : "api_error", message },
  });
}

function streamToAnthropic(openAIChunk, state, out) {
  const choice = openAIChunk.choices?.[0];
  if (!choice) return;
  const delta = choice.delta || {};
  const finish = choice.finish_reason || null;

  if (!state.started) {
    state.started = true;
    state.msgId = openAIChunk.id || `msg_${Date.now()}`;
    out.write(`event: message_start\ndata: ${JSON.stringify({
      type: "message_start",
      message: {
        id: state.msgId,
        type: "message",
        role: "assistant",
        model: openAIChunk.model || "unknown",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    })}\n\n`);
  }

  if (delta.content) {
    if (!state.textBlockOpen) {
      state.textBlockOpen = true;
      state.index += 1;
      out.write(`event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index: state.index,
        content_block: { type: "text", text: "" },
      })}\n\n`);
    }
    out.write(`event: content_block_delta\ndata: ${JSON.stringify({
      type: "content_block_delta",
      index: state.index,
      delta: { type: "text_delta", text: delta.content },
    })}\n\n`);
  }

  if (delta.tool_calls && Array.isArray(delta.tool_calls)) {
    for (const tc of delta.tool_calls) {
      const fn = tc.function || {};
      if (tc.index !== undefined && tc.index !== state.lastToolIndex) {
        if (state.toolBlockOpen) {
          out.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: state.toolIndex })}\n\n`);
          state.toolBlockOpen = false;
        }
        state.toolBlockOpen = true;
        state.toolIndex = state.index + 1;
        state.index = state.toolIndex;
        state.lastToolIndex = tc.index;
        out.write(`event: content_block_start\ndata: ${JSON.stringify({
          type: "content_block_start",
          index: state.toolIndex,
          content_block: {
            type: "tool_use",
            id: tc.id || `toolu_${Date.now()}`,
            name: fn.name || "unknown",
            input: {},
          },
        })}\n\n`);
      }
      if (fn.arguments) {
        out.write(`event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          index: state.toolIndex,
          delta: { type: "input_json_delta", partial_json: fn.arguments },
        })}\n\n`);
      }
    }
  }

  if (finish) {
    if (state.textBlockOpen) {
      out.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: state.index })}\n\n`);
      state.textBlockOpen = false;
    }
    if (state.toolBlockOpen) {
      out.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: state.toolIndex })}\n\n`);
      state.toolBlockOpen = false;
    }
    const stopReason = finish === "tool_calls" ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn";
    const usage = openAIChunk.usage || {};
    out.write(`event: message_delta\ndata: ${JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: usage.completion_tokens ?? 0 },
    })}\n\n`);
    out.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
  }
}

function nonStreamToAnthropic(openAIResponse) {
  const choice = openAIResponse.choices?.[0] || {};
  const message = choice.message || {};
  const content = [];
  if (message.content) content.push({ type: "text", text: message.content });
  if (Array.isArray(message.tool_calls)) {
    for (const tc of message.tool_calls) {
      const fn = tc.function || {};
      let input = {};
      try { input = fn.arguments ? JSON.parse(fn.arguments) : {}; } catch { /* keep {} */ }
      content.push({ type: "tool_use", id: tc.id || `toolu_${Date.now()}`, name: fn.name || "unknown", input });
    }
  }
  const usage = openAIResponse.usage || {};
  return {
    id: openAIResponse.id || `msg_${Date.now()}`,
    type: "message",
    role: "assistant",
    model: openAIResponse.model || "unknown",
    content,
    stop_reason: choice.finish_reason === "tool_calls" ? "tool_use" : choice.finish_reason === "length" ? "max_tokens" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0 },
  };
}

const server = http.createServer(async (req, res) => {
  console.error(`[openai-bridge] ${req.method} ${req.url} from=${req.headers["user-agent"] || "?"}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    });
    return res.end();
  }

  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method !== "POST" || !/\/v1\/messages$/.test(url.pathname)) {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "not found" }));
  }

  let cfg;
  let credential;
  try {
    cfg = loadProvider();
    credential = await decryptCredential(cfg);
  } catch (error) {
    res.writeHead(500, { "Content-Type": "application/json" });
    return res.end(anthropicError(500, `provider config error: ${error.message}`));
  }

  let rawBody = "";
  for await (const chunk of req) rawBody += chunk;

  let anthropicBody;
  try {
    anthropicBody = JSON.parse(rawBody || "{}");
  } catch (error) {
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(anthropicError(400, `invalid JSON: ${error.message}`));
  }

  const upstream = cfg.baseUrl.replace(/\/+$/, "");
  const targetUrl = `${upstream}/v1/chat/completions`;
  const openAIBody = buildOpenAIBody(anthropicBody, cfg);
  const isStream = openAIBody.stream;

  const headers = {
    Authorization: cfg.authType === "ApiKey" ? `Bearer ${credential}` : `Bearer ${credential}`,
    "Content-Type": "application/json",
    "User-Agent": "opencode",
    "HTTP-Referer": "https://opencode.ai/",
    "X-Title": "opencode",
    "X-Source": "opencode",
    Accept: isStream ? "text/event-stream" : "application/json",
  };

  try {
    const upstreamRes = await fetch(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(openAIBody),
    });

    if (!upstreamRes.ok) {
      const errText = (await upstreamRes.text()).slice(0, 2000);
      res.writeHead(upstreamRes.status, { "Content-Type": "application/json" });
      return res.end(anthropicError(upstreamRes.status, `upstream ${upstreamRes.status}: ${errText}`));
    }

    if (!isStream) {
      const json = await upstreamRes.json();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(nonStreamToAnthropic(json)));
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const state = { started: false, index: -1, textBlockOpen: false, toolBlockOpen: false, toolIndex: -1, lastToolIndex: -1, msgId: null };
    let buffer = "";
    const reader = upstreamRes.body.getReader();
    const decoder = new TextDecoder();

    const flushLines = () => {
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line || !line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const chunk = JSON.parse(payload);
          streamToAnthropic(chunk, state, res);
        } catch {
          /* ignore malformed chunk */
        }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      flushLines();
    }
    buffer += decoder.decode();
    flushLines();

    if (!state.started) {
      state.started = true;
      state.msgId = `msg_${Date.now()}`;
      res.write(`event: message_start\ndata: ${JSON.stringify({
        type: "message_start",
        message: { id: state.msgId, type: "message", role: "assistant", model: openAIBody.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
      })}\n\n`);
    }
    res.write(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 0 } })}\n\n`);
    res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
    res.end();
  } catch (error) {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      return res.end(anthropicError(502, `upstream request failed: ${error.message}`));
    }
    res.end();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.error(`[openai-bridge] listening on http://127.0.0.1:${PORT}`);
});
