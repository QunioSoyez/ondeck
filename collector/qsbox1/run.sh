#!/usr/bin/env bash
# OnDeck collector loop for QSBOX1 (runs inside the ondeck-collector container).
# Every 15 min at :04/:19/:34/:49 (same minutes as the old GitHub schedule), plus once at start:
#   1. git pull --ff-only the public repo, so collector code always matches the deployed Worker
#      (if the pull fails, it runs the code already here)
#   2. run collector/collect.ts: fetch ESPN, upload ONE KV key "snapshot"
#   3. ntfy alerts:
#        - the run failed 2 times in a row (~30 min), reminder every 4 h, and "recovered"
#        - one league STALE/FAILED for over 60 min, and "recovered"
# Alert state lives in memory: a container restart resets it.
# Edits to THIS file take effect after: docker compose restart

main() {
  set -u
  local repo=/repo
  local period=900 offset=240     # every 15 min, 4 min past the quarter hour (UTC)
  local fail_alert_after=2        # consecutive failed runs before the first alert
  local fail_remind_every=16      # then remind every 16 runs (4 h)
  local league_alert_secs=3600    # league bad this long before alerting
  local tsx="tsx@4.23.15"

  local fails=0
  declare -A bad_since=() league_alerted=()

  log() { echo "$(date -u +%FT%TZ) $*"; }

  notify() { # title priority message
    log "ALERT: $1 - $3"
    if [ -z "${NTFY_URL:-}" ] || [ -z "${NTFY_TOPIC:-}" ]; then return 0; fi
    local auth=()
    [ -n "${NTFY_TOKEN:-}" ] && auth=(-H "Authorization: Bearer $NTFY_TOKEN")
    curl -fsS -m 15 "${auth[@]}" -H "Title: $1" -H "Priority: $2" -H "Tags: ondeck" \
      --data-binary "$3" "${NTFY_URL%/}/$NTFY_TOPIC" >/dev/null || log "WARN: ntfy send failed"
  }

  pull() {
    local before after
    before=$(git -C "$repo" rev-parse --short HEAD 2>/dev/null)
    if timeout 60 git -C "$repo" pull --ff-only --quiet 2>&1; then
      after=$(git -C "$repo" rev-parse --short HEAD 2>/dev/null)
      [ "$before" != "$after" ] && log "code updated $before -> $after"
    else
      log "WARN: git pull failed; running the code already here ($before)"
    fi
    return 0
  }

  run_once() {
    local out rc now line name
    log "run start"
    out=$(cd "$repo" && timeout 300 npx --yes "$tsx" collector/collect.ts 2>&1)
    rc=$?
    printf '%s\n' "$out"
    now=$(date +%s)

    if [ "$rc" -eq 0 ]; then
      if [ "$fails" -ge "$fail_alert_after" ]; then
        notify "OnDeck collector recovered" default "Snapshot uploaded again after $fails failed runs."
      fi
      fails=0
      # Per-league tracking (only on runs that uploaded).
      while IFS= read -r line; do
        if [[ $line =~ ^ok\ +([^:]+): ]]; then
          name=${BASH_REMATCH[1]}
          if [ -n "${league_alerted[$name]:-}" ]; then
            notify "OnDeck: $name recovered" default "$name is fetching from ESPN again."
          fi
          unset "bad_since[$name]" "league_alerted[$name]"
        elif [[ $line =~ ^(STALE|FAILED)\ +([^:]+): ]]; then
          name=${BASH_REMATCH[2]}
          [ -z "${bad_since[$name]:-}" ] && bad_since[$name]=$now
          if [ -z "${league_alerted[$name]:-}" ] && [ $((now - bad_since[$name])) -ge "$league_alert_secs" ]; then
            notify "OnDeck: $name failing" default "$name has failed for over $((league_alert_secs / 60)) min. Last: $line"
            league_alerted[$name]=1
          fi
        fi
      done <<<"$out"
      log "run ok"
    else
      fails=$((fails + 1))
      log "run FAILED (exit $rc, $fails in a row)"
      if [ "$fails" -ge "$fail_alert_after" ] && [ $(((fails - fail_alert_after) % fail_remind_every)) -eq 0 ]; then
        notify "OnDeck collector failing" high "$fails runs in a row failed (exit $rc); the site is showing older data. Last line: $(printf '%s\n' "$out" | tail -n 1)"
      fi
    fi
  }

  # Refuse to start without credentials: with none set, collect.ts would do a silent dry run.
  local v
  for v in CF_API_TOKEN CF_ACCOUNT_ID KV_NAMESPACE_ID; do
    if [ -z "${!v:-}" ]; then
      log "ERROR: $v is not set (check ~/docker/ondeck-collector/.env)"
      sleep 60 # avoid a tight restart loop
      exit 1
    fi
  done

  local alerts="log only"
  [ -n "${NTFY_URL:-}" ] && alerts="ntfy $NTFY_URL topic ${NTFY_TOPIC:-?}"
  log "OnDeck collector starting (code $(git -C "$repo" rev-parse --short HEAD 2>/dev/null), alerts: $alerts)"
  if [ "${RUN_ON_START:-1}" = 1 ]; then pull; run_once; fi

  local now next
  while true; do
    now=$(date +%s)
    next=$((((now - offset) / period + 1) * period + offset))
    sleep $((next - now))
    pull
    run_once
  done
}

main "$@"
exit $?
