#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 StringManolo
# The Kyanite distro image: vendor/build/distro/kyanite.erofs (and .ext4,
# guest/lib/image.sh), the read-only root that the base initramfs mounts
# under the root overlay: the aarch64 root file system of a Kyanite release
# (https://github.com/StringManolo/Kyanite, kyanite-rootfs-aarch64.tar.xz) as
# Kyanite builds it, with only the files unkernel needs added. The kw guest
# tools and the runtime its init calls (/usr/lib/kw/) come from the base's
# kw layer. The files unkernel adds are in rootfs/, at their installed
# paths (guest/lib/stage.sh: install_tree); nothing of Kyanite's is
# replaced or deleted (the build fails if it ever ships one of these paths).
#
#   KYANITE_TARBALL=FILE guest/build.sh distro kyanite
#
# The tarball is the release's asset, downloaded and verified by
# tools/fetch-release.sh: this build never fetches one (no version is
# pinned, pins.sh), and without KYANITE_TARBALL it says so and stops.
# guest/build.sh leaves this distro out of a plain `distro` (explicit-only).
#
#   /sbin/init                kyanite-init, Kyanite's PID 1 (Rust, musl), as
#                             it is. Not PID 1 here, but /bin/sh and
#                             /usr/bin/sh are links to it, and it hands the
#                             interactive shells and scripts that run through
#                             them over to Brush, so Kyanite's scripts work
#   /usr/local/sbin/kw-init   PID 1 under unkernel (the base execs it before
#                             /sbin/init): busybox init of the base
#                             (/run/kw-lower/bin/busybox) with /etc/inittab,
#                             as in the Alpine image; no Brush, no bash
#   /etc/inittab              the kw layer's rc, welcome and net (DHCP in the
#                             background), a login shell on hvc0 (kwbox tty
#                             login) and kwbox tty serve (respawned, after
#                             DHCP, through /usr/local/libexec/kw-tty-serve),
#                             the layer's shutdown
#   /usr/local/sbin/poweroff, halt, reboot
#                             send the signal busybox init takes and leave the
#                             action in /run/kw-shutdown for the layer's
#                             shutdown
#   /bin/brush, /usr/bin/kpkg, /usr/bin/coreutils, glibc
#                             Kyanite's, as released
#   /run                      the mount point the base moves its /run to
#                             (Kyanite's tarball has none)
#   /usr/lib/kw-distro        "kyanite"
#   /usr/lib/kw-image         kyanite-<release>-<hash of the tree>
#   /usr/bin/glimmer          install_common's, as in every image
#
# There is no unkernel user: install_user needs /etc/shadow, groups and a
# sudo that Kyanite does not have, and Kyanite's account is root's, with
# Brush (/etc/passwd), so kwtty's console and sessions run as root, as it
# does for an image without a user (Alpine without doas). install_readme
# writes the user's home README, so it is not called either.
#
# No boot-files (guest/lib/image.sh): recording them needs the base bundle
# (kernel/build.sh base; KW_DISTRO_TRACE=1 guest/build.sh distro kyanite).
# Without them an image of at most KW_PREFETCH_WHOLE_MAX bytes is fetched
# whole, and a larger one is read lazily.
set -euo pipefail

. "$(dirname "$0")/../../lib/env.sh"   # root, build, guest, dl, cc_guest
. "$guest/lib/stage.sh"                # distro_unpack, install_tree, install_common
. "$guest/lib/image.sh"                # distro_images, distro_out
. "$guest/distro/kyanite/pins.sh"      # KYANITE_*
umask 022
here="$guest/distro/kyanite"

die() { echo "kyanite: $*" >&2; exit 1; }

# --- the input ---------------------------------------------------------------------
[ -n "${KYANITE_TARBALL:-}" ] ||
	die "KYANITE_TARBALL is not set: it names the release's $KYANITE_ASSET (guest/distro/kyanite/tools/fetch-release.sh downloads and verifies it)"
[ -f "$KYANITE_TARBALL" ] && [ -s "$KYANITE_TARBALL" ] || die "KYANITE_TARBALL=$KYANITE_TARBALL is not a file, or it is empty"
KYANITE_TARBALL="$(realpath "$KYANITE_TARBALL")"

distro_unpack kyanite KYANITE   # $stage, $KYANITE_TARBALL

# --- the tarball is what this build expects ---------------------------------------
# An aarch64 rootfs of Kyanite and nothing else: a wrong asset (another
# architecture, a tarball with a parent directory) fails here and not at boot.
elf_aarch64() { # FILE: a 64-bit little-endian ELF whose machine is AArch64
	[ "$(od -An -tx1 -N6 "$1" | tr -d ' \n')" = 7f454c460201 ] &&
		[ "$(od -An -tx1 -j18 -N2 "$1" | tr -d ' \n')" = b700 ]
}
for f in sbin/init bin/brush usr/bin/kpkg usr/bin/coreutils; do
	[ -f "$stage/$f" ] && [ ! -L "$stage/$f" ] && [ -x "$stage/$f" ] ||
		die "$KYANITE_TARBALL has no executable /$f (a Kyanite root file system has: is there a parent directory in the tarball?)"
	elf_aarch64 "$stage/$f" || die "/$f is not an aarch64 ELF executable (the wrong architecture?)"
done
[ -e "$stage/lib/ld-linux-aarch64.so.1" ] || die "no /lib/ld-linux-aarch64.so.1: not an aarch64 Kyanite root file system"
for l in bin/sh usr/bin/sh; do
	[ -L "$stage/$l" ] && [ "$(readlink "$stage/$l")" = /sbin/init ] ||
		die "/$l is not a link to /sbin/init (kyanite-init's shell passthrough: upstream changed?)"
done
grep -qx 'root:x:0:0:root:/root:/bin/brush' "$stage/etc/passwd" ||
	die "/etc/passwd has no root with /bin/brush as its shell (upstream changed? the console's shell comes from it)"

# The release: Kyanite writes it to /etc/os-release (VERSION="v0.6.1"). It
# names the image; KYANITE_VERSION (the release's tag, from fetch-release.sh)
# must agree, or the file is not that release's.
version=$(awk -F= '$1 == "VERSION" { v = substr($0, 9); gsub(/^"|"$/, "", v); print v; exit }' "$stage/etc/os-release")
[[ $version =~ ^v?[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$ ]] || die "/etc/os-release has no usable VERSION (got '$version')"
if [ "$KYANITE_VERSION" != latest ] && [ "$KYANITE_VERSION" != "$version" ]; then
	die "the release is $KYANITE_VERSION but $KYANITE_TARBALL is Kyanite $version"
fi
echo "kyanite: release $version"

# --- unkernel's files ----------------------------------------------------------------
# Only new files: a path that Kyanite ships would be overwritten silently,
# so it stops the build (and the Kyanite change is looked at).
while IFS= read -r -d '' f; do
	[ ! -e "$stage/$f" ] && [ ! -L "$stage/$f" ] ||
		die "Kyanite $version already has /$f, which rootfs/ would overwrite: look at what changed upstream"
done < <(cd "$here/rootfs" && find . \( -type f -o -type l \) -printf '%P\0')
# The mount point the base moves its /run to (pivot_root, guest/base/initramfs/init).
mkdir -p "$stage/run"
install_tree "$here/rootfs" "$stage"
install_common "$stage"

distro_images kyanite "$stage" "$KYANITE_TARBALL" "kyanite-${version#v}"
