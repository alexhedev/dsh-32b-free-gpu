#!/usr/bin/env node
// free-gateway.mjs v3 —— 免费优先网关（默认 0 元，和 worker.js 同一策略）
//
// 规则：默认只走免费上游；付费模型（硅基 GLM-5.3 / DS-V4-Pro 等）必须 --paid 或 ALLOW_PAID=1 才启用。
// 每个响应头带 X-Cost: free|paid，日志里也记，方便你一眼看出这次扣没扣钱。
//
// 启动: node free-gateway.mjs [--port 8790] [--token free] [--paid] [--local http://127.0.0.1:8080/v1]
// DSH : base_url=http://127.0.0.1:8790/v1  api_key=free  model=auto

import { readFileSync, appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg("port", 8790));
const HOST = arg("host", "127.0.0.1");
const GW_TOKEN = arg("token", "free");
const LOG = arg("log", homedir() + "/free-gateway.log");
const LOCAL_BASE = arg("local", process.env.LOCAL_BASE || "");
const ALLOW_PAID = argv.includes("--paid") || process.env.ALLOW_PAID === "1";
const PAID_BUDGET = Number(arg("paid-budget", process.env.PAID_BUDGET || 300)); // 付费兜底最多这么多次，超了自动退回免费链

const CRED = "/data/user/0/io.github.jackwener.dsh/files/dsh-home/.credentials.yaml";
let credText = "";
try { credText = readFileSync(CRED, "utf8"); } catch {}
const keyOf = (n) => {
  if (process.env[n]) return process.env[n];
  const m = credText.match(new RegExp(n + ":\\s*'?([^'\\n]+)'?"));
  return m ? m[1].trim() : "";
};

const PROVIDERS = {
  modelscope: { base: "https://api-inference.modelscope.cn/v1", keys: [keyOf("MODELSCOPE_API_KEY"), keyOf("MODELSCOPE_API_KEY2")].filter(Boolean) },
  sf: { base: "https://api.siliconflow.cn/v1", keys: [keyOf("SILICONFLOW_API_KEY"), keyOf("SILICONFLOW_API_KEY2")].filter(Boolean) },
  zhipu: { base: "https://open.bigmodel.cn/api/paas/v4", keys: [keyOf("ZHIPU_API_KEY")].filter(Boolean) },
  freelane: { base: process.env.FREELANE_BASE || "http://127.0.0.1:18899/v1", keys: ["none"] },
  poll: { base: "https://text.pollinations.ai/openai", keys: ["none"] },
};
if (LOCAL_BASE) PROVIDERS.local = { base: LOCAL_BASE.replace(/\/+$/, ""), keys: [process.env.LOCAL_KEY || "local"] };

// ---------- 热插拔远端（你自己跑的 30B：Kaggle / HF Space / 任何 OpenAI 兼容端点） ----------
// 用 `sh gwctl.sh remote <baseUrl> <key> [model]` 写 ~/.free-gateway-remote.json，改完立即生效，不用重启
const REMOTE_JSON = arg("remote-config", homedir() + "/.free-gateway-remote.json");
const readRemote = () => {
  try { const j = JSON.parse(readFileSync(REMOTE_JSON, "utf8")); return j && j.baseUrl ? j : null; } catch { return null; }
};

const FREE_CHAIN = [
  ["freelane", "deepseek-v4.1-flash-free"],   // DSH 自带免费通道：本机 18899 转发
  ["modelscope", "Qwen/Qwen3-235B-A22B-Instruct-2507"],
  ["poll", "openai-fast"],
];
const PAID_CHAIN = {
  max: [["zhipu", "glm-5.4"], ["sf", "deepseek-ai/DeepSeek-V4-Pro"], ["sf", "zai-org/GLM-5.3"]],
  smart: [["zhipu", "glm-5.4"], ["sf", "zai-org/GLM-5.3"], ["sf", "zai-org/GLM-5.3-Flash"]],
  fast: [["sf", "deepseek-ai/DeepSeek-V4.1-Flash"], ["sf", "deepseek-ai/DeepSeek-V4-Flash"]],
  coder: [["sf", "Qwen/Qwen3-Coder-30B-A3B-Instruct"]],
  small: [["sf", "Qwen/Qwen3-8B"]],
};
const TIER_KIND = { auto: "free", smart: "free", fast: "free", small: "free", max: "paid", coder: "paid", pro: "paid", best: "paid" };
if (LOCAL_BASE) FREE_CHAIN.push(["local", process.env.LOCAL_MODEL || "local"]);

const COOLDOWN_MS = 60_000;
const cooling = new Map();
const rr = {};
const pickKey = (name) => {
  const ks = PROVIDERS[name]?.keys || [];
  if (!ks.length) return null;
  rr[name] = ((rr[name] ?? -1) + 1) % ks.length;
  return ks[rr[name]];
};

const stats = { started: new Date().toISOString(), requests: 0, ok: 0, fail: 0, paidCalls: 0, byUpstream: {}, recent: [] };
const bump = (n, ok) => { const s = (stats.byUpstream[n] ||= { ok: 0, fail: 0 }); ok ? (s.ok++, stats.ok++) : (s.fail++, stats.fail++); };
const logRow = (o) => { stats.recent.unshift(o); if (stats.recent.length > 50) stats.recent.pop(); try { appendFileSync(LOG, JSON.stringify(o) + "\n"); } catch {} };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const send = (code, obj, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...headers }); res.end(JSON.stringify(obj)); };

  if (url.pathname === "/health") {
    const now = Date.now();
    return send(200, {
      ok: true, uptime: process.uptime() | 0, allowPaid: ALLOW_PAID,
      requests: stats.requests, ok: stats.ok, fail: stats.fail, paidCalls: stats.paidCalls,
      keys: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.keys.length])),
      remote: readRemote() ? { baseUrl: readRemote().baseUrl, model: readRemote().model } : "未配置",
      freeChain: FREE_CHAIN, paidChain: ALLOW_PAID ? PAID_CHAIN : "已禁用（未加 --paid）",
      cooling: [...cooling.entries()].filter(([, t]) => t > now).map(([k, t]) => ({ target: k, secsLeft: Math.round((t - now) / 1000) })),
    });
  }
  if (url.pathname === "/stats") return send(200, stats);

  const auth = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (GW_TOKEN && auth !== GW_TOKEN) return send(401, { error: { message: "bad token" } });

  if (url.pathname === "/v1/models" && req.method === "GET") {
    return send(200, { object: "list", data: Object.keys(TIER_KIND).map((t) => ({
      id: t, object: "model", owned_by: "free-gateway",
      note: TIER_KIND[t] === "free" ? "0 元档" : (ALLOW_PAID ? "付费档（会计费）" : "付费档已禁用，自动走免费档"),
    })) });
  }

  if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") {
    return send(404, { error: { message: "not found", paths: ["/v1/chat/completions", "/v1/models", "/health", "/stats"] } });
  }

  let body;
  try { body = JSON.parse(await new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d)); })); }
  catch { return send(400, { error: { message: "bad json" } }); }

  const asked = String(body.model || "").toLowerCase();
  const kind = TIER_KIND[asked] || "free";
  const tier = ["max", "smart", "fast", "coder", "small"].includes(asked) ? asked : "smart";
  const usePaid = ALLOW_PAID && kind === "paid" && stats.paidCalls < PAID_BUDGET;
  const paidLeft = ALLOW_PAID && stats.paidCalls < PAID_BUDGET;
  let steps = usePaid ? [...(PAID_CHAIN[tier] || []), ...FREE_CHAIN]
    : paidLeft ? [...FREE_CHAIN, ...(PAID_CHAIN.smart || [])]   // 免费链走完还不行，用 GLM-5.3-Flash 保底
    : FREE_CHAIN;
  const rm = readRemote();
  if (rm) {
    PROVIDERS.remote = { base: String(rm.baseUrl).replace(/\/+$/, ""), keys: [rm.key || "none"], model: rm.model };
    steps = [["remote", rm.model || "auto"], ...steps];
  }
  const stream = !!body.stream;
  const now = Date.now();
  const tried = [];
  const t0 = Date.now();
  stats.requests++;

  const ordered = [
    ...steps.filter(([p, m]) => !(cooling.get(p + ":" + m) > now)),
    ...steps.filter(([p, m]) => cooling.get(p + ":" + m) > now),
  ];

  for (const [pname, model] of ordered) {
    const key = pickKey(pname);
    if (!key) { tried.push(`${pname}:nokey`); continue; }
    try {
      const sendModel = pname === "remote" ? (PROVIDERS.remote.model || model) : model;
      const r = await fetch(PROVIDERS[pname].base + "/chat/completions", {
        method: "POST",
        headers: key === "none" ? { "Content-Type": "application/json" } : { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ ...body, model: sendModel, stream }),
        signal: AbortSignal.timeout(stream ? 180000 : 120000),
      });
      if (!r.ok) {
        const detail = (await r.text()).slice(0, 200);
        tried.push(`${pname}/${model}:${r.status}`);
        bump(pname, false);
        logRow({ t: new Date().toISOString(), up: pname, model, tier, cost: usePaid ? "paid" : "free", code: r.status, ms: Date.now() - t0, err: detail.slice(0, 60) });
        if ([401, 402, 403, 413, 429].includes(r.status) || r.status >= 500) { cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS); continue; }
        return send(r.status, { error: { message: detail, upstream: pname, model, tried } });
      }
      bump(pname, true);
      cooling.delete(pname + ":" + model);
      const isPaid = ["sf", "zhipu"].includes(pname);
      if (isPaid) stats.paidCalls++;
      const hdr = { "X-Upstream": pname, "X-Model": model, "X-Cost": isPaid ? "paid" : "free", "X-Tried": tried.join(",") || "-" };
      if (stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive", ...hdr });
        const reader = r.body.getReader();
        for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(Buffer.from(value)); }
        res.end();
      } else {
        send(200, await r.json(), hdr);
      }
      logRow({ t: new Date().toISOString(), up: pname, model, tier, cost: usePaid ? "paid" : "free", code: 200, ms: Date.now() - t0 });
      return;
    } catch (e) {
      tried.push(`${pname}:${String(e.message).slice(0, 40)}`);
      bump(pname, false);
      cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS);
      logRow({ t: new Date().toISOString(), up: pname, model, tier, ms: Date.now() - t0, err: String(e.message).slice(0, 60) });
    }
  }
  stats.fail++;
  send(503, { error: { message: "所有上游都失败（含免费兜底）", tried } });
});

server.listen(PORT, HOST, () => {
  console.log(`free-gateway v3  http://${HOST}:${PORT}/v1  token=${GW_TOKEN}  paid=${ALLOW_PAID ? "允许计费" : "关闭（0 元模式）"}`);
  console.log("提供商:", Object.entries(PROVIDERS).map(([k, v]) => `${k}(${v.keys.length}key)`).join(" "));
  console.log("免费链:", FREE_CHAIN.map(([p, m]) => `${p}:${m}`).join(" → "));
});
