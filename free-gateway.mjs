#!/usr/bin/env node
// free-gateway.mjs v2 —— 手机/ARM 上的 OpenAI 兼容网关（Cloudflare Worker 的本地版）
// 与 worker.js 同一套档位、同一条降级链、同样的 60s 冷却。
// 用途：Worker 还没上线、或想完全不依赖外网服务时，先在本机顶着。
//
// 启动: node free-gateway.mjs [--port 8790] [--host 127.0.0.1] [--token free] [--local http://127.0.0.1:8080/v1]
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

const CRED = "/data/user/0/io.github.jackwener.dsh/files/dsh-home/.credentials.yaml";
let credText = "";
try { credText = readFileSync(CRED, "utf8"); } catch {}
const keyOf = (n) => {
  if (process.env[n]) return process.env[n];
  const m = credText.match(new RegExp(n + ":\\s*'?([^'\\n]+)'?"));
  return m ? m[1].trim() : "";
};

// ---------- 上游注册表（provider + key 池，支持轮换） ----------
const PROVIDERS = {
  zhipu: { base: "https://open.bigmodel.cn/api/paas/v4", keys: [keyOf("ZHIPU_API_KEY"), keyOf("ZHIPU_API_KEY2")].filter(Boolean) },
  sf: { base: "https://api.siliconflow.cn/v1", keys: [keyOf("SILICONFLOW_API_KEY"), keyOf("SILICONFLOW_API_KEY2"), keyOf("SILICONFLOW_API_KEY3")].filter(Boolean) },
  poll: { base: "https://text.pollinations.ai/openai", keys: ["none"] },
};
if (LOCAL_BASE) {
  PROVIDERS.local = { base: LOCAL_BASE.replace(/\/+$/, ""), keys: [process.env.LOCAL_KEY || "local"] };
}

// ---------- 档位 → 降级链（顺序即优先级） ----------
const CHAIN = {
  max: [["zhipu", "glm-5.4"], ["sf", "deepseek-ai/DeepSeek-V4-Pro"], ["sf", "zai-org/GLM-5.3"],
        ["sf", "zai-org/GLM-5.3-Flash"], ["poll", "openai-fast"]],
  smart: [["zhipu", "glm-5.4"], ["sf", "zai-org/GLM-5.3"], ["sf", "zai-org/GLM-5.3-Flash"], ["poll", "openai-fast"]],
  fast: [["sf", "deepseek-ai/DeepSeek-V4.1-Flash"], ["sf", "deepseek-ai/DeepSeek-V4-Flash"], ["sf", "zai-org/GLM-5.3-Flash"], ["poll", "openai-fast"]],
  coder: [["sf", "Qwen/Qwen3-Coder-30B-A3B-Instruct"], ["sf", "zai-org/GLM-5.3"], ["poll", "openai-fast"]],
  small: [["sf", "Qwen/Qwen3-8B"], ["sf", "deepseek-ai/DeepSeek-V4-Flash"], ["poll", "openai-fast"]],
};
if (LOCAL_BASE) for (const t of Object.keys(CHAIN)) CHAIN[t].push(["local", process.env.LOCAL_MODEL || "local"]);

const ALIAS = { auto: "smart", default: "smart", "gpt-4o": "smart", "deepseek-chat": "smart", pro: "max", best: "max" };
const COOLDOWN_MS = 60_000;
const cooling = new Map();
const rr = {};
const pickKey = (name) => {
  const ks = PROVIDERS[name]?.keys || [];
  if (!ks.length) return null;
  rr[name] = ((rr[name] ?? -1) + 1) % ks.length;
  return ks[rr[name]];
};

const stats = { started: new Date().toISOString(), requests: 0, ok: 0, fail: 0, byUpstream: {}, recent: [] };
const bump = (n, ok) => { const s = (stats.byUpstream[n] ||= { ok: 0, fail: 0 }); ok ? (s.ok++, stats.ok++) : (s.fail++, stats.fail++); };
const logRow = (o) => { stats.recent.unshift(o); if (stats.recent.length > 50) stats.recent.pop(); try { appendFileSync(LOG, JSON.stringify(o) + "\n"); } catch {} };
const resolveTier = (m) => {
  const k = String(m || "").toLowerCase();
  return ALIAS[k] || (CHAIN[k] ? k : "smart");
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const send = (code, obj, headers = {}) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...headers });
    res.end(JSON.stringify(obj));
  };

  if (url.pathname === "/health") {
    const now = Date.now();
    return send(200, { ok: true, uptime: process.uptime() | 0, requests: stats.requests, ok: stats.ok, fail: stats.fail,
      byUpstream: stats.byUpstream,
      keys: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.keys.length])),
      cooling: [...cooling.entries()].filter(([, t]) => t > now).map(([k, t]) => ({ target: k, secsLeft: Math.round((t - now) / 1000) })),
      tiers: Object.keys(CHAIN) });
  }
  if (url.pathname === "/stats") return send(200, stats);

  const auth = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (GW_TOKEN && auth !== GW_TOKEN) return send(401, { error: { message: "bad token" } });

  if (url.pathname === "/v1/models" && req.method === "GET") {
    return send(200, { object: "list", data: Object.keys(CHAIN).map((t) => ({
      id: t, object: "model", owned_by: "free-gateway", note: CHAIN[t].map(([p, m]) => `${p}:${m}`).join(" → ") }))
      .concat([{ id: "auto", object: "model", owned_by: "free-gateway", note: "= smart（GLM-5.3）" }]) });
  }

  if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") {
    return send(404, { error: { message: "not found", paths: ["/v1/chat/completions", "/v1/models", "/health", "/stats"] } });
  }

  let body;
  try { body = JSON.parse(await new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d)); })); }
  catch { return send(400, { error: { message: "bad json" } }); }

  const tier = resolveTier(body.model);
  const stream = !!body.stream;
  const steps = CHAIN[tier] || CHAIN.smart;
  const now = Date.now();
  const ordered = [
    ...steps.filter(([p, m]) => !(cooling.get(p + ":" + m) > now)),
    ...steps.filter(([p, m]) => cooling.get(p + ":" + m) > now),
  ];
  const tried = [];
  const t0 = Date.now();
  stats.requests++;

  for (const [pname, model] of ordered) {
    const key = pickKey(pname);
    if (!key) { tried.push(`${pname}:nokey`); continue; }
    try {
      const r = await fetch(PROVIDERS[pname].base + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ ...body, model, stream }),
        signal: AbortSignal.timeout(stream ? 180000 : 120000),
      });
      if (!r.ok) {
        const detail = (await r.text()).slice(0, 200);
        tried.push(`${pname}/${model}:${r.status}`);
        bump(pname, false);
        logRow({ t: new Date().toISOString(), up: pname, model, tier, code: r.status, ms: Date.now() - t0, err: detail.slice(0, 70) });
        if ([401, 403, 429].includes(r.status) || r.status >= 500) { cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS); continue; }
        return send(r.status, { error: { message: detail, upstream: pname, model, tried } });
      }
      bump(pname, true);
      cooling.delete(pname + ":" + model);
      const hdr = { "X-Upstream": pname, "X-Model": model, "X-Tried": tried.join(",") || "-" };
      if (stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive", ...hdr });
        const reader = r.body.getReader();
        for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(Buffer.from(value)); }
        res.end();
      } else {
        send(200, await r.json(), hdr);
      }
      logRow({ t: new Date().toISOString(), up: pname, model, tier, code: 200, ms: Date.now() - t0 });
      return;
    } catch (e) {
      tried.push(`${pname}:${String(e.message).slice(0, 40)}`);
      bump(pname, false);
      cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS);
      logRow({ t: new Date().toISOString(), up: pname, model, tier, ms: Date.now() - t0, err: String(e.message).slice(0, 70) });
    }
  }
  stats.fail++;
  send(503, { error: { message: "所有上游都失败（含兜底）", tried } });
});

server.listen(PORT, HOST, () => {
  console.log(`free-gateway v2  http://${HOST}:${PORT}/v1  token=${GW_TOKEN}`);
  console.log("提供商:", Object.entries(PROVIDERS).map(([k, v]) => `${k}(${v.keys.length}key)`).join(" "));
  console.log("档位:", Object.keys(CHAIN).join(" / "));
});
