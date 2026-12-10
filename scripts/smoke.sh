#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) the main flow end to end without model or
# WhatsApp send keys: set up the agency, an FAQ and a shift, then a worker onboards over signed WhatsApp webhooks
# (one redelivered), asks an FAQ question, books the shift and is approved; the dashboard shows it.
# Without the webhook secret, only the setup and read endpoints are checked.
# Usage: scripts/smoke.sh <base-url> [api-key] [whatsapp-app-secret]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key] [whatsapp-app-secret]}"
KEY="${2:-}"
SECRET="${3:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
field() { sed -n "s/.*\"$1\":\([0-9][0-9]*\).*/\1/p" | head -1; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  post() { curl -sf -X POST "$BASE$1" "${AUTH[@]}" "${@:3}" -d "$2"; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  TAG="$RANDOM$RANDOM"
  NUMBER="770000$TAG" # the WhatsApp number id must be at least 5 digits; $RANDOM can be short
  WORKER="9198$(printf '%08d' "$((TAG % 100000000))")"
  curl -sf -X PUT "$BASE/v1/agency" "${AUTH[@]}" -d "{\"name\":\"Smoke Staffing $TAG\",\"waPhoneNumberId\":\"$NUMBER\"}" >/dev/null || fail "set up agency"
  post /v1/faqs '{"question":"When is salary paid?","answerEn":"Salary is paid on the 7th.","answerHi":"सैलरी 7 तारीख को आती है।","keywords":["salary"]}' >/dev/null ||
    fail "add FAQ"
  START=$(date -u -v+2d '+%Y-%m-%dT03:30:00Z' 2>/dev/null || date -u -d '+2 days' '+%Y-%m-%dT03:30:00Z')
  END=$(date -u -v+2d '+%Y-%m-%dT11:30:00Z' 2>/dev/null || date -u -d '+2 days' '+%Y-%m-%dT11:30:00Z')
  SBODY="{\"site\":\"Smoke Site $TAG\",\"startsAt\":\"$START\",\"endsAt\":\"$END\",\"slots\":5}"
  SID=$(post /v1/shifts "$SBODY" -H "idempotency-key: smoke-shift-$TAG" | field id)
  [ -n "$SID" ] || fail "add shift"
  [ "$(post /v1/shifts "$SBODY" -H "idempotency-key: smoke-shift-$TAG" | field id)" = "$SID" ] || fail "idempotent retry created a second shift"

  if [ -n "$SECRET" ]; then
    # Each message needs its own id; pass one to resend a message (a redelivery). A counter would be lost in a pipe's subshell.
    say() {
      local body="{\"object\":\"whatsapp_business_account\",\"entry\":[{\"changes\":[{\"value\":{\"metadata\":{\"phone_number_id\":\"$NUMBER\"},\"messages\":[{\"id\":\"wamid.smoke.$TAG.${2:-$RANDOM$RANDOM}\",\"from\":\"$WORKER\",\"type\":\"text\",\"text\":{\"body\":\"$1\"}}]}}]}]}"
      local sig
      sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')
      curl -sf -X POST "$BASE/webhooks/whatsapp" -H "content-type: application/json" -H "x-hub-signature-256: sha256=$sig" -d "$body"
    }
    say "hi" first | grep -q '"queued":1' || fail "signed webhook"
    say "hi" first | grep -q '"queued":0' || fail "a redelivery was queued twice"
    [ "$(status -X POST "$BASE/webhooks/whatsapp" -H 'content-type: application/json' -H 'x-hub-signature-256: sha256=00' -d '{}')" = 401 ] ||
      fail "an unsigned webhook was accepted"
    for m in 1 "Smoke Worker" "2341 2341 2346" "When is salary paid?" "123456789012 SBIN0001234"; do say "$m" >/dev/null || fail "send $m"; done
    ID=""
    for _ in $(seq 1 60); do
      ID=$(get "/v1/candidates?step=shift&limit=100" | grep -o "{\"id\":[0-9]*,\"phone\":\"$WORKER\"" | field id || true)
      [ -n "$ID" ] && break
      sleep 1
    done
    [ -n "$ID" ] || fail "worker did not reach the shift step: $(get "/v1/candidates?limit=5")"
    W=$(get "/v1/candidates/$ID")
    echo "$W" | grep -q 'Salary is paid on the 7th.' || fail "FAQ not answered: $W"
    echo "$W" | grep -q '"aadhaar":"XXXX XXXX 2346"' || fail "Aadhaar not masked: $W"
    echo "$W" | grep -q '234123412346' && fail "full Aadhaar number stored or returned"
    say "1" >/dev/null || fail "pick shift"
    for _ in $(seq 1 60); do
      get "/v1/candidates/$ID" | grep -q '"status":"review"' && break
      sleep 1
    done
    # Reruns against one agency list earlier runs' shifts first, so check that a shift was booked, not which.
    get "/v1/candidates/$ID" | grep -q '"shift":{"id":' || fail "shift not booked: $(get "/v1/candidates/$ID")"
    [ "$(status -X POST "$BASE/v1/candidates/$ID/decision" "${AUTH[@]}" -d '{"approve":true,"by":"smoke"}')" = 204 ] || fail "approve"
    get "/v1/dashboard" | grep -q '"approved":[1-9]' || fail "dashboard"
  else
    get "/v1/dashboard" | grep -q '"statuses"' || fail "dashboard"
    get "/v1/shifts" | grep -q "\"id\":$SID" || fail "shift list"
  fi
fi
echo "smoke ok: $BASE"
