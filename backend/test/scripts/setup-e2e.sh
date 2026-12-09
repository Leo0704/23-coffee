#!/usr/bin/env bash
# e2e 测试一次性准备：独立测试库建表 + 种子数据 + 环境变量
# 之后每次跑测试： cd backend && npm run test:e2e
set -euo pipefail

cd "$(dirname "$0")/../.."   # backend/（脚本在 test/scripts/ 下，需回退两级）
ROOT_DIR="$(pwd)/.."

MYSQL_CONTAINER=test-mysql-23c-e2e
MYSQL_PORT=3309
DB_USER=root
DB_PASS=testroot
DB_NAME=okaycake_test
REDIS_CONTAINER=test-redis-23c-e2e
REDIS_PORT=6382

if ! docker ps --format '{{.Names}}' | grep -q "^${REDIS_CONTAINER}$"; then
  echo ">> 启动独立测试 Redis（端口 ${REDIS_PORT}，隔离测试数据，避免污染生产 redis）..."
  docker run --rm -d --name "${REDIS_CONTAINER}" \
    -p ${REDIS_PORT}:6379 \
    redis:7-alpine >/dev/null
  for i in $(seq 1 15); do
    docker exec "${REDIS_CONTAINER}" redis-cli ping >/dev/null 2>&1 && break
    sleep 1
  done
fi
echo ">> 测试 Redis 就绪"

# 清掉限流/幂等等残留键：它们带 TTL（限流 2 分钟），本地连续跑两轮时上一轮的计数会把
# 这一轮打成 429，看起来像代码坏了。CI 每轮都是全新容器，这里主要是给本地开发省事。
docker exec "${REDIS_CONTAINER}" redis-cli FLUSHALL >/dev/null 2>&1 || true

if ! docker ps --format '{{.Names}}' | grep -q "^${MYSQL_CONTAINER}$"; then
  echo ">> 启动独立测试 MySQL（端口 ${MYSQL_PORT}）..."
  docker run --rm -d --name "${MYSQL_CONTAINER}" \
    -e MYSQL_ROOT_PASSWORD=${DB_PASS} \
    -e MYSQL_DATABASE=${DB_NAME} \
    -e TZ=Asia/Shanghai \
    -p ${MYSQL_PORT}:3306 \
    mysql:8.0 \
    --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --default-time-zone=+08:00 >/dev/null
fi

# 无论容器是新建还是复用，都必须等它真正就绪再往下走（复用已有容器时同样可能还没起来）。
# 探针必须走 TCP（-h 127.0.0.1）：MySQL 官方镜像首次启动会先跑一个「临时服务器」做初始化，
# 它只开 unix socket、不开网络端口（日志里是 port: 0），随后被关掉、真正的服务器才起来（port: 3306）。
# 用 socket 探针（不写 -h）会连上那个临时服务器而误判「就绪」，紧接着它被关闭，
# 下一条 SQL 就被踢断——CI 上表现为随机失败：ERROR 2013 Lost connection / P1017。
for i in $(seq 1 60); do
  if docker exec "${MYSQL_CONTAINER}" mysql -h 127.0.0.1 -P 3306 -uroot -p${DB_PASS} -e 'SELECT 1' >/dev/null 2>&1; then
    break
  fi
  if [ "$i" = 60 ]; then echo "!! 测试 MySQL 60s 内未就绪" >&2; docker logs --tail 20 "${MYSQL_CONTAINER}" >&2 || true; exit 1; fi
  sleep 1
done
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
  if grep -qE "127\.0\.0\.1:(3307|6380)(/|$|\")" "${ENV_FILE}" 2>/dev/null; then
    echo "!! ${ENV_FILE} 仍指向旧端口 3307/6380；请改成 3309/6382（或删除该文件后重跑本脚本）" >&2
  fi
fi

echo ">> 重建测试库表（drop+create 保证幂等；仅测试库允许丢数据，不碰生产/开发库）..."
docker exec "${MYSQL_CONTAINER}" mysql -uroot -p${DB_PASS} -e "DROP DATABASE IF EXISTS ${DB_NAME}; CREATE DATABASE ${DB_NAME} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
# 迁移历史管理表结构：migrate deploy 从 0_init 基线逐条应用，
# 顺带在 CI 持续验证 prisma/migrations 能完整重建 schema（替代历史 db push）
DATABASE_URL="mysql://${DB_USER}:${DB_PASS}@127.0.0.1:${MYSQL_PORT}/${DB_NAME}" npx prisma migrate deploy --schema prisma/schema.prisma

echo ">> 写入种子（管理员 + 主店）..."
DATABASE_URL="mysql://${DB_USER}:${DB_PASS}@127.0.0.1:${MYSQL_PORT}/${DB_NAME}" node test/seed.js

echo ">> 完成。运行测试（.env.test 已由本脚本生成/确认）："
echo "   cd backend && set -a && . test/.env.test && set +a && npm run test:e2e"
