#!/usr/bin/env bash
set -euo pipefail

test "$(id -u)" -eq 0

if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='maximum_test'" | grep -qx 1; then
  password=$(openssl rand -hex 24)
  printf "CREATE ROLE maximum_test LOGIN PASSWORD '%s';\n" "$password" | runuser -u postgres -- psql -v ON_ERROR_STOP=1
  install -d -m 750 -o root -g maximum /etc/maximum
  printf 'TEST_DATABASE_URL=postgresql://maximum_test:%s@127.0.0.1:5432/maximum_test\n' "$password" > /etc/maximum/test-environment
  chown root:maximum /etc/maximum/test-environment
  chmod 0640 /etc/maximum/test-environment
fi

if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname='maximum_test'" | grep -qx 1; then
  runuser -u postgres -- createdb --owner=maximum_test maximum_test
fi

runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c 'ALTER DATABASE maximum_test OWNER TO maximum_test'
runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c 'GRANT CONNECT, TEMPORARY, CREATE ON DATABASE maximum_test TO maximum_test'

printf 'TEST_DATABASE_READY\n'
