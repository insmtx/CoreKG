ARG BASE_IMAGE=corekg-base:local
ARG RUNTIME_IMAGE=registry.yygu.cn/library/node:24-alpine

FROM ${BASE_IMAGE} AS build
WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/framework/package.json packages/framework/
COPY backend/corekg/package.json backend/corekg/
COPY backend/insgraph/package.json backend/insgraph/
COPY backend/cli/corekg/package.json backend/cli/corekg/
COPY backend/cli/insgraph/package.json backend/cli/insgraph/
COPY backend/cli/keinit/package.json backend/cli/keinit/
COPY frontend/web/package.json frontend/web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @corekg/cli-corekg build \
 && pnpm --filter @corekg/cli-insgraph build \
 && pnpm --filter @corekg/cli-keinit build \
 && pnpm --filter @corekg/cli-corekg --prod --legacy deploy /out/corekg \
 && pnpm --filter @corekg/cli-insgraph --prod --legacy deploy /out/insgraph \
 && pnpm --filter @corekg/cli-keinit --prod --legacy deploy /out/keinit

FROM ${RUNTIME_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out ./
CMD ["node", "keinit/dist/index.js"]
