# Oracle 永久免费 ARM 部署：免费 API 池网关（7×24，成本 0）

这台机器**不跑大模型**，只跑一个几十 KB 的 Node 网关，把免费上游聚合起来；同时把本机 8B 当最后兜底。
24G 内存 / 4 OCPU 对 Node 来说绰绰有余，常驻内存约 60MB。

## 1. 开机器

Oracle Cloud → Compute → Instance：
- Shape：`VM.Standard.A1.Flex`，**4 OCPU / 24 GB**（Always Free 额度；热门区常抢不到，换区或多试）
- 系统：Ubuntu 22.04 / 24.04（ARM64）
- 安全列表：只开 22（SSH）。网关只监听 `127.0.0.1`，不外网暴露。

## 2. 装 Node

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v      # v22.x
```

## 3. 放文件

```bash
mkdir -p ~/gw && cd ~/gw
# 从仓库拿 free-gateway.mjs（或 scp 上去）
curl -O https://raw.githubusercontent.com/alexhedev/dsh-32b-free-gpu/main/free-gateway.mjs

# 写 key（和手机同一套，登录同一账号拿的 key 通用）
cat > ~/gw/.keys <<'EOF'
export SILICONFLOW_API_KEY=sk-你的
export POLLINATIONS_API_KEY=sk-你的
export GW_TOKEN=free
export PORT=8790
EOF
chmod 600 ~/gw/.keys
```

> `free-gateway.mjs` 默认从 `DSH_HOME/.credentials.yaml` 读 key；Linux 上直接用环境变量最省事，
> 所以启动脚本里 `source .keys` 即可（脚本已按环境变量优先）。

## 4. systemd 常驻

```ini
# /etc/systemd/system/free-gw.service
[Unit]
Description=Free LLM Gateway
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/home/ubuntu/gw/.keys
WorkingDirectory=/home/ubuntu/gw
ExecStart=/usr/bin/node /home/ubuntu/gw/free-gateway.mjs --port 8790 --host 127.0.0.1 --token ${GW_TOKEN}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now free-gw
systemctl status free-gw --no-pager
curl -s localhost:8790/health
```

## 5. 手机怎么用这台机器上的网关

三种选，从稳到不稳：

1. **Cloudflare Tunnel（推荐，不暴露公网 IP）**
   ```bash
   curl -L -o /usr/local/bin/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64
   sudo chmod +x /usr/local/bin/cloudflared
   cloudflared tunnel --url http://127.0.0.1:8790    # 拿 xxx.trycloudflare.com
   ```
   DSH base_url 填 `https://xxx.trycloudflare.com/v1`。有域名就建正式 Tunnel，域名永久固定。

2. **Tailscale**（两台设备同网，最干净）
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up
   tailscale ip -4        # 手机装同一个 Tailscale 客户端，base_url 填 http://100.x.x.x:8790/v1
   ```
   不需要域名、不需要开端口，且只有你的设备能访问。

3. **直接开端口**（最省事也最危险，务必设强 token 并加 iptables 限源 IP）

## 6. 同机再挂一个 8B 兜底（可选）

```bash
sudo apt install -y build-essential cmake git
git clone https://github.com/ggml-org/llama.cpp && cd llama.cpp
cmake -B build -DGGML_NATIVE=ON && cmake --build build -j4
curl -L -o q4.gguf https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf
./build/bin/llama-server -m q4.gguf -c 8192 -t 4 --host 127.0.0.1 --port 8080 --api-key local
```

然后给网关加 `--local http://127.0.0.1:8080/v1`，上游全挂或断外网时自动落到这个 8B。
4 OCPU 实测 5–8 tok/s，只够应急，但永远不会 503。

## 7. 日常运维

```bash
curl -s localhost:8790/stats     # 各上游 ok/fail 计数、最近 50 次请求耗时
tail -f ~/free-gateway.log       # 每次调用一行 JSON
sudo systemctl restart free-gw   # 换 key 后重启
```

`stats` 里某个上游 `fail` 涨得快，就是那个 key 额度到了 / 被限流，网关会自动跳过，不用你管。
