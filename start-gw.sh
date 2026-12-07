#!/data/data/com.termux/files/usr/bin/bash
# 手机/ARM 上用：把网关挂后台，关掉终端也不停
# 用法（Termux 或任意 Linux）:  bash start-gw.sh
#      加本地兜底:            LOCAL_BASE=http://127.0.0.1:8080/v1 bash start-gw.sh

set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-8790}"
TOKEN="${TOKEN:-free}"
LOG="$DIR/gw.log"

pkill -f "free-gateway.mjs" 2>/dev/null || true
sleep 1

nohup node "$DIR/free-gateway.mjs" --port "$PORT" --token "$TOKEN" \
  ${LOCAL_BASE:+--local "$LOCAL_BASE"} >> "$LOG" 2>&1 &

sleep 2
echo "--- 启动日志 ---"
tail -3 "$LOG"
echo "--- 健康检查 ---"
curl -s -m 5 "http://127.0.0.1:$PORT/health" || echo "起不来，看 $LOG"
echo
echo "DSH 里配: base_url=http://127.0.0.1:$PORT/v1  api_key=$TOKEN  model=auto"
