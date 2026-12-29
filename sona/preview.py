#!/usr/bin/env python3
"""Give a local preview a separate Finder identity and Electron profile before signing."""
import json
import pathlib
import plistlib
import sys

profile = sys.argv[2]
if profile not in ("models", "local", "chat", "direct"):
    sys.exit("Unknown profile")
title = "Sona " + profile.title()
contents = pathlib.Path(sys.argv[1]) / "Contents"
product = contents / "Resources/app/product.json"
info = contents / "Info.plist"
p = json.loads(product.read_text(encoding="utf-8"))
bundle = plistlib.loads(info.read_bytes())
if p["darwinBundleIdentifier"] != bundle["CFBundleIdentifier"] or p["nameShort"] != "Sona":
    sys.exit("Expected a fresh Sona bundle")
identifier = p["darwinBundleIdentifier"] + "." + profile
p.update(darwinBundleIdentifier=identifier)
# Electron looks up Sona Helper using CFBundleName. Keep that name intact.
# The compiled product configuration is embedded, so use supported CLI overrides.
entry = contents / "Resources/app/out/main.js"
setup = """
import { homedir as sonaPreviewHome } from 'node:os';
const sonaPreviewBase = sonaPreviewHome() + '/Library/Application Support/Sona Models';
for (const [key, suffix] of [['user-data-dir', ''], ['shared-data-dir', '/shared'], ['extensions-dir', '/extensions']]) {
    if (!process.argv.some(a => a === '--' + key || a.startsWith('--' + key + '='))) {
        process.argv.splice(1, 0, '--' + key + '=' + sonaPreviewBase + suffix);
    }
}
"""
entry.write_text(setup.replace("Sona Models", title) + entry.read_text(encoding="utf-8"), encoding="utf-8")
bundle.update(CFBundleIdentifier=identifier, CFBundleDisplayName=title)
# Leave the regular app's file and URL associations alone.
for key in ("CFBundleDocumentTypes", "CFBundleURLTypes", "UTExportedTypeDeclarations"):
    bundle.pop(key, None)
product.write_text(json.dumps(p, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
info.write_bytes(plistlib.dumps(bundle))
