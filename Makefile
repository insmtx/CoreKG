PNPM ?= pnpm
CONTAINER ?= $(shell command -v podman 2>/dev/null || command -v docker 2>/dev/null)
RUNTIME_IMAGE ?= registry.yygu.cn/library/node:24-alpine
IMAGE_PREFIX ?= registry.yygu.cn/corekg
GIT_VERSION := $(shell git describe --tags --always --dirty 2>/dev/null | sed 's#[^A-Za-z0-9_.-]#-#g')
VERSION ?= $(if $(GIT_VERSION),$(GIT_VERSION),dev)

.PHONY: install build lint typecheck test check docker-build docker-push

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

docker-build:
	$(CONTAINER) build -f deployment/build/corekg.Dockerfile --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/corekg:$(VERSION) .
	$(CONTAINER) build -f deployment/build/insgraph.Dockerfile --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/insgraph:$(VERSION) .
	$(CONTAINER) build -f deployment/build/cli.Dockerfile --build-arg RUNTIME_IMAGE=$(RUNTIME_IMAGE) -t $(IMAGE_PREFIX)/cli:$(VERSION) .
	$(CONTAINER) build -f deployment/build/web.Dockerfile -t $(IMAGE_PREFIX)/web:$(VERSION) .

docker-push: docker-build
	$(CONTAINER) push $(IMAGE_PREFIX)/corekg:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/insgraph:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/cli:$(VERSION)
	$(CONTAINER) push $(IMAGE_PREFIX)/web:$(VERSION)
