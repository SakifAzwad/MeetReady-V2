#!/usr/bin/env bash
# Day 37: the release's guard and its notes, for .github/workflows/mobile.yml.
#
#   release_notes.sh check <tag>                       fail unless the tag, pubspec.yaml and CHANGELOG.md agree
#   release_notes.sh notes <tag> <apk> <cert-sha256>   print the release notes (Markdown) on stdout
#
# `check` runs before the APK is built, so a typo in the tag costs seconds, not a 10-minute build.
# `notes` runs on the built APK: its SHA-256 and the signing certificate's go into the notes.
# GITHUB_REPOSITORY, GITHUB_SHA and GITHUB_RUN_NUMBER come from Actions (defaults for a local dry run).
set -euo pipefail

fail() {
  echo "::error::$1" >&2
  exit 1
}

mode=${1:-}
tag=${2:-}
[ "$mode" = check ] || [ "$mode" = notes ] || fail "usage: release_notes.sh check|notes <tag> [<apk> <cert-sha256>]"
[ -n "$tag" ] || fail "No tag given."

mobile=$(cd "$(dirname "$0")/.." && pwd)

# pubspec.yaml's "version: 1.0.0+1" → 1.0.0. The +build part is ignored: CI sets the build number.
version=$(sed -nE 's/^version:[[:space:]]*([0-9]+\.[0-9]+\.[0-9]+)(\+[0-9]+)?[[:space:]]*$/\1/p' "$mobile/pubspec.yaml")
[ -n "$version" ] || fail "No X.Y.Z version in mobile/pubspec.yaml."
[ "$tag" = "mobile-v$version" ] ||
  fail "The tag $tag doesn't match pubspec.yaml's version $version. Tag mobile-v$version, or change pubspec.yaml first."

# Join hard-wrapped lines back into one line per paragraph or list item. CHANGELOG.md is wrapped at 110
# columns like every doc in the repo, but GitHub shows each newline in a release's notes as a line break.
unwrap() {
  awk '
    function flush() { if (buf != "") print buf; buf = "" }
    /^```/ { flush(); code = !code; print; next }
    code { print; next }
    /^[[:space:]]*$/ { flush(); print ""; next }
    /^(#|[-*] |[0-9]+\. )/ { flush(); buf = $0; next }
    { line = $0; sub(/^[[:space:]]+/, "", line); buf = (buf == "" ? line : buf " " line) }
    END { flush() }
  '
}

# The "## X.Y.Z" section, up to the next "## " heading. Blank lines at either end trimmed.
section=$(awk -v v="$version" '
  /^## / { if (found) exit; name = $2; gsub(/[][]/, "", name); if (name == v) { found = 1; next } }
  found { print }
' "$mobile/CHANGELOG.md" | unwrap | sed -e '/./,$!d' | sed -e ':a' -e '/^\n*$/{$d;N;ba' -e '}')
[ -n "$(printf '%s' "$section" | tr -d '[:space:]')" ] ||
  fail "mobile/CHANGELOG.md has no \"## $version\" section (or it's empty). Write the release's notes there first."

[ "$mode" = check ] && {
  echo "$tag: pubspec.yaml and CHANGELOG.md agree."
  exit 0
}

apk=${3:-}
cert=${4:-}
[ -f "$apk" ] || fail "No APK at '$apk'."
[ -n "$cert" ] || fail "No certificate fingerprint given."

repo=${GITHUB_REPOSITORY:-SakifAzwad/MeetReady-V2}
commit=${GITHUB_SHA:-$(git -C "$mobile" rev-parse HEAD 2>/dev/null || echo unknown)}
build=${GITHUB_RUN_NUMBER:-0}
name=$(basename "$apk")
sha=$(sha256sum "$apk" | cut -d' ' -f1)
site=https://meetreadyv2.vercel.app
docs="https://github.com/$repo/blob/$tag/docs"

# One line per paragraph: GitHub turns every newline in release notes into a line break.
cat <<EOF
$section

## Install

1. On your phone, download **$name** from the assets below and open it.
2. Android asks whether your browser (or Files app) may install apps. Allow it for this install.
3. If Play Protect warns that it doesn't know the app, that's because it isn't on Google Play. Choose **More details**, then **Install anyway**.
4. Open MeetReady and sign in with your MeetReady account. New here? Make one at [$site]($site) first (Google sign-in); the app is for hosts.

Later releases install over this one and keep you signed in: they're signed with the same key. A build from this repo's Actions installs over too. A build made with \`flutter run\` has a different key: uninstall it first.

**Heads-up for 2027:** Google is rolling out Android developer verification. On phones where it applies, an app from a developer who hasn't registered with Google needs an extra install flow with a 24-hour wait. MeetReady isn't registered yet (it's on the backlog). Installing from a computer with \`adb install $name\` still works.

## Check the download

- **SHA-256** \`$sha\` (also in \`$name.sha256\`). Windows: \`Get-FileHash $name\`. macOS or Linux: \`sha256sum -c $name.sha256\`.
- **Built here, from this commit:** this repo's \`Mobile\` workflow, build $build, commit \`${commit:0:12}\`. Check the signed provenance: \`gh attestation verify $name -R $repo\`.
- **Unchanged since publishing** (an immutable release): \`gh release verify-asset $tag $name -R $repo\`.
- **Signed with MeetReady's key,** SHA-256 certificate fingerprint \`$cert\`. Every release has the same one: \`apksigner verify --print-certs $name\`.

What the app sends where: [privacy policy]($site/privacy). How it's built: [Day 34]($docs/day-34.md) (sign-in and agenda), [Day 35]($docs/day-35.md) (details and signing), [Day 36]($docs/day-36.md) (notifications), [Day 37]($docs/day-37.md) (this release).
EOF
