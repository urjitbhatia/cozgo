.PHONY: coz-shell coz-image test e2e

# A shell in a Linux container with Coz, Go and gcc (works on macOS via Docker Desktop or Colima).
# Run one command instead: make coz-shell RUN='coz run --- ./app'
coz-shell:
	scripts/coz-shell.sh $(RUN)

# Build the Coz image only.
coz-image:
	COZ_NO_RUN=1 scripts/coz-shell.sh

test:
	go test ./...

e2e:
	cd e2e && { [ -d node_modules ] || npm ci; } && npm test
