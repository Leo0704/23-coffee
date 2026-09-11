#!/usr/bin/env bash
# 生产库每日备份：在宿主机项目根目录跑（cron 或手动）。
# 依赖：docker compose 的 mysql 服务在跑；.env 里有 MYSQL_ROOT_PASSWORD / MYSQL_DATABASE。
# 保留最近 KEEP 份，超出自动删除。每季度至少做一次恢复演练（导进测试库验证）。
#
# 异地副本（综合评估报告 P2-14）：可选配置 REMOTE_TARGET 后自动 rclone copy 到远端
#（OSS/S3/B2/另一台服务器均可，配置方式见 rclone.org）。
#   .env 里加：
#     REMOTE_TARGET=oss:23coffee-backup      # rclone remote:bucket 路径
#   服务器上跑一次：rclone config 建好同名 remote
# 未配置时行为与旧版一致（只落本机），但会打一行提醒——服务器磁盘挂了备份跟着没。
set -euo pipefail
cd "$(dirname "$0")/.."

KEEP="${KEEP:-30}"
BACKUP_DIR="${BACKUP_DIR:-./backup}"
mkdir -p "$BACKUP_DIR"

# 从 .env 读变量（不打印值）
MYSQL_ROOT_PASSWORD=$(grep -E '^MYSQL_ROOT_PASSWORD=' .env | head -1 | cut -d= -f2-)
MYSQL_DATABASE=$(grep -E '^MYSQL_DATABASE=' .env | head -1 | cut -d= -f2-)
: "${MYSQL_ROOT_PASSWORD:?请在 .env 配置 MYSQL_ROOT_PASSWORD}"
: "${MYSQL_DATABASE:?请在 .env 配置 MYSQL_DATABASE}"

STAMP=$(date +%Y%m%d-%H%M%S)
OUT="$BACKUP_DIR/${MYSQL_DATABASE}-${STAMP}.sql.gz"

docker compose exec -T mysql sh -c "mysqldump -uroot -p\"\$MYSQL_ROOT_PASSWORD\" --single-transaction --routines --triggers \"\$MYSQL_DATABASE\"" 2>/dev/null | gzip > "$OUT"
gzip -t "$OUT"   # 校验压缩包完整，坏了立即失败退出
ls -lh "$OUT"

# 异地副本：best-effort。远端失败不删本地备份、不让 cron 静默绿——打错误日志并退出非零，
# 便于 cron 邮件/监控抓到；但本地备份链路本身已成功，磁盘上的备份不受影响。
REMOTE_TARGET=$(grep -E '^REMOTE_TARGET=' .env 2>/dev/null | head -1 | cut -d= -f2- || true)
if [ -n "${REMOTE_TARGET:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    if rclone copy "$OUT" "$REMOTE_TARGET" --log-level NOTICE; then
      echo "remote copy done: $REMOTE_TARGET/$(basename "$OUT")"
    else
      echo "ERROR: rclone copy failed, 本地备份保留在 $OUT，请检查 rclone 配置" >&2
      exit 2
    fi
  else
    echo "ERROR: 配置了 REMOTE_TARGET 但未安装 rclone（apt install rclone 或 curl https://rclone.org/install.sh | bash）" >&2
    exit 2
  fi
else
  echo "WARN: 未配置 REMOTE_TARGET，备份只落本机 $(realpath "$BACKUP_DIR")——服务器磁盘故障 = 数据和备份一起没" >&2
fi

# 只保留最近 KEEP 份
ls -1t "$BACKUP_DIR/${MYSQL_DATABASE}-"*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm --
echo "backup done: $OUT (keep ${KEEP})"
