#!/usr/bin/env bash
set -euo pipefail

file=${ENV_FILE:-.env}
template=${ENV_TEMPLATE:-.env.example}
for path in "$file" "$template"; do
  if [[ ! -f "$path" || ! -r "$path" ]]; then
    echo "Missing or unreadable environment file: $path" >&2
    exit 1
  fi
done

# Read assignment names only. Neither file is shell input.
LC_ALL=C awk '
  BEGIN {
    allowed["DOCKER_DATABASE_URL"] = allowed["THOTH_BACKEND_IMAGE"] = 1
    allowed["THOTH_WEB_IMAGE"] = allowed["THOTH_HTTP_PORT"] = 1
  }
  {
    sub(/^[[:space:]]*/, "")
    sub(/^export[[:space:]]+/, "")
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*[[:space:]]*=/) next
    sub(/[[:space:]]*=.*/, "")
    if (actual) present[$0] = 1
    else required[$0] = 1
  }
  END {
    for (key in required) if (!(key in present)) {
      print "Missing key:", key
      failed = 1
    }
    for (key in present) if (!(key in required) && !(key in allowed)) {
      print "Unknown key:", key
      failed = 1
    }
    exit failed
  }
' "$template" actual=1 "$file" >&2
echo "Environment keys OK"
