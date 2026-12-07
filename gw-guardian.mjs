#!/usr/bin/env node
// gw-guardian.mjs —— 网关守护进程（以 MCP stdio server 形式挂在 DSH 引擎上）
//
// 作用：
//   1) DSH 启动时引擎会自动拉起本进程（因为它在 cordis.patch.yml 里注册成 MCP server）
//   2) 本进程每 20 秒检查 127.0.0.1:8790，挂了就用 setsid 重新拉起 free-gateway.mjs
//   3) 对外只暴露一个 MCP 工具 gw_status，方便你/我在会话里查状态
//
// 所以行为是：打开 DSH → 网关自动在 → 中途被杀 → 20 秒内自动回来。

import { spawn, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";

const DIR = "/data/user/0/io.github.jackwener.dsh/files/home/gpu32b";
const GW = DIR + "/free-gateway.mjs";
const NODE = process.execPath;
const PORT = 8790;
const PAID_FLAG = homedir() + "/.free-gateway-allowpaid";   // 存在这个文件=允许付费保底
const LOG = DIR + "/gw.log";

let child = null;
let spawns = 0;
let lastCheck = { at: null, ok: null };

async function ping() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch {
    return false;
  }
}

function launch() {
  if (!existsSync(GW)) return false;
  try {
    // setsid：脱离引擎进程组，DSH 重启不会连带杀掉网关
    child = spawn("setsid", [NODE, GW, "--port", String(PORT), "--token", "free", ...(process.env.ALLOW_PAID === "1" || existsSync(PAID_FLAG) ? ["--paid", "--paid-budget", "300"] : [])], {
      detached: true,
      env: process.env,
      stdio: ["ignore", "ignore", "ignore"],
    });
    child.unref();
    spawns++;
    return true;
  } catch {
    return false;
  }
}

let busy = false;
async function ensure() {
  if (busy) return;
  busy = true;
  try {
    const ok = await ping();
    lastCheck = { at: new Date().toISOString(), ok };
    if (!ok) launch();
  } finally {
    busy = false;
  }
}

// 启动就检查一次，然后每 20 秒巡检
ensure();
const timer = setInterval(ensure, 20000); // 不 unref：保持进程存活（stdin 关闭后也要继续守护）

// ---------- 最小 MCP stdio server ----------
const TOOLS = [
  {
    name: "gw_status",
    description: "查看手机本地免费网关（127.0.0.1:8790）是否在线、冷却与远端配置；会自动拉起。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

async function handle(msg) {
  const { id, method, params } = msg || {};
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  const fail = (code, message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");

  if (method === "initialize") {
    return reply({
      protocolVersion: params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "gw-guardian", version: "1.0.0" },
    });
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: TOOLS });
  if (method === "tools/call") {
    if (params?.name !== "gw_status") return fail(-32602, "unknown tool");
    await ensure();
    let body = null;
    try { body = await (await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(3000) })).json(); } catch {}
    return reply({
      content: [{
        type: "text",
        text: JSON.stringify({ online: !!body, spawns, lastCheck, health: body }, null, 1).slice(0, 2000),
      }],
    });
  }
  if (id !== undefined) return fail(-32601, "method not found: " + method);
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  let msg; try { msg = JSON.parse(t); } catch { return; }
  handle(msg).catch(() => {});
});

process.on("SIGTERM", () => process.exit(0));
process.on("uncaughtException", () => {});
process.stderr.write("[gw-guardian] started, watchdog 20s\n");
