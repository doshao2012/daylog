#!/usr/bin/env bash
# =============================================================================
# Daylog 一键安装自动部署（在阿里云服务器上执行一次即可）
#   sudo ./scripts/install-autodeploy.sh
# =============================================================================
set -euo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
INTERVAL=3
ACTION="install"

while [ $# -gt 0 ]; do
  case "$1" in
    --interval) INTERVAL="${2:-3}"; shift 2 ;;
    --uninstall|--remove) ACTION="uninstall"; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

UNIT_NAME="daylog-autodeploy"
[ "$(id -u)" -eq 0 ] || { echo "需要 root：sudo $0 $*"; exit 1; }
chmod +x "$APP_DIR/scripts/autodeploy.sh"

if [ "$ACTION" = "uninstall" ]; then
  systemctl disable --now "$UNIT_NAME.timer" 2>/dev/null || true
  rm -f "/etc/systemd/system/$UNIT_NAME.timer" "/etc/systemd/system/$UNIT_NAME.service"
  systemctl daemon-reload
  echo "已卸载 $UNIT_NAME"
  exit 0
fi

cat > "/etc/systemd/system/$UNIT_NAME.service" <<EOF
[Unit]
Description=Daylog auto deploy (git pull + docker compose build)
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
User=root
WorkingDirectory=$APP_DIR
Environment=APP_DIR=$APP_DIR
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=$APP_DIR/scripts/autodeploy.sh
TimeoutStartSec=900
EOF

cat > "/etc/systemd/system/$UNIT_NAME.timer" <<EOF
[Unit]
Description=Check Daylog repo every ${INTERVAL} minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=${INTERVAL}min
AccuracySec=30s
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now "$UNIT_NAME.timer"
echo "安装完成！以后 push 代码后，服务器最多 ${INTERVAL} 分钟自动拉取并更新。"
