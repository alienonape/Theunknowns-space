#!/bin/bash
cd "$(dirname "$0")"
jobs_list=()
for g in stack pilot orbit beam flip; do for t in skilled strong elite pro; do jobs_list+=("$g $t"); done; done
printf '%s\n' "${jobs_list[@]}" | xargs -P 8 -L 1 sh -c 'node sim_lives.mjs $0 $1 500 8 >> lives.log 2>&1'
echo DONE >> lives.log
