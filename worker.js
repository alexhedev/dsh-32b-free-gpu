// worker.js v2 —— Cloudflare Workers 免费模型网关（永久免费档：10 万请求/天）
// 目标：手机上一句话能用、上游挂哪家都不影响、模型尽量聪明。
//
// 部署：dash.cloudflare.com → Workers & Pages → Create Worker → 粘贴 → Deploy
//   Settings → Variables and Secrets：
//     SILICONFLOW_API_KEY = sk-xxx        （必填）
//     SILICONFLOW_API_KEY2= sk-xxx        （可选，第二个 key，用于轮换/扩容）
//     ZHIPU_API_KEY       = xxx.xxx       （可选，有余额自动进链）
//     GW_TOKEN            = 你自己的口令   （必填）
//
// DSH：base_url=https://<名字>.xxx.workers.dev/v1  api_key=GW_TOKEN  model=auto
//
// 档位（实测延迟，手机直连）：
//   auto / smart : zai-org/GLM-5.3            4.6s   日常主力，比 GLM-4.7 新
//   max          : deepseek-ai/DeepSeek-V4-Pro 16.9s  最聪明，重活/推理/长文
//   fast         : deepseek-ai/DeepSeek-V4.1-Flash 2.0s
//   coder        : Qwen/Qwen3-Coder-30B-A3B   0.3s
//   small        : Qwen/Qwen3-8B              1.6s
//
// 不掉线机制：每档一条降级链 → 单条失败进 60s 冷却、换下一个 → 全挂用 pollinations（无 key）

const PROVIDERS = {
  sf: { base: "https://api.siliconflow.cn/v1", keys: [] },
  zhipu: { base: "https://open.bigmodel.cn/api/paas/v4", keys: [] },
  poll: { base: "https://text.pollinations.ai/openai", keys: ["none"] },
};

const CHAIN = {
  max: [["zhipu", "glm-5.4"], ["sf", "deepseek-ai/DeepSeek-V4-Pro"], ["sf", "zai-org/GLM-5.3"],
        ["sf", "zai-org/GLM-5.3-Flash"], ["poll", "openai-fast"]],
  smart: [["zhipu", "glm-5.4"], ["sf", "zai-org/GLM-5.3"], ["sf", "zai-org/GLM-5.3-Flash"], ["poll", "openai-fast"]],
  fast: [["sf", "deepseek-ai/DeepSeek-V4.1-Flash"], ["sf", "deepseek-ai/DeepSeek-V4-Flash"], ["poll", "openai-fast"]],
  coder: [["sf", "Qwen/Qwen3-Coder-30B-A3B-Instruct"], ["sf", "zai-org/GLM-5.3"], ["poll", "openai-fast"]],
  small: [["sf", "Qwen/Qwen3-8B"], ["sf", "deepseek-ai/DeepSeek-V4-Flash"], ["poll", "openai-fast"]],
};

const ALIAS = { auto: "smart", default: "smart", "gpt-4o": "smart", "deepseek-chat": "smart", pro: "max", best: "max" };
const COOLDOWN_MS = 60_000;
const cooling = new Map();      // "provider:model" -> until(ms)
const rr = { sf: 0, zhipu: 0 };  // key 轮换指针

function initProviders(env) {
  const sfKeys = [env.SILICONFLOW_API_KEY, env.SILICONFLOW_API_KEY2, env.SILICONFLOW_API_KEY3].filter(Boolean);
  const zpKeys = [env.ZHIPU_API_KEY, env.ZHIPU_API_KEY2].filter(Boolean);
  PROVIDERS.sf.keys = sfKeys;
  PROVIDERS.zhipu.keys = zpKeys;
  return { sf: sfKeys.length, zhipu: zpKeys.length };
}
const pickKey = (name) => {
  const ks = PROVIDERS[name].keys;
  if (!ks.length) return null;
  rr[name] = (rr[name] + 1) % ks.length;
  return ks[rr[name]];
};

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
const json = (o, s = 200, extra = {}) =>
  new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const has = initProviders(env);

    if (url.pathname === "/" || url.pathname === "/health") {
      const now = Date.now();
      return json({
        ok: true, service: "free-gateway-worker", keys: has,
        tiers: Object.keys(CHAIN),
        cooling: [...cooling.entries()].filter(([, t]) => t > now).map(([k, t]) => ({ target: k, secsLeft: Math.round((t - now) / 1000) })),
        chain: CHAIN,
        note: "auto=smart(GLM-5.3) / max=DeepSeek-V4-Pro 最聪明 / fast / coder / small",
      });
    }

    if (env.GW_TOKEN) {
      const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (got !== env.GW_TOKEN) return json({ error: { message: "bad token" } }, 401);
    }

    if (url.pathname === "/v1/models") {
      return json({ object: "list", data: ["auto", "max", "smart", "fast", "coder", "small"]
        .map((id) => ({ id, object: "model", owned_by: "free-gateway", note: CHAIN[id === "auto" ? "smart" : id]?.[0]?.[1] })) });
    }

    if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") return json({ error: { message: "not found" } }, 404);

    let body;
    try { body = await req.json(); } catch { return json({ error: { message: "bad json" } }, 400); }
    const asked = String(body.model || "").toLowerCase();
    const tier = ALIAS[asked] || (CHAIN[asked] ? asked : "smart");
    const stream = !!body.stream;
    const tried = [];
    const now = Date.now();

    const steps = CHAIN[tier] || CHAIN.smart;
    // 先试没冷却的，再试冷却中的（避免全站误判导致永久 503）
    const ordered = [
      ...steps.filter(([p, m]) => !(cooling.get(p + ":" + m) > now)),
      ...steps.filter(([p, m]) => cooling.get(p + ":" + m) > now),
    ];

    for (const [pname, model] of ordered) {
      const key = pickKey(pname);
      if (!key) { tried.push(`${pname}:nokey`); continue; }
      try {
        const r = await fetch(PROVIDERS[pname].base + "/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify({ ...body, model, stream }),
        });
        if (!r.ok) {
          const detail = (await r.text()).slice(0, 200);
          tried.push(`${pname}/${model}:${r.status}`);
          // 硬失败才冷却：401/403/429/5xx；400 是请求本身的问题，直接抛给调用方
          if ([401, 403, 429].includes(r.status) || r.status >= 500) {
            cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS);
            continue;
          }
          return json({ error: { message: detail, upstream: pname, model, tried } }, r.status);
        }
        cooling.delete(pname + ":" + model);
        if (stream) {
          return new Response(r.body, {
            headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache",
              "X-Upstream": pname, "X-Model": model, "X-Tried": tried.join(",") || "-", ...CORS },
          });
        }
        const data = await r.json();
        return json(data, 200, { "X-Upstream": pname, "X-Model": model, "X-Tried": tried.join(",") || "-" });
      } catch (e) {
        tried.push(`${pname}:${String(e).slice(0, 40)}`);
        cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS);
      }
    }
    return json({ error: { message: "所有上游都失败（含兜底）", tried } }, 503);
  },
};
