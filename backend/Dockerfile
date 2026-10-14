FROM node:22-alpine AS builder
WORKDIR /app
RUN apk add --no-cache openssl
COPY package*.json ./
COPY prisma ./prisma
RUN npm ci
COPY . .
# 构建环境通常没有 .env：注入占位 DATABASE_URL 让 prisma generate 解析 schema 不报错
#（generate 只需解析连接串，不真连库；运行时用 env_file 的正式值）
ARG DATABASE_URL=mysql://user:pass@localhost:3306/okaycake
ENV DATABASE_URL=$DATABASE_URL
RUN npx prisma generate
RUN npx tsc

FROM node:22-alpine AS runner
WORKDIR /app
RUN apk add --no-cache openssl tzdata \
  && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
  && echo "Asia/Shanghai" > /etc/timezone
ENV NODE_ENV=production
ENV TZ=Asia/Shanghai
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
# 剥掉构建期依赖（jest/ts/prisma-cli 等），只留生产依赖，控制镜像体积
RUN npm prune --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/src ./src
# 非 root 运行（综合评估报告 P2-13）：node 镜像自带 uid=1000 的 node 用户。
# logs/uploads 是宿主机挂载卷，容器内 chown 才能递归到卷内容；
# 运行时 uid=1000 与宿主机首用户 uid 一致，宿主机看日志/上传文件也不会遇到权限墙。
RUN mkdir -p /app/logs /app/uploads && chown -R node:node /app/logs /app/uploads
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]