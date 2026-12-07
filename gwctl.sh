#!/system/bin/sh
# 网关启停控制（手机 Android/toybox 版）。用 pid 文件，避免 pkill 误伤自身 shell。
DIR=$(cd "$(dirname "$0")" && pwd)
PIDFILE="$DIR/gw.pid"
PORT=${PORT:-8790}
TOKEN=${TOKEN:-free}
GW="$DIR/free-gateway.mjs"

case "$1" in
  start)
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "已在运行 pid=$(cat "$PIDFILE")"; exit 0
    fi
    cd "$DIR" || exit 1
    nohup node "$GW" --port "$PORT" --token "$TOKEN" ${LOCAL_BASE:+--local "$LOCAL_BASE"} >> "$DIR/gw.log" 2>&1 &
    echo $! > "$PIDFILE"
    sleep 2
    echo "started pid=$(cat "$PIDFILE")"
    curl -s -m 5 "http://127.0.0.1:$PORT/health" | head -c 200; echo
    ;;
  stop)
    [ -f "$PIDFILE" ] && kill "$(cat "$PIDFILE")" 2>/dev/null && echo "stopped" || echo "没在跑"
    rm -f "$PIDFILE"
    ;;
  status)
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "running pid=$(cat "$PIDFILE")"
      curl -s -m 5 "http://127.0.0.1:$PORT/stats" | head -c 400; echo
    else
      echo "not running"
    fi
    ;;
  *)
    echo "用法: sh gwctl.sh start|stop|status"; exit 1 ;;
esac
