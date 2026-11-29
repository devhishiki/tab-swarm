ifneq ($(wildcard /opt/homebrew/bin/node),)
export PATH := /opt/homebrew/bin:$(PATH)
endif

.PHONY: verify verify-fast run

verify:
	pnpm lint
	pnpm typecheck
	pnpm test
	pnpm build
	pnpm security:check

verify-fast:
	pnpm security:check
	pnpm lint
	pnpm typecheck
	pnpm test

run:
	pnpm dev:server
