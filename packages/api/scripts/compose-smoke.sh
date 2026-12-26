#!/usr/bin/env bash
# Starts the instance of docker-compose.yml, asks it who it is, and takes it down with its
# volume. The `instance-image` job runs it after `docker compose build instance`, with .env
# copied from .env.example. It runs under a project name of its own, so the volume it removes
# is never the one a real instance keeps its data in.
set -euo pipefail
cd "$(dirname "$0")/../../.."

compose=(docker compose -p aleph-smoke)
origin=http://127.0.0.1:3001
domain=$(sed -n 's|^ALEPH_PUBLIC_ORIGIN=http://||p' .env.example)

trap '"${compose[@]}" down --volumes' EXIT
"${compose[@]}" up --detach instance

deadline=$((SECONDS + 60))
until curl --silent --fail --max-time 2 "$origin/health"; do
  if ((SECONDS >= deadline)); then
    "${compose[@]}" logs instance
    echo "The instance didn't answer /health within 60 seconds." >&2
    exit 1
  fi
  sleep 1
done
echo

answer=$(curl --silent --fail --max-time 5 "$origin/v1/instance")
echo "$answer"
if ! grep -q "\"domain\":\"$domain\"" <<<"$answer"; then
  echo "The instance doesn't serve the domain $domain of .env.example." >&2
  exit 1
fi
