# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 StringManolo
# Inputs of the Kyanite image (build.sh), sourced. Unlike Alpine's and
# Debian's root file systems, Kyanite's is not pinned to a version: the
# image is built from the latest release of KYANITE_REPOSITORY, so a new
# release needs no change here. tools/fetch-release.sh finds that release,
# downloads KYANITE_ASSET and verifies it; build.sh gets the file in
# KYANITE_TARBALL (and says so if it is missing: it never downloads one
# itself). KYANITE_VERSION is the release's tag; build.sh reads the real
# one out of the tarball's /etc/os-release, and fails if the two differ.
KYANITE_REPOSITORY=StringManolo/Kyanite
KYANITE_ASSET=kyanite-rootfs-aarch64.tar.xz
KYANITE_VERSION="${KYANITE_VERSION:-latest}"
# Ed25519 public keys (64 hex digits, space separated: several while a key
# is rotated) that sign Kyanite's releases: the signature of the .sha256
# file (the release's .sha256.sig). Pinned here, not read from the release,
# so that the check authenticates the asset: a key that came in the same
# download could be an attacker's. They are in Kyanite's
# rootfs-overlay/etc/kpkg/kyanite-release.pub. A release signed with
# another key fails the build until the new key is added here.
# KYANITE_RELEASE_PUBKEYS in the environment replaces them.
KYANITE_RELEASE_PUBKEYS="${KYANITE_RELEASE_PUBKEYS:-41895d7e2d05cf7a915fe68f030afda374fd5895cd10491b0992d4ee2561d6b4}"
