#!/usr/bin/env python3
"""Calls the program Sona in every text of a finished app. Usage: names.py FOLDER_OF_THE_APP/Contents/Resources/app

Done here and not in the source, because 391 changed lines would collide with every newer upstream. Licenses and notices are not
touched. Names of other products stay: the format "VS Code extension", VS Code for the Web, VS Code Insiders and so on.
"""
import pathlib, re, sys
app = pathlib.Path(sys.argv[1]); n = 0
name = re.compile(r"(?:Visual Studio Code|VS Code|Code - OSS)(?! (?:for the Web|Web\b|Insiders|Speech|Server|extension))")
files = [app / "out/nls.messages.json", app / "out/nls.messages.js", *app.glob("extensions/*/package.nls.json")]
for f in files:
    old = f.read_text(); new, k = name.subn("Sona", old); new = new.replace('"Editing evolved"', '"Many agents. One workspace."')
    if new != old: f.write_text(new); n += k
if not n: sys.exit("names.py: found nothing to change; upstream may keep its texts elsewhere now")
print(f"names.py: {n} names in {len(files)} files")
