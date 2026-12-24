#!/usr/bin/env bash
# Unpacks Clio's packages into a temporary folder and checks what is inside.
#
#   bash scripts/check-packages.sh PACKAGE...
#
# Takes the .deb, the .AppImage, the Arch package or several of them. Nothing is
# installed. The .deb is opened with ar and tar, so this runs on systems without
# dpkg. An AppImage unpacks itself, so give it only one that you built. Given the
# .deb and the Arch package, it also requires the same program in both.
set -euo pipefail

(( $# )) || { echo "Usage: bash scripts/check-packages.sh PACKAGE..." >&2; exit 2; }
for tool in ar tar file objdump python3; do
  command -v "$tool" >/dev/null || { echo "check-packages.sh requires $tool." >&2; exit 1; }
done

work=$(mktemp -d "${TMPDIR:-/tmp}/clio-packages.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
failures=0
bad() { echo "FAIL: $*" >&2; failures=$((failures + 1)); }
# has FILE REGEX WHAT / lacks FILE REGEX WHAT
has() { grep -qE -- "$2" "$1" 2>/dev/null || bad "$3"; }
lacks() { if grep -qE -- "$2" "$1" 2>/dev/null; then bad "$3"; fi; }
size() { du -h --apparent-size -- "$1" | cut -f1; }

check_menu_entry() { # NAME ROOT
  local entry="$2/usr/share/applications/Clio.desktop"
  [[ -s "$entry" ]] || { bad "$1: no menu entry"; return; }
  has "$entry" '^Exec=clio( |$)' "$1: the menu entry does not start clio"
  has "$entry" '^Icon=clio$' "$1: the menu entry has no Icon=clio"
  has "$entry" '^Categories=.+' "$1: the menu entry has no category"
  lacks "$entry" 'A Tauri App' "$1: the menu entry says 'A Tauri App'"
  [[ -n $(find "$2/usr/share/icons" -name clio.png -print -quit 2>/dev/null) ]] || bad "$1: no icon file named clio.png"
}

check_notices() { # NAME ROOT
  local folder="$2/usr/lib/Clio/licenses" name
  for name in LICENSE.txt THIRD-PARTY-RUST.txt THIRD-PARTY-WEB.txt RUST-STANDARD-LIBRARY.html SOURCE.txt \
    foliate-js.txt open-english-wordnet.txt pdfjs-cmaps-LICENSE.txt \
    pdfjs-standard_fonts-LICENSE_{FOXIT,LIBERATION}.txt pdfjs-wasm-LICENSE_{JBIG2,OPENJPEG}.txt; do
    [[ -s "$folder/$name" ]] || bad "$1: the notices lack $name"
  done
  has "$folder/SOURCE.txt" '^  commit [0-9a-f]{40}$' "$1: SOURCE.txt names no commit"
  has "$folder/open-english-wordnet.txt" 'creativecommons\.org/licenses/by/4\.0' "$1: no CC BY 4.0 notice for Open English WordNet"
  has "$folder/open-english-wordnet.txt" 'WordNet 3\.1 Copyright 2011 by Princeton University' "$1: no Princeton WordNet licence"
  lacks "$folder/SOURCE.txt" 'WITH LOCAL CHANGES' "$1: built from a tree with uncommitted changes"
}

check_deb() { # FILE
  local root="$work/deb" control="$work/control/control" name
  mkdir -- "$root" "$work/control" "$work/ar"
  (cd -- "$work/ar" && ar x "$1")
  tar -xf "$work"/ar/control.tar.* -C "$work/control"
  tar -xf "$work"/ar/data.tar.* -C "$root"

  [[ -x "$root/usr/bin/clio" ]] || bad ".deb: no /usr/bin/clio"
  [[ -s "$root/usr/share/doc/clio/copyright" ]] || bad ".deb: no /usr/share/doc/clio/copyright"
  check_menu_entry .deb "$root"
  check_notices .deb "$root"
  for name in libwebkit2gtk-4.1-0 libgtk-3-0; do
    has "$control" "^Depends:(.*[ ,])?${name//./\\.}([ ,(]|\$)" ".deb: does not depend on $name"
  done
  lacks "$control" 'A Tauri App' ".deb: the control data says 'A Tauri App'"
  has "$control" '^Maintainer: .+' ".deb: no maintainer"
  lacks "$control" '^Maintainer: *you( |<|$)' ".deb: the maintainer is 'you'"
  echo ".deb: $(size "$1")"
}

check_appimage() { # FILE
  local root="$work/squashfs-root" name found glibc copyrights webkit
  cp -- "$1" "$work/app"
  chmod +x "$work/app"
  (cd -- "$work" && ./app --appimage-extract >/dev/null)

  check_menu_entry AppImage "$root"
  check_notices AppImage "$root"
  [[ -x "$root/usr/bin/clio" ]] || bad "AppImage: no usr/bin/clio"
  for name in libwebkit2gtk-4.1.so.0 WebKitWebProcess WebKitNetworkProcess; do
    [[ -n $(find "$root" -name "$name" -print -quit) ]] || bad "AppImage: no $name of its own"
  done
  # These must be the system's: they have to match its graphics drivers.
  for name in 'libwayland-client.so*' 'libEGL.so*' 'libGLESv2.so*' 'libGL.so*' 'libstdc++.so*'; do
    found=$(find "$root" -name "$name" -printf '%P ')
    [[ -z "$found" ]] || bad "AppImage: contains $found"
  done
  # Clio's own file does not count.
  copyrights=$(find "$root/usr/share/doc" -mindepth 2 -maxdepth 2 -name copyright -not -path '*/doc/clio/*' 2>/dev/null | wc -l)
  (( copyrights > 0 )) || bad "AppImage: no copyright files for the Ubuntu libraries it carries"

  # The newest glibc symbol version any program or library in it asks for.
  find "$root" -type f -exec file --mime-type -- {} + \
    | sed -nE 's#: +application/x-(pie-executable|sharedlib|executable)$##p' > "$work/elf"
  while IFS= read -r name; do objdump -T -- "$name" 2>/dev/null || true; done < "$work/elf" > "$work/symbols"
  glibc=$(grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' "$work/symbols" | sort -uV | tail -n 1 || true)
  [[ -n "$glibc" ]] || bad "AppImage: could not tell which glibc it needs"

  webkit=$(webkit_version "$root" 2>"$work/webkit.log") || { cat -- "$work/webkit.log" >&2; webkit="unknown (could not be loaded here)"; }
  echo "AppImage: $(size "$1"), needs ${glibc/GLIBC_/glibc }, carries WebKitGTK $webkit and $copyrights copyright files"
}

check_arch() { # FILE
  local root="$work/arch" info="$work/arch/.PKGINFO" name version found
  mkdir -- "$root"
  tar --zstd -xf "$1" -C "$root"

  [[ -x "$root/usr/bin/clio" ]] || bad "Arch package: no usr/bin/clio"
  [[ "$root/usr/share/licenses/clio-reader-bin" -ef "$root/usr/lib/Clio/licenses" ]] \
    || bad "Arch package: usr/share/licenses/clio-reader-bin does not lead to the notices"
  check_menu_entry "Arch package" "$root"
  check_notices "Arch package" "$root"
  version=$(sed -n 's/^pkgver=//p' "$(dirname -- "${BASH_SOURCE[0]}")/../packaging/arch/PKGBUILD")
  has "$info" '^pkgname = clio-reader-bin$' "Arch package: the name is not clio-reader-bin"
  has "$info" "^pkgver = ${version//./\\.}-[0-9]+\$" "Arch package: the version is not $version"
  has "$info" '^license = AGPL-3\.0-only$' "Arch package: the licence is not AGPL-3.0-only"
  for name in webkit2gtk-4.1 gtk3; do
    has "$info" "^depend = ${name//./\\.}\$" "Arch package: does not depend on $name"
  done
  lacks "$info" 'A Tauri App' "Arch package: .PKGINFO says 'A Tauri App'"
  [[ ! -e "$root/usr/share/doc" ]] || bad "Arch package: contains usr/share/doc"
  # Besides usr/, only pacman's own files.
  found=$(find "$root" -mindepth 1 -maxdepth 1 -not -name usr -not -name .PKGINFO -not -name .BUILDINFO -not -name .MTREE -printf '%P ')
  [[ -z "$found" ]] || bad "Arch package: contains $found"
  echo "Arch package: $(size "$1")"
}

webkit_version() { # ROOT
  local library folders
  library=$(find "$1" -name libwebkit2gtk-4.1.so.0 -print -quit)
  folders=$(find "$1/usr/lib" -name '*.so*' -printf '%h\n' | sort -u | paste -sd:)
  LD_LIBRARY_PATH="$folders" python3 -I - "$library" <<'PYTHON'
import ctypes, sys
library = ctypes.CDLL(sys.argv[1])
print(".".join(str(getattr(library, f"webkit_get_{part}_version")()) for part in ("major", "minor", "micro")))
PYTHON
}

for package in "$@"; do
  package=$(realpath -- "$package")
  [[ -f "$package" ]] || { echo "No such file: $package" >&2; exit 2; }
  case "$package" in
    *.deb) check_deb "$package" ;;
    *.AppImage) check_appimage "$package" ;;
    *.pkg.tar.zst) check_arch "$package" ;;
    *) echo "Not a .deb, an .AppImage or an Arch package: $package" >&2; exit 2 ;;
  esac
done

if [[ -d "$work/deb" && -d "$work/arch" ]]; then
  cmp -- "$work/deb/usr/bin/clio" "$work/arch/usr/bin/clio" || bad "the program in the Arch package is not the one in the .deb"
fi

if (( failures )); then echo "$failures checks failed." >&2; exit 1; fi
echo "All package checks passed."
