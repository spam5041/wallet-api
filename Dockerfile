FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && apt-get clean

FROM base AS init
COPY package*.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

FROM init AS build
COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3917
COPY --from=build /app/package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 3917
CMD ["node", "dist/main.js"]
