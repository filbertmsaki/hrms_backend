#!/usr/bin/env bash

set -Eeuo pipefail

RELEASE_ID="${1:?usage: deploy.sh <release-id>}"

BASE_DIR="${BASE_DIR:?Set BASE_DIR}"
PM2_APP_NAME="${PM2_APP_NAME:?Set PM2_APP_NAME}"
APP_ENV="${APP_ENV:?Set APP_ENV}"
APP_HOST="${APP_HOST:?Set APP_HOST}"
APP_PORT="${APP_PORT:?Set APP_PORT}"
HEALTH_URL="${HEALTH_URL:?Set HEALTH_URL}"

KEEP_RELEASES="${KEEP_RELEASES:-3}"
BACKUP_BEFORE_MIGRATION="${BACKUP_BEFORE_MIGRATION:-true}"

RELEASES_DIR="$BASE_DIR/releases"
RELEASE_DIR="$RELEASES_DIR/$RELEASE_ID"

SHARED_DIR="$BASE_DIR/shared"
CURRENT_LINK="$BASE_DIR/current"

DEPLOY_LOCK_FILE="${DEPLOY_LOCK_FILE:-$SHARED_DIR/deploy.lock}"

PREVIOUS_RELEASE=''
CURRENT_SWITCHED=0


log() {
  printf '[%s] %s\n' \
    "$(date '+%F %T')" \
    "$*"
}


require_package_script() {
  local script_name="${1:?Set script_name}"

  if ! node -e "
const pkg = require('./package.json');
process.exit(pkg.scripts?.['$script_name'] ? 0 : 1);
"; then
    log "Missing required package script: $script_name"
    exit 1
  fi
}


show_logs() {
  pm2 logs "$PM2_APP_NAME" \
    --lines 120 \
    --nostream || true
}

wait_for_health() {
  local attempt code
  for attempt in {1..30}; do
    code="$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 3 --max-time 10 "$HEALTH_URL" || true)"
    if [[ "$code" == 200 ]]; then
      return 0
    fi
    log "Health attempt $attempt/30 returned HTTP $code."
    sleep 2
  done
  return 1
}


rollback() {
  if [[ "$CURRENT_SWITCHED" != "1" ]]; then
    log "Current release was not switched."
    log "Application rollback is not required."
    return
  fi

  if [[ -n "$PREVIOUS_RELEASE" && -d "$PREVIOUS_RELEASE" ]]; then
    log "Rolling back to previous release: $PREVIOUS_RELEASE"

    ln -sfn "$PREVIOUS_RELEASE" "$CURRENT_LINK.next" || return 1
    mv -Tf "$CURRENT_LINK.next" "$CURRENT_LINK" || return 1

    export BASE_DIR
    export PM2_APP_NAME
    export APP_ENV
    export APP_HOST
    export APP_PORT

    pm2 startOrReload \
      "$SHARED_DIR/ecosystem.config.js" \
      --only "$PM2_APP_NAME" \
      --update-env || return 1

    wait_for_health || return 1
    pm2 save || return 1

    log "Application rollback completed."
  else
    log "Stopping the failed first deployment."
    local stop_failed=0
    pm2 stop "$PM2_APP_NAME" || stop_failed=1
    rm -f -- "$CURRENT_LINK" || return 1
    pm2 save || return 1
    return "$stop_failed"
  fi
}


on_error() {
  local status=$?
  local line_number="${1:-unknown}"
  trap - ERR

  log "Deployment failed at line $line_number."
  log "Exit status: $status"

  show_logs
  if ! rollback; then
    log "Automatic application rollback failed. Check the active release and service health."
  fi

  exit "$status"
}

trap 'on_error $LINENO' ERR


if [[ ! "$RELEASE_ID" =~ ^[0-9a-fA-F]{40}$ ]]; then
  log "Invalid release ID."
  log "Expected full 40-character Git SHA."
  exit 1
fi

case "$BACKUP_BEFORE_MIGRATION" in
  true|false)
    ;;
  *)
    log "BACKUP_BEFORE_MIGRATION must be 'true' or 'false'."
    exit 1
    ;;
esac

if [[ ( "$APP_ENV" == "production" || "$APP_ENV" == "uat" ) && "$BACKUP_BEFORE_MIGRATION" != "true" ]]; then
  log "UAT and production deployments require a database backup before migrations."
  exit 1
fi


required_commands=(
  node
  npm
  pm2
  curl
  flock
  find
  sort
  awk
)

for command in "${required_commands[@]}"; do
  command -v "$command" >/dev/null || {
    log "Required command is missing: $command"
    exit 1
  }
done


mkdir -p \
  "$RELEASES_DIR" \
  "$SHARED_DIR" \
  "$SHARED_DIR/logs"


exec 9>"$DEPLOY_LOCK_FILE"

if ! flock -n 9; then
  log "Another HRMS backend deployment is running."
  exit 1
fi

if [[ -e "$CURRENT_LINK" && ! -L "$CURRENT_LINK" ]]; then
  log "$CURRENT_LINK exists but is not a symbolic link."
  exit 1
fi

if [[ ! -d "$RELEASE_DIR" || -L "$RELEASE_DIR" ]]; then
  log "The candidate must be an installed release directory."
  exit 1
fi

if [[ -L "$CURRENT_LINK" ]]; then
  PREVIOUS_RELEASE="$(readlink -f "$CURRENT_LINK")"
  RELEASES_ROOT="$(readlink -f "$RELEASES_DIR")"
  if [[ "$PREVIOUS_RELEASE" != "$RELEASES_ROOT"/* || ! -f "$PREVIOUS_RELEASE/dist/main.js" ]]; then
    log "Current release is not a usable backend release in this environment."
    exit 1
  fi
fi

required_files=(
  "$RELEASE_DIR/package.json"
  "$RELEASE_DIR/package-lock.json"
  "$RELEASE_DIR/REVISION"
  "$RELEASE_DIR/dist/main.js"
  "$RELEASE_DIR/dist/database/data-source.js"
  "$RELEASE_DIR/dist/database/company-release-preflight.js"
  "$RELEASE_DIR/docs/payroll-company-ownership-check.sql"
  "$RELEASE_DIR/dist/scripts/drop-import-migrate-seed.js"
  "$RELEASE_DIR/dist/database/seeds/run-seed.js"
  "$RELEASE_DIR/deploy/hrms-backend/register-src-alias.cjs"
  "$SHARED_DIR/.env"
  "$SHARED_DIR/ecosystem.config.js"
)


for required in "${required_files[@]}"; do
  if [[ ! -e "$required" ]]; then
    log "Missing required deployment file:"
    log "$required"
    exit 1
  fi
done

if [[ "$APP_ENV" == "uat" && ! -f "$RELEASE_DIR/dist/database/kpi-uat-preflight.js" ]]; then
  log "Missing UAT migration preflight in the release package."
  exit 1
fi


if [[ ! -d "$RELEASE_DIR/dist/database/migrations" ]]; then
  log "Compiled migrations directory is missing."
  exit 1
fi


ACTUAL_REVISION="$(
  tr -d '[:space:]' < "$RELEASE_DIR/REVISION"
)"

if [[ "$ACTUAL_REVISION" != "$RELEASE_ID" ]]; then
  log "Artifact revision mismatch."
  log "Expected: $RELEASE_ID"
  log "Found: $ACTUAL_REVISION"
  exit 1
fi


cd "$RELEASE_DIR"

ln -sfn \
  "$SHARED_DIR/.env" \
  "$RELEASE_DIR/.env"


log "Deploying HRMS backend release $RELEASE_ID"
log "Environment: $APP_ENV"
log "Application: $PM2_APP_NAME"
log "Node: $(node --version)"
log "npm: $(npm --version)"


log "Installing production dependencies with npm 10.9.8."

# Match the lockfile resolver even when the deployment host uses a newer npm.
npm exec --yes --package=npm@10.9.8 \
  --call 'npm ci --omit=dev --no-audit --no-fund'


require_package_script 'migration:run:built'

if [[ "$APP_ENV" == "uat" ]]; then
  log "Checking UAT migration history and KPI schema in a read-only transaction."
  NODE_ENV=production APP_ENV=uat node dist/database/kpi-uat-preflight.js
fi

log "Checking company migration history and payroll ownership."
NODE_ENV=production APP_ENV="$APP_ENV" node dist/database/company-release-preflight.js

if [[ "$BACKUP_BEFORE_MIGRATION" == "true" ]]; then
  require_package_script 'db:backup:built'

  log "Creating database backup before migrations."

  NODE_ENV=production \
  APP_ENV="$APP_ENV" \
  DB_BACKUP_BASE_DIR="$SHARED_DIR" \
  DB_BACKUP_RELEASES_DIR="$RELEASES_DIR" \
  npm run db:backup:built
fi


log "Running database migrations."

NODE_ENV=production \
APP_ENV="$APP_ENV" \
npm run migration:run:built

log "Verifying applied company migrations and ownership constraints."
NODE_ENV=production APP_ENV="$APP_ENV" node dist/database/company-release-preflight.js --after-migration

require_package_script 'seed:avatars:built'

log "Ensuring built-in default avatar files exist in persistent storage."

NODE_ENV=production \
APP_ENV="$APP_ENV" \
npm run seed:avatars:built


log "Switching current release."

ln -sfn "$RELEASE_DIR" "$CURRENT_LINK.next"
mv -Tf "$CURRENT_LINK.next" "$CURRENT_LINK"

CURRENT_SWITCHED=1


export BASE_DIR
export PM2_APP_NAME
export APP_ENV
export APP_HOST
export APP_PORT


log "Starting or reloading PM2."

pm2 startOrReload \
  "$SHARED_DIR/ecosystem.config.js" \
  --only "$PM2_APP_NAME" \
  --update-env

log "Checking health: $HEALTH_URL"

if ! wait_for_health; then
  log "Health check failed."
  false
fi
log "Health check passed."
pm2 save

CURRENT_RELEASE="$(readlink -f "$CURRENT_LINK")"
if [[ -n "$PREVIOUS_RELEASE" && "$PREVIOUS_RELEASE" != "$CURRENT_RELEASE" ]]; then
  printf '%s\n' "$PREVIOUS_RELEASE" > "$SHARED_DIR/previous-release.next"
  mv -f -- "$SHARED_DIR/previous-release.next" "$SHARED_DIR/previous-release"
fi
trap - ERR

log "Keeping newest $KEEP_RELEASES releases."

find "$RELEASES_DIR" \
  -mindepth 1 \
  -maxdepth 1 \
  -type d \
  -printf '%T@ %p\n' \
  | sort -nr \
  | awk -v keep="$KEEP_RELEASES" \
      'NR > keep {
         sub(/^[^ ]+ /, "");
         print
       }' \
  | while IFS= read -r old_release; do

      [[ -n "$old_release" ]] || continue

      if [[ "$old_release" == "$CURRENT_RELEASE" ]]; then
        log "Preserving active release: $old_release"
        continue
      fi

      if [[ -n "$PREVIOUS_RELEASE" && \
            "$old_release" == "$PREVIOUS_RELEASE" ]]; then
        log "Preserving previous release: $old_release"
        continue
      fi

      log "Removing old release: $old_release"

      rm -rf -- "$old_release"
    done


log "HRMS backend deployment completed successfully."
log "Release: $RELEASE_ID"
