#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 StringManolo
# Write the JSON that goes with a Kyanite image, from what the build really
# had (nothing here is a default or a guess):
#
#   write-metadata.sh RELEASE.env IMAGE.erofs IMAGE.id OUT.json
#
# RELEASE.env is fetch-release.sh's; the build commit and repository are
# GITHUB_SHA and GITHUB_REPOSITORY in Actions, else git's (a variable that is
# unset and cannot be found fails the script). Needs jq and git.
set -euo pipefail
[ $# = 4 ] || { echo "usage: write-metadata.sh RELEASE.env IMAGE.erofs IMAGE.id OUT.json" >&2; exit 2; }
relenv=$1 img=$2 idfile=$3 out=$4
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
die() { echo "write-metadata: $*" >&2; exit 1; }
for f in "$relenv" "$img" "$idfile"; do [ -s "$f" ] || die "$f is missing or empty"; done

. "$here/pins.sh"   # KYANITE_REPOSITORY, KYANITE_ASSET
# The release.env values, read as data (it is KEY=VALUE lines, not run).
rv() { sed -n "s/^$1=//p" "$relenv" | head -1; }
version=$(rv KYANITE_VERSION); sha=$(rv KYANITE_SHA256)
[ -n "$version" ] && [[ $sha =~ ^[0-9a-f]{64}$ ]] || die "$relenv has no KYANITE_VERSION or KYANITE_SHA256"

commit=${GITHUB_SHA:-$(git -C "$here" rev-parse HEAD 2>/dev/null)} || true
[[ ${commit:-} =~ ^[0-9a-f]{40}$ ]] || die "no build commit (GITHUB_SHA, or a git checkout)"
repo=${GITHUB_REPOSITORY:-}
if [ -z "$repo" ]; then
	repo=$(git -C "$here" remote get-url origin 2>/dev/null | sed -E 's#^(https://github.com/|git@github.com:)##; s#\.git$##') || true
fi
[[ ${repo:-} =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "no build repository (GITHUB_REPOSITORY, or a GitHub origin)"
run_url=
[ -z "${GITHUB_RUN_ID:-}" ] || run_url="${GITHUB_SERVER_URL:-https://github.com}/$repo/actions/runs/$GITHUB_RUN_ID"

jq -n \
	--arg source_repository "$KYANITE_REPOSITORY" --arg source_release "$version" \
	--arg source_asset "$KYANITE_ASSET" --arg source_sha256 "$sha" \
	--arg source_release_url "$(rv KYANITE_RELEASE_URL)" --arg source_published_at "$(rv KYANITE_PUBLISHED_AT)" \
	--argjson checksum_verified "$( [ "$(rv KYANITE_CHECKSUM_VERIFIED)" = true ] && echo true || echo false )" \
	--argjson signature_verified "$( [ "$(rv KYANITE_SIGNATURE_VERIFIED)" = true ] && echo true || echo false )" \
	--arg build_repository "$repo" --arg build_commit "$commit" --arg build_run_url "$run_url" \
	--arg image_file "$(basename "$img")" --arg image_id "$(tr -d '\n' < "$idfile")" \
	--arg image_sha256 "$(sha256sum "$img" | cut -d' ' -f1)" --argjson image_size "$(stat -c %s "$img")" \
	--arg generated_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '
{
	distro: "kyanite",
	architecture: "aarch64",
	source_repository: $source_repository,
	source_release: $source_release,
	source_asset: $source_asset,
	source_sha256: $source_sha256,
	source_release_url: $source_release_url,
	source_published_at: $source_published_at,
	source_checksum_verified: $checksum_verified,
	source_signature_verified: $signature_verified,
	build_repository: $build_repository,
	build_commit: $build_commit,
	build_run_url: (if $build_run_url == "" then null else $build_run_url end),
	image_file: $image_file,
	image_id: $image_id,
	image_sha256: $image_sha256,
	image_size: $image_size,
	generated_at: $generated_at
}' > "$out.tmp"
mv "$out.tmp" "$out"
echo "write-metadata: $out"
