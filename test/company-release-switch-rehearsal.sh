#!/usr/bin/env bash
set -Eeuo pipefail

# Exercise the release scripts with real Linux files, archives and locks.
# PM2, readiness, and npm are fixture functions. No sockets are opened.
backend="$(cd "$(dirname "$0")/.." && pwd)"
frontend="${1:-}"
work="$(mktemp -d /tmp/hrms-release-switch.XXXXXX)"
[[ "$work" == /tmp/hrms-release-switch.* ]]
trap 'rm -rf -- "$work"' EXIT

old=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
next=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
previous=cccccccccccccccccccccccccccccccccccccccc
export APP_HOST=127.0.0.1 APP_PORT=9990 PM2_APP_NAME=phase7-rehearsal
export APP_ENV=uat HEALTH_URL=http://127.0.0.1:9990/fixture KEEP_RELEASES=5
export BACKUP_BEFORE_MIGRATION=true
unset DEPLOY_LOCK_FILE DEPLOY_PUBLIC_URL

current_revision() {
  basename "$(readlink -f "$BASE_DIR/current")"
}

node() {
  if [[ "$*" == *company-release-preflight* ]]; then
    printf 'preflight %s\n' "$*" >> "$BASE_DIR/trace"
    [[ "${FAIL_PREFLIGHT:-}" != 'before' || "$*" == *--after-migration* ]] || return 1
    [[ "${FAIL_PREFLIGHT:-}" != 'after' || "$*" != *--after-migration* ]] || return 1
  fi
  return 0
}

npm() {
  printf 'npm %s\n' "$*" >> "$BASE_DIR/trace"
  if [[ "$*" == *db:backup:built* ]]; then
    [[ "$DB_BACKUP_BASE_DIR" == "$BASE_DIR/shared" ]] || return 1
    [[ "$DB_BACKUP_RELEASES_DIR" == "$BASE_DIR/releases" ]] || return 1
    [[ "${FAIL_BACKUP:-}" != 1 ]] || return 1
  fi
  return 0
}

pm2() {
  printf 'pm2 %s %s\n' "$1" "$(current_revision)" >> "$BASE_DIR/trace"
  if [[ "$1" == startOrReload ]]; then
    [[ -z "${APP_REVISION:-}" || "$APP_REVISION" == "$(current_revision)" ]] || return 1
    [[ "${FAIL_RELOAD:-}" != "$(current_revision)" ]] || return 1
  fi
  if [[ "$1" == stop && "${FAIL_STOP:-}" == 1 ]]; then return 1; fi
  return 0
}

curl() {
  if [[ "${FAIL_HEALTH:-}" == "$(current_revision)" ]]; then
    printf 302
  else
    printf 200
  fi
}

sleep() { :; }
export -f current_revision node npm pm2 curl sleep

expect_failure() {
  if "$@" > "$BASE_DIR/attempt.log" 2>&1; then
    cat "$BASE_DIR/attempt.log" >&2
    echo 'Expected the release attempt to fail' >&2
    exit 1
  fi
}

create_release() {
  local app="$1" id="$2"
  local target="$BASE_DIR/releases/$id"
  mkdir -p "$target/deploy/hrms-$app" "$target/docs" "$target/dist/database/migrations" \
    "$target/dist/database/seeds" "$target/dist/scripts" "$target/.next/static/chunks" "$target/public/assets"
  cp "$repo/deploy/hrms-$app/deploy.sh" "$target/deploy/hrms-$app/deploy.sh"
  printf 'fixture\n' > "$target/public/assets/alliance-logo.png"
  printf 'fixture\n' > "$target/public/favicon.ico"
  printf '%s\n' "$id" > "$target/REVISION"
  touch "$target/server.js" "$target/package.json" "$target/package-lock.json" \
    "$target/dist/main.js" "$target/dist/database/data-source.js" \
    "$target/dist/scripts/drop-import-migrate-seed.js" "$target/dist/database/seeds/run-seed.js" \
    "$target/dist/database/kpi-uat-preflight.js" "$target/dist/database/kpi-uat-metadata-export.js" \
    "$target/dist/database/company-release-preflight.js" "$target/docs/kpi-uat-metadata.sql" \
    "$target/docs/payroll-company-ownership-check.sql" "$target/public/icon.png" "$target/.next/BUILD_ID" \
    "$target/deploy/hrms-$app/ecosystem.config.js" "$target/deploy/hrms-$app/register-src-alias.cjs"
  if [[ "$app" == frontend ]]; then
    for asset in favicon.ico favicon.svg icon-192.png icon.png apple-icon.png \
      icon-maskable-192.png icon-maskable-512.png badge-96.png logo.svg; do
      cp "$repo/public/$asset" "$target/public/$asset"
    done
    mkdir -p "$target/deploy/hrms-frontend/nginx"
    touch "$target/deploy/hrms-frontend/check-assets.mjs" "$target/deploy/hrms-frontend/stage-release.sh" \
      "$target/deploy/hrms-frontend/rollback.sh" "$target/deploy/hrms-frontend/server-setup.sh" \
      "$target/deploy/hrms-frontend/production-edge.sh" "$target/deploy/hrms-frontend/nginx/hrms.alliance.co.tz.conf"
  fi
}

verify_selection() {
  [[ "$(current_revision)" == "$1" ]]
  [[ "$(cat "$BASE_DIR/shared/previous-release")" == "$BASE_DIR/releases/$2" ]]
}

for app in backend frontend; do
  if [[ "$app" == backend ]]; then repo="$backend"; else repo="$frontend"; fi
  [[ -n "$repo" ]] || continue
  export BASE_DIR="$work/$app"
  mkdir -p "$BASE_DIR/shared"
  touch "$BASE_DIR/shared/.env" "$BASE_DIR/shared/ecosystem.config.js"
  create_release "$app" "$old"
  create_release "$app" "$next"
  create_release "$app" "$previous"
  ln -s "$BASE_DIR/releases/$old" "$BASE_DIR/current"
  printf '%s\n' "$BASE_DIR/releases/$previous" > "$BASE_DIR/shared/previous-release"
  deploy="$repo/deploy/hrms-$app/deploy.sh"
  rollback="$repo/deploy/hrms-$app/rollback.sh"

  if [[ "$app" == backend ]]; then
    FAIL_PREFLIGHT=before expect_failure bash "$deploy" "$next"
    verify_selection "$old" "$previous"
    if grep -q 'npm run db:backup' "$BASE_DIR/trace"; then exit 1; fi
    FAIL_BACKUP=1 expect_failure bash "$deploy" "$next"
    verify_selection "$old" "$previous"
    if grep -q 'npm run migration:run' "$BASE_DIR/trace"; then exit 1; fi
    FAIL_PREFLIGHT=after expect_failure bash "$deploy" "$next"
    verify_selection "$old" "$previous"
  fi

  FAIL_RELOAD="$next" expect_failure bash "$deploy" "$next"
  verify_selection "$old" "$previous"
  FAIL_HEALTH="$next" expect_failure bash "$deploy" "$next"
  verify_selection "$old" "$previous"
  FAIL_RELOAD="$next" expect_failure bash "$rollback" "$next"
  verify_selection "$old" "$previous"
  FAIL_HEALTH="$next" expect_failure bash "$rollback" "$next"
  verify_selection "$old" "$previous"

  (
    flock -n 9
    expect_failure bash "$rollback" "$next"
    expect_failure bash "$deploy" "$next"
  ) 9>"$BASE_DIR/shared/deploy.lock"
  verify_selection "$old" "$previous"

  tar -czf "$work/$app.tar.gz" -C "$BASE_DIR/releases/$next" .
  mv "$BASE_DIR/releases/$next" "$work/staged-$app-input"
  cp "$repo/deploy/hrms-$app/stage-release.sh" "$work/stage-$app.sh"
  bash "$work/stage-$app.sh" "$next" "$work/$app.tar.gz" > "$BASE_DIR/stage.log" 2>&1 || {
    cat "$BASE_DIR/stage.log" >&2
    exit 1
  }
  verify_selection "$next" "$old"
  bash "$deploy" "$next" > "$BASE_DIR/retry.log" 2>&1
  verify_selection "$next" "$old"
  bash "$rollback" > "$BASE_DIR/rollback.log" 2>&1
  verify_selection "$old" "$next"
  rm -- "$BASE_DIR/current"
  FAIL_RELOAD="$next" FAIL_STOP=1 expect_failure bash "$deploy" "$next"
  [[ ! -L "$BASE_DIR/current" ]]
  printf '%s staged deploy, failed checks, lock, retry and manual rollback passed\n' "$app"
done
