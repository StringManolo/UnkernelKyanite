#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 StringManolo
# Check a built Kyanite image, beyond "the build exited 0":
#
#   guest/distro/kyanite/tools/validate-image.sh IMAGE.erofs [IMAGE.id]
#
# - the file exists, is not empty, and is an EROFS image (magic) whose
#   volume label is kwroot;
# - it carries the KWDISTRO header guest/lib/image.sh writes (magic, version,
#   a prefetch hint that fits the image), and fsck.erofs accepts the file
#   system behind it;
# - the tree holds unkernel's files (kw-init, inittab, poweroff, halt, reboot,
#   kw-tty-serve, glimmer, kw-distro, kw-image) with the right modes, and
#   Kyanite's own (/sbin/init, /bin/brush, kpkg, coreutils, glibc loader) as
#   aarch64 ELF files, /bin/sh and /usr/bin/sh still links to /sbin/init, and
#   /etc/passwd still gives root Brush;
# - /usr/lib/kw-distro says kyanite, and /usr/lib/kw-image is IMAGE.id's.
# The tools are the repository's own (vendor/toolchain/erofs-utils,
# guest/tools/erofs-utils.sh), or on PATH. Exit status 0 only if every check
# holds; each failure is listed.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="$(cd "$here/../../.." && pwd)"
img=${1:-}; idfile=${2:-}
[ -n "$img" ] && [ $# -le 2 ] || { echo "usage: validate-image.sh IMAGE.erofs [IMAGE.id]" >&2; exit 2; }
tc="${KW_TOOLCHAIN:-$root/vendor/toolchain}/erofs-utils/bin"
fsck="$tc/fsck.erofs"
[ -x "$fsck" ] || fsck=$(command -v fsck.erofs || true)

bad=0
fail() { echo "validate: FAIL: $*" >&2; bad=1; }
ok() { echo "validate: ok: $*"; }
[ -n "$fsck" ] || { echo "validate: need fsck.erofs (guest/tools/erofs-utils.sh builds it)" >&2; exit 2; }

[ -f "$img" ] || { echo "validate: FAIL: $img does not exist" >&2; exit 1; }
size=$(stat -c %s "$img")
[ "$size" -gt 0 ] || { echo "validate: FAIL: $img is empty" >&2; exit 1; }
ok "$img: $size bytes"

# --- the KWDISTRO header (guest/lib/image.sh, js/core/distro.ts) and the EROFS ---
# The header is in the first 1024 bytes of the EROFS image, which erofs leaves
# unused (its superblock is at 1024), so the file is one image, no offset.
hdr=$(python3 -I - "$img" "${idfile:-}" <<'EOF2'
import struct, sys
img, idfile = sys.argv[1], sys.argv[2]
b = open(img, "rb").read(4096)
size = __import__("os").path.getsize(img)
errs = []
if b[:8] != b"KWDISTRO":
    print("FAIL no KWDISTRO magic at the start"); sys.exit(0)
ver, hlen, hsize, prefetch, distro, image = struct.unpack_from("<IIQQ32s64s", b, 8)
distro = distro.rstrip(b"\0").decode(); image = image.rstrip(b"\0").decode()
if ver != 1: errs.append("version %d, not 1" % ver)
if hlen not in (128, 136): errs.append("header length %d" % hlen)
if hsize != size: errs.append("header says %d bytes, the file has %d" % (hsize, size))
if prefetch > size: errs.append("prefetch %d is past the end" % prefetch)
if distro != "kyanite": errs.append("distro name %r" % distro)
if not image.startswith("kyanite-"): errs.append("image id %r" % image)
if idfile and image != open(idfile).read().strip(): errs.append("image id %r is not %s's" % (image, idfile))
if struct.unpack_from("<I", b, 1024)[0] != 0xE0F5E1E2: errs.append("no EROFS magic at 1024")
if errs: print("FAIL " + "; ".join(errs))
else: print("OK version=%d prefetch=%d of %d image=%s" % (ver, prefetch, size, image))
EOF2
)
case $hdr in
OK*) ok "KWDISTRO header and EROFS magic ($hdr)" ;;
*) fail "header: ${hdr#FAIL }" ;;
esac

# The volume label: 16 bytes at 64 of the superblock (at 1024; dump.erofs -s
# of this erofs-utils does not print it).
label=$(python3 -I - "$img" <<'EOF3'
import sys
f = open(sys.argv[1], "rb"); f.seek(1024 + 64)
print(f.read(16).split(b"\0")[0].decode("ascii", "replace"))
EOF3
)
[ "$label" = kwroot ] && ok "volume label kwroot" || fail "volume label is '$label', not kwroot"
"$fsck" "$img" >/dev/null 2>&1 && ok "fsck.erofs accepts the file system" || fail "fsck.erofs rejects $img"

# --- the tree -----------------------------------------------------------------
tmp=$(mktemp -d "${TMPDIR:-/tmp}/kyanite-validate.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/tree"
if ! "$fsck" --extract="$tmp/tree" "$img" >"$tmp/extract.log" 2>&1; then
	fail "cannot extract $img: $(tail -3 "$tmp/extract.log")"
	exit 1
fi
t="$tmp/tree"

elf_aarch64() { [ "$(od -An -tx1 -N6 "$1" | tr -d ' \n')" = 7f454c460201 ] && [ "$(od -An -tx1 -j18 -N2 "$1" | tr -d ' \n')" = b700 ]; }
has_exec() { # PATH: a regular, executable file
	[ -f "$t/$1" ] && [ ! -L "$t/$1" ] && [ -x "$t/$1" ] && ok "/$1 is an executable file" || fail "/$1 is not an executable file"
}
has_elf() { has_exec "$1"; elf_aarch64 "$t/$1" 2>/dev/null && ok "/$1 is an aarch64 ELF" || fail "/$1 is not an aarch64 ELF"; }
has_link() { # PATH TARGET
	[ -L "$t/$1" ] && [ "$(readlink "$t/$1")" = "$2" ] && ok "/$1 -> $2" || fail "/$1 is not a link to $2 (it is '$(readlink "$t/$1" 2>/dev/null || echo missing)')"
}

# unkernel's files
for f in usr/local/sbin/kw-init usr/local/sbin/poweroff usr/local/sbin/halt usr/local/sbin/reboot usr/local/libexec/kw-tty-serve usr/local/libexec/kw-welcome; do
	has_exec "$f"
	[ "$(head -c 2 "$t/$f")" = '#!' ] && head -1 "$t/$f" | grep -q '^#!/run/kw-lower/bin/busybox sh$' || fail "/$f has no #!/run/kw-lower/bin/busybox sh line"
done
grep -q '^::sysinit:/usr/lib/kw/rc$' "$t/etc/inittab" && grep -q '^hvc0::respawn:/usr/bin/kwbox tty login$' "$t/etc/inittab" &&
	grep -q '^::shutdown:/usr/lib/kw/shutdown$' "$t/etc/inittab" && ok "/etc/inittab: rc, hvc0 login, shutdown" || fail "/etc/inittab lacks the kw rc, hvc0 login or shutdown lines"
has_elf usr/bin/glimmer
for f in usr/lib/kw-distro usr/lib/kw-image; do [ -f "$t/$f" ] && ok "/$f exists" || fail "/$f is missing"; done
[ "$(cat "$t/usr/lib/kw-distro" 2>/dev/null)" = kyanite ] && ok "/usr/lib/kw-distro says kyanite" || fail "/usr/lib/kw-distro is not kyanite"
if [ -n "$idfile" ]; then
	[ "$(cat "$t/usr/lib/kw-image" 2>/dev/null)" = "$(cat "$idfile" 2>/dev/null)" ] && ok "/usr/lib/kw-image is $(cat "$idfile")" || fail "/usr/lib/kw-image does not match $idfile"
fi
[ -d "$t/run" ] && ok "/run exists (the base's pivot target)" || fail "/run is missing"

# Kyanite's own
has_elf sbin/init
has_elf bin/brush
has_elf usr/bin/kpkg
has_elf usr/bin/coreutils
[ -e "$t/lib/ld-linux-aarch64.so.1" ] && ok "glibc loader present" || fail "no /lib/ld-linux-aarch64.so.1"
has_link bin/sh /sbin/init
has_link usr/bin/sh /sbin/init
grep -qx 'root:x:0:0:root:/root:/bin/brush' "$t/etc/passwd" && ok "root still has /bin/brush" || fail "root's shell in /etc/passwd is not /bin/brush"
grep -q '^NAME=.*Kyanite' "$t/etc/os-release" 2>/dev/null && ok "/etc/os-release is Kyanite's" || fail "/etc/os-release is not Kyanite's"

if [ $bad = 0 ]; then echo "validate: $img is a good Kyanite image"; else echo "validate: $img FAILED validation" >&2; fi
exit $bad
