// worker.js —— Cloudflare Workers 版免费模型网关（永久免费档：10 万请求/天，无需任何机器常开）
// 部署：Cloudflare Dashboard → Workers & Pages → Create → Worker → 粘贴本文件 → Deploy
//       Settings → Variables and Secrets 加：
//         SILICONFLOW_API_KEY = sk-xxx       （必填，主力）
//         ZHIPU_API_KEY       = xxx.xxx      （可选，有余额才生效，自动优先）
//         GW_TOKEN            = 你自己的口令（必填，防止别人白用你的额度）
// DSH 里填： base_url = https://<你的>.workers.dev/v1   api_key = GW_TOKEN   model = auto
//
// 四档：auto/smart=GLM-5.3-Flash ｜ fast=DeepSeek-V4-Flash ｜ coder=Qwen3-Coder-30B ｜ small=Qwen3-8B
// 任一上游 429/5xx/超时 → 自动切下一条；全挂 → 兜底 pollinations（无 key，几乎不挂）

const TIERS = { auto: "smart", "default": "smart", "gpt-4o": "smart", "deepseek-chat": "smart" };
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};

function json(o, status = 200, extra = {}) {
  return new Response(JSON.stringify(o), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra },
  });
}

function buildUpstreams(env) {
  const s = env.SILICONFLOW_API_KEY, z = env.ZHIPU_API_KEY;
  const list = [];
  if (z) list.push({ name: "zhipu", base: "https://open.bigmodel.cn/api/paas/v4", key: z,
    models: { smart: "glm-5.4", fast: "glm-5.3-flash", coder: "glm-5.4", small: "glm-5.3-flash" } });
  if (s) list.push({ name: "sf-coder", base: "https://api.siliconflow.cn/v1", key: s,
    models: { coder: "Qwen/Qwen3-Coder-30B-A3B-Instruct" }, only: ["coder"] });
  if (s) list.push({ name: "sf-ds", base: "https://api.siliconflow.cn/v1", key: s,
    models: { fast: "deepseek-ai/DeepSeek-V4-Flash", small: "deepseek-ai/DeepSeek-V4-Flash" }, only: ["fast", "small"] });
  if (s) list.push({ name: "sf-qwen8b", base: "https://api.siliconflow.cn/v1", key: s,
    models: { small: "Qwen/Qwen3-8B" }, only: ["small"] });
  if (s) list.push({ name: "sf-glm", base: "https://api.siliconflow.cn/v1", key: s,
    models: { smart: "zai-org/GLM-5.3-Flash", fast: "zai-org/GLM-5.3-Flash", coder: "zai-org/GLM-5.3-Flash", small: "zai-org/GLM-5.3-Flash" } });
  list.push({ name: "pollinations", base: "https://text.pollinations.ai/openai", key: "none",
    models: { smart: "openai-fast", fast: "openai-fast", coder: "openai-fast", small: "openai-fast" } });
  return list;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "free-gateway-worker", tiers: ["auto", "smart", "fast", "coder", "small"],
        upstreams: buildUpstreams(env).map((u) => ({ name: u.name, models: Object.values(u.models) })) });
    }

    if (env.GW_TOKEN) {
      const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (got !== env.GW_TOKEN) return json({ error: { message: "bad token" } }, 401);
    }

    if (url.pathname === "/v1/models") {
      return json({ object: "list", data: [
        { id: "auto", object: "model", owned_by: "free-gateway" },
        { id: "smart", object: "model", owned_by: "free-gateway", note: "GLM-5.3-Flash" },
        { id: "fast", object: "model", owned_by: "free-gateway", note: "DeepSeek-V4-Flash" },
        { id: "coder", object: "model", owned_by: "free-gateway", note: "Qwen3-Coder-30B-A3B" },
        { id: "small", object: "model", owned_by: "free-gateway", note: "Qwen3-8B" },
      ] });
    }

    if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") {
      return json({ error: { message: "not found" } }, 404);
    }

    let body;
    try { body = await req.json(); } catch { return json({ error: { message: "bad json" } }, 400); }
    const tier = TIERS[String(body.model || "").toLowerCase()] || TIERS[body.model] ||
      (["smart", "fast", "coder", "small"].includes(body.model) ? body.model : "smart");
    const stream = !!body.stream;
    const tried = [];

    for (const up of buildUpstreams(env)) {
      if (up.only && !up.only.includes(tier)) continue;
      const model = up.models[tier] || up.models.smart;
      try {
        const r = await fetch(up.base + "/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + up.key },
          body: JSON.stringify({ ...body, model, stream }),
        });
        if (!r.ok) {
          tried.push(`${up.name}:${r.status}`);
          if ([401, 403, 429].includes(r.status) || r.status >= 500) continue;
          return json({ error: { message: (await r.text()).slice(0, 300), upstream: up.name, tried } }, r.status);
        }
        if (stream) {
          return new Response(r.body, {
            headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache",
              "X-Upstream": up.name, "X-Model": model, ...CORS },
          });
        }
        const data = await r.json();
        return json(data, 200, { "X-Upstream": up.name, "X-Model": model });
      } catch (e) {
        tried.push(`${up.name}:${String(e).slice(0, 40)}`);
      }
    }
    return json({ error: { message: "所有上游都失败", tried } }, 503);
  },
};
