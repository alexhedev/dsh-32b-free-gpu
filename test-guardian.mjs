// 测试守护进程：杀掉网关 → 启动 guardian → 验证 20 秒内自动拉起，并检查 MCP 握手
import { spawn } from "node:child_process";

const DIR = "/data/user/0/io.github.jackwener.dsh/files/home/gpu32b";
const g = spawn(process.execPath, [DIR + "/gw-guardian.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
let out = "";
g.stdout.on("data", (d) => (out += d));
g.stderr.on("data", (d) => process.stderr.write("[guardian stderr] " + d));

// 1) MCP 握手
g.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } } }) + "\n");
await new Promise((r) => setTimeout(r, 800));
console.log("① initialize 回包:", out.trim().slice(0, 200) || "(无)");

// 2) tools/list
out = "";
g.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
await new Promise((r) => setTimeout(r, 600));
console.log("② tools/list:", out.trim().slice(0, 160) || "(无)");

// 3) 等网关被拉起
out = "";
for (let i = 1; i <= 6; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  try {
    const h = await (await fetch("http://127.0.0.1:8790/health", { signal: AbortSignal.timeout(2000) })).json();
    console.log(`③ 第 ${i * 5}s 网关已在线 ok=${h.ok} paid=${h.allowPaid} remote=${JSON.stringify(h.remote)}`);
    break;
  } catch {
    console.log(`③ 第 ${i * 5}s 仍未上线…`);
  }
}

// 4) tools/call gw_status
out = "";
g.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "gw_status", arguments: {} } }) + "\n");
await new Promise((r) => setTimeout(r, 1200));
console.log("④ gw_status:", out.trim().slice(0, 300) || "(无)");

g.kill();
process.exit(0);
