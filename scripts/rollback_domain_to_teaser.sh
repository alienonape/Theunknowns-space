#!/usr/bin/env bash
# Roll theunknowns.space (+www) back to the teaser project `theunknowns` (prj_C8fD3xElQDOr5exYEqcycxHkshl5),
# restoring the pre-go-live layout: www = primary, apex 308 -> www. Teaser project/deploys were never touched.
set -euo pipefail
T=team_Yqq3nUUhnSkQEgFaUPrPZkPM
TEASER=prj_C8fD3xElQDOr5exYEqcycxHkshl5
cd "$(dirname "$0")/.."
# 1) move apex (no redirect on arcade side); www (redirects to apex) follows automatically
echo "{\"projectId\":\"$TEASER\"}" > /tmp/rb_mv.json
vercel api "/v1/projects/unknowns-signal-preview/domains/theunknowns.space/move?teamId=$T" -X POST --input /tmp/rb_mv.json
# if www did not follow, move it too (ignore error if already moved)
vercel api "/v1/projects/unknowns-signal-preview/domains/www.theunknowns.space/move?teamId=$T" -X POST --input /tmp/rb_mv.json || true
# 2) restore redirects on the teaser: www primary, apex -> www 308
echo '{"redirect":null,"redirectStatusCode":null}' > /tmp/rb_p1.json
echo '{"redirect":"www.theunknowns.space","redirectStatusCode":308}' > /tmp/rb_p2.json
vercel api "/v9/projects/theunknowns/domains/www.theunknowns.space?teamId=$T" -X PATCH --input /tmp/rb_p1.json
vercel api "/v9/projects/theunknowns/domains/theunknowns.space?teamId=$T" -X PATCH --input /tmp/rb_p2.json
curl -sI https://theunknowns.space/ | head -3; curl -sI https://www.theunknowns.space/ | head -1
