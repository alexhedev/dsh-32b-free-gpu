#!/system/bin/sh
# 网关控制（Android/toybox）。pid 文件避免 pkill 误伤自身 shell。
DIR=$(cd "$(dirname "$0")" && pwd)
PIDFILE="$DIR/gw.pid"
PORT=${PORT:-8790}
TOKEN=${TOKEN:-free}
GW="$DIR/free-gateway.mjs"
REMOTE="$HOME/.free-gateway-remote.json"

case "$1" in
  start)
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "已在运行 pid=$(cat "$PIDFILE")"; exit 0
    fi
    cd "$DIR" || exit 1
    # setsid：脱离 DSH 引擎的进程组，引擎重启不会把网关一起带走
    setsid node "$GW" --port "$PORT" --token "$TOKEN" >> "$DIR/gw.log" 2>&1 < /dev/null &
    echo $! > "$PIDFILE"; sleep 2
    echo "started pid=$(cat "$PIDFILE")"
    curl -s -m 5 "http://127.0.0.1:$PORT/health" | head -c 260; echo
    ;;
  stop)
    [ -f "$PIDFILE" ] && kill "$(cat "$PIDFILE")" 2>/dev/null && echo stopped || echo "没在跑"
    rm -f "$PIDFILE"
    ;;
  status)
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "running pid=$(cat "$PIDFILE")"
      curl -s -m 5 "http://127.0.0.1:$PORT/health" | head -c 420; echo
    else
      echo "not running"; fi
    ;;
  remote)
    # sh gwctl.sh remote https://xxx.trycloudflare.com/v1 sk-xxx qwen3-30b-a3b
    if [ -z "$2" ]; then echo "用法: sh gwctl.sh remote <baseUrl> <key> [model]"; exit 1; fi
    printf '{"baseUrl":"%s","key":"%s","model":"%s"}\n' "$2" "${3:-none}" "${4:-auto}" > "$REMOTE"
    echo "远端已切换 → $2 (model=${4:-auto})，立即生效"
    curl -s -m 8 "http://127.0.0.1:$PORT/health" | head -c 300; echo
    ;;
  remote-off)
    rm -f "$REMOTE"; echo "远端已移除，回落到免费链"
    ;;
  remote-test)
    curl -s -m 30 -X POST "http://127.0.0.1:$PORT/v1/chat/completions" \
      -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
      -d '{"model":"auto","max_tokens":40,"messages":[{"role":"user","content":"回复：手机端点通了"}]}' \
      -D "$DIR/last-headers.txt" -o "$DIR/last-body.json"
    echo "--- 上游 ---"; grep -iE "x-upstream|x-model|x-cost" "$DIR/last-headers.txt"
    echo "--- 回答 ---"; head -c 400 "$DIR/last-body.json"; echo
    ;;
  *)
    echo "用法: sh gwctl.sh start|stop|status|remote <url> <key> [model]|remote-off|remote-test"; exit 1 ;;
esac
