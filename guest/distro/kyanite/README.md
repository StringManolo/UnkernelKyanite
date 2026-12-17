<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
<!-- Copyright (C) 2026 StringManolo -->
# Kyanite image

The unkernel image of [Kyanite Linux](https://github.com/StringManolo/Kyanite):
the aarch64 root file system of Kyanite's **latest release**
(`kyanite-rootfs-aarch64.tar.xz`), as Kyanite builds it, plus the few files
unkernel needs. Nothing of Kyanite's is stored here, and a new Kyanite release
needs no change here: rebuild.

Kyanite's own parts are kept: `/sbin/init` (`kyanite-init`), `/bin/sh` and
`/usr/bin/sh` (links to it, which hand scripts and interactive shells to
Brush), `/bin/brush`, `/usr/bin/coreutils`, `kpkg` and the Debian glibc
userland.

## What is added (`rootfs/`)

| Path | What |
| --- | --- |
| `/usr/local/sbin/kw-init` | PID 1 under unkernel: the base's busybox init (`/run/kw-lower/bin/busybox init`), as the Alpine image does. `kyanite-init` is not PID 1 here, so `main.rs` stays untouched. No Brush or bash needed to boot. |
| `/etc/inittab` | The kw layer's `rc`, `welcome` and `net background`; the console login on `hvc0` (`kwbox tty login`, which runs root's shell from `/etc/passwd`: Brush); `kwbox tty serve` (respawned, after DHCP, through `kw-tty-serve`); the layer's `shutdown`. |
| `/usr/local/sbin/{poweroff,halt,reboot}` | Signal busybox init (SIGUSR2, SIGUSR1, SIGTERM) after leaving the action in `/run/kw-shutdown`, which `/usr/lib/kw/shutdown` reads. |
| `/usr/local/libexec/kw-tty-serve` | Waits for the network, then runs `kwbox tty serve`. |

`install_common` adds `glimmer`, `/usr/lib/kw-distro` and `/usr/lib/kw-image`;
the build creates `/run`. There is no `user` account (Kyanite has root only),
so the console and the sessions run as root.

`build.sh` stops if the tarball is not an aarch64 Kyanite root, if `/bin/sh`
is no longer a link to `/sbin/init`, if root's shell is not Brush, or if
Kyanite ever ships a path that `rootfs/` would overwrite.

## Build

```sh
# download and verify the latest release (needs curl, jq, openssl, python3)
guest/distro/kyanite/tools/fetch-release.sh /tmp/kyanite-release
. /tmp/kyanite-release/release.env           # KYANITE_TARBALL, KYANITE_VERSION, ...

# build the image (needs zig 0.16, python3, zstd, patch, xz, node for the index)
export KYANITE_TARBALL KYANITE_VERSION
KW_DISTRO_FORMATS=erofs guest/build.sh distro kyanite   # vendor/build/distro/kyanite.erofs

guest/distro/kyanite/tools/validate-image.sh vendor/build/distro/kyanite.erofs vendor/build/distro/kyanite.id
guest/distro/kyanite/tools/write-metadata.sh /tmp/kyanite-release/release.env \
  vendor/build/distro/kyanite.erofs vendor/build/distro/kyanite.id vendor/build/distro/kyanite.json
```

A plain `guest/build.sh distro` does not build Kyanite (`explicit-only`): its
input is not pinned, so it needs `KYANITE_TARBALL`.

## Verifying the release

`fetch-release.sh` takes only the release GitHub calls the latest (no
fallback to an older one), checks the size, GitHub's digest and the release's
`.sha256` against the download, and verifies the `.sha256.sig` Ed25519
signature with the key pinned in `pins.sh` (Kyanite's
`rootfs-overlay/etc/kpkg/kyanite-release.pub`). A release that lacks the
checksum or the signature is used with a warning and reported as not verified
in the metadata; one whose checksum or signature is wrong fails.

## Workflow

`.github/workflows/generate-unkernel-rootfs.yml` (manual, and Mondays 03:17
UTC) runs the steps above and uploads `kyanite.erofs`, `kyanite.json`,
`kyanite.id` and the release's `.sha256` as the artifact
`kyanite-unkernel-rootfs-<release>`. To rebuild when Kyanite publishes, enable
the `repository_dispatch` block in it and send `event_type=kyanite-release`
from Kyanite's release workflow.

## Not checked by the build

The build cannot boot the image. Boot it with a base bundle (`kernel/build.sh
base`, `node js/cli.ts`, or the web page) and, to lay the image out for its
boot, record `boot-files` (`KW_DISTRO_TRACE=1 guest/build.sh distro kyanite`).

## Deploying the web page

`.github/workflows/deploy-web.yml` (*Deploy Kyanite Web to Netlify*, run by hand) builds the
image with the workflow above, builds the page around it, deploys it to Netlify and then
checks the site (cross-origin isolation headers and a `Range` read of the image).

Repository settings it uses:

| Name | Kind | Meaning |
| --- | --- | --- |
| `NETLIFY_AUTH_TOKEN` | secret | Netlify access token |
| `NETLIFY_SITE_ID` | secret | ID of the Netlify site |
| `KW_WISP` | variable, optional | Your Wisp relay, for example `wss://wisp.example.com/` (see [wisp-worker](../../../wisp-worker/README.md)). Without it the demo has no internet access |

Inputs:

* `kernel_source`: the kernel (`unkernel.wasm`) is not built by this workflow. `upstream`
  (default) takes it from the latest release of `pithings/unkernel`; `fork` takes it from this
  repository's latest release (run the Release workflow first).
* `allow_abi_mismatch`: deploy even if the kernel's ABI differs from this checkout's. Risky.

The *Test Wisp relay* workflow (`test-wisp.yml`) checks a deployed relay from a GitHub runner.
