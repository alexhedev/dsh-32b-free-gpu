// worker.js v3 —— 免费优先的模型网关（默认一分钱不花）
//
// 设计原则：默认只走 0 元上游；付费模型必须显式开启 ALLOW_PAID=1 才进链。
// 每个响应头带 X-Cost: free / paid，DSH 里看得见这次花没花钱。
//
// 部署：Cloudflare Dashboard → Workers & Pages → Create Worker → 粘贴 → Deploy
//   Variables and Secrets：
//     MODELSCOPE_API_KEY = ms-xxx      免费档首选（注册即送，2000 次/天，Qwen3-235B）
//     GW_TOKEN           = 你的口令     必填
//     ALLOW_PAID         = 0 或 1      0=只用免费（默认）；1=允许付费模型
//     SILICONFLOW_API_KEY= sk-xxx      仅 ALLOW_PAID=1 时才被使用
//
// 档位：
//   免费档（永远可用）：auto / smart / fast / small
//     → modelscope Qwen3-235B（有 key 时）→ pollinations openai-fast（无 key）
//   付费档（ALLOW_PAID=1 才真用付费模型）：
//     max   → deepseek-ai/DeepSeek-V4-Pro → zai-org/GLM-5.3
//     coder → Qwen/Qwen3-Coder-30B-A3B
//     ALLOW_PAID=0 时这些档位自动退化成免费档，不会报错、不会扣钱

const PROVIDERS = {
  modelscope: { base: "https://api-inference.modelscope.cn/v1", keys: [] },
  sf: { base: "https://api.siliconflow.cn/v1", keys: [] },
  zhipu: { base: "https://open.bigmodel.cn/api/paas/v4", keys: [] },
  poll: { base: "https://text.pollinations.ai/openai", keys: ["none"] },
};

const FREE_CHAIN = [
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
const COOLDOWN_MS = 60_000;
const cooling = new Map();
const rr = {};

function initProviders(env) {
  PROVIDERS.modelscope.keys = [env.MODELSCOPE_API_KEY, env.MODELSCOPE_API_KEY2].filter(Boolean);
  PROVIDERS.sf.keys = [env.SILICONFLOW_API_KEY, env.SILICONFLOW_API_KEY2].filter(Boolean);
  PROVIDERS.zhipu.keys = [env.ZHIPU_API_KEY].filter(Boolean);
}
const pickKey = (name) => {
  const ks = PROVIDERS[name]?.keys || [];
  if (!ks.length) return null;
  rr[name] = ((rr[name] ?? -1) + 1) % ks.length;
  return ks[rr[name]];
};
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
const json = (o, s = 200, x = {}) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...x } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    initProviders(env);
    const allowPaid = env.ALLOW_PAID === "1";

    if (url.pathname === "/" || url.pathname === "/health") {
      const now = Date.now();
      return json({
        ok: true, service: "free-gateway-worker", allowPaid,
        keys: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.keys.length])),
        freeChain: FREE_CHAIN,
        paidChain: allowPaid ? PAID_CHAIN : "已禁用（ALLOW_PAID != 1）",
        cooling: [...cooling.entries()].filter(([, t]) => t > now).map(([k, t]) => ({ target: k, secsLeft: Math.round((t - now) / 1000) })),
      });
    }

    if (env.GW_TOKEN) {
      const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (got !== env.GW_TOKEN) return json({ error: { message: "bad token" } }, 401);
    }

    if (url.pathname === "/v1/models") {
      return json({ object: "list", data: Object.keys(TIER_KIND).map((t) => ({
        id: t, object: "model", owned_by: "free-gateway",
        note: TIER_KIND[t] === "free" ? "0 元档" : (allowPaid ? "付费档（会计费）" : "付费档已禁用，自动走免费档"),
      })) });
    }

    if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") return json({ error: { message: "not found" } }, 404);

    let body;
    try { body = await req.json(); } catch { return json({ error: { message: "bad json" } }, 400); }

    const asked = String(body.model || "").toLowerCase();
    const kind = TIER_KIND[asked] || "free";
    const tier = ["max", "smart", "fast", "coder", "small"].includes(asked) ? asked : "smart";
    const usePaid = allowPaid && kind === "paid";
    const steps = usePaid ? [...(PAID_CHAIN[tier] || []), ...FREE_CHAIN] : FREE_CHAIN;
    const stream = !!body.stream;
    const now = Date.now();
    const tried = [];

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
          headers: key === "none" ? { "Content-Type": "application/json" } : { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify({ ...body, model, stream }),
        });
        if (!r.ok) {
          const detail = (await r.text()).slice(0, 200);
          tried.push(`${pname}/${model}:${r.status}`);
          if ([401, 403, 429].includes(r.status) || r.status >= 500) { cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS); continue; }
          return json({ error: { message: detail, upstream: pname, model, tried } }, r.status);
        }
        cooling.delete(pname + ":" + model);
        const hdr = { "X-Upstream": pname, "X-Model": model, "X-Cost": usePaid ? "paid" : "free", "X-Tried": tried.join(",") || "-" };
        if (stream) return new Response(r.body, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", ...hdr, ...CORS } });
        return json(await r.json(), 200, hdr);
      } catch (e) {
        tried.push(`${pname}:${String(e).slice(0, 40)}`);
        cooling.set(pname + ":" + model, Date.now() + COOLDOWN_MS);
      }
    }
    return json({ error: { message: "所有上游都失败（含免费兜底）", tried } }, 503);
  },
};
