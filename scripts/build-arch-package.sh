#!/usr/bin/env bash
# Repacks Clio's .deb as an Arch package. Installs and downloads nothing.
#
#   bash scripts/build-arch-package.sh DEB OUTPUT_FOLDER [--nodeps]
#
# Leaves the package, the PKGBUILD with the .deb's checksum and .SRCINFO in
# OUTPUT_FOLDER. With --nodeps, makepkg does not ask for Clio's dependencies.
set -euo pipefail

usage() { echo "Usage: bash scripts/build-arch-package.sh DEB OUTPUT_FOLDER [--nodeps]" >&2; exit 2; }
(( $# == 2 || $# == 3 )) || usage
options=(--nosign)
if (( $# == 3 )); then [[ "$3" == --nodeps ]] || usage; options+=(--nodeps); fi
(( EUID != 0 )) || { echo "makepkg refuses to run as root. Run this as an ordinary user." >&2; exit 1; }
for tool in makepkg bsdtar sha256sum; do
  command -v "$tool" >/dev/null || { echo "build-arch-package.sh requires $tool." >&2; exit 1; }
done
[[ -f "$1" ]] || { echo "No such file: $1" >&2; exit 2; }
deb=$(realpath -- "$1")
mkdir -p -- "$2"
output=$(realpath -- "$2")
pkgbuild=$(realpath -- "$(dirname -- "${BASH_SOURCE[0]}")/../packaging/arch/PKGBUILD")

work=$(mktemp -d "${TMPDIR:-/tmp}/clio-arch.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

bsdtar -xOf "$deb" 'control.tar.*' > "$work/control.tar"
version=$(bsdtar -xOf "$work/control.tar" '*control' | sed -n 's/^Version: *//p')
pkgver=$(sed -n 's/^pkgver=//p' "$pkgbuild")
[[ -n "$version" && "$version" == "$pkgver" ]] || {
  echo "The .deb is version '$version', but packaging/arch/PKGBUILD says pkgver=$pkgver." >&2
  exit 1
}

# makepkg takes a source that lies next to the PKGBUILD instead of downloading it.
mkdir -- "$work/build" "$work/packages"
cp -- "$deb" "$work/build/Clio_${pkgver}_amd64.deb"
checksum=$(sha256sum < "$deb" | cut -d' ' -f1)
sed "s/@SHA256@/$checksum/" "$pkgbuild" > "$work/build/PKGBUILD"
grep -qF "sha256sums=('$checksum')" "$work/build/PKGBUILD" || { echo "The PKGBUILD has no @SHA256@ to fill in." >&2; exit 1; }

# These would otherwise come from the user's makepkg.conf.
export SRCDEST="$work/build" BUILDDIR="$work/build" PKGDEST="$work/packages" LOGDEST="$work" PKGEXT=.pkg.tar.zst
cd -- "$work/build"
makepkg "${options[@]}"
makepkg --printsrcinfo > "$work/packages/.SRCINFO"
cp -- PKGBUILD "$work/packages/"
cp -- "$work"/packages/{*.pkg.tar.zst,PKGBUILD,.SRCINFO} "$output/"
echo "Written to $output:"
(cd -- "$work/packages" && ls -A)
