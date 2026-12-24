# Linux packages

The Package workflow ([package.yml](../.github/workflows/package.yml)) builds an AppImage, a .deb and an Arch package and publishes nothing. Start it on GitHub under Actions → Package → Run workflow, or with `gh workflow run package.yml --ref <branch>`. It also runs on pull requests that change the packaging files. The files stay on the run's page for 7 days, as `clio-linux-packages` and `clio-arch-package`.

| File | Needs |
|---|---|
| `Clio_<version>_amd64.AppImage` | x86-64 and glibc 2.39 or newer: Ubuntu 24.04, Debian 13, Fedora 40, a current Arch. It carries its own WebKitGTK and GTK and uses the system's graphics drivers (`libEGL.so.1` and `libGLESv2.so.2`; Ubuntu's `libegl1` and `libgles2`). A desktop normally has both; without them Clio does not start or stops when it opens a dialog. Without FUSE, start it with `APPIMAGE_EXTRACT_AND_RUN=1`. |
| `Clio_<version>_amd64.deb` | The same systems of the Debian family. It uses the system's WebKitGTK 4.1 and GTK 3, which apt installs. |
| `clio-reader-bin-<version>-<release>-x86_64.pkg.tar.zst` | A current Arch. It holds the same program as the .deb and uses Arch's own WebKitGTK 4.1 and GTK 3, which pacman installs. |
| `ubuntu-packages.txt` | Goes wherever the AppImage goes: it says where the source of the Ubuntu libraries inside is. |

**The AppImage's WebKitGTK is only as new as its build.** System updates do not reach it, so a WebKitGTK security fix means a new Clio build. The .deb and the Arch package get such fixes from the system.

Build the AppImage in CI only: one built on a newer system needs that system's glibc.

## Building the .deb locally

```sh
bun scripts/third-party-notices.ts
bun run tauri build --bundles deb --config src-tauri/tauri.package.conf.json
bash scripts/check-packages.sh src-tauri/target/release/bundle/deb/*.deb
```

`src-tauri/tauri.package.conf.json` is separate because Tauri stops when the notices folder it names does not exist. Packages call the program `clio`; `cargo build` still makes `tauri-app`.

## The Arch package

```sh
bash scripts/build-arch-package.sh Clio_<version>_amd64.deb <output folder>
bash scripts/check-packages.sh Clio_<version>_amd64.deb <output folder>/*.pkg.tar.zst
```

The script needs an Arch system and an ordinary user. It installs and downloads nothing. It leaves the package, the `PKGBUILD` with the checksum filled in, and `.SRCINFO`. In git the checksum stays `@SHA256@`, so that a PKGBUILD nobody filled in does not build. The package file lists the packages installed where it was built (`.BUILDINFO`), so share the one from CI.

- **Why it repacks the .deb:** CI has already checked those files. Tauri's own `pacman` target needs newer Tauri crates than Clio's locked ones, and adds a media plugin that Clio does not use.
- **Why `clio-reader-bin`:** the AUR already has unrelated packages named `clio`, `clio-bin` and `clio-git`. `-bin` marks a package that carries a finished program. The command is still `clio`, so it conflicts with `clio` and `clio-git`, which install the same command.

For a release:

1. In `packaging/arch/PKGBUILD`, set `pkgver` to the new version and `pkgrel` back to 1.
2. Take the .deb from the release, not from a build of your own: the checksum must match the file that the PKGBUILD downloads.
3. Run the script on it.

The owner uploads the `PKGBUILD` and `.SRCINFO` to the AUR by hand. Nothing here does it.

## Licence notices

`scripts/third-party-notices.ts` writes `src-tauri/target/notices/`, which the packages install in `/usr/lib/Clio/licenses/`: Clio's licence, the Rust crates and standard library, the web code, PDF.js's fonts, CMaps and decoders, the dictionary (Open English WordNet, CC BY 4.0, and the Princeton WordNet licence), and `SOURCE.txt` with the exact commit. It stops when it finds no licence text for something in the build. For a new crate without a licence file, look up its licence and add it to `WITHOUT_FILE`.

## Checks

- `scripts/check-packages.sh` looks inside the files: names, menu entry, dependencies, notices, which libraries the AppImage must and must not carry, and whether the Arch package holds the .deb's program. It fails for a build with uncommitted changes.
- A second job runs the [app smoke test](../scripts/test-app-smoke.sh) on the AppImage, on a machine where WebKitGTK is not installed.
- A third job, in an Arch container, builds the Arch package, installs it with pacman, runs `namcap` and the app smoke test on it, and removes it. Arch changes daily, so this job can fail without a change to Clio; it prints the WebKitGTK and glibc versions it ran with.
