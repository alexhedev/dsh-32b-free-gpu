import { readFileSync } from "node:fs";
const HOME = "/data/user/0/io.github.jackwener.dsh/files/dsh-home/";
const y = readFileSync(HOME + ".credentials.yaml", "utf8");
const key = n => (y.match(new RegExp(n + ":\\s*'?([^'\\n]+)'?")) || [])[1]?.trim();

const mask = s => s ? s.slice(0, 7) + "***" : "(无)";
const T = 20000;

async function j(url, opt = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(T) });
    const txt = await r.text();
    let body; try { body = JSON.parse(txt); } catch { body = txt.slice(0, 300); }
    return { code: r.status, ms: Date.now() - t0, body };
  } catch (e) {
    return { code: "ERR", ms: Date.now() - t0, body: e.message };
  }
}

const probes = [
  ["智谱 /models", "https://open.bigmodel.cn/api/paas/v4/models", { headers: { Authorization: "Bearer " + key("ZHIPU_API_KEY") } }],
  ["硅基流动 /models", "https://api.siliconflow.cn/v1/models", { headers: { Authorization: "Bearer " + key("SILICONFLOW_API_KEY") } }],
  ["LLM7 /models", "https://api.llm7.io/v1/models", { headers: { Authorization: "Bearer " + key("LLM7_API_KEY") } }],
  ["Pollinations /models", "https://text.pollinations.ai/models", {}],
];

for (const [name, url, opt] of probes) {
  const r = await j(url, opt);
  let ids = [];
  const b = r.body;
  if (Array.isArray(b)) ids = b.map(x => x.id || x.name || x).slice(0, 60);
  else if (b?.data) ids = b.data.map(x => x.id).slice(0, 60);
  console.log(`\n[${name}] ${r.code} ${r.ms}ms  n=${ids.length}`);
  console.log("  " + (ids.length ? ids.join(", ") : JSON.stringify(b).slice(0, 240)));
}
console.log("\nkeys:", ["ZHIPU_API_KEY", "SILICONFLOW_API_KEY", "LLM7_API_KEY", "POLLINATIONS_API_KEY"].map(k => k + "=" + mask(key(k))).join("  "));
