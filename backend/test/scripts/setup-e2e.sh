#!/usr/bin/env bash
# e2e 测试一次性准备：独立测试库建表 + 种子数据 + 环境变量
# 之后每次跑测试： cd backend && npm run test:e2e
set -euo pipefail

cd "$(dirname "$0")/../.."   # backend/（脚本在 test/scripts/ 下，需回退两级）
ROOT_DIR="$(pwd)/.."

MYSQL_CONTAINER=test-mysql-23c
MYSQL_PORT=3307
DB_USER=root
DB_PASS=testroot
DB_NAME=okaycake_test
REDIS_CONTAINER=test-redis-23c
REDIS_PORT=6380

if ! docker ps --format '{{.Names}}' | grep -q "^${REDIS_CONTAINER}$"; then
  echo ">> 启动独立测试 Redis（端口 6380，隔离测试数据，避免污染生产 redis）..."
  docker run --rm -d --name "${REDIS_CONTAINER}" \
    -p ${REDIS_PORT}:6379 \
    redis:7-alpine >/dev/null
  for i in $(seq 1 15); do
    docker exec "${REDIS_CONTAINER}" redis-cli ping >/dev/null 2>&1 && break
    sleep 1
  done
fi
echo ">> 测试 Redis 就绪"

if ! docker ps --format '{{.Names}}' | grep -q "^${MYSQL_CONTAINER}$"; then
  echo ">> 启动独立测试 MySQL（端口 3307）..."
  docker run --rm -d --name "${MYSQL_CONTAINER}" \
    -e MYSQL_ROOT_PASSWORD=${DB_PASS} \
    -e MYSQL_DATABASE=${DB_NAME} \
    -e TZ=Asia/Shanghai \
    -p ${MYSQL_PORT}:3306 \
    mysql:8.0 \
    --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --default-time-zone=+08:00 >/dev/null
  for i in $(seq 1 60); do
    # 用真正能执行 SQL 的探针：mysqladmin ping 在初始化阶段也能通（进程活着≠可连接），
    # 首启初始化系统表期间建连接会被踢断（P1017）。SELECT 1 能过才算就绪。
    if docker exec "${MYSQL_CONTAINER}" mysql -uroot -p${DB_PASS} -e 'SELECT 1' >/dev/null 2>&1; then
      break
    fi
    if [ "$i" = 60 ]; then echo "!! 测试 MySQL 60s 内未就绪" >&2; docker logs --tail 20 "${MYSQL_CONTAINER}" >&2 || true; exit 1; fi
    sleep 1
  done
fi
echo ">> 测试 MySQL 就绪"

ENV_FILE="test/.env.test"
ENV_EXAMPLE="test/.env.test.example"
if [ ! -f "${ENV_FILE}" ]; then
  if [ -f "${ENV_EXAMPLE}" ]; then
    cp "${ENV_EXAMPLE}" "${ENV_FILE}"
    echo ">> 已从 .env.test.example 生成 .env.test（测试专用占位，可直接跑）"
  else
    echo "!! 缺少 .env.test 与其模板，请先补" >&2
    exit 1
  fi
else
  echo ">> .env.test 已存在，保留现状（模板在 .env.test.example）"
fi

echo ">> 同步 Prisma schema 到测试库..."
# --accept-data-loss：仅测试库允许丢数据（schema 与测试库历史列漂移时直接对齐，不碰生产库）
DATABASE_URL="mysql://${DB_USER}:${DB_PASS}@127.0.0.1:${MYSQL_PORT}/${DB_NAME}" npx prisma db push --skip-generate --accept-data-loss --schema prisma/schema.prisma

echo ">> 写入种子（管理员 + 主店）..."
DATABASE_URL="mysql://${DB_USER}:${DB_PASS}@127.0.0.1:${MYSQL_PORT}/${DB_NAME}" node test/seed.js

echo ">> 完成。运行测试（.env.test 已由本脚本生成/确认）："
echo "   cd backend && set -a && . test/.env.test && set +a && npm run test:e2e"
