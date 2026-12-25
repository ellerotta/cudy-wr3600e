# Building and releases

What the parts are for, and which two ports they come from, is in
[How it works, and why](how-it-works.md).

## Building

On a Linux machine with bash, git, [podman](https://podman.io) and about 25 GB
free:

    ./build.sh

It runs five steps, and each also runs on its own:

1. `container`: a Debian 12 image with the build tools.
2. `fetch`: OpenWrt, both ports, the kernel and Broadcom's PHY firmware. Every
   source is pinned in `build.sh` by commit or sha256.
3. `prepare`: `openwrt/stage.sh` puts the target, packages, files and `.config`
   into the OpenWrt tree.
4. `world`: `make download` and `make`.
5. `images`: the three bootfs and the rootfs, into `work/out`.

Everything after `container` runs in the container as your user. Options, as
environment variables:

- `WORK=` the work directory, `JOBS=` the number of jobs, `PODMAN_STORAGE=`
  another place for podman's storage;
- `HZ=` the kernel's timer frequency: 100, 250, 300 or 1000. I tested 1000, the
  default;
- `APK_SIGNING_KEY_FILE=` a fixed package signing key (prime256v1, PEM).
  Without it every work tree makes its own.

`make` took 32 minutes on a 12-thread desktop with 10 jobs. The whole run took
about an hour and a half on GitHub's runner. Both were 25.12.6 builds.

The loader starts a bootfs of at most 3428352 bytes; the build checks that.
`tools/fit.ts` writes the bootfs layout and verifies it.

I compared two builds of one 25.12.6 commit. The bootfs was the same. The rootfs
differed in the package database, because LuCI's packages record their build
time, and in the signing key when none is passed.

## Broadcom binaries

The repository contains none. `build.sh fetch` downloads them: the Wi-Fi driver
(`wl.ko`, `hnd.ko`, `wlshared.ko`) from the 24.10 port's `v2026-09-17` release,
the PHY firmware from
[asuswrt-merlin.ng](https://github.com/RMerl/asuswrt-merlin.ng). The images in
a release therefore contain Broadcom's proprietary files.

## Tests

`bun test tools/` runs the tests of the installers, the update, the trial and the
start scripts, against a router made of files. There is no Python in this
repository: the tools are bash, shell on the router, and TypeScript for
[bun](https://bun.sh). The 25.12 port prepares the Wi-Fi driver with its own
Python scripts, in the container.

## Layout

    build.sh            container, fetch, prepare, world, images
    container/          the build container
    docs/               these pages
    openwrt/stage.sh    puts everything below into the OpenWrt tree
    openwrt/kernel/     the bcm6764 target, kernel configuration and my kernel patches
    openwrt/patches/    my patches to the 25.12 port
    openwrt/package/    Ethernet, WAN, button, boot state and Wi-Fi start packages
    openwrt/files/      files for the image: boot hooks, trial, update, migration, LuCI banner
    openwrt/fstools/    patches that make the reset work on this flash layout
    openwrt/luci/       the note about the trial on LuCI's flash page
    openwrt/port66-6.12.patch
                        changes to the 24.10 port's wired drivers
    dts/                the device trees
    tools/              installers, bootfs and manifest tools, tests
    scripts/            release.sh (pack and sign), scrub-check.sh (run before every push)
    keys/               ota.pub, the release signing key
    .github/            the build and release workflow

## Releases

`.github/workflows/build.yml` runs the checks on every pull request. On a `v*`
tag, or when started by hand, it also builds the image, packs it with
`scripts/release.sh` and signs it. Only a tag makes a GitHub release.

To cut a release: add a `## v25.12.7-N` section to `CHANGELOG.md`, commit, tag
`v25.12.7-N` and push the tag. The first part must be the OpenWrt release in
`build.sh`. A tag without a changelog section or without the signing key fails.
A build without a tag is called `25.12.7-dev.<commit>`.

A release has these files:

    cudy-wr3600-sysupgrade-25.12.7-1.tar  everything in one file, for all three boards
    cudy-wr3600-bootfs-r77.itb            kernel and device tree, WR3600
    cudy-wr3600-bootfs-r69.itb            kernel and device tree, WR3600H
    cudy-wr3600-bootfs-r82.itb            kernel and device tree, WR3600E
    cudy-wr3600-rootfs.sq                 the root filesystem
    install-on-router.sh                  the installer that runs on the factory firmware
    manifest.json, manifest.json.sig      list of the files with sizes and sha256, signed
    SHA256SUMS                            checksums

`manifest.json` also has the version, the boards, the pinned sources in `base`,
the commit in `source` and the changelog section. `format` is 3. The version is
the same as in `/etc/cudy-release` on the router.

### Checking a release

The signature is in OpenWrt's usign format, by the key
[keys/ota.pub](../keys/ota.pub), fingerprint `8b32087e101bbdc0`:

    usign -V -m manifest.json -p keys/ota.pub -x manifest.json.sig

**The router does not check this signature.** The installers only check the
checksums inside the tar, which catches a damaged download but not a forged
one. If you want to be sure, verify the manifest and compare the tar's sha256
with it.
