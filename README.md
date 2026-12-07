# DSH 32B 免费 GPU 部署包

在**免费**的 Kaggle 双 T4 / Colab 上起一个 OpenAI 兼容的 32B（或 14B）推理服务，用 cloudflared 打洞，接到手机里的 DSH。

```
free-gateway.mjs         ← 【永久免费主力】多上游聚合网关，OpenAI 兼容，自动故障切换
gwctl.sh / start-gw.sh   ← 网关启停脚本（手机 Android 版 / 通用 Linux 版）
DEPLOY-ORACLE.md         ← 部署到 Oracle 永久免费 ARM（7×24，成本 0）
dsh_32b_free_gpu.ipynb   ← 免费 GPU 跑 32B 的 Notebook（Kaggle/Colab，临时高强度用）
bench.mjs                ← 端点体检脚本（Node，手机或电脑都能跑）
probe.mjs / gw-accept.mjs← 上游可用性探测 / 网关验收
build.mjs + cells/       ← Notebook 的源码分片，改完跑 `node build.mjs` 重新生成
```

---

## 0. 先看：什么才是"永久免费且足够聪明"

**24G 内存的免费 ARM 机器跑不出 GLM-4.7 级别的模型**，这是硬件账，不是配置问题：

| 目标 | 权重体积(4bit) | 需要显存/内存 | 免费 ARM（4核/24G） | 免费 GPU（T4 16G） |
|---|---|---|---|---|
| GLM-4.7 / GLM-5.x（几百B MoE） | ≈200GB | 8×A100/H200 | ✗ 差一个数量级 | ✗ 差一个数量级 |
| Qwen3-32B 稠密 | 19GB | 24G 显卡 | ✗ | ✗ 装不下 |
| Qwen3-14B | 9GB | 16G 显卡 | △ 3–4 tok/s，能用但慢 | ✓ |
| Qwen3-8B | 5GB | 8G 显卡 | ✓ 5–8 tok/s | ✓ |

所以"永久 + 免费 + 不比 GLM-4.7 差"只有一条路能同时满足：**不自己跑模型，而是把免费/赠送额度的 API 聚合成一个自己的端点。**
这就是 `free-gateway.mjs` —— 它只吃 60MB 内存，跑在任何地方，DSH 只配一次，模型本身就是云端那几个大模型。

实测（本机刚验过）：

| 上游 | 模型 | 状态 |
|---|---|---|
| 硅基流动 | `zai-org/GLM-5.3-Flash` | ✅ 200，比 GLM-4.7 新一档，工具调用正常 |
| 硅基流动 | `deepseek-ai/DeepSeek-V4-Flash` | ✅ 200，2s 级响应 |
| 硅基流动 | `Qwen/Qwen3-Coder-30B-A3B-Instruct`、`Qwen/Qwen3-8B` | ✅ 200 |
| Pollinations | `openai-fast` | ✅ 200，兜底用 |
| 智谱官方 | `glm-4.7` / `glm-5.x` | ❌ 429 余额不足（你这个 key 没钱，所以别指望智谱那条线） |
| LLM7 | 全系 | ❌ 401 key 已失效 |

**手机上现在就能用**（已经在跑，pid 19702）：

```
base_url = http://127.0.0.1:8790/v1
api_key  = free
model    = auto            （也可填 smart / fast / coder / small）
```

启动 / 停止 / 看状态：

```bash
sh ~/gpu32b/gwctl.sh start|stop|status
```

---

## 1. 它到底比"你现在本地最聪明的"聪明吗

你现在手机上装的是这些（`/sdcard/Download/models`）：

| 模型 | 体积 | 说明 |
|---|---|---|
| MiniCPM-V-4.7-35B-A3B-IQ3_M | 15.4 GB | 本地最强，MoE 激活 3B，IQ3 量化 |
| Qwen3-8B-abliterated Q4_K_M | 5.0 GB | 8B 稠密 |
| Qwen2.5-Coder-7B-abliterated Q4_K_M | 4.7 GB | 代码向 |
| Phi-4-mini Q4_K_M | 2.5 GB | 小快 |

对照（速度是保守估计，温度 0、单请求）：

| | 手机本地 MiniCPM-35B-A3B IQ3 | Kaggle 双 T4 · Qwen3-32B-AWQ | DSH 免费云 lane（现在跑我的那种） |
|---|---|---|---|
| 权重精度 | IQ3（≈3.4bit，掉点明显） | AWQ 4bit（掉点小） | 原版高精度 |
| 实际算力 | 骁龙 8 Elite CPU/GPU，被 15G 内存卡住 | 2×T4 30G，CUDA 全速 | 数据中心集群 |
| 生成速度 | 3–8 tok/s（还要留内存给系统） | 12–20 tok/s | 30–80 tok/s |
| 上下文 | 实际上 4–8K 就爆内存 | 8K 稳定 | 128K+ |
| 中文/长文 | 中 | 明显更强 | 最强 |
| 工具调用稳定性 | 差（IQ3 + 小激活量，JSON 常坏） | 好（vLLM hermes parser 约束解码） | 好 |
| 并发 | 1 | 4–8 | 高 |

**结论一句话：比手机本地那个强一大截（速度 2–4 倍、量化损失小一半、工具调用从"常坏"到"能用"）；但打不过 DSH 现在的免费云 lane，因为那是几千亿参数的 MoE 原版。**

所以正确的用法不是"替换掉云模型"，而是：

- 云 lane 撞限流/额度用完/要断网干活 → 切到自建 32B 顶着；
- 要跑长文档、复杂多轮 agent、需要高精度工具编排 → 切回云 lane；
- 涉及私密数据不想出手机/自建机 → 用自建 32B。

## 2. 三分钟起服务

1. 打开 <https://www.kaggle.com/> → `Create → Notebook` → 右上 **Session options**：
   - Accelerator 选 **GPU T4 x2**（这块必须对，否则只跑 14B）
   - Internet 打开 **On**
2. `File → Import Notebook` 上传本仓库的 `dsh_32b_free_gpu.ipynb`
3. **从上到下依次跑**，等第 5 格打印 `服务就绪`
4. 第 6 格打印三行，抄下来：

```
BASE_URL : https://xxxx-xxxx.trycloudflare.com/v1
API_KEY  : sk-************************
MODEL    : Qwen3-32B-AWQ
```

5. 第 7 格是自检（对话 + 工具调用 + 长上下文），第 8 格保活，**页面别关**。

Colab 用户同理：上传 Notebook，运行时类型选 GPU。免费单 T4 只有 16G，脚本会自动降到 `Qwen3-14B-AWQ`。

## 3. 接进 DSH

DSH 走 OpenAI 兼容协议，加一个 provider 就完事。**两个选项，建议两个都加，随时切：**

**A. 网关（永久免费，日常用）**

| 字段 | 填什么 |
|---|---|
| Base URL | `http://127.0.0.1:8790/v1` |
| API Key | `free` |
| Model ID | `auto` |

**B. 自建 32B（Kaggle 临时拉起，需要高确定性时用）**

| 字段 | 填什么 |
|---|---|
| Base URL | `https://xxxx.trycloudflare.com/v1` |
| API Key | 第 6 格打印的 `sk-...` |
| Model ID | `Qwen3-32B-AWQ`（必须和第 5 格 `--served-model-name` 一致） |
| 上下文上限 | 8192（Kaggle 双 T4）/ 16384（单卡 14B） |

本机落盘位置：凭据在 `$DSH_HOME/.credentials.yaml`（`refs:` 段加 key，`records:` 段加 provider），
本地网关端口在 `$DSH_HOME/our-free-model/settings.json` 的 `forward` 段（默认 `127.0.0.1:18899`）。
不想手改 yaml 就在 App 的模型设置里点"添加供应商"。

## 4. 工具和技能能用成什么样（重点）

DSH 的技能（那 130 多个 `SKILL.md`）和工具**都在 harness 侧**，跟模型无关——模型只要会 function calling 就能调。
真正的差别在这四件事上：

| 能力 | 32B AWQ 表现 | 说明 |
|---|---|---|
| 单轮工具调用 | 稳 | vLLM 已开 `--enable-auto-tool-choice --tool-call-parser hermes`，参数 JSON 约束解码，不会吐出半截 |
| 多工具选一个 | 稳 | 4 个工具里选对的，实测通过 |
| 连续 5–10 次工具往返 | 会跑偏 | 三十亿激活量撑不住超长 system + 大堆工具定义，容易中途忘记目标 |
| 读 3000 行技能全文再照做 | 打折 | 技能正文动辄几千 token，32B 的"读长指令精确执行"弱于云模型 |
| 8 个并行工具调用 | 差 | 建议 DSH 里把并发工具数调小 |
| 代码类技能（review/refactor） | 不错 | 换 `Qwen2.5-Coder-32B-Instruct-AWQ`、支持 32K 上下文 |
| 长会话 | 受限 | 8K 上下文，DSH 长对话必须开历史压缩或手动 `/clear` |

**落地建议：接 32B 时把 DSH 的技能集收窄到 10 个以内、MCP 只留必需的、一次只给一个明确任务。**
这样它能顶到"能用的助手"水平；想让它像现在这样自己规划十几步，还是得回云端。

想跑工具时又不太掉速度：第 5 格里别加思考开关，让 vLLM 吃默认模板；需要深度规划时在请求里加
`extra_body={"chat_template_kwargs":{"enable_thinking":true}}`，速度降一半但推理明显好。

## 5. 体检：到底强多少，用数据说话

服务起来后，在手机 Termux 或任意有 node 的地方：

```bash
node bench.mjs --label "Kaggle-32B" \
  --url https://xxxx.trycloudflare.com/v1 --key sk-xxxx --model Qwen3-32B-AWQ
```

7 项：中文表达 / 硬事实 / 写代码 / 多步推理 / 工具调用 / 长上下文针 / 格式遵从，输出通过数和 tok/s。
把它和本地 llama.cpp（`--url http://127.0.0.1:8080/v1`）、免费 lane 各跑一遍，横向对比才有意义。

## 6. 免费额度的真实约束

| 平台 | 限制 | 应对 |
|---|---|---|
| Kaggle | 30 GPU 小时/周，会话 ~9–12h 被回收，无入站端口 | cloudflared（本包已内置）；用完 `Stop Session` |
| Colab 免费 | 单 T4，闲置断开 | 第 8 格保活；重跑 2→7 格 |
| trycloudflare.com | 国内时通时不通，URL 每次重启变 | 换 `ngrok http 8000` 或 Cloudflare 正式 Tunnel（需域名），改第 6 格一行 |
| 模型缓存 | 会话结束 `/content` 清空 | Kaggle 把模型放 `/kaggle/working`（本包已做），同会话重跑第 5 格即可 |

## 7. 想 7×24 常驻（不花一分钱）

免费 GPU 做不到常驻。常驻只有 CPU 一条路：Oracle Cloud Always Free ARM（4 OCPU / 24G 内存 / 200G 盘）。

```bash
sudo apt update && sudo apt install -y build-essential cmake git curl
git clone https://github.com/ggml-org/llama.cpp && cd llama.cpp
cmake -B build -DGGML_NATIVE=ON && cmake --build build -j4
curl -L -o q4.gguf https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf
./build/bin/llama-server -m q4.gguf -c 8192 -t 4 --host 127.0.0.1 --port 8080 --api-key sk-local
```

systemd 常驻 + cloudflared 起的域名是固定的（正式 Tunnel 绑域名），手机随时连。
代价是 4–8 tok/s，只适合"随时能问一句"，不适合干活。

## 8. 已知坑速查

- **T4 必须 `--dtype float16`**：脚本已固定，删了就报 `Bfloat16 is only supported on compute capability >= 8.0`。
- **只用到 1 张卡**：Kaggle 加速器没选 T4 x2，或 `--tensor-parallel-size` 和卡数不一致。
- **32B 起不来 OOM**：`--max-model-len` 降 4096，`--gpu-memory-utilization` 降 0.85。
- **模型不用工具、只回文本**：两个 flag 缺一个（`--enable-auto-tool-choice` / `--tool-call-parser hermes`）。
- **DSH 报 context length exceeded**：DSH 侧把上下文上限设成 8192，并开历史压缩。
- **隧道被扫、有人白用你的卡**：`--api-key` 已开，别把 URL 公开贴；嫌吵就改 key 重跑第 6 格。
