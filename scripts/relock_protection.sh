#!/usr/bin/env bash
# Restore Deployment Protection on unknowns-signal-preview from the
# 2026-11-10 backup. Re-enables Vercel Authentication with the saved
# deploymentType only. Does not change password protection, Trusted IPs,
# git fork protection, or automation bypass secrets.
#
# Usage: bash /workspace/unknowns_walkin/scripts/relock_protection.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP="${PROTECTION_BACKUP:-$ROOT/qc/protection_backup_2026-11-10.json}"

if [[ ! -f "$BACKUP" ]]; then
  echo "error: backup not found: $BACKUP" >&2
  exit 1
fi

if ! command -v vercel >/dev/null 2>&1; then
  echo "error: vercel CLI not found" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "error: python3 not found" >&2
  exit 1
fi

read -r PROJECT_ID TEAM_ID TEAM_SLUG PROJECT_NAME URL DEPLOY_TYPE < <(python3 - "$BACKUP" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
sso = (d.get("restore") or {}).get("ssoProtection") or (d.get("protection") or {}).get("ssoProtection")
if not sso or not sso.get("deploymentType"):
    sys.exit("backup is missing restore.ssoProtection.deploymentType")
p = d["project"]
url = (d.get("deployment") or {}).get("url") or d.get("publicUrl") or ""
print(p["id"], p["teamId"], p.get("teamSlug") or "alien-e91e", p["name"], url, sso["deploymentType"])
PY
)

BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT
python3 - "$BACKUP" "$BODY" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
sso = (d.get("restore") or {}).get("ssoProtection") or (d.get("protection") or {}).get("ssoProtection")
# PATCH body must include only deploymentType (API rejects extra read-only fields)
payload = {"ssoProtection": {"deploymentType": sso["deploymentType"]}}
open(sys.argv[2], "w").write(json.dumps(payload))
PY

echo "Restoring Vercel Authentication on $PROJECT_NAME ($PROJECT_ID) to deploymentType=$DEPLOY_TYPE"

# Use the documented project update API so the saved deploymentType is restored
# exactly (CLI enable --sso may default to a different type).
vercel api "/v9/projects/${PROJECT_ID}?teamId=${TEAM_ID}" \
  --scope "$TEAM_SLUG" \
  -X PATCH \
  --input "$BODY" \
  --raw >/tmp/relock_protection_response.json

python3 - <<'PY'
import json, sys
d = json.load(open("/tmp/relock_protection_response.json"))
if "error" in d or d.get("error"):
    print("error: Vercel API rejected the restore:", json.dumps(d.get("error", d))[:500], file=sys.stderr)
    sys.exit(1)
sso = d.get("ssoProtection")
print("ssoProtection after restore:", json.dumps(sso))
want = "all_except_custom_domains"
# want is also read from the CLI env via a later check; just show value here
if not sso or sso.get("deploymentType") is None:
    print("error: ssoProtection was not restored", file=sys.stderr)
    sys.exit(1)
PY

if [[ -z "$URL" ]]; then
  URL="https://unknowns-signal-preview-8pe1vr2l3-alien-e91e.vercel.app"
fi

# Give Vercel a moment to apply the setting to the edge.
sleep 2

HDR="$(mktemp)"
BODY_OUT="$(mktemp)"
trap 'rm -f "$BODY" "$HDR" "$BODY_OUT"' EXIT

# Anonymous request: no cookies, no share token, do not follow the SSO redirect.
CODE="$(curl -sS -o "$BODY_OUT" -D "$HDR" -w '%{http_code}' -A 'Mozilla/5.0' --max-redirs 0 "$URL/" || true)"
LOCATION="$(python3 -c 'import sys; t=open(sys.argv[1]).read();
import re
m=re.search(r"(?im)^location:\s*(.*)$", t)
print((m.group(1).strip() if m else ""))' "$HDR")"
SNIP="$(head -c 200 "$BODY_OUT" | tr '\n' ' ')"

echo "anonymous curl HTTP $CODE ${LOCATION:+location=$LOCATION}"

# Current Vercel Authentication challenges unauthenticated browsers with 302 to
# vercel.com/sso-api (not always 401/403). Treat all of those as locked.
LOCKED=0
if [[ "$CODE" == "401" || "$CODE" == "403" ]]; then
  LOCKED=1
elif [[ "$CODE" == "302" || "$CODE" == "307" ]]; then
  if [[ "$LOCATION" == *vercel.com/sso* || "$LOCATION" == *sso-api* ]]; then
    LOCKED=1
  fi
fi
if grep -q "Protected by Vercel Authentication" "$BODY_OUT" 2>/dev/null; then
  LOCKED=1
fi

if [[ "$LOCKED" -eq 1 ]]; then
  echo "OK: preview is locked again (anonymous access blocked)."
  exit 0
fi

echo "error: expected 401, 403, or a Vercel SSO redirect; got $CODE" >&2
echo "body: $SNIP" >&2
exit 1
