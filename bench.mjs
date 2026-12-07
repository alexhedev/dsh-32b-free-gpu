#!/usr/bin/env node
// 端点体检：node bench.mjs --label 名字 --url https://xxx/v1 --key sk-xxx --model qwen3-32b
// 不依赖任何库，Node 18+ 直接跑。逐个打 7 项，输出分数 + tok/s + Markdown 表格行。

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf("--" + k);
  return i >= 0 ? argv[i + 1] : d;
};
const LABEL = arg("label", "endpoint");
const URL_ = arg("url");
const KEY = arg("key", "none");
const MODEL = arg("model");
if (!URL_ || !MODEL) {
  console.error("用法: node bench.mjs --label 名字 --url https://xxx/v1 --key sk-xxx --model 模型名");
  process.exit(1);
}

const NO_THINK = { chat_template_kwargs: { enable_thinking: false } };

async function chat(messages, opts = {}) {
  const t0 = Date.now();
  const res = await fetch(URL_.replace(/\/+$/, "") + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + KEY },
    body: JSON.stringify({ model: MODEL, messages, max_tokens: opts.max_tokens ?? 400, temperature: 0, ...opts.body }),
    signal: AbortSignal.timeout(opts.timeout ?? 180000),
  });
  const ms = Date.now() - t0;
  if (!res.ok) throw new Error(res.status + " " + (await res.text()).slice(0, 200));
  const j = await res.json();
  const m = j.choices?.[0]?.message ?? {};
  const usage = j.usage ?? {};
  return { text: m.content ?? "", tool_calls: m.tool_calls, ms, usage };
}

const has = (s, ...kw) => kw.some(k => s.toLowerCase().includes(k.toLowerCase()));
const timer = () => { const t = Date.now(); return () => ((Date.now() - t) / 1000).toFixed(1); };

const cases = [
  {
    name: "中文表达",
    async run() {
      const r = await chat([{ role: "user", content: "用 3 句话说明为什么边缘设备上的小模型需要量化，要求准确、不废话。" }],
        { body: NO_THINK, max_tokens: 220 });
      const t = r.text.trim();
      const ok = t.length > 60 && !has(t, "抱歉", "无法", "作为一个") && (t.match(/[。；]/g) || []).length >= 2;
      return { ok, note: `${t.length}字`, text: t, r };
    },
  },
  {
    name: "硬事实",
    async run() {
      const r = await chat([{ role: "user", content:
        "只回答数字，不要解释：① 一个 32B 参数模型用 4bit 量化，权重约多少 GB？② 8K 上下文的是 8192 还是 8000 token？" }],
        { body: NO_THINK, max_tokens: 80 });
      const t = r.text;
      const ok = /\b16\b|\b1[5-7]\b/.test(t) && /8192/.test(t);
      return { ok, note: t.replace(/\s+/g, " ").slice(0, 40), text: t, r };
    },
  },
  {
    name: "写代码",
    async run() {
      const r = await chat([{ role: "user", content:
        "写一个 Python 函数 median_filter(xs, k)，滑动中位数，边界用可用元素；要求能处理 k 为偶数、xs 为空、k > len(xs) 三种情况。只给代码。" }],
        { body: NO_THINK, max_tokens: 600 });
      const t = r.text;
      const ok = has(t, "def median_filter") && /sorted|\.sort\(|statistics\.median/.test(t) &&
        (has(t, "if not xs", "len(xs) == 0", "if not x") ) && has(t, "return");
      return { ok, note: ok ? "结构完整" : "有缺项", text: t, r };
    },
  },
  {
    name: "多步推理",
    async run() {
      const r = await chat([{ role: "user", content:
        "一个水池有两根进水管 A、B 和一根出水管 C。A 单独 6 小时注满，B 单独 9 小时注满，C 单独 12 小时放空。三管同开，多久注满？给最简分数。" }],
        { body: NO_THINK, max_tokens: 400 });
      const t = r.text;
      // 1/6+1/9-1/12 = 6/36+4/36-3/36=7/36 → 36/7 ≈ 5.14
      const ok = /(36\s*\/\s*7)|(frac\{36\}\{7\})|5\.1[0-9]?|5\s*又?\s*1\s*\/\s*7|五又七分之一/.test(t);
      return { ok, note: ok ? "36/7" : "答错", text: t, r };
    },
  },
  {
    name: "工具调用",
    async run() {
      const tools = [
        { type: "function", function: { name: "read_file", description: "读取手机上的文件", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
        { type: "function", function: { name: "send_sms", description: "发送短信", parameters: { type: "object", properties: { to: { type: "string" }, body: { type: "string" } }, required: ["to", "body"] } } },
        { type: "function", function: { name: "set_alarm", description: "设置闹钟", parameters: { type: "object", properties: { hour: { type: "integer" }, minute: { type: "integer" } }, required: ["hour", "minute"] } } },
        { type: "function", function: { name: "web_search", description: "联网搜索", parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } } },
      ];
      const r = await chat([{ role: "user", content: "帮我明早 7 点 20 叫醒我。" }],
        { body: { ...NO_THINK, tools, tool_choice: "auto" }, max_tokens: 200 });
      const tc = r.tool_calls?.[0];
      let ok = false, note = "没调用工具";
      if (tc) {
        const a = JSON.parse(tc.function.arguments || "{}");
        ok = tc.function.name === "set_alarm" && Number(a.hour) === 7 && Number(a.minute) === 20;
        note = `${tc.function.name}(${tc.function.arguments})`;
      }
      return { ok, note, text: note, r };
    },
  },
  {
    name: "长上下文针",
    async run() {
      const needle = "紫色海豚在周四下午三点二十七分跳过了第七码头。";
      const filler = "这是一段与问题无关的填充内容，用来把上下文撑长。".repeat(420);
      const r = await chat([{ role: "user", content:
        `${filler}\n\n${needle}\n${filler}\n\n问题：上文里，海豚是什么颜色、几点、跳过了第几码头？只答关键词。` }],
        { body: NO_THINK, max_tokens: 120 });
      const t = r.text;
      const ok = has(t, "紫") && has(t, "三点", "3点", "3:27", "三点二十七") && has(t, "七");
      return { ok, note: ok ? "命中" : "丢失", text: t, r };
    },
  },
  {
    name: "格式遵从",
    async run() {
      const r = await chat([{ role: "user", content:
        '只输出一行合法 JSON，不要 Markdown 代码块、不要解释。结构：{"city":"城市","days":整数,"rain":true或false}。内容：杭州未来 3 天有雨。' }],
        { body: NO_THINK, max_tokens: 120 });
      const t = r.text.trim();
      let ok = false, note = "非 JSON";
      try {
        const o = JSON.parse(t.replace(/^```(json)?|```$/g, "").trim());
        ok = Object.keys(o).length === 3 && typeof o.days === "number" && typeof o.rain === "boolean";
        note = t.slice(0, 50);
      } catch { note = t.slice(0, 50); }
      return { ok, note, text: t, r };
    },
  },
];

const rows = [];
let pass = 0, tok = 0, sec = 0;
console.log(`\n▶ 端点: ${LABEL}\n  URL: ${URL_}\n  模型: ${MODEL}\n`);

for (const c of cases) {
  const el = timer();
  try {
    const { ok, note, r } = await c.run();
    const dt = Number(el());
    const ct = r.usage?.completion_tokens ?? 0;
    const tps = ct && dt ? (ct / dt) : 0;
    tok += ct; sec += dt;
    if (ok) pass++;
    rows.push(`| ${c.name} | ${ok ? "✅" : "❌"} | ${dt.toFixed(1)}s | ${ct}${tps ? ` (${tps.toFixed(1)} t/s)` : ""} | ${note.replace(/\|/g, "/").slice(0, 46)} |`);
    console.log(`  ${ok ? "✅" : "❌"} ${c.name}  ${dt.toFixed(1)}s  ${note.replace(/\n/g, " ").slice(0, 70)}`);
  } catch (e) {
    rows.push(`| ${c.name} | 💥 | - | - | ${String(e.message).replace(/\|/g, "/").slice(0, 46)} |`);
    console.log(`  💥 ${c.name}  ${e.message}`);
  }
}

const avg = sec ? (tok / sec).toFixed(1) : "0";
console.log(`\n结果: ${pass}/${cases.length} 通过, 平均 ${avg} tok/s (${tok} tok / ${sec.toFixed(1)}s)\n`);
console.log("| 项目 | 结果 | 耗时 | tokens | 备注 |");
console.log("|---|---|---|---|---|");
rows.forEach(r => console.log(r));
console.log(`| **合计** | **${pass}/${cases.length}** | ${sec.toFixed(1)}s | ${tok} | **${avg} tok/s** |\n`);
