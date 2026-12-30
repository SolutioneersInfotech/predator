FROM node:24.22.3-bookworm-slim AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci --ignore-scripts --no-audit
COPY src ./src
RUN ./node_modules/.bin/tsc && npm prune --omit=dev --ignore-scripts --no-audit
FROM node:24.22.3-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY contracts ./contracts
COPY db ./db
COPY integration/seed.sql ./integration/seed.sql
COPY src ./src
COPY deploy ./deploy
USER node
FROM runtime AS migration
CMD ["node","deploy/migrate.mjs"]
FROM runtime AS worker
ENV B14_OPS_DIR=/tmp/ta-worker
CMD ["node","deploy/worker.mjs"]
FROM runtime AS api
CMD ["node","dist/staging/api.js"]
