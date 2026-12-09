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

# 错误输出落临时文件再打印：2>/dev/null 会把 compose/mysqldump 的真实报错（缺 -f、连不上库）吞掉只剩静默失败
DUMP_ERR="$(mktemp)"
if ! docker compose -f docker-compose.prod.yml exec -T mysql sh -c "mysqldump -uroot -p\"\$MYSQL_ROOT_PASSWORD\" --single-transaction --routines --triggers \"\$MYSQL_DATABASE\"" 2>"$DUMP_ERR" | gzip > "$OUT"; then
  echo "ERROR: mysqldump 失败，错误输出如下（备份作废）：" >&2
  cat "$DUMP_ERR" >&2
  rm -f "$DUMP_ERR" "$OUT"
  exit 1
fi
rm -f "$DUMP_ERR"
gzip -t "$OUT"   # 校验压缩包完整，坏了立即失败退出
# 只验 gzip 完整性还不够：mysqldump 中途失败也可能留下一个「压缩包完整但 SQL 被截断」的坏文件
DUMP_BYTES=$(gzip -dc "$OUT" | wc -c | tr -d ' ')
if [ "${DUMP_BYTES:-0}" -lt 1024 ]; then
  echo "ERROR: dump 内容异常（仅 ${DUMP_BYTES:-0} 字节），疑似 mysqldump 失败，备份作废" >&2
  rm -f "$OUT"
  exit 1
fi
ls -lh "$OUT"

# 数据库之外也要带上：uploads（商品图/桌码）+ .env（恢复后立刻能启服务；漏了密钥等于恢复不完整）
# 两个都按「best-effort」：不存在就跳过，不让备份因为非核心文件失败；tar 失败删半成品不留坏包充数
UPLOAD_OUT=""
if [ -d backend/uploads ]; then
  UPLOAD_OUT="$BACKUP_DIR/uploads-${STAMP}.tar.gz"
  if ! tar -czf "$UPLOAD_OUT" -C backend uploads 2>/dev/null; then
    echo "WARN: uploads 打包失败，已删半成品（本机文件被占用并发写时常见）" >&2
    rm -f "$UPLOAD_OUT"
    UPLOAD_OUT=""
  fi
fi
ENV_OUT=""
if [ -f .env ]; then
  ENV_OUT="$BACKUP_DIR/env-${STAMP}.bak"
  if cp .env "$ENV_OUT" 2>/dev/null; then
    chmod 600 "$ENV_OUT" || true
  else
    ENV_OUT=""
  fi
fi

# 只保留最近 KEEP 份（数据库 dump / uploads / env 三类同口径轮替）——放在异地拷贝之前：
# 远端故障退出（exit 2）时轮替已完成，不会因为远端挂了就无限堆积本地备份。
# 每行加 || true：ls 无匹配时 exit 2 在 pipefail 下会终止整个脚本（与 best-effort 矛盾）。
{ ls -1t "$BACKUP_DIR/${MYSQL_DATABASE}-"*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm --; } || true
{ ls -1t "$BACKUP_DIR"/uploads-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm --; } || true
{ ls -1t "$BACKUP_DIR"/env-*.bak 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm --; } || true

# 异地副本：三类文件一并推（env 含密钥——远端桶必须设为私有）。
# best-effort：远端失败不删本地备份、不让 cron 静默绿——打错误日志并退出非零，便于 cron 邮件/监控抓到。
REMOTE_TARGET=$(grep -E '^REMOTE_TARGET=' .env 2>/dev/null | head -1 | cut -d= -f2- || true)
if [ -n "${REMOTE_TARGET:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    REMOTE_OK=1
    rclone copy "$OUT" "$REMOTE_TARGET" --log-level NOTICE || REMOTE_OK=0
    [ -n "$UPLOAD_OUT" ] && rclone copy "$UPLOAD_OUT" "$REMOTE_TARGET" --log-level NOTICE || REMOTE_OK=${REMOTE_OK:-1}
    [ -n "$ENV_OUT" ] && rclone copy "$ENV_OUT" "$REMOTE_TARGET" --log-level NOTICE || REMOTE_OK=${REMOTE_OK:-1}
    if [ "$REMOTE_OK" = "1" ]; then
      echo "remote copy done: $REMOTE_TARGET/"
    else
      echo "ERROR: rclone copy failed（部分或全部），本地备份保留在 $BACKUP_DIR，请检查 rclone 配置" >&2
      exit 2
    fi
  else
    echo "ERROR: 配置了 REMOTE_TARGET 但未安装 rclone（apt install rclone 或 curl https://rclone.org/install.sh | bash）" >&2
    exit 2
  fi
else
  echo "WARN: 未配置 REMOTE_TARGET，备份只落本机 $(realpath "$BACKUP_DIR")——服务器磁盘故障 = 数据和备份一起没" >&2
fi
echo "backup done: $OUT (keep ${KEEP})"
