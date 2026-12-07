// 网关验收：关闭思考的速度 / 工具调用 / 流式
const B = "http://127.0.0.1:8790";
const H = { "Content-Type": "application/json", Authorization: "Bearer free" };

async function timed(name, body) {
  const t0 = Date.now();
  const r = await fetch(B + "/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify(body) });
  const j = await r.json();
  const ms = Date.now() - t0;
  const m = j.choices?.[0]?.message || {};
  console.log(`${r.ok ? "✅" : "❌"} ${name}  ${ms}ms  up=${r.headers.get("x-upstream")}  model=${r.headers.get("x-model")}`);
  console.log("   content:", (m.content || "").replace(/\s+/g, " ").slice(0, 100));
  if (m.reasoning_content) console.log("   reasoning:", m.reasoning_content.slice(0, 50), "...");
  if (m.tool_calls) console.log("   tool_calls:", JSON.stringify(m.tool_calls).slice(0, 200));
  console.log("   usage:", JSON.stringify(j.usage), "\n");
  return m;
}

await timed("思考关-句1", { model: "auto", max_tokens: 90, chat_template_kwargs: { enable_thinking: false },
  messages: [{ role: "user", content: "一句话说明量子纠缠" }] });

await timed("思考关-句2", { model: "auto", max_tokens: 90, thinking: { type: "disabled" },
  messages: [{ role: "user", content: "一句话说明量子纠缠" }] });

const tools = [
  { type: "function", function: { name: "set_alarm", description: "设置闹钟", parameters: { type: "object", properties: { hour: { type: "integer" }, minute: { type: "integer" } }, required: ["hour", "minute"] } } },
  { type: "function", function: { name: "web_search", description: "联网搜索", parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } } },
];
await timed("工具调用", { model: "auto", max_tokens: 200, tools, tool_choice: "auto",
  chat_template_kwargs: { enable_thinking: false },
  messages: [{ role: "user", content: "帮我明早 7 点 20 叫醒我" }] });

// 流式（只看首包到达时间与块数）
{
  const t0 = Date.now();
  const r = await fetch(B + "/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({
    model: "fast", stream: true, max_tokens: 60,
    messages: [{ role: "user", content: "数到五，用中文" }] }) });
  let chunks = 0, text = "";
  const dec = new TextDecoder();
  for await (const c of r.body) { chunks++; text += dec.decode(c, { stream: true }); }
  const dt = Date.now() - t0;
  console.log(`✅ 流式  ${dt}ms  up=${r.headers.get("x-upstream")}  chunks=${chunks}  首字节≈${(dt / Math.max(chunks, 1)).toFixed(0)}ms/块`);
  console.log("   尾部:", text.replace(/\s+/g, " ").slice(-120));
}
