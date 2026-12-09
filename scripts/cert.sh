#!/usr/bin/env bash
# ============================================================
# 23COFFEE HTTPS 证书管理（Let's Encrypt / certbot）
#
# 为什么要有它：证书只有 90 天有效期。手工签一次、到期忘了续 = 到期当天
# 小程序和后台全部打不开，而且是在毫无预兆的情况下（浏览器/微信直接报证书错误）。
# 这里把「签发」和「续期」都固化成命令，配一条 crontab 就再也不用管。
#
# 用法（在服务器上、项目根目录执行）：
#     bash scripts/cert.sh issue     # 首次签发（或换域名后重签）
#     bash scripts/cert.sh renew     # 续期（放 crontab，每周跑一次；server-init.sh 会自动装）
#     bash scripts/cert.sh status    # 看证书还剩多少天
#
# 前置条件：
#   1. 域名已解析到本机，且云防火墙放行 80、443
#   2. nginx 正用 nginx.conf.prod 跑着，且该配置里有
#      location ^~ /.well-known/acme-challenge/ { root /var/www/certbot; }
#      （仓库里的 nginx.conf.prod 已内置，别删）
#   3. docker-compose.prod.yml 里 nginx 挂了 ./certbot/www:/var/www/certbot:ro
# ============================================================
set -euo pipefail

cd "$(dirname "$0")/.."

DOMAINS=(api.23isok.online admin.23isok.online)
PRIMARY="${DOMAINS[0]}"
EMAIL="${CERT_EMAIL:-admin@23isok.online}"

# 证书数据都放这里（不进 git：私钥不能入库）
CONF_DIR="$PWD/certbot/conf"
WWW_DIR="$PWD/certbot/www"
# nginx 实际读取的位置（仓库既有的约定文件名，别改）
LIVE_FULLCHAIN="$CONF_DIR/live/$PRIMARY/fullchain.pem"
LIVE_PRIVKEY="$CONF_DIR/live/$PRIMARY/privkey.pem"
TARGET_DIR="$PWD/certs"

# 钉版本：latest 每次续期拉最新版，CLI 变更可直接断链（90 天没人碰、出事无预兆）。
# v5.11.0 已实测：certonly/renew 的 --webroot 等参数兼容、空 conf 下 renew 正常跳过（exit 0）。
CERTBOT_IMAGE="certbot/certbot:v5.11.0"

command -v docker >/dev/null || { echo "❌ 没找到 docker"; exit 1; }

mkdir -p "$CONF_DIR" "$WWW_DIR" "$TARGET_DIR"

# 把 certbot 签发出来的证书拷到 nginx 读的位置，并热重载
# 注意：certbot 容器以 root 身份写入 certbot/conf，其 live/ 目录权限是 700，
# 所以普通用户 ubuntu 读不了——这里的读写必须走 sudo（本机 sudo 免密）。
install_certs() {
  echo "==> 安装证书到 certs/"
  sudo cp "$LIVE_FULLCHAIN" "$TARGET_DIR/fullchain.pem"
  sudo cp "$LIVE_PRIVKEY"   "$TARGET_DIR/privkey.pem"
  sudo chmod 644 "$TARGET_DIR/fullchain.pem"   # 证书是公开信息
  sudo chmod 600 "$TARGET_DIR/privkey.pem"     # 私钥仅 root 可读

  echo "==> 校验 nginx 配置"
  docker compose -f docker-compose.prod.yml exec -T nginx nginx -t

  echo "==> 热重载 nginx（不中断现有连接）"
  docker compose -f docker-compose.prod.yml exec -T nginx nginx -s reload

  echo
  echo "✅ 完成。当前证书信息："
  sudo openssl x509 -in "$TARGET_DIR/fullchain.pem" -noout -subject -dates -ext subjectAltName \
    | sed 's/^/    /'
}

case "${1:-}" in
  issue)
    # --webroot：让 certbot 把验证文件写进 WWW_DIR，由 nginx 对外提供
    # （不用 --standalone，因为 80 端口被 nginx 占着）
    ARGS=()
    for d in "${DOMAINS[@]}"; do ARGS+=(-d "$d"); done

    echo "==> 开始签发证书：${DOMAINS[*]}"
    echo "    发证机构：Let's Encrypt（免费，90 天有效）"
    echo "    验证方式：HTTP-01（走 80 端口）"
    docker run --rm \
      -v "$CONF_DIR:/etc/letsencrypt" \
      -v "$WWW_DIR:/var/www/certbot" \
      "$CERTBOT_IMAGE" certonly \
        --webroot -w /var/www/certbot \
        "${ARGS[@]}" \
        --email "$EMAIL" \
        --agree-tos --no-eff-email \
        --non-interactive --keep-until-expiring

    install_certs
    echo
    echo "【下一步】把续期加进 crontab（每周一 4:30 跑一次；server-init.sh 已自动写入，手动部署才需要自己加）："
    echo "    crontab -e"
    echo "    30 4 * * 1 bash /opt/23isok/scripts/cert.sh renew >> /opt/23isok/certbot/renew.log 2>&1"
    echo "    （必须带 bash 前缀：cert.sh 没有可执行位，直接执行会 permission denied）"
    ;;

  renew)
    # certbot renew 只会对「即将过期（30 天内）」的证书动手，没到期就跳过，
    # 所以放 crontab 里频繁跑也没关系，不会浪费 Let's Encrypt 的配额。
    echo "==> 检查证书是否需要续期"
    docker run --rm \
      -v "$CONF_DIR:/etc/letsencrypt" \
      -v "$WWW_DIR:/var/www/certbot" \
      "$CERTBOT_IMAGE" renew --webroot -w /var/www/certbot --non-interactive

    # 只有在证书真的更新了（mtime 在最近 1 小时内）才重装+重载
    # 用 sudo 判断：live/ 目录是 700 root，普通用户连 stat 都会被拒
    if sudo test -f "$LIVE_FULLCHAIN"; then
      age_min=$(( ( $(date +%s) - $(sudo stat -c %Y "$LIVE_FULLCHAIN") ) / 60 ))
      if [ "$age_min" -lt 60 ]; then
        echo "==> 证书已更新（${age_min} 分钟前），安装并重载"
        install_certs
      else
        echo "==> 未到续期时间，或无需更新（上次更新在 ${age_min} 分钟前），跳过"
      fi
    else
      echo "⚠️ 找不到 $LIVE_FULLCHAIN —— 还没签发过？先跑：bash scripts/cert.sh issue"
    fi
    ;;

  status)
    if [ ! -f "$TARGET_DIR/fullchain.pem" ]; then
      echo "❌ certs/fullchain.pem 不存在"; exit 1
    fi
    echo "==> nginx 正在用的证书"
    openssl x509 -in "$TARGET_DIR/fullchain.pem" -noout -subject -issuer -dates -ext subjectAltName \
      | sed 's/^/    /'

    echo
    end=$(openssl x509 -in "$TARGET_DIR/fullchain.pem" -noout -enddate | cut -d= -f2)
    left=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
    if [ "$left" -lt 0 ]; then
      echo "    ❌ 已过期 $(( -left )) 天 —— 全站 HTTPS 已经挂了，立刻跑：bash scripts/cert.sh renew"
    elif [ "$left" -lt 21 ]; then
      echo "    ⚠️ 只剩 $left 天 —— 尽快续期（crontab 没配？跑 renew）"
    else
      echo "    ✅ 还剩 $left 天"
    fi
    ;;

  *)
    echo "用法：bash scripts/cert.sh {issue|renew|status}"
    exit 1
    ;;
esac
