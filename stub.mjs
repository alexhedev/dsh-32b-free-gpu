// 假的自建端点，只用来验证网关的 remote 热插拔链路
import { createServer } from "node:http";
createServer((req, res) => {
  let b = ""; req.on("data", c => b += c).on("end", () => {
    const j = JSON.parse(b || "{}");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      id: "stub", object: "chat.completion", model: j.model,
      choices: [{ index: 0, message: { role: "assistant", content: `我是手机自己的 30B（stub 回显 model=${j.model}）` }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 12, total_tokens: 22 },
    }));
  });
}).listen(8099, "127.0.0.1", () => console.log("stub on 8099"));
