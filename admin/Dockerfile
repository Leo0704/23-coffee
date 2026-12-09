# 与 backend 对齐 Node 22（此前是 20，同一仓库两套运行时口径）
FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
# 非 root：官方镜像自带 uid=101 的 nginx 用户，纯静态托管无需任何特权。
# 80 端口 >1024 的限制只在内核 net.ipv4.ip_unprivileged_port_start 默认值下生效，
# 容器内由 docker-proxy 转发，不受影响；compose 里已映射 8080，无需 CAP_NET_BIND_SERVICE。
# 非 root 下 nginx 无法建 /var/cache/nginx/* 与 /run/nginx.pid，全部重定向到 /tmp/nginx：
# pid 在主配里改；client_temp 等 temp 路径是编译期默认（主配不出现），必须在 http 块显式覆盖。
# conf.d/*.conf 被 include 进 http 块 → 放一个 00- 前缀文件正好落在 http 作用域。
COPY nginx.conf /etc/nginx/conf.d/default.conf
RUN mkdir -p /tmp/nginx/cache/client_temp /tmp/nginx/cache/proxy_temp \
      /tmp/nginx/cache/fastcgi_temp /tmp/nginx/cache/uwsgi_temp /tmp/nginx/cache/scgi_temp \
      /tmp/nginx/cache/body_temp /tmp/nginx/run \
  && chown -R nginx:nginx /tmp/nginx \
  && printf 'client_body_temp_path /tmp/nginx/cache/body_temp;\nproxy_temp_path /tmp/nginx/cache/proxy_temp;\nfastcgi_temp_path /tmp/nginx/cache/fastcgi_temp;\nuwsgi_temp_path /tmp/nginx/cache/uwsgi_temp;\nscgi_temp_path /tmp/nginx/cache/scgi_temp;\n' > /etc/nginx/conf.d/00-tmp-paths.conf \
  && sed -i 's#/run/nginx.pid#/tmp/nginx/run/nginx.pid#g' /etc/nginx/nginx.conf
USER nginx
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]