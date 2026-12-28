PNPM ?= pnpm
CONTAINER ?= $(shell command -v podman 2>/dev/null || command -v docker 2>/dev/null)
COMPOSE ?= $(shell $(CONTAINER) compose version >/dev/null 2>&1 && echo "$(CONTAINER) compose" || echo podman-compose)
RUNTIME_IMAGE ?= registry.yygu.cn/library/node:24-alpine
PYTHON_IMAGE ?= python:3.10
IMAGE_PREFIX ?= registry.yygu.cn/corekg
GIT_VERSION := $(shell git describe --tags --always --dirty 2>/dev/null | sed 's#[^A-Za-z0-9_.-]#-#g')
VERSION ?= $(if $(GIT_VERSION),$(GIT_VERSION),dev)

.PHONY: install build lint typecheck test insgraph-check check up demo down docker-build docker-push integration-test

install:
	$(PNPM) install
	$(PNPM) -C products/insgraph install --frozen-lockfile

build:
	$(PNPM) build

lint:
	$(PNPM) lint

typecheck:
	$(PNPM) typecheck

test:
	$(PNPM) test

integration-test:
	$(PNPM) test:integration

insgraph-check:
	$(MAKE) -C products/insgraph check

check: lint typecheck test build insgraph-check

up:
	@test -f deployment/env/.env || (echo "缺少 deployment/env/.env：先 cp deployment/env/env.example deployment/env/.env" >&2; exit 1)
	VERSION=$(VERSION) $(COMPOSE) -f deployment/env/docker-compose.yml --env-file deployment/env/.env up -d

demo:
	@test -f deployment/demo/.env || (echo "缺少 deployment/demo/.env：先 cp deployment/demo/.env.demo.example deployment/demo/.env" >&2; exit 1)
	$(MAKE) docker-build
	VERSION=$(VERSION) $(COMPOSE) -f deployment/env/docker-compose.yml -f deployment/demo/docker-compose.demo.yml --env-file deployment/demo/.env up -d
	node --env-file=deployment/demo/.env deployment/demo/up-wait.mjs
	node --env-file=deployment/demo/.env deployment/demo/seed-model.mjs

down:
	$(COMPOSE) -f deployment/env/docker-compose.yml down --remove-orphans

docker-build:
	$(CONTAINER) build -f deployment/build/corekg.Dockerfile --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/corekg:$(VERSION) .
	$(CONTAINER) build -f deployment/build/insgraph.Dockerfile --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/insgraph:$(VERSION) .
	$(CONTAINER) build -f deployment/build/worker.Dockerfile --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/worker:$(VERSION) .
	$(CONTAINER) build -f backend/workers/pipeline/Dockerfile --build-arg PYTHON_IMAGE=$(PYTHON_IMAGE) -t $(IMAGE_PREFIX)/pipeline:$(VERSION) backend/workers/pipeline
	$(CONTAINER) build -f deployment/build/web.Dockerfile -t $(IMAGE_PREFIX)/web:$(VERSION) .

docker-push: docker-build
	$(CONTAINER) push $(IMAGE_PREFIX)/corekg:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/insgraph:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/worker:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/pipeline:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/web:$(VERSION)
