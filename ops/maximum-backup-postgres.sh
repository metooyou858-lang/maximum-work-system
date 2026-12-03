#!/bin/sh
set -eu

backup_dir=/var/lib/maximum/backups
mkdir -p "$backup_dir"
set -a
# shellcheck disable=SC1091
. /etc/maximum/postgres-environment
set +a
: "${DATABASE_URL:?DATABASE_URL is required}"
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
temporary="$backup_dir/maximum-$timestamp.dump.tmp"
target="$backup_dir/maximum-$timestamp.dump"

pg_dump "$DATABASE_URL" --format=custom --file="$temporary"
chown maximum:maximum "$temporary"
chmod 0600 "$temporary"
mv "$temporary" "$target"
find "$backup_dir" -type f -name 'maximum-*.dump' -mtime +14 -delete
