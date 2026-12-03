ARG BASE_IMAGE=corekg-base:local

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
RUN pnpm --filter @corekg/web... build

FROM registry.yygu.cn/library/nginx:1.25-alpine
COPY deployment/build/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/web/dist /usr/share/nginx/html
EXPOSE 80
