# Linux packages

The Package workflow ([package.yml](../.github/workflows/package.yml)) builds an AppImage and a .deb and publishes nothing. Start it on GitHub under Actions → Package → Run workflow, or with `gh workflow run package.yml --ref <branch>`. It also runs on pull requests that change the packaging files. The files stay on the run's page for 7 days, as `clio-linux-packages`.

| File | Needs |
|---|---|
| `Clio_<version>_amd64.AppImage` | x86-64 and glibc 2.39 or newer: Ubuntu 24.04, Debian 13, Fedora 40, a current Arch. It carries its own WebKitGTK and GTK and uses the system's graphics drivers (`libEGL.so.1` and `libGLESv2.so.2`; Ubuntu's `libegl1` and `libgles2`). A desktop normally has both; without them Clio does not start or stops when it opens a dialog. Without FUSE, start it with `APPIMAGE_EXTRACT_AND_RUN=1`. |
| `Clio_<version>_amd64.deb` | The same systems of the Debian family. It uses the system's WebKitGTK 4.1 and GTK 3, which apt installs. |
| `ubuntu-packages.txt` | Goes wherever the AppImage goes: it says where the source of the Ubuntu libraries inside is. |

**The AppImage's WebKitGTK is only as new as its build.** System updates do not reach it, so a WebKitGTK security fix means a new Clio build. The .deb gets such fixes from the system.

Build the AppImage in CI only: one built on a newer system needs that system's glibc.

## Building the .deb locally

```sh
bun scripts/third-party-notices.ts
bun run tauri build --bundles deb --config src-tauri/tauri.package.conf.json
bash scripts/check-packages.sh src-tauri/target/release/bundle/deb/*.deb
```

`src-tauri/tauri.package.conf.json` is separate because Tauri stops when the notices folder it names does not exist. Packages call the program `clio`; `cargo build` still makes `tauri-app`.

## Licence notices

`scripts/third-party-notices.ts` writes `src-tauri/target/notices/`, which the packages install in `/usr/lib/Clio/licenses/`: Clio's licence, the Rust crates and standard library, the web code, PDF.js's fonts, CMaps and decoders, the dictionary (Open English WordNet, CC BY 4.0, and the Princeton WordNet licence), and `SOURCE.txt` with the exact commit. It stops when it finds no licence text for something in the build. For a new crate without a licence file, look up its licence and add it to `WITHOUT_FILE`.

## Checks

- `scripts/check-packages.sh` looks inside both files: names, menu entry, dependencies, notices, and which libraries the AppImage must and must not carry. It fails for a build with uncommitted changes.
- A second job runs the [app smoke test](../scripts/test-app-smoke.sh) on the AppImage, on a machine where WebKitGTK is not installed.
