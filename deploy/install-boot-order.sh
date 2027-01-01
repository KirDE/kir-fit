#!/usr/bin/env bash
set -euo pipefail

# Fit connects to the existing PostgreSQL 15/main cluster on port 5433.
# Do not restart the cluster during ordinary application deployments.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
dropin_dir=/etc/systemd/system/postgresql@15-main.service.d
install -d -m 755 "$dropin_dir"
install -m 644 "$script_dir/postgresql-kir-fit-network.conf" "$dropin_dir/kir-fit-network.conf"
systemctl daemon-reload
systemctl enable docker.service postgresql.service
