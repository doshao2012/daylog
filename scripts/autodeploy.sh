#!/usr/bin/env bash
# =============================================================================
# Daylog · 自动部署（与 etf-strategy 同款机制）
#   1. git fetch -> 代码没变只做健康检查
#   2. 代码变了 -> docker compose build -> up -d -> /api/health 检查
#   3. 构建或健康检查失败 -> 自动回滚到上一个版本
# =============================================================================
set -uo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
BRANCH="${BRANCH:-main}"
REMOTE="${REMOTE:-origin}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3100/api/health}"
LOG_FILE="${LOG_FILE:-$APP_DIR/logs/deploy.log}"
LOCK_FILE="${LOCK_FILE:-/tmp/daylog-autodeploy.lock}"
HEALTH_TRIES="${HEALTH_TRIES:-30}"
HEALTH_GAP="${HEALTH_GAP:-2}"
LOG_MAX_LINES=2000

MODE="deploy"
case "${1:-}" in
  --check) MODE="check" ;;
  --force) MODE="force" ;;
  "") ;;
  *) echo "用法: $0 [--check|--force]" >&2; exit 2 ;;
esac

mkdir -p "$(dirname "$LOG_FILE")"

log() {
  printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG_FILE" >&2
}

if [ -f "$LOG_FILE" ] && [ "$(wc -l < "$LOG_FILE")" -gt "$LOG_MAX_LINES" ]; then
  tail -n "$((LOG_MAX_LINES / 2))" "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
fi

exec 9>"$LOCK_FILE" || { echo "无法创建锁文件 $LOCK_FILE" >&2; exit 1; }
if ! flock -n 9; then
  log "上一轮部署仍在进行，本轮跳过"
  exit 0
fi

cd "$APP_DIR" || { log "进不去项目目录 $APP_DIR"; exit 1; }
git config --global --add safe.directory "$APP_DIR" 2>/dev/null || true

compose_cmd=""
if docker compose version >/dev/null 2>&1; then
  compose_cmd="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  compose_cmd="docker-compose"
fi

DC=""
if [ -n "$compose_cmd" ]; then
  if docker info >/dev/null 2>&1; then
    DC="$compose_cmd"
  elif sudo -n docker info >/dev/null 2>&1; then
    DC="sudo $compose_cmd"
  fi
fi

if [ -z "$DC" ]; then
  log "未检测到可用的 Docker daemon，退出"
  exit 1
fi

healthy() {
  local code
  code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$HEALTH_URL" 2>/dev/null || echo 000)
  [ "$code" = "200" ]
}

wait_healthy() {
  local i
  for i in $(seq 1 "$HEALTH_TRIES"); do
    if healthy; then return 0; fi
    sleep "$HEALTH_GAP"
  done
  return 1
}

fetched=0
for i in 1 2 3; do
  if git fetch --quiet "$REMOTE" "$BRANCH" 2>>"$LOG_FILE"; then
    fetched=1
    break
  fi
  sleep $((i * 5))
done
if [ "$fetched" -ne 1 ]; then
  log "git fetch 连续失败，跳过本轮"
  exit 1
fi

LOCAL="$(git rev-parse HEAD)"
TARGET="$(git rev-parse "$REMOTE/$BRANCH" 2>/dev/null || echo '')"
[ -n "$TARGET" ] || { log "找不到 $REMOTE/$BRANCH"; exit 1; }

if [ "$LOCAL" = "$TARGET" ] && [ "$MODE" != "force" ]; then
  if healthy; then
    printf '%s %s 无变化·健康\n' "$(date '+%F %T')" "${LOCAL:0:7}" > "$APP_DIR/logs/last-check" 2>/dev/null || true
    exit 0
  fi
  log "代码已是最新（${LOCAL:0:7}），但健康检查失败，尝试拉起容器"
  $DC up -d >>"$LOG_FILE" 2>&1
  if wait_healthy; then
    log "容器已恢复"
    exit 0
  fi
  log "拉起后仍不健康，请检查 docker compose logs"
  exit 1
fi

if [ "$MODE" = "check" ]; then
  log "有新版本：${LOCAL:0:7} → ${TARGET:0:7}"
  exit 0
fi

PREV="$LOCAL"
log "发现新版本 ${PREV:0:7} → ${TARGET:0:7}"

if ! git pull --ff-only --quiet "$REMOTE" "$BRANCH" >>"$LOG_FILE" 2>&1; then
  log "git pull 失败（本地有未提交改动或非快进），跳过"
  exit 1
fi

NEW="$(git rev-parse --short HEAD)"
log "代码已更新到 $NEW，开始构建镜像"

if ! $DC build >>"$LOG_FILE" 2>&1; then
  log "构建失败，回滚到 ${PREV:0:7}"
  git reset --hard --quiet "$PREV"
  exit 1
fi

if $DC up -d >>"$LOG_FILE" 2>&1 && wait_healthy; then
  log "部署成功：$NEW 已上线"
  exit 0
fi

log "新版本健康检查未通过，回滚到 ${PREV:0:7}"
git reset --hard --quiet "$PREV"
$DC build >>"$LOG_FILE" 2>&1 && $DC up -d >>"$LOG_FILE" 2>&1
wait_healthy && log "已回滚并恢复" || log "回滚后仍异常，请人工排查"
exit 1
