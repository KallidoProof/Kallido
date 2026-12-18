#!/usr/bin/env bash
set -euo pipefail

[[ "$KALLIDO_KEY" == kd_* ]] || { echo "::error::Expected a kd_ key"; exit 1; }
[[ "$MAX_ATTEMPTS" =~ ^[1-9][0-9]*$ ]] || { echo "::error::Invalid attempt limit"; exit 1; }
jq -e -s 'length == 1 and (.[0] | type == "object")' <<< "$META" >/dev/null
origin=${ORIGIN%/}
work=$(mktemp -d "$RUNNER_TEMP/kallido.XXXXXXXX")
manifest="$work/records.json"
rows="$work/rows.jsonl"
touch "$rows"
accepted=0
failed=0
shopt -s globstar nullglob
read -r -a patterns <<< "$PATTERNS"
for pattern in "${patterns[@]}"; do
  matches=( $pattern )
  if (( ${#matches[@]} == 0 )); then
    echo "::warning::No files matched $pattern"
    ((failed+=1))
  fi
  for path in "${matches[@]}"; do
    if [[ ! -f "$path" ]]; then
      ((failed+=1))
      continue
    fi
    digest=$(sha256sum < "$path" | cut -d' ' -f1)
    body=$(jq -nc --arg hash "$digest" --arg name "${path##*/}" --arg author "$AUTHOR" --argjson meta "$META" \
      '{hash:$hash,name:$name,metadata:$meta} + (if $author == "" then {} else {author:$author} end)')
    for ((attempt=1; attempt<=MAX_ATTEMPTS; attempt++)); do
      code=$(curl -sS --max-time 30 -o "$work/response" -w '%{http_code}' \
        -H "Authorization: Bearer $KALLIDO_KEY" -H 'Content-Type: application/json' \
        --data-binary "$body" "$origin/v1/records") || code=000
      [[ "$code" == 000 || "$code" == 429 || "$code" == 5?? ]] || break
      if (( attempt < MAX_ATTEMPTS )); then
        delay=$((attempt * 2))
        if [[ "$code" == 429 ]]; then
          requested=$(jq -er '.error.retry_after | select(type == "number" and . >= 0) | ceil' "$work/response") && delay=$requested
        fi
        sleep "$delay"
      fi
    done
    if [[ "$code" == 200 || "$code" == 201 ]] && jq -ce --arg hash "$digest" --arg origin "$origin" \
      'select(.hash == $hash and (.record_id | type == "string") and (.record_url | type == "string")) |
       del(.webhook) + {badge_url: ($origin + "/badge/record/" + (.record_id | @uri) + ".svg")}' \
      "$work/response" >> "$rows"; then
      ((accepted+=1))
    else
      echo "::warning::Unable to anchor $path (HTTP $code)"
      ((failed+=1))
    fi
  done
done
if (( ${#patterns[@]} == 0 )); then ((failed+=1)); fi

jq -s --arg repo "$GITHUB_REPOSITORY" --arg sha "$GITHUB_SHA" --arg ref "$GITHUB_REF" --arg run "$GITHUB_RUN_ID" \
  '{source:{repository:$repo,commit:$sha,ref:$ref,run_id:$run},artifacts:.}' "$rows" > "$manifest"
summary="$accepted accepted, $failed failed"
{
  echo "record_json=$manifest"
  echo "anchored_count=$accepted"
  echo "failed_count=$failed"
  echo "summary=$summary"
  jq -r '.artifacts | "record_ids=" + (map(.record_id)|join(",")),
    "record_urls=" + (map(.record_url)|join(",")), "badge_urls=" + (map(.badge_url)|join(",")),
    "record_id=" + (.[0].record_id // ""), "record_url=" + (.[0].record_url // ""), "hash=" + (.[0].hash // "")' "$manifest"
  echo "badge_markdown<<KALLIDO_END"
  jq -r '.artifacts[] | "[![Kallido record](" + .badge_url + ")](" + .record_url + ")"' "$manifest"
  echo "KALLIDO_END"
} >> "$GITHUB_OUTPUT"
echo "### Kallido Anchor" >> "$GITHUB_STEP_SUMMARY"
echo "$summary" >> "$GITHUB_STEP_SUMMARY"
jq -r '.artifacts[] | "- [" + .record_id + "](" + .record_url + ")"' "$manifest" >> "$GITHUB_STEP_SUMMARY"
[[ "$FAIL_ON_ERROR" != true || "$failed" == 0 ]]
