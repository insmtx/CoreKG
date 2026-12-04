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
COPY frontend/web/package.json frontend/web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @corekg/web... build

FROM registry.yygu.cn/library/nginx:1.25-alpine
COPY deployment/build/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/web/dist /usr/share/nginx/html
EXPOSE 80
