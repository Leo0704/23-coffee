#!/usr/bin/env bash
# 生产库每日备份：在宿主机项目根目录跑（cron 或手动）。
# 依赖：docker compose 的 mysql 服务在跑；.env 里有 MYSQL_ROOT_PASSWORD / MYSQL_DATABASE。
# 保留最近 KEEP 份，超出自动删除。每季度至少做一次恢复演练（导进测试库验证）。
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

# 只保留最近 KEEP 份
ls -1t "$BACKUP_DIR/${MYSQL_DATABASE}-"*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm --
echo "backup done: $OUT (keep ${KEEP})"
