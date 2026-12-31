# Building Clio from source

To install a finished package instead, see [Install](../README.md#install). To build the packages themselves, see [Linux packages](packaging.md).

## What you need

On Arch Linux, install the system libraries [Tauri needs](https://v2.tauri.app/start/prerequisites/):

```sh
sudo pacman -Syu --needed base-devel git curl unzip openssl webkit2gtk-4.1 \
  appmenu-gtk-module libappindicator-gtk3 librsvg xdotool
```

On Ubuntu 24.04, the packages CI installs are listed in [verify.yml](../.github/workflows/verify.yml).

You also need a stable [Rust toolchain](https://rustup.rs) and [Bun](https://bun.sh) (CI uses 1.3.14).

## Run it

```sh
git clone https://github.com/TodScissorhands/clio.git
cd clio
bun install --frozen-lockfile
bun run tauri dev
```

`tauri dev` starts the development server itself. The first run compiles the Rust side and takes a while.

For an optimised build without packaging:

```sh
bun run tauri build --no-bundle
./src-tauri/target/release/clio
```

## Check a change

```sh
bun run typecheck
bun run build
cargo test --manifest-path src-tauri/Cargo.toml
```

The interface tests need WebKitGTK and a virtual display. Do not run a bare `bun test`; follow [AGENTS.md](../AGENTS.md#implementation-and-verification) and the [local test prerequisites](foliate-integration-acceptance.md#local-verification-prerequisites).
