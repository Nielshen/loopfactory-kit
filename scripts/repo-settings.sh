#!/usr/bin/env bash
# Repository settings as code (idempotent): run after the repository exists.
# Only the maintainer (the owner account) merges; agents merge as that same
# account, so the ruleset requires a pull request with zero approvals.
set -euo pipefail
REPO="${1:-Nielshen/loopfactory-kit}"

gh api -X PATCH "repos/$REPO" \
  -F allow_merge_commit=true -F allow_squash_merge=false -F allow_rebase_merge=false \
  -F delete_branch_on_merge=true -F has_wiki=false >/dev/null

gh api -X PUT "repos/$REPO/private-vulnerability-reporting" >/dev/null

gh api -X PUT "repos/$REPO/actions/permissions/workflow" \
  -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false >/dev/null

# First-time contributors' fork PRs need approval before workflows run.
gh api -X PUT "repos/$REPO/actions/permissions/fork-pr-contributor-approval" \
  -f approval_policy=first_time_contributors >/dev/null

ruleset='{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false } },
    { "type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": false,
        "required_status_checks": [ { "context": "check" }, { "context": "cla" } ] } }
  ]
}'
existing=$(gh api "repos/$REPO/rulesets" -q '.[] | select(.name=="main") | .id' || true)
if [ -n "$existing" ]; then
  echo "$ruleset" | gh api -X PUT "repos/$REPO/rulesets/$existing" --input - >/dev/null
else
  echo "$ruleset" | gh api -X POST "repos/$REPO/rulesets" --input - >/dev/null
fi
echo "settings applied to $REPO"
