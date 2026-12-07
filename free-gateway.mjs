#!/usr/bin/env node
// free-gateway.mjs —— 永久免费的 OpenAI 兼容网关
// 作用：把多个免费/赠送额度的上游聚合成一个 base_url，主模型挂了自动切下一个，DSH 只需配一次。
// 跑在哪都行：手机（Node 24）、Oracle 永久免费 ARM、树莓派、任何 VPS。
//
// 启动:  node free-gateway.mjs [--port 8790] [--host 127.0.0.1] [--token 你的网关密码]
// 用法:  base_url = http://127.0.0.1:8790/v1   api_key = 你设的 token（不设就随便填）  model = auto

import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };

const PORT = Number(arg("port", 8790));
const HOST = arg("host", "127.0.0.1");
const GW_TOKEN = arg("token", "free");
const LOG = arg("log", homedir() + "/free-gateway.log");

// ---------- 读 key ----------
const CRED = "/data/user/0/io.github.jackwener.dsh/files/dsh-home/.credentials.yaml";
let credText = "";
try { credText = readFileSync(CRED, "utf8"); } catch {}
const keyOf = (n) => process.env[n] || (credText.match(new RegExp(n + ":\\s*'?([^'\\n]+)'?")) || [])[1]?.trim() || "";

// ---------- 上游：按优先级排序，前面的先打；失败/429 自动跳下一个 ----------
// only: 只在这个档位用这条上游（不写=所有档位都可用）
const UPSTREAMS = [
  {
    name: "zhipu",                              // 余额不足返回 429，自动跳过；充值后自动变最强主力
    base: "https://open.bigmodel.cn/api/paas/v4",
    key: keyOf("ZHIPU_API_KEY"),
    models: { smart: "glm-5.4", fast: "glm-5.3-flash", coder: "glm-5.4", small: "glm-5.3-flash" },
  },
  {
    name: "siliconflow-coder",                  // coder 档专用
    base: "https://api.siliconflow.cn/v1",
    key: keyOf("SILICONFLOW_API_KEY"),
    models: { coder: "Qwen/Qwen3-Coder-30B-A3B-Instruct" },
    only: ["coder"],
  },
  {
    name: "siliconflow-ds",                     // 快档：DeepSeek-V4-Flash，2 秒级
    base: "https://api.siliconflow.cn/v1",
    key: keyOf("SILICONFLOW_API_KEY"),
    models: { fast: "deepseek-ai/DeepSeek-V4-Flash", small: "deepseek-ai/DeepSeek-V4-Flash" },
    only: ["fast", "small"],
  },
  {
    name: "siliconflow-qwen8b",                 // 小档：Qwen3-8B，便宜快
    base: "https://api.siliconflow.cn/v1",
    key: keyOf("SILICONFLOW_API_KEY"),
    models: { small: "Qwen/Qwen3-8B" },
    only: ["small"],
  },
  {
    name: "siliconflow-glm",                    // 主力：GLM-5.3-Flash，比 GLM-4.7 新一代
    base: "https://api.siliconflow.cn/v1",
    key: keyOf("SILICONFLOW_API_KEY"),
    models: { smart: "zai-org/GLM-5.3-Flash", fast: "zai-org/GLM-5.3-Flash", coder: "zai-org/GLM-5.3-Flash", small: "zai-org/GLM-5.3-Flash" },
  },
  {
    name: "pollinations",                       // 零成本兜底
    base: "https://text.pollinations.ai/openai",
    key: keyOf("POLLINATIONS_API_KEY") || "none",
    models: { smart: "openai-fast", fast: "openai-fast", coder: "openai-fast", small: "openai-fast" },
  },
].filter(u => !!u.key);

// 可选：把本机 llama.cpp / vLLM 挂成最后兜底（断网、免费额度和上游全挂时还有活干）
const LOCAL_BASE = arg("local", process.env.LOCAL_BASE || "");
if (LOCAL_BASE) {
  UPSTREAMS.push({
    name: "local",
    base: LOCAL_BASE.replace(/\/+$/, ""),
    key: process.env.LOCAL_KEY || "local",
    models: { smart: "local", fast: "local", coder: "local", small: "local" },
  });
}

// 别名 → 逻辑档位；逻辑档位在各上游映射到具体模型
const ALIASES = { auto: "smart", "default": "smart", "gpt-4o": "smart", "deepseek-chat": "smart" };
const TIERS = ["smart", "fast", "coder", "small"];

const stats = { started: new Date().toISOString(), requests: 0, ok: 0, fail: 0, byUpstream: {}, recent: [] };
const bump = (name, ok) => {
  const s = stats.byUpstream[name] ||= { ok: 0, fail: 0 };
  ok ? (s.ok++, stats.ok++) : (s.fail++, stats.fail++);
};
const log = (o) => {
  stats.recent.unshift(o); if (stats.recent.length > 50) stats.recent.pop();
  try { appendFileSync(LOG, JSON.stringify(o) + "\n"); } catch {}
};

const resolveTier = (m) => {
  if (!m) return "smart";
  const k = String(m).toLowerCase();
  if (ALIASES[k]) return ALIASES[k];
  if (TIERS.includes(k)) return k;
  return "smart"; // 任何没见过的 model 名都当 auto 处理，DSH 里填什么都行
};

async function attempt(up, tier, body, wantStream) {
  let model = up.models[tier] || up.models.smart;
  if (up.name === "local" && process.env.LOCAL_MODEL) model = process.env.LOCAL_MODEL;
  const payload = { ...body, model, stream: wantStream };
  delete payload.model_original;
  const r = await fetch(up.base + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + up.key },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(wantStream ? 180000 : 120000),
  });
  return { r, model };
}

function readBody(req) {
  return new Promise((res, rej) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => res(d));
    req.on("error", rej);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const send = (code, obj, headers = {}) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...headers });
    res.end(JSON.stringify(obj));
  };

  if (url.pathname === "/health") return send(200, { ok: true, uptime: process.uptime() | 0, ...stats, recent: undefined });
  if (url.pathname === "/stats") return send(200, stats);

  // 鉴权（/health /stats 不拦）
  const auth = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (GW_TOKEN && auth !== GW_TOKEN) return send(401, { error: { message: "bad gateway token" } });

  if (url.pathname === "/v1/models" && req.method === "GET") {
    return send(200, {
      object: "list",
      data: [
        { id: "auto", object: "model", owned_by: "free-gateway", note: "智能路由，推荐" },
        ...TIERS.map((t) => ({
          id: t, object: "model", owned_by: "free-gateway",
          note: UPSTREAMS.map((u) => `${u.name}:${u.models[t]}`).join(" → "),
        })),
      ],
    });
  }

  if ((url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions") && req.method === "POST") {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return send(400, { error: { message: "bad json" } }); }
    const tier = resolveTier(body.model);
    const wantStream = !!body.stream;
    const t0 = Date.now();
    stats.requests++;

    for (const up of UPSTREAMS) {
      if (up.only && !up.only.includes(tier)) continue;
      try {
        const { r, model } = await attempt(up, tier, body, wantStream);
        if (!r.ok) {
          const errTxt = (await r.text()).slice(0, 200);
          bump(up.name, false);
          log({ t: new Date().toISOString(), up: up.name, tier, model, code: r.status, ms: Date.now() - t0, err: errTxt.slice(0, 80) });
          if (r.status === 429 || r.status >= 500 || r.status === 401 || r.status === 403) continue; // 换下一个
          return send(r.status, { error: { message: errTxt, upstream: up.name } });
        }
        bump(up.name, true);

        if (wantStream) {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache", Connection: "keep-alive",
            "X-Upstream": up.name, "X-Model": model,
          });
          const reader = r.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(Buffer.from(value));
          }
          res.end();
        } else {
          const j = await r.json();
          send(200, j, { "X-Upstream": up.name, "X-Model": model });
        }
        log({ t: new Date().toISOString(), up: up.name, tier, model, code: 200, ms: Date.now() - t0, usage: undefined });
        return;
      } catch (e) {
        bump(up.name, false);
        log({ t: new Date().toISOString(), up: up.name, tier, ms: Date.now() - t0, err: String(e.message).slice(0, 90) });
      }
    }
    stats.fail++;
    return send(503, { error: { message: "所有免费上游都失败了，稍后重试", tier } });
  }

  send(404, { error: { message: "not found", paths: ["/v1/chat/completions", "/v1/models", "/health", "/stats"] } });
});

server.listen(PORT, HOST, () => {
  console.log(`free-gateway 已启动  http://${HOST}:${PORT}/v1  token=${GW_TOKEN}`);
  console.log("上游:", UPSTREAMS.map((u) => `${u.name}(${Object.values(u.models).slice(0, 2).join("/")})`).join("  →  "));
});
