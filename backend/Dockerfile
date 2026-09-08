FROM node:20-alpine AS builder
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

FROM node:20-alpine AS runner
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
EXPOSE 3000
CMD ["node", "dist/main.js"]