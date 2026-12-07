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

## 0. 永久免费的主力怎么搭（先看这个）

### 0.1 一句话结论

**不自己跑模型。** 24G 免费 ARM 跑不出 GLM-4.7 级模型，这是硬件账：

| 目标 | 4bit 权重 | 需要 | 免费 ARM(4核/24G) | 免费 T4 16G |
|---|---|---|---|---|
| GLM-4.7 / GLM-5.x（几百B MoE） | ≈200GB | 8×A100/H200 | ✗ | ✗ |
| Qwen3-32B 稠密 | 19GB | 24G 显卡 | ✗ | ✗ |
| Qwen3-14B | 9GB | 16G 显卡 | △ 3–4 tok/s | ✓ |
| Qwen3-8B | 5GB | 8G | ✓ 5–8 tok/s | ✓ |

持久方案是把免费额度的 API 聚合成**你自己的一个端点**，模型本体就是云端那几个大模型。
两种载体，按"是否要永久在线"选：

| 载体 | 永久性 | 需要等吗 | 维护 | 适用 |
|---|---|---|---|---|
| **Cloudflare Worker**（`worker.js`） | ✅ 真永久，10 万请求/天免费 | 不用等，粘代码 30 秒上线 | 零：不占机器、不用开机 | **日常主力** |
| 手机跑（`free-gateway.mjs`） | ⚠️ App 关了就没了 | 不用等 | 手动/规则拉活 | 临时、离线、试水 |
| Oracle ARM（`DEPLOY-ORACLE.md`） | ✅ 永久（机器要抢） | 可能要排队开实例 | systemd | 想在Worker之外留备份 |

### 0.2 五档路由（手机直连实测）

| 档位 | 主力模型 | 实测 | 用途 |
|---|---|---|---|
| `max` | `deepseek-ai/DeepSeek-V4-Pro` | 4.7s | **最聪明**，重活/推理/长文 |
| `smart`（= `auto`） | `zai-org/GLM-5.3` | 1.9s | 日常主力，比 GLM-4.7 新 |
| `fast` | `deepseek-ai/DeepSeek-V4.1-Flash` | 1.6s | 快问答 |
| `coder` | `Qwen/Qwen3-Coder-30B-A3B-Instruct` | 0.2s | 写代码 |
| `small` | `Qwen/Qwen3-8B` | 1.6–14s | 省钱/批量 |

> 这把硅基 key 实测能解锁 `GLM-5.3`、`DeepSeek-V4-Pro`、`DeepSeek-V4.1-Flash`、`Qwen3.8-27B`——不只是 Flash 档。
> Kimi-K2.7-Code 超时未通过，未入链。

每档一条独立降级链，任一上游 429/5xx/超时 → 进 60s 冷却、换下一条：

```
max  : 智谱glm-5.4 → DS-V4-Pro → GLM-5.3 → GLM-5.3-Flash → pollinations
smart: 智谱glm-5.4 → GLM-5.3 → GLM-5.3-Flash → pollinations
fast : DS-V4.1-Flash → DS-V4-Flash → GLM-5.3-Flash → pollinations
coder: Qwen3-Coder-30B → GLM-5.3 → pollinations
small: Qwen3-8B → DS-V4-Flash → pollinations
```

响应头 `X-Upstream` / `X-Model` / `X-Tried` 告诉你这次走的哪条、前面跳过了谁；`/health` 里有冷却状态和 key 数量。

实测过的降级：智谱 429 → 自动落 `sf/GLM-5.3`；硅基 key 故意写错 → 落到 `pollinations` 返回 200，`stats` 记 `sf.fail=1 / poll.ok=1`。

### 0.3 上线 Cloudflare Worker（30 秒，永久免费档）

1. <https://dash.cloudflare.com> → Workers & Pages → Create → Worker → 起名 → Deploy
2. `Edit code` → 全选删除 → 粘贴仓库里的 `worker.js` → Deploy
3. Settings → Variables and Secrets：

| 变量 | 必填 | 说明 |
|---|---|---|
| `SILICONFLOW_API_KEY` | ✅ | 你的硅基 key |
| `GW_TOKEN` | ✅ | 自己编的口令，防止别人白用额度 |
| `SILICONFLOW_API_KEY2` / `3` | 可选 | 多个 key 自动轮换，额度翻倍 |
| `ZHIPU_API_KEY` | 可选 | 有余额就填，自动进链并排第一 |

4. 得到 `https://<名字>.<账号>.workers.dev`，`GET /health` 能看到档位、key 数量、冷却状态。

免费档：**10 万请求/天**，不占机器、不用开机、不用排队。

### 0.4 手机临时网关（已在跑）

```bash
sh ~/gpu32b/gwctl.sh start|stop|status      # http://127.0.0.1:8790/v1  token=free  model=auto
```

### 0.5 接进 DSH（唯一要手点的地方）

设置 → **模型服务 → 添加服务商** → 类型选 OpenAI 兼容，填三项：

| 字段 | Worker | 手机网关 |
|---|---|---|
| Base URL | `https://<名字>.xxx.workers.dev/v1` | `http://127.0.0.1:8790/v1` |
| API Key | 你的 `GW_TOKEN` | `free` |
| Model | `auto` | `auto` |

保存后模型选择器里就出现，切过去即日常主力。工具调用、流式、多轮都走标准协议，DSH 侧无需额外适配。

### 0.6 「永远不掉线」的四层结构

任何免费服务都不给 SLA，所以不赌单点，靠分层兜：

| 层 | 端点 | 挂了怎么办 |
|---|---|---|
| L1 | Cloudflare Worker（`worker.js`） | Cloudflare 本身极少挂；挂了你还有 L2 |
| L2 | 硅基直连：`https://api.siliconflow.cn/v1` + 硅基 key + 模型 `zai-org/GLM-5.3` | 不经网关，一条最短路径，延迟最低 |
| L3 | 手机本地网关 `127.0.0.1:8790`（五档 + 同一降级链） | Worker 不可达（国内网络抖动）时用 |
| L4 | `https://text.pollinations.ai/openai`，无需 key | 前三条全挂时的最后兜底 |

在 DSH 里把 L1、L2、L4 各加成一个服务商，模型选择器里三秒切换——这就是客户端侧的手动 failover，也是唯一真正"永远有得用"的保证。
服务端侧（Worker / 网关）自动跳上游只解决"某一家挂了"，解决不了"你这边网络断了"，所以两层都要有。

### 0.7 花钱守则（v3 起默认 0 元）

硅基流动的 key 不是"免费额度"，是**真余额**（本次检查时 ¥4.57）。之前为了"最聪明"直接打 `GLM-5.3`/`DeepSeek-V4-Pro`/`Qwen3-Coder-30B`，每次都从余额里扣，还会因为模型自带的思考过程多烧 300–440 completion token/次。

v3 的硬规则：

| 开关 | 行为 |
|---|---|
| 默认（`ALLOW_PAID=0` / 不加 `--paid`） | 只走免费链：`modelscope(Qwen3-235B)` → `pollinations(openai-fast)`。请求 `max`/`coder` 也自动退化成免费链，**不扣钱** |
| `ALLOW_PAID=1` / `--paid` | 付费链启用：`max`→DS-V4-Pro、`smart`→GLM-5.3、`coder`→Qwen3-Coder-30B |
| 每个响应头 | `X-Cost: free` 或 `paid`，一眼看出这次扣没扣 |
| `/stats` | `paidCalls` 计付费请求数 |
| `/health` | `allowPaid` + 免费链/付费链全貌 |

**免费档的真实可用性（实测）**：

| 上游 | 限制 | 结论 |
|---|---|---|
| Pollinations `openai-fast` | 每 IP **45 秒 1 次**（超了返回 `402 FREE_LIMIT`） | 只能兜底，不能当主力 |
| ModelScope `Qwen3-235B-A22B` | 免费 **2000 次/天**（需注册 token） | **免费档里唯一能日常用的** |
| 硅基 `*` | 从真余额扣 | 付费 |
| 智谱 `glm-*` | 429 余额不足 | 不可用 |

所以"免费 + 聪明 + 日常主力"三者只在这条路上同时成立：**注册 ModelScope 拿 token → 填 `MODELSCOPE_API_KEY` → 免费档直接变成 Qwen3-235B。**

### 0.8 接到手机上（只配一次，之后热插拔）

DSH 里加**一个**服务商就够，指向手机本地网关：

| 字段 | 值 |
|---|---|
| Base URL | `http://127.0.0.1:8790/v1` |
| API Key | `free` |
| Model | `auto` |

设置 → 模型服务 → 添加服务商（OpenAI 兼容）→ 填这三项 → 保存。

之后你 Kaggle / Colab / HF Space 每次重启换了新域名，**不用再改 DSH**，只要在手机里执行一条：

```bash
sh ~/gpu32b/gwctl.sh remote https://xxxx.trycloudflare.com/v1 sk-你的key qwen3-30b-a3b
sh ~/gpu32b/gwctl.sh remote-test      # 验证，会打印 X-Upstream / X-Model / X-Cost
sh ~/gpu32b/gwctl.sh remote-off       # 停机了就摘掉，自动回落到免费链
```

原理：网关每次请求都读 `~/.free-gateway-remote.json`，把里面的端点插到链的最前面，
所以改文件 = 换上游，**不用重启、不用重新配 DSH**。

链路顺序（`auto` 档，0 元模式）：

```
remote（你自建的 30B）→ modelscope（有 key 时）→ pollinations（45s/次兜底）
```

全部失败才返回 503；只要有任意一环活着，手机上就继续能用。

---

## 1. 本地那个"最聪明的"为什么删了

`MiniCPM-V-4.7-35B-A3B-IQ3_M.gguf`（15.4 GB）+ 它的视线文件 `mmproj-model-f16-4x.gguf`（910 MB）+ 残缺下载 `dspark-MiniCPM-V-4_7-35B-A3B-Q4_K_M.gguf`（237 MB）**已从 `/sdcard/Download/models/` 删除，释放 16.6 GB**。

删它的理由，用同一套指标摊开：

| | MiniCPM-35B IQ3（手机，已删） | 云端 GLM-5.3-Flash（网关主力） |
|---|---|---|
| 量化损失 | IQ3≈3.4bit，掉点明显 | 无（服务端原精度，只是它是 Flash 档） |
| 速度 | 3–8 tok/s，还抢系统内存 | 1.7–1.9s/次（≈30+ tok/s 等效体验） |
| 上下文 | 4–8K 就爆内存 | 128K+ |
| 工具调用 | JSON 常坏 | 稳定（DSH 侧实测 set_alarm 参数正确） |
| 占你磁盘 | 16.6 GB | 0 |
| 耗电/发热 | 拉满 SoC | 0（网络请求） |

留下来的三个（都是小体积，断网/隐私场景还有用，共 12 GB→实际 11 GB）：
`Qwen3-8B-abliterated` 5.0 GB、`Qwen2.5-Coder-7B-abliterated` 4.7 GB、`Phi-4-mini` 2.5 GB。

> Termux 里还有一份同样 15.4 GB 的副本在 `/data/data/com.termux/files/home/models/`，那目录我这边没有权限，你在 Termux 里 `rm ~/models/MiniCPM-V-4_7-35B-A3B-IQ3_M.gguf` 才能真腾出来。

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
