#!/usr/bin/env bash
set -euo pipefail

# Release helper: package the Chrome extension into a zip and upload to GitHub Release.

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
ASSETS_DIR="$ROOT_DIR/dist"

usage() {
  cat <<USAGE
Usage: $(basename "$0") -v <tag> [--force] [--no-release]

Options:
  -v <tag>       Tag name to use (e.g., v1.2.3). (required)
  --force        Skip clean working tree check.
  --no-release   Do not create a GitHub Release even if gh is available.
USAGE
}

TAG=""
FORCE=0
DO_RELEASE=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    -v)
      TAG="$2"; shift 2 ;;
    --force)
      FORCE=1; shift ;;
    --no-release)
      DO_RELEASE=0; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "$TAG" ]]; then
  echo "Error: -v <tag> is required." >&2
  usage
  exit 1
fi

# Ensure git repo present
git -C "$ROOT_DIR" rev-parse --git-dir >/dev/null 2>&1 || { echo "Not a git repo: $ROOT_DIR" >&2; exit 1; }

# Ensure clean tree unless forced
if [[ "$FORCE" -eq 0 ]]; then
  if [[ -n "$(git -C "$ROOT_DIR" status --porcelain)" ]]; then
    echo "Working tree not clean. Commit/stash or use --force." >&2
    exit 1
  fi
fi

if ! command -v zip >/dev/null 2>&1; then
  echo "zip command not found; please install zip." >&2
  exit 1
fi

ZIP_NAME="nodeseek-plugin-${TAG}.zip"
ZIP_PATH="$ASSETS_DIR/$ZIP_NAME"

mkdir -p "$ASSETS_DIR"
rm -f "$ZIP_PATH"

# Package extension files (exclude repo-only artifacts)
(
  cd "$ROOT_DIR"
  zip -qr "$ZIP_PATH" . \
    -x ".git/*" \
       ".idea/*" \
       "dist/*" \
       "demo.png" \
       "release_github.sh" \
       "nodeseek-plugin.iml" \
       "*.md" \
       "*.log" \
       "*.tmp" \
       "*.DS_Store" \
       "*.swp"
)

echo "==> Packaged: $ZIP_PATH"

if [[ "$DO_RELEASE" -eq 0 ]]; then
  echo "Skipping GitHub release as requested (--no-release)."
  exit 0
fi

# Ensure tag exists (local + remote)
if git -C "$ROOT_DIR" rev-parse "refs/tags/$TAG" >/dev/null 2>&1; then
  echo "Tag $TAG already exists locally, skip creating."
else
  git -C "$ROOT_DIR" tag -a "$TAG" -m "Release $TAG"
fi

if git -C "$ROOT_DIR" ls-remote --tags origin "$TAG" | grep -q "$TAG"; then
  echo "Tag $TAG already exists on origin, skip pushing."
else
  git -C "$ROOT_DIR" push origin "$TAG"
fi

# Determine owner/repo from origin
origin_url=$(git -C "$ROOT_DIR" config --get remote.origin.url || true)
owner=""; repo=""
if [[ "$origin_url" =~ github.com ]]; then
  origin_url=${origin_url%.git}
  if [[ "$origin_url" =~ ^git@github.com:(.*)$ ]]; then
    path="${BASH_REMATCH[1]}"
  else
    path="${origin_url#*github.com/}"
  fi
  owner="${path%%/*}"; repo="${path#*/}"
fi

assets=("$ZIP_PATH")
DESC="NodeSeek plugin release $TAG"

# Try gh CLI first
if command -v gh >/dev/null 2>&1 && [[ -n "$owner" && -n "$repo" ]]; then
  if gh release view -R "$owner/$repo" "$TAG" >/dev/null 2>&1; then
    echo "Release $TAG already exists; uploading asset."
    gh release upload -R "$owner/$repo" "$TAG" "${assets[@]}" --clobber
  else
    gh release create -R "$owner/$repo" "$TAG" "${assets[@]}" -t "NodeSeek Plugin $TAG" -n "$DESC"
  fi
  echo "✅ Release $TAG completed via gh CLI."
  exit 0
fi

# Fallback to GitHub REST API
GHTOKEN="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
if [[ -z "$GHTOKEN" ]]; then
  echo "No gh CLI and no GITHUB_TOKEN/GH_TOKEN provided; tag pushed but cannot create Release automatically." >&2
  exit 0
fi

if [[ -z "$owner" || -z "$repo" ]]; then
  echo "Remote origin does not appear to be GitHub ($origin_url)." >&2
  exit 0
fi

api="https://api.github.com/repos/${owner}/${repo}"
hdr=( -H "Authorization: token $GHTOKEN" -H "Accept: application/vnd.github+json" )

status=$(curl -sS -o /tmp/release.json -w "%{http_code}" "${api}/releases/tags/${TAG}" "${hdr[@]}" || true)
if [[ "$status" == "200" ]]; then
  rel_id=$(jq -r .id /tmp/release.json)
else
  payload=$(jq -n --arg tag "$TAG" --arg name "NodeSeek Plugin $TAG" --arg body "$DESC" '{tag_name:$tag, name:$name, body:$body, draft:false, prerelease:false}')
  curl -sS "${api}/releases" "${hdr[@]}" -d "$payload" > /tmp/release.json
  rel_id=$(jq -r .id /tmp/release.json)
  if [[ "$rel_id" == "null" || -z "$rel_id" ]]; then
    echo "Failed to create release: $(cat /tmp/release.json)" >&2
    exit 1
  fi
fi

upload_asset() {
  local file="$1"
  local name
  name="$(basename "$file")"

  local max_tries=3
  local attempt=1

  while (( attempt <= max_tries )); do
    echo "Uploading asset: $name (attempt ${attempt}/${max_tries})"
    if curl -sS -X POST \
      -H "Authorization: token $GHTOKEN" \
      -H "Content-Type: application/octet-stream" \
      --data-binary @"$file" \
      "https://uploads.github.com/repos/${owner}/${repo}/releases/${rel_id}/assets?name=${name}" >/dev/null
    then
      echo "✓ Uploaded: $name"
      return 0
    fi
    echo "⚠️  Upload failed for $name, retrying..." >&2
    attempt=$((attempt + 1))
    sleep 3
  done

  echo "❌ Failed to upload $name after ${max_tries} tries, skip." >&2
  return 1
}

for f in "${assets[@]}"; do
  upload_asset "$f" || continue
 done

echo "✅ Release $TAG completed via REST API."
