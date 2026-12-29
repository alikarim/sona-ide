#!/bin/sh
# Puts Sona's pictures where the build reads them. All come from two drawings: mark.svg, and mark-small.svg with a solid crown
# for places where thin lines would vanish. Both are traced from the owner's picture; the swan looks to the left. Needs librsvg.
set -e
cd "$(dirname "$0")/.."
inside() { sed -e 1d -e '$d' "$1"; }

# The app: the white swan on a black tile, at the size and distance that macOS uses.
tile() { # DRAWING SCALE: smaller pictures show a larger swan
	cat <<END
<defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24272e"/><stop offset="1" stop-color="#0b0d12"/></linearGradient>
<filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feGaussianBlur stdDeviation="12"/></filter></defs>
<rect x="100" y="112" width="824" height="824" rx="186" opacity=".3" filter="url(#s)"/>
<rect x="100" y="100" width="824" height="824" rx="186" fill="url(#t)"/><rect x="101.500" y="101.500" width="821" height="821" rx="184.500" fill="none" stroke="#fff" stroke-opacity=".14" stroke-width="3"/>
<g fill="#fff" transform="translate(512 512) scale($2) translate(-1012 -934)">$(inside "$1")</g>
END
}
work=$(mktemp -d); mkdir "$work/sona.iconset"
svg() { echo "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"$1\">"; }
{ svg "0 0 1024 1024"; tile sona/mark.svg .44; echo '</svg>'; } > "$work/large.svg"
{ svg "0 0 1024 1024"; tile sona/mark-small.svg .49; echo '</svg>'; } > "$work/small.svg"
for s in 16 32 128 256 512; do
	for n in "$s icon_${s}x$s" "$((s * 2)) icon_${s}x$s@2x"; do
		set -- $n; from=large; [ "$1" -gt 64 ] || from=small
		rsvg-convert -w "$1" -h "$1" "$work/$from.svg" -o "$work/sona.iconset/$2.png"
	done
done
iconutil -c icns "$work/sona.iconset" -o resources/darwin/code.icns
rsvg-convert -w 1024 -h 1024 "$work/large.svg" -o sona/icon.png

mark() { sed "s/<g transform/<g $2 transform/" sona/mark.svg > src/vs/workbench/browser/parts/editor/media/letterpress-$1.svg; }
mark dark 'fill="#C3CCDA" opacity="0.16"'; mark light 'fill="#4A5A75" opacity="0.18"' # a muted silver on each
mark hcDark 'fill="#6E7683"'; mark hcLight 'fill="#A9B2C0"'

# Upstream's small logo: welcome page, update notice, title bar, and the page that a browser shows after signing in
for f in src/vs/workbench/browser/media/code-icon.svg extensions/github-authentication/media/code-icon.svg; do
	{ svg "100 100 824 824"; tile sona/mark-small.svg .49; echo '</svg>'; } > $f
done
rm -r "$work"

# The bare application that development runs keeps the icon of the day it was made; macOS mixes the two up, they share a name
dev=.build/electron/Sona.app
if [ -d $dev ]; then cp resources/darwin/code.icns $dev/Contents/Resources/Sona.icns; codesign --force --deep --sign - $dev 2>/dev/null; touch $dev; fi
