#!/bin/sh
# Run from the repository root with the pinned Node on PATH.
set -eu
version=$(node -p "require('./package.json').packageManager.split('@')[1].split('+')[0]")
[ "$version" = 12.26.0 ] || { echo "Update the pinned pnpm checksums for $version." >&2; exit 1; }

modules=.tools/pnpm/node_modules
package=$modules/pnpm
binary=$modules/.bin/pnpm
verify_binary() { echo "2f270311bf8fe3ba29dc957fb2705198d444986f769017058e8f0f6d9a6630ee  $1" | shasum -a 256 -c - >/dev/null; }
complete() {
	[ -x "$1/pnpm" ] && [ -x "$1/dist/node-gyp-bin/node-gyp" ] &&
		[ -x "$1/dist/node_modules/node-gyp/bin/node-gyp.js" ] && verify_binary "$1/pnpm"
}

# Repair older caches that contain just the executable.
if [ -L "$binary" ] && [ "$(readlink "$binary")" = ../pnpm/pnpm ] && complete "$package"; then
	exit 0
fi

mkdir -p "$modules/.bin"
tmp=$(mktemp -d .tools/pnpm.XXXXXX)
trap 'rm -r "$tmp"' EXIT

# The platform archive supplies the executable. The matching pnpm package
# supplies dist/ with the node-gyp used by native builds and preinstall.
curl -fsSL --retry 3 "https://registry.npmjs.org/pnpm/-/pnpm-$version.tgz" -o "$tmp/package.tgz"
echo "4eff4ee4b144497f0df99d822e7aa0d3a546fd5880bad155a87365bc7617ed64  $tmp/package.tgz" | shasum -a 256 -c -
curl -fsSL --retry 3 "https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-$version.tgz" -o "$tmp/exe.tgz"
echo "e4cf399951d6166e9843bf50c07a9139c5b5f7af023dfcf181b689809c0f8c3a  $tmp/exe.tgz" | shasum -a 256 -c -
tar -xzf "$tmp/package.tgz" -C "$tmp" package
tar -xOf "$tmp/exe.tgz" package/pnpm > "$tmp/package/pnpm"
chmod +x "$tmp/package/pnpm"
complete "$tmp/package" || { echo "Incomplete pnpm package." >&2; exit 1; }
ln -s ../pnpm/pnpm "$tmp/link"
if [ -e "$package" ] || [ -L "$package" ]; then mv "$package" "$tmp/previous"; fi
mv "$tmp/package" "$package"
mv -f "$tmp/link" "$binary"
