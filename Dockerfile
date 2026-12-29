# syntax=docker/dockerfile:1
FROM node:24-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-alpine
WORKDIR /app
RUN mkdir /run/fouravatar && chown node:node /run/fouravatar
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY shared ./shared
COPY server ./server
COPY bot/avatar.mjs ./bot/avatar.mjs
USER node
EXPOSE 3000
CMD ["node","--import","tsx","server/index.ts"]
