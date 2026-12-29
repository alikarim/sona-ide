#!/bin/sh
# Builds Sona.app for this Mac (Apple silicon). Usage: sona/build.sh PATH_OF_THE_ELASTIC_MESSAGE_FOLDER
# With SONA_OUT=FOLDER the app goes there and is not registered with macOS, for testing beside a Sona that is open.
# Node and the packages stay below .tools and node_modules. Rust keeps its own cache, and macOS is told of the finished app.
set -e
cd -P "$(dirname "$0")/.."; root=$PWD
em=$(cd "${1:?folder of Elastic Message}" && pwd)
# The packaged terminal loader selects node_modules.asar only for a versioned build.
version=$(git rev-parse --verify 'HEAD^{commit}' 2>/dev/null || true)
if [ "${#version}" -ne 40 ] || [ "$(git rev-parse --show-toplevel 2>/dev/null)" != "$(pwd -P)" ]; then
	echo "Build Sona from a Git checkout with a commit. A source archive or an empty repository cannot identify the packaged terminal." >&2
	exit 1
fi
export BUILD_SOURCEVERSION="$version"
want=$(cut -d" " -f2 sona/ENGINE); have=$(git -C "$em" rev-parse HEAD 2>/dev/null || true)
[ "$have" = "$want" ] && [ -z "$(git -C "$em" status --porcelain)" ] || echo "Note: this is not the engine that sona/ENGINE names ($want)." >&2
out=${SONA_OUT:-$root/.build/sona}; made=$root/../VSCode-darwin-arm64 # upstream's build puts the app there, and empties it first
[ -z "$SONA_PREVIEW" ] || { { [ "$SONA_PREVIEW" = models ] || [ "$SONA_PREVIEW" = local ] || [ "$SONA_PREVIEW" = chat ] || [ "$SONA_PREVIEW" = direct ]; } && [ -n "$SONA_OUT" ]; } || { echo "Use SONA_PREVIEW=models, chat, direct or local with a separate SONA_OUT."; exit 1; }
others() { # FOLDER NAME...: whether it holds anything with another name, or cannot be read. Names are not parsed: they may hold anything
	in=$1; shift; for n; do set -- "$@" ! -name "$n"; shift; done
	found=$(find "$in" -mindepth 1 -maxdepth 1 "$@" -print) || return 0
	[ -n "$found" ]
}
ours() { # there is nothing, or an empty folder, or one with nothing but a finished Sona
	[ -e "$1" ] || [ -L "$1" ] || return 0
	[ -d "$1" ] && [ ! -L "$1" ] && [ ! -d "$1/.DS_Store" ] || return 1
	if others "$1" Sona.app .DS_Store; then return 1; fi
	[ -e "$1/Sona.app" ] || [ -L "$1/Sona.app" ] || return 0
	[ ! -L "$1/Sona.app" ] || return 1
	if others "$1/Sona.app" Contents; then return 1; fi
	id=$(plutil -extract CFBundleIdentifier raw "$1/Sona.app/Contents/Info.plist") || return 1
	expected=$(plutil -extract darwinBundleIdentifier raw product.json) || return 1
	[ "$id" = "$expected" ] || { { [ "$SONA_PREVIEW" = models ] || [ "$SONA_PREVIEW" = local ] || [ "$SONA_PREVIEW" = chat ] || [ "$SONA_PREVIEW" = direct ]; } && [ "$id" = "$expected.$SONA_PREVIEW" ]; }
}
check() {
	for d in "$out" "$made"; do
		ours "$d" || { echo "$d holds something else than a finished Sona. Move it away before building."; exit 1; }
		if [ -d "$d/Sona.app" ]; then
			appPath=$(cd -P "$d/Sona.app" && pwd)/Contents/MacOS/Sona
			processes=$(ps -A -o comm=)
			if printf '%s\n' "$processes" | grep -Fxq -- "$appPath"; then echo "$appPath is running. Choose another output folder."; exit 1; fi
		fi
	done
}
check
node=v$(cat .nvmrc); name=node-$node-darwin-arm64

if [ "$(.tools/node/bin/node --version 2>/dev/null)" != "$node" ]; then
	rm -rf .tools/node; mkdir -p .tools
	(cd .tools && curl -sSfLO "https://nodejs.org/dist/$node/$name.tar.gz" && curl -sSfL "https://nodejs.org/dist/$node/SHASUMS256.txt" | grep " $name.tar.gz$" | shasum -a 256 -c - && tar xzf "$name.tar.gz" && mv "$name" node && rm "$name.tar.gz")
fi
export PATH="$root/.tools/node/bin:$root/.tools/pnpm/node_modules/.bin:$PATH"
pnpm=$(node -p "require('./package.json').packageManager.split('@')[1].split('+')[0]")
[ "$pnpm" = 12.26.0 ] || { echo "Update the pinned pnpm checksums for $pnpm."; exit 1; }
binary=.tools/pnpm/node_modules/.bin/pnpm
verify_pnpm() { echo "2f270311bf8fe3ba29dc957fb2705198d444986f769017058e8f0f6d9a6630ee  $1" | shasum -a 256 -c - >/dev/null; }
if ! [ -x "$binary" ] || ! verify_pnpm "$binary"; then
	(
		tmp=$(mktemp -d "$root/.tools/pnpm.XXXXXX")
		trap 'rm -r "$tmp"' EXIT
		curl -fsSL "https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-$pnpm.tgz" -o "$tmp/archive"
		echo "e4cf399951d6166e9843bf50c07a9139c5b5f7af023dfcf181b689809c0f8c3a  $tmp/archive" | shasum -a 256 -c -
		tar -xOf "$tmp/archive" package/pnpm > "$tmp/pnpm"
		verify_pnpm "$tmp/pnpm"
		chmod +x "$tmp/pnpm"; mkdir -p "$(dirname "$binary")"; mv -f "$tmp/pnpm" "$binary"
	)
fi
pnpm install --frozen-lockfile --store-dir "$root/.tools/pnpm-store"

(cd "$em" && cargo build --locked --release -q -p em)
rm -rf extensions/*/out # left by development; the packaged extensions use dist
check
pnpm run gulp vscode-darwin-arm64-min
product="$made/Sona.app/Contents/Resources/app/product.json"
if [ "$(plutil -extract commit raw "$product" 2>/dev/null)" != "$version" ]; then
	echo "The packaged app is missing the expected Git commit. Keeping the previous build." >&2
	exit 1
fi

check
app=$made/Sona.app
cp "$em/target/release/em" "$app/Contents/Resources/app/bin/em"
npm ci --prefix sona/chat --ignore-scripts --no-audit --no-fund
node sona/chat/build.mjs "$app/Contents/Resources/app/bin"
cp sona/model-agent.mjs "$app/Contents/Resources/app/bin/model-agent.mjs"
python3 "$em/scripts/notices.py" > "$app/Contents/Resources/app/ThirdPartyNotices-ElasticMessage.txt"
cp "$em/LICENSE" "$app/Contents/Resources/app/LICENSE-ElasticMessage.txt"; cp "$em/NOTICE" "$app/Contents/Resources/app/NOTICE-ElasticMessage.txt"
cp sona/LICENSE "$app/Contents/Resources/app/LICENSE-Sona.txt"; cp sona/NOTICE "$app/Contents/Resources/app/NOTICE-Sona.txt"
rm -r "$app/Contents/Resources/app/extensions/microsoft-authentication" "$app/Contents/Resources/app/extensions/tunnel-forwarding"
if [ -n "$SONA_PREVIEW" ]; then python3 sona/preview.py "$app" "$SONA_PREVIEW"; fi
python3 sona/names.py "$app/Contents/Resources/app"
find "$app/Contents/Resources/app" -name "*.map" -delete # 322 MB that only help to debug upstream
if [ -n "$SONA_SIGN_IDENTITY" ]; then
	node sona/sign.mjs "$app"
else
	codesign --force --deep --sign - "$app"
fi
codesign --verify --deep --strict "$app"

# Finish the new bundle before moving the previous build aside. Stage on the
# destination volume so both installation and rollback use local renames.
check
parent=$(dirname "$out")
mkdir -p "$parent"
stage=$(mktemp -d "$parent/.sona-install.XXXXXX")
mv "$made" "$stage/new"
check
if [ -e "$out" ]; then mv "$out" "$stage/previous"; fi
if ! mv "$stage/new" "$out"; then
	if [ -e "$stage/previous" ]; then mv "$stage/previous" "$out"; fi
	echo "Installation failed. Staged files remain in $stage." >&2
	exit 1
fi
rm -rf "$stage/previous"
rmdir "$stage"
app=$out/Sona.app
# Packaging normalizes the bundle timestamp to 1980. Refresh Launch Services
# after replacing the app in place, without changing any signed resources.
touch "$app"
register=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
if [ -z "$SONA_OUT" ] && [ -x "$register" ]; then
    "$register" -f "$app" || echo "Could not refresh Sona's Launch Services entry" >&2
fi
echo "$app"
