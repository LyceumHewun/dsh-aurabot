set -euo pipefail
tag=v2-development
title='AuraBot 更新清单（客户端兼容入口）'
notes='供已发布的 V2 客户端读取 development.json，包含已验证的开发提交和可安装的发行版本。安装 AuraBot 请使用 README 中的安装地址。'
repo="repos/$GH_REPO"
current=$(gh api "$repo/contents/package.json?ref=v2" --jq .content | base64 -d | jq -er .version)
if [[ "$current" != "$(jq -er .version development.json)" ]]; then
  echo "Skipping superseded version for $GITHUB_SHA"
  exit 0
fi
if release=$(gh release view "$tag" --json assets,name); then
  if jq -e 'any(.assets[]; .name == "development.json")' <<<"$release" >/dev/null; then
    gh release download "$tag" --pattern development.json --output previous.json
    before=$(jq -er '.commit | select(test("^[a-f0-9]{40}$"))' previous.json)
    if [[ "$before" != "$GITHUB_SHA" ]]; then
      status=$(gh api "$repo/compare/$before...$GITHUB_SHA?per_page=1" --jq .status)
      if [[ "$status" == behind ]]; then exit 0; fi
      [[ "$status" == ahead ]]
    fi
  fi
else
  release=''
fi
gh api "$repo/releases?per_page=100" --paginate --slurp > release-pages.json
site=$(mktemp -d "$RUNNER_TEMP/aurabot-site.XXXXXXXX")
node .github/scripts/update-pages.mjs "$site"
manifest="$site/v2/development.json"
if [[ -z "$release" ]]; then
  gh release create "$tag" "$manifest" --target "$GITHUB_SHA" --prerelease --latest=false --title "$title" --notes "$notes"
else
  if ! cmp -s "$manifest" previous.json; then
    if ! gh release upload "$tag" "$manifest" --clobber; then
      if [[ -s previous.json ]]; then
        cp previous.json development.json
        gh release upload "$tag" development.json
      fi
      exit 1
    fi
  fi
  if [[ "$(jq -r .name <<<"$release")" != "$title" ]]; then
    gh release edit "$tag" --prerelease --title "$title" --notes "$notes"
  fi
fi
gh release download "$tag" --pattern development.json --output verified.json
cmp "$manifest" verified.json
echo "site=$site" >> "$GITHUB_OUTPUT"
