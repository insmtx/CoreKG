ARG RUNTIME_IMAGE=registry.yygu.cn/library/node:24-alpine

FROM registry.yygu.cn/base/node:24 AS build
WORKDIR /app
RUN corepack enable

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/framework/package.json packages/framework/
COPY packages/modules packages/modules
COPY backend/corekg/package.json backend/corekg/
COPY backend/insgraph/package.json backend/insgraph/
COPY backend/cli/corekg/package.json backend/cli/corekg/
COPY backend/cli/insgraph/package.json backend/cli/insgraph/
COPY backend/workers/ts/package.json backend/workers/ts/
COPY frontend/web/package.json frontend/web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @corekg/workers-ts... build \
 && pnpm --filter @corekg/workers-ts --prod --legacy deploy /out

FROM ${RUNTIME_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out ./
COPY database/migrations ./database/migrations
ENV MIGRATIONS_DIR=/app/database/migrations
CMD ["node", "dist/main.js"]
