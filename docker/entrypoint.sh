#!/bin/sh
# Starts the proxy in the container image (#60), refusing to run without a bearer token.
#
# The image binds 0.0.0.0, so anything that can reach the port can use the pi login in the volume.
# The proxy itself only warns when it starts with auth off (docs/configuration.md, "Logging");
# the image is shared, so it enforces the token here instead of trusting every
# `docker run`. The proxy's own auth semantics are unchanged for everyone else (#60, "Decision
# needed").
#
# The token comes from PI_SWITCHBOARD_AUTH_TOKEN, or, when that is unset, from `authToken` in the
# volume's proxy-config.json: the file the admin UI's "Generate new token" (#430) and the console
# write. An env var wins over the file and locks the token on the admin UI, so a deployment that
# rotates the token from the web leaves the variable unset.
set -eu

# Exactly one of these as the only argument prints and exits: the CLI starts no server for them, so
# `docker run --rm <image> --version` needs no token (#168). Anything else goes through the guard.
if [ "$#" -eq 1 ]; then
  case "$1" in
    --version | -v | --help | -h) exec node /app/dist/index.mjs "$1" ;;
  esac
fi

# Set but empty is refused, as the proxy refuses it: it would neither use the file nor a token.
if [ -n "${PI_SWITCHBOARD_AUTH_TOKEN+set}" ] && [ -z "$PI_SWITCHBOARD_AUTH_TOKEN" ]; then
  echo 'pi-switchboard: PI_SWITCHBOARD_AUTH_TOKEN is set but empty. Set a token, or unset it to' \
    'use authToken in proxy-config.json.' >&2
  exit 64
fi

if [ -z "${PI_SWITCHBOARD_AUTH_TOKEN:-}" ]; then
  config="${PI_SWITCHBOARD_AGENT_DIR:-/home/node/.pi/agent}/proxy-config.json"
  # Exits 0 only when the file holds a non-empty string token; never prints it.
  if ! node -e '
    const { readFileSync } = require("node:fs")
    try {
      const token = JSON.parse(readFileSync(process.argv[1], "utf8")).authToken
      process.exit(typeof token === "string" && token.trim().length > 0 ? 0 : 1)
    } catch {
      process.exit(1)
    }
  ' "$config"; then
    echo 'pi-switchboard: set PI_SWITCHBOARD_AUTH_TOKEN, or a token in proxy-config.json in the' \
      'volume (docs/docker.md). This image listens on every interface and serves the pi login in' \
      'its volume, so it does not start without a bearer token.' >&2
    exit 64
  fi
fi

exec node /app/dist/index.mjs "$@"
