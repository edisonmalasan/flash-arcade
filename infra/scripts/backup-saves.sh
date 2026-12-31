#!/usr/bin/env bash
# Automated daily encrypted off-box backup script (ADR 0006 & ADR 0013).
# Backs up core PostgreSQL + isolated per-Title save volumes to R2/S3 via restic.
set -euo pipefail

: "${RESTIC_REPOSITORY:?Set RESTIC_REPOSITORY (e.g. s3:https://<account>.r2.cloudflarestorage.com/flash-arcade-backups)}"
: "${RESTIC_PASSWORD:?Set RESTIC_PASSWORD}"
: "${PG_CONTAINER:=flash-arcade-postgres-1}"
: "${POSTGRES_USER:=flasharcade}"
: "${POSTGRES_DB:=flasharcade}"
: "${RETENTION_DAYS:=30}"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
STAGING_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGING_DIR"' EXIT

echo "[backup] Dumping core PostgreSQL database..."
docker exec "$PG_CONTAINER" pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > "$STAGING_DIR/core-postgres-$STAMP.dump"

echo "[backup] Archiving per-Title save volumes..."
# Include both explicit fa_* names and Compose projects such as fa-social-wars_*.
docker volume ls -q | awk '/^fa[_-]/' | LC_ALL=C sort -u | while IFS= read -r vol; do
  echo "  - $vol"
  docker run --rm -v "${vol}:/source:ro" -v "${STAGING_DIR}:/dest" alpine \
    tar -czf "/dest/${vol}-${STAMP}.tar.gz" -C /source .
done

echo "[backup] Pushing encrypted snapshot to off-box storage..."
restic backup "$STAGING_DIR" --tag flash-arcade --tag daily

echo "[backup] Pruning snapshots older than ${RETENTION_DAYS} days..."
restic forget --keep-daily "$RETENTION_DAYS" --prune
echo "[backup] Complete."
