#!/bin/sh
set -eu
umask 077

# Reject embedded newlines before line-oriented validation.
if ! printf '%s' "${TELEGRAM_CHAT_ID:-}" | tr '\n' '!' | LC_ALL=C grep -Eq '^(@[A-Za-z0-9_]{5,}|-?[0-9]{1,20})$'; then
    echo "TELEGRAM_CHAT_ID must be a numeric chat ID or @channel username" >&2
    exit 1
fi

# Grafana 11.5.2 coerces interpolated numeric strings to integers.
target=/tmp/thoth-grafana-provisioning
rm -rf "$target"
cp -R "${GF_PATHS_PROVISIONING:-/etc/grafana/provisioning}" "$target"
sed -i "s/__THOTH_TELEGRAM_CHAT_ID__/$TELEGRAM_CHAT_ID/g" "$target/alerting/contact-points.yml"
export GF_PATHS_PROVISIONING="$target"
exec /run.sh "$@"
