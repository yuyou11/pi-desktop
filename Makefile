# Local build helpers for the Windows and Linux packages. CI runs the same npm
# scripts, so a local build and a released build differ only in signing credentials.
# Windows: leave SHELL alone, make uses sh when it is on PATH (Git Bash) and cmd.exe otherwise,
# so every recipe and $(shell) below sticks to node / npm instead of POSIX tools.
ifneq ($(OS),Windows_NT)
SHELL := /bin/sh
endif

NPM ?= npm
PRODUCT := Pi Desktop
# Current package.json version (local builds only; CI sets it from the release tag).
CURRENT_VERSION := $(shell node -p "require('./package.json').version")
DIST := dist

.DEFAULT_GOAL := help
.PHONY: help install dev demo test icon win-app win-installer linux-app linux-packages linux-appimage linux-pacman \
	release clean distclean

help: ## Show this help
	@node scripts/make-help.mjs $(MAKEFILE_LIST)

install: ## Install dependencies (npm ci)
	$(NPM) ci

# dev/demo get their own Electron profile and app-data folder, so they can run beside the
# installed app (and each other); they still share out/ in this worktree.
dev: ## Run from source with hot reload (own profile and data folder)
	node scripts/isolated-app.mjs dev

demo: ## Build and run the offline demo (own profile and data folder)
	$(NPM) run build
	node scripts/isolated-app.mjs demo

test: ## Typecheck and run the test suite (real pi sessions, no API key needed)
	$(NPM) run typecheck
	$(NPM) test

icon: ## Regenerate build/icon.png, build/icon-win.png and build/icons/
	node scripts/make-icon.mjs

win-app: ## Build an unpacked Windows app (dist/win-unpacked)
	$(NPM) run pack:win
	@echo Built $(DIST)/win-unpacked/$(PRODUCT).exe

win-installer: ## Build the Windows NSIS installer (x64)
	$(NPM) run dist:win
	@echo Built $(DIST)/Pi-Desktop-$(CURRENT_VERSION)-win-x64-setup.exe

linux-app: ## Build an unpacked Linux x64 app (dist/linux-unpacked)
	$(NPM) run pack:linux

linux-packages: ## Build the Linux x64 AppImage, deb, rpm and pacman packages
	$(NPM) run dist:linux
	@echo Built $(DIST)/Pi-Desktop-$(CURRENT_VERSION)-linux-* $(DIST)/pi-desktop-$(CURRENT_VERSION)-1-x86_64.pkg.tar.zst

linux-appimage: linux-packages

linux-pacman: ## Build the Arch Linux / CachyOS pacman package (x86_64)
	$(NPM) run dist:arch
	@echo Built $(DIST)/pi-desktop-$(CURRENT_VERSION)-1-x86_64.pkg.tar.zst

release: ## Tag HEAD and push; CI publishes (bumps the latest tag by BUMP=patch, or VERSION=x.y.z)
	@node scripts/release.mjs --version="$(VERSION)" --bump="$(BUMP)" --force="$(FORCE)" --dry-run="$(DRY_RUN)"

clean: ## Remove build output
	rm -rf $(DIST)

distclean: clean ## Remove build output and node_modules
	rm -rf node_modules
