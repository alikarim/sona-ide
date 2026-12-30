#!/bin/sh
# What differs from the Code - OSS release that Sona stands on. Files of our own first, then the changed ones of upstream.
cd "$(dirname "$0")/.."
base=$(cut -d' ' -f2 sona/UPSTREAM)
git cat-file -e "$base^{commit}" 2>/dev/null || { echo "Fetch upstream's release first: git fetch https://github.com/microsoft/vscode.git tag $(cut -d" " -f1 sona/UPSTREAM)" >&2; exit 1; }
list=$(mktemp); trap 'rm "$list"' EXIT
{ git diff --name-status --no-renames "$base"; git ls-files --others --exclude-standard | sed 's/^/A	/'; } | sort -u > "$list"
awk '{counts[$1]++} END {printf "%d added, %d modified, %d deleted\n", counts["A"], counts["M"], counts["D"]}' "$list"
echo "Own files:";      grep '^A' "$list" | cut -f2
echo; echo "Changed files of upstream:"; git diff --no-renames --stat --diff-filter=MD "$base"
