## Install

All files are for x86-64 Linux.

**AppImage**: one file, nothing to install.

```sh
chmod +x Clio_@VERSION@_amd64.AppImage
./Clio_@VERSION@_amd64.AppImage
```

- It needs glibc 2.39 or newer: Ubuntu 24.04, Debian 13, Fedora 40, a current Arch, or later.
- It takes `libEGL.so.1` and `libGLESv2.so.2` from your system's graphics drivers. A desktop normally has both. If Clio does not start, or stops when it opens a dialog, install them (on Ubuntu and Debian: `libegl1` and `libgles2`).
- Without FUSE, start it with `env APPIMAGE_EXTRACT_AND_RUN=1 ./Clio_@VERSION@_amd64.AppImage`.
- It carries its own WebKitGTK, which your system's updates do not reach. Security fixes for it come with a new Clio release, so prefer the packages below where they fit.

**Ubuntu 24.04, Debian 13 or later**

```sh
sudo apt install ./Clio_@VERSION@_amd64.deb
```

**Arch Linux**

```sh
sudo pacman -U ./clio-reader-bin-@VERSION@-1-x86_64.pkg.tar.zst
```

## The other files

- `SHA256SUMS`: check your download with `sha256sum --check --ignore-missing SHA256SUMS`.
- `ubuntu-packages.txt`: the Ubuntu libraries inside the AppImage and where their source is.
- `clio-reader-bin-@VERSION@-aur.tar.gz`: the `PKGBUILD` and `.SRCINFO` of the Arch package.

Clio is free software under the GNU Affero General Public License, version 3 only. The source of this release is the "Source code" archive below; the notices of the work it builds on are installed with it, in `/usr/lib/Clio/licenses/`.
