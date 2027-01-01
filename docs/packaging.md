# Linux packages

The Package workflow ([package.yml](../.github/workflows/package.yml)) builds an AppImage, a .deb and an Arch package and publishes nothing. For a version tag the Release workflow ([release.yml](../.github/workflows/release.yml)) runs it and puts the files in a draft release ([below](#making-a-release)). To build without a release, start Package on GitHub under Actions → Package → Run workflow, or with `gh workflow run package.yml --ref <branch>`. It also runs on pull requests that change the packaging files. The files stay on the run's page for 7 days, as `clio-linux-packages` and `clio-arch-package`.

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

## Making a release

Only the owner does this. The workflow never publishes: it stops at a draft that nobody else can see.

1. **Version.** For any version after 0.1.0, set it in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (then run `cargo check --manifest-path src-tauri/Cargo.toml`, which updates `Cargo.lock`) and `packaging/arch/PKGBUILD` (`pkgver`, with `pkgrel` back to 1). Give it a `## <version>` section in [CHANGELOG.md](../CHANGELOG.md). `bash scripts/release-notes.sh <version>` checks all of it and prints the release notes. Versions are plain, like 0.1.0: Arch does not allow the hyphen of 0.2.0-rc.1.
2. **Merge**, and wait until Verify has passed on `master`.
3. **Tag** that commit:

   ```sh
   git fetch origin
   git tag -a v0.1.0 origin/master -m "Clio 0.1.0"
   git push origin v0.1.0
   ```

4. **Wait for the Release workflow.** It requires a commit of `master` that passed Verify, builds and drives the packages, and creates a draft with them, `SHA256SUMS`, the notes and the AUR files.
5. **Try the draft's files**, not a build of your own, and read the notes. They are under [Releases](https://github.com/TodScissorhands/clio/releases), visible to you only.
6. **Publish**: open the draft, Edit, Publish release.

If something is wrong before step 6, delete the draft and the tag (`git push origin :refs/tags/v0.1.0`, `git tag -d v0.1.0`), fix it on `master` and start again at step 3. After step 6, make a new version instead: people and the PKGBUILD rely on the published files staying the same.

### The AUR

After publishing, because the PKGBUILD downloads the .deb from the published release. It needs an AUR account with an SSH key. On 2026-12-22 the AUR took [no new accounts](https://linuxundich.de/en/arch-linux-aur-registration-closed/) and gave no date; existing accounts worked. Until then Arch users install the package file from the release.

In an empty folder, with `clio-reader-bin-0.1.0-aur.tar.gz` from the release in it:

```sh
git -c init.defaultBranch=master clone ssh://aur@aur.archlinux.org/clio-reader-bin.git
tar -xzf clio-reader-bin-0.1.0-aur.tar.gz -C clio-reader-bin
cd clio-reader-bin
makepkg --cleanbuild
git add PKGBUILD .SRCINFO
git commit -m "Clio 0.1.0"
git push origin master
```

`makepkg` downloads the .deb and checks its checksum, so it shows that the package builds for others. Do not add the files it leaves behind.

## Licence notices

`scripts/third-party-notices.ts` writes `src-tauri/target/notices/`, which the packages install in `/usr/lib/Clio/licenses/`: Clio's licence, the Rust crates and standard library, the web code, PDF.js's fonts, CMaps and decoders, the dictionary (Open English WordNet, CC BY 4.0, and the Princeton WordNet licence), and `SOURCE.txt` with the exact commit. It stops when it finds no licence text for something in the build. For a new crate without a licence file, look up its licence and add it to `WITHOUT_FILE`.

## Checks

- `scripts/check-packages.sh` looks inside the files: names, menu entry, dependencies, notices, which libraries the AppImage must and must not carry, and whether the Arch package holds the .deb's program. It fails for a build with uncommitted changes.
- A second job runs the [app smoke test](../scripts/test-app-smoke.sh) on the AppImage, on a machine where WebKitGTK is not installed.
- A third job, in a Debian 13 container, installs the .deb with apt, runs the app smoke test on it, and removes it. It leaves out the packages apt only recommends, so a missing dependency shows.
- A fourth job, in an Arch container, builds the Arch package, installs it with pacman, runs `namcap` and the app smoke test on it, and removes it. Arch changes daily, so this job can fail without a change to Clio; it prints the WebKitGTK and glibc versions it ran with.
