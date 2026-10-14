#!/usr/bin/env bash
# ============================================================
# 23COFFEE 服务器初始化（Ubuntu 22.04 / 24.04）
#
# 作用：把「登上服务器后要敲的一堆命令」合成一条。
# 用法（在服务器上、项目根目录执行）：
#     cd /opt/23isok && bash scripts/server-init.sh
#
# 幂等：可以重复执行，已装好的不会重装，已存在的 .env 不会被覆盖。
# ============================================================
set -euo pipefail

if [ "$(id -u)" != "0" ]; then
  echo "请用 root 运行：sudo bash scripts/server-init.sh"
  exit 1
fi

echo "=============================================="
echo " 23COFFEE 服务器初始化"
echo "=============================================="

# ---------- 1. 基础工具 ----------
echo "==> [1/5] 基础工具（git / curl / openssl …）"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git ca-certificates curl openssl >/dev/null
echo "    完成"

# ---------- 2. Docker + compose v2 ----------
echo "==> [2/5] Docker"
if command -v docker >/dev/null 2>&1; then
  echo "    已安装：$(docker --version)"
else
  echo "    未检测到 Docker，开始安装（约 1-2 分钟）…"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable docker >/dev/null 2>&1 || true
systemctl start docker 2>/dev/null || true

# 本项目用的是 v2 语法的 `docker compose`（带空格），不是老的 docker-compose
if docker compose version >/dev/null 2>&1; then
  echo "    compose：$(docker compose version | head -1)"
else
  echo "    缺少 compose v2 插件，补装…"
  if ! apt-get install -y -qq docker-compose-plugin >/dev/null 2>&1; then
    arch="$(uname -m)"   # x86_64 / aarch64
    mkdir -p /usr/libexec/docker/cli-plugins
    curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-${arch}" \
      -o /usr/libexec/docker/cli-plugins/docker-compose
    chmod +x /usr/libexec/docker/cli-plugins/docker-compose
  fi
  docker compose version | head -1
fi

# ---------- 3. 时区 ----------
echo "==> [3/5] 时区 → Asia/Shanghai"
timedatectl set-timezone Asia/Shanghai 2>/dev/null || ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime
date '+    当前时间：%Y-%m-%d %H:%M:%S %Z'

# ---------- 4. swap 兜底（内存不足时构建会 OOM）----------
echo "==> [4/5] swap"
mem_mb=$(awk '/^MemTotal/{print int($2/1024)}' /proc/meminfo)
if [ "$mem_mb" -lt 3584 ] && [ ! -f /swapfile ]; then
  echo "    内存 ${mem_mb}MB，挂 2G swap 兜底"
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
else
  echo "    跳过（内存 ${mem_mb}MB，或 swap 已存在）"
fi
free -h | sed 's/^/    /'

# ---------- 5. .env 脚手架 ----------
echo "==> [5/5] .env"
if [ -f .env ]; then
  echo "    .env 已存在，**不动它**（尤其不重生成 PHONE_HASH_SALT，会让存量手机号索引失效）"
else
  if [ -f env.prod.example ]; then
    cp env.prod.example .env
    jwt=$(openssl rand -base64 48 | tr -d '\n')
    aes=$(openssl rand -hex 16)          # 必须正好 32 个字符
    salt=$(openssl rand -base64 24 | tr -d '\n')
    # 用 awk 精确替换这几个键的值（值里可能含 / + =，不能用 sed 的斜杠分隔符）
    awk -v j="$jwt" -v a="$aes" -v s="$salt" '
      /^JWT_SECRET=/      {print "JWT_SECRET=" j;      next}
      /^AES_KEY=/         {print "AES_KEY=" a;         next}
      /^PHONE_HASH_SALT=/ {print "PHONE_HASH_SALT=" s; next}
      {print}
    ' .env > .env.tmp && mv .env.tmp .env
    echo "    已由 env.prod.example 生成 .env，并填好三个随机密钥"
    echo "    请妥善留存 PHONE_HASH_SALT（日后重填会让存量顾客手机号检索失效）"
  else
    echo "    ⚠️ 找不到 env.prod.example，请先确认项目文件已完整上传"
  fi
fi

# ---------- 6. 每日备份定时任务 ----------
# 只写 root 的 crontab（本脚本要求 root）。已有 backup-db 则不重复加。
# 脚本自己会 cd 到项目根，所以 cron 不必先 cd。
echo "==> 数据库每日备份（root crontab）"
mkdir -p "$(pwd)/backup"
backup_script="$(pwd)/scripts/backup-db.sh"
cron_line="30 3 * * * ${backup_script} >> $(pwd)/backup/backup.log 2>&1"
if crontab -l 2>/dev/null | grep -F "scripts/backup-db.sh" >/dev/null; then
  echo "    已有 backup-db 定时任务，不重复添加"
else
  (crontab -l 2>/dev/null || true; echo "$cron_line") | crontab -
  echo "    已写入：$cron_line"
fi

# ---------- 汇总 ----------
echo
echo "=============================================="
echo " 初始化完成，当前状态"
echo "=============================================="
echo "    Docker  : $(docker --version)"
echo "    Compose : $(docker compose version | head -1)"
echo "    项目路径: $(pwd)"
echo
echo "【下一步】编辑 .env，把这几项填成真实值："
echo "    MYSQL_ROOT_PASSWORD / MYSQL_PASSWORD   —— 自己设的强密码"
echo "    ADMIN_PASS_HASH                        —— cd backend && node scripts/gen-admin-hash.js '你的后台密码'"
echo "    WX_APPID / WX_SECRET                   —— 小程序后台的 AppID / AppSecret"
echo "    WX_MCH_ID 与 V3 四项                   —— 见《生产部署方案》⑤"
echo
echo "填完后启动（首次会构建镜像，约 5-10 分钟）："
echo "    NGINX_CONF=nginx.conf.prod docker compose up -d --build"
echo
echo "启动后跑一遍上线体检（P1-5 报告阶段二-12：让 preflight 成为部署流程的一部分）："
echo "    node scripts/preflight-check.mjs   # ❌ 没清零别提审/切流量"
echo
