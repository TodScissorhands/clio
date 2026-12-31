#!/usr/bin/env bash
# Prints the release notes of a version: its section of CHANGELOG.md, then
# packaging/release-notes.md. Stops first if a file names another version.
#
#   bash scripts/release-notes.sh 0.1.0
set -euo pipefail

(( $# == 1 )) || { echo "Usage: bash scripts/release-notes.sh VERSION" >&2; exit 2; }
version=$1
# An Arch pkgver cannot hold a hyphen, so there is no 0.2.0-rc.1.
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Not a version like 0.1.0: $version" >&2; exit 2; }
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

failures=0
names() { # FILE VERSION_FOUND
  [[ "$2" == "$version" ]] || { echo "$1 has version '$2', not $version." >&2; failures=$((failures + 1)); }
}
json() { sed -nE 's/^  "version": "([^"]+)",?$/\1/p' "$1"; }
names package.json "$(json package.json)"
names src-tauri/tauri.conf.json "$(json src-tauri/tauri.conf.json)"
names src-tauri/Cargo.toml "$(sed -nE '/^\[package\]/,/^\[lib\]/s/^version = "(.+)"$/\1/p' src-tauri/Cargo.toml)"
names src-tauri/Cargo.lock "$(sed -nE '/^name = "tauri-app"$/{n;s/^version = "(.+)"$/\1/p}' src-tauri/Cargo.lock)"
names packaging/arch/PKGBUILD "$(sed -n 's/^pkgver=//p' packaging/arch/PKGBUILD)"
# The notes name the Arch package's file, which ends in the pkgrel.
[[ "$(sed -n 's/^pkgrel=//p' packaging/arch/PKGBUILD)" == 1 ]] || { echo "packaging/arch/PKGBUILD needs pkgrel=1 for a release." >&2; failures=$((failures + 1)); }

section=$(awk -v heading="## $version" '$0 == heading { on = 1; next } /^## / { on = 0 } on' CHANGELOG.md)
[[ -n "${section//[[:space:]]/}" ]] || { echo "CHANGELOG.md has no section '## $version'." >&2; failures=$((failures + 1)); }
(( failures == 0 )) || exit 1

# The command substitution dropped the blank lines at the section's end.
printf '%s\n\n' "${section#$'\n'}"
sed "s/@VERSION@/$version/g" packaging/release-notes.md
