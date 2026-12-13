#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 StringManolo
# Find the latest published release of Kyanite (KYANITE_REPOSITORY), download
# its aarch64 root file system (KYANITE_ASSET) and verify it, for build.sh:
#
#   guest/distro/kyanite/tools/fetch-release.sh OUTDIR
#
# writes OUTDIR/<asset> and OUTDIR/release.env (KEY=VALUE lines, values
# checked; `. OUTDIR/release.env` gives build.sh its KYANITE_TARBALL and
# KYANITE_VERSION):
#   KYANITE_VERSION             the release's tag
#   KYANITE_TARBALL             the downloaded file
#   KYANITE_SHA256              its SHA-256, computed here
#   KYANITE_RELEASE_URL         the release's page
#   KYANITE_PUBLISHED_AT        when it was published
#   KYANITE_CHECKSUM_VERIFIED   true: the SHA-256 agrees with the release's
#                               .sha256 file (and GitHub's digest of the
#                               asset, when the API gives one)
#   KYANITE_SIGNATURE_VERIFIED  true: that .sha256 file carries a valid
#                               Ed25519 signature by a pinned key (pins.sh)
# and, when GITHUB_OUTPUT is set (GitHub Actions), the same as lower-case
# step outputs.
#
# Only the release the API calls the latest is used. A release without the
# asset, an empty or truncated download, or a checksum or signature that does
# not match fails the run: no older release is tried in its place, and no
# check is skipped quietly. A release that has no .sha256 or no .sig file is
# used with a warning and reported as not verified, since Kyanite's own
# workflow publishes both for every tag release. GITHUB_TOKEN, when set, is
# sent to the API only (the rate limit of an anonymous call is low); the
# downloads are of a public repository and send none. KYANITE_API and
# KYANITE_DOWNLOAD_BASE replace https://api.github.com and https://github.com
# (for tests).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$here/pins.sh"   # KYANITE_REPOSITORY, KYANITE_ASSET, KYANITE_RELEASE_PUBKEYS

die() { echo "kyanite: $*" >&2; exit 1; }
warn() { echo "kyanite: WARNING: $*" >&2; [ -z "${GITHUB_ACTIONS:-}" ] || echo "::warning::kyanite: $*"; }

[ $# = 1 ] && [ -n "$1" ] || { echo "usage: fetch-release.sh OUTDIR" >&2; exit 2; }
for t in curl jq openssl sha256sum python3; do
	command -v "$t" >/dev/null || die "need $t"
done
out="$(mkdir -p "$1" && cd "$1" && pwd)"
api="${KYANITE_API:-https://api.github.com}"
dlbase="${KYANITE_DOWNLOAD_BASE:-https://github.com}"
asset="$KYANITE_ASSET"
# Nothing of an earlier run stays to be mistaken for this one's.
rm -f "$out/$asset" "$out/$asset".part "$out/$asset.sha256" "$out/$asset.sha256.sig" "$out/release.json" "$out/release.env"

# --- the latest release ---------------------------------------------------------
# /releases/latest: the newest release that is neither a draft nor a
# prerelease. No release at all, or a rate limit, is an error here.
auth=()
[ -z "${GITHUB_TOKEN:-}" ] || auth=(-H "Authorization: Bearer $GITHUB_TOKEN")
code=$(curl -sS --retry 3 --retry-delay 2 -o "$out/release.json" -w '%{http_code}' \
	-H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' "${auth[@]}" \
	"$api/repos/$KYANITE_REPOSITORY/releases/latest") || die "cannot reach $api"
if [ "$code" != 200 ]; then
	die "$api/repos/$KYANITE_REPOSITORY/releases/latest answered HTTP $code: $(jq -r '.message // empty' "$out/release.json" 2>/dev/null | head -c 300)"
fi
rel="$out/release.json"
tag=$(jq -r '.tag_name // empty' "$rel")
[[ $tag =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$ ]] || die "the latest release has no usable tag (got '$tag')"
[ "$(jq -r '.draft' "$rel")" = false ] || die "the latest release $tag is a draft"
published=$(jq -r '.published_at // empty' "$rel")
[[ $published =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$ ]] || die "release $tag has no published_at (got '$published')"
url=$(jq -r '.html_url // empty' "$rel")
[[ $url =~ ^https://[A-Za-z0-9._/+-]+$ ]] || url="$dlbase/$KYANITE_REPOSITORY/releases/tag/$tag"
echo "kyanite: latest release of $KYANITE_REPOSITORY: $tag (published $published)"

# asset_field NAME FIELD: the field of the release's asset NAME, empty if none.
asset_field() { jq -r --arg n "$1" --arg f "$2" '[.assets[]? | select(.name == $n)][0] | .[$f] // empty' "$rel"; }
asset_count() { jq -r --arg n "$1" '[.assets[]? | select(.name == $n)] | length' "$rel"; }

[ "$(asset_count "$asset")" = 1 ] ||
	die "release $tag has no asset $asset (it has: $(jq -r '[.assets[]?.name] | join(", ")' "$rel" | head -c 500)); not falling back to an older release"
[ "$(asset_field "$asset" state)" = uploaded ] || die "$asset of release $tag is not fully uploaded (state '$(asset_field "$asset" state)')"
want_size=$(asset_field "$asset" size)
[[ $want_size =~ ^[0-9]+$ ]] && [ "$want_size" -gt 0 ] || die "the API gives no size for $asset of release $tag (got '$want_size')"

# --- download ------------------------------------------------------------------
# From the release's own URL for the tag, not from a URL the API names.
fetch() { # NAME: download that asset of the release into OUTDIR
	curl -fsSL --retry 3 --retry-delay 2 -o "$out/$1.part" "$dlbase/$KYANITE_REPOSITORY/releases/download/$tag/$1" ||
		{ rm -f "$out/$1.part"; die "cannot download $1 of release $tag"; }
	mv "$out/$1.part" "$out/$1"
}
fetch "$asset"
got_size=$(stat -c %s "$out/$asset")
[ "$got_size" -gt 0 ] || die "$asset downloaded empty"
[ "$got_size" = "$want_size" ] || die "$asset is $got_size bytes, the release says $want_size (truncated download?)"
sha=$(sha256sum "$out/$asset" | cut -d' ' -f1)
echo "kyanite: $asset: $got_size bytes, sha256 $sha"

# --- checksum ------------------------------------------------------------------
checksum=false
digest=$(asset_field "$asset" digest)   # "sha256:<hex>", where GitHub gives one
case $digest in
sha256:*)
	[ "${digest#sha256:}" = "$sha" ] || die "$asset: sha256 $sha, GitHub's digest of the asset is ${digest#sha256:}"
	echo "kyanite: matches GitHub's digest of the asset"
	checksum=true
	;;
esac
sumfile="$asset.sha256"
if [ "$(asset_count "$sumfile")" = 1 ]; then
	fetch "$sumfile"
	# "<hex>  <name>", as sha256sum writes it
	read -r want name < "$out/$sumfile" || true
	[[ ${want:-} =~ ^[0-9a-f]{64}$ ]] || die "$sumfile is not a sha256sum line"
	[ "${name#\*}" = "$asset" ] || die "$sumfile is for '${name:-}', not $asset"
	[ "$want" = "$sha" ] || die "$asset: sha256 $sha, $sumfile says $want"
	echo "kyanite: matches $sumfile"
	checksum=true
else
	warn "release $tag has no $sumfile: the download is not checked against a checksum of the release's"
fi

# --- signature -------------------------------------------------------------------
# Ed25519 over the .sha256 file, by a key pinned in pins.sh. Raw public key to
# DER: the fixed SubjectPublicKeyInfo prefix, then the 32 bytes.
signature=false
sigfile="$asset.sha256.sig"
if [ "$(asset_count "$sigfile")" = 1 ]; then
	[ -f "$out/$sumfile" ] || die "release $tag has $sigfile but no $sumfile for it to sign"
	fetch "$sigfile"
	[ "$(stat -c %s "$out/$sigfile")" = 64 ] || die "$sigfile is not an Ed25519 signature (64 bytes)"
	if [ -z "${KYANITE_RELEASE_PUBKEYS// /}" ]; then
		warn "no public key is pinned (KYANITE_RELEASE_PUBKEYS in pins.sh): $sigfile is not checked"
	else
		for key in $KYANITE_RELEASE_PUBKEYS; do
			[[ $key =~ ^[0-9a-f]{64}$ ]] || die "pinned key '$key' is not 64 hex digits"
			python3 -I -c 'import binascii, sys; sys.stdout.buffer.write(binascii.unhexlify("302a300506032b6570032100" + sys.argv[1]))' "$key" > "$out/release.pub.der"
			if openssl pkeyutl -verify -pubin -inkey "$out/release.pub.der" -keyform DER -rawin \
				-in "$out/$sumfile" -sigfile "$out/$sigfile" >/dev/null 2>&1; then
				signature=true
				echo "kyanite: $sigfile is valid for the pinned key ${key:0:16}..."
				break
			fi
		done
		rm -f "$out/release.pub.der"
		[ "$signature" = true ] ||
			die "$sigfile does not verify with any pinned key (KYANITE_RELEASE_PUBKEYS in pins.sh; was the signing key rotated?)"
	fi
else
	warn "release $tag has no $sigfile: the checksum is not authenticated"
fi

# --- result --------------------------------------------------------------------
{
	echo "KYANITE_VERSION=$tag"
	echo "KYANITE_TARBALL=$out/$asset"
	echo "KYANITE_SHA256=$sha"
	echo "KYANITE_RELEASE_URL=$url"
	echo "KYANITE_PUBLISHED_AT=$published"
	echo "KYANITE_CHECKSUM_VERIFIED=$checksum"
	echo "KYANITE_SIGNATURE_VERIFIED=$signature"
} > "$out/release.env"
cat "$out/release.env"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
	while IFS='=' read -r k v; do
		k=${k#KYANITE_}
		echo "${k,,}=$v"
	done < "$out/release.env" >> "$GITHUB_OUTPUT"
fi
