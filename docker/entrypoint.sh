#!/bin/sh
set -eu
# A read-only host file can be mode 0600 and owned by a different UID.
install -m 0600 -o 10001 -g 10001 /run/mira-config /run/mira/config.local.json
exec gosu 10001:10001 mira "$@"
