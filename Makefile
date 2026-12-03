PNPM ?= pnpm
CONTAINER ?= $(shell command -v podman 2>/dev/null || command -v docker 2>/dev/null)
BASE_IMAGE ?= corekg-base:local
RUNTIME_IMAGE ?= registry.yygu.cn/library/node:24-alpine
IMAGE_PREFIX ?= registry.yygu.cn/corekg
VERSION ?= v3.0.0

.PHONY: install build lint typecheck test check docker-base docker-build docker-push

install:
	$(PNPM) install

build:
	$(PNPM) build

lint:
	$(PNPM) lint

typecheck:
	$(PNPM) typecheck

test:
	$(PNPM) test

check: lint typecheck test build

docker-base:
	$(CONTAINER) build -f deployment/build/Dockerfile.base -t $(BASE_IMAGE) .

docker-build: docker-base
	$(CONTAINER) build -f deployment/build/corekg.Dockerfile --build-arg BASE_IMAGE=$(BASE_IMAGE) --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/corekg:$(VERSION) .
	$(CONTAINER) build -f deployment/build/insgraph.Dockerfile --build-arg BASE_IMAGE=$(BASE_IMAGE) --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/insgraph:$(VERSION) .
	$(CONTAINER) build -f deployment/build/cli.Dockerfile --build-arg BASE_IMAGE=$(BASE_IMAGE) --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/cli:$(VERSION) .
	$(CONTAINER) build -f deployment/build/web.Dockerfile --build-arg BASE_IMAGE=$(BASE_IMAGE) --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/web:$(VERSION) .

docker-push: docker-build
	$(CONTAINER) push $(IMAGE_PREFIX)/corekg:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/insgraph:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/cli:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/web:$(VERSION)
