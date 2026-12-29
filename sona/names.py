#!/usr/bin/env python3
"""Rename product mentions in packaged translations. Leave code and other product names intact."""
import json
import pathlib
import re
import sys

name = re.compile(
    r"\b(?:Visual Studio Code|VS Code|Code - OSS)\b"
    r"(?!\s+(?:for the Web|Web|Insiders|Speech|Servers?|extensions?|APIs?)\b)", re.I)
protected = re.compile(r"`[^`]*`|(?:[a-z]+://|www\.)[^\s<>]+|\]\([^)]*\)", re.I)
assignment = re.compile(r"(?m)^globalThis\._VSCODE_NLS_MESSAGES\s*=\s*")


def rename(value):
    if isinstance(value, list):
        return [rename(item) for item in value]
    if isinstance(value, dict):
        return {key: rename(item) for key, item in value.items()}
    if not isinstance(value, str):
        return value
    if value == "Editing evolved":
        return "Many agents. One workspace."
    pieces = []
    start = 0
    for match in protected.finditer(value):
        pieces.extend((name.sub("Sona", value[start:match.start()]), match.group()))
        start = match.end()
    return "".join(pieces) + name.sub("Sona", value[start:])


def run(app):
    files = [app / "out/nls.messages.json", app / "out/nls.messages.js", *app.glob("extensions/*/package.nls.json")]
    changed = 0
    for path in files:
        text = path.read_text(encoding="utf-8")
        start = assignment.search(text).end() if path.suffix == ".js" else len(text) - len(text.lstrip())
        data, end = json.JSONDecoder().raw_decode(text, start)
        if path.suffix == ".js" and not isinstance(data, list):
            raise ValueError(f"Unexpected translations in {path}")
        result = rename(data)
        if result != data:
            encoded = json.dumps(result, ensure_ascii=True, separators=(",", ":"))
            path.write_text(text[:start] + encoded + text[end:], encoding="utf-8")
            changed += 1
    if not changed:
        sys.exit("names.py: no product names found")
    print(f"names.py: updated {changed} of {len(files)} translation files")


if __name__ == "__main__":
    run(pathlib.Path(sys.argv[1]))
