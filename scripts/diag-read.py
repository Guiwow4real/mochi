"""Reads `mochi.diag` out of the Tauri webview's localStorage and prints it as a table.

usage: python scripts/diag-read.py [-n 40]
"""
import glob
import json
import os
import re
import sys

LIMIT = 40
if "-n" in sys.argv:
    LIMIT = int(sys.argv[sys.argv.index("-n") + 1])

ROOT = os.path.join(
    os.environ.get("LOCALAPPDATA", os.path.expanduser("~/AppData/Local")),
    "app.mochi.desktop",
    "EBWebView",
    "Default",
    "Local Storage",
    "leveldb",
)

blob = b""
for path in glob.glob(os.path.join(ROOT, "*")):
    try:
        blob += open(path, "rb").read()
    except OSError:
        continue

if b"mochi.diag" not in blob:
    print("no mochi.diag entries yet — click New session once in the app, then re-run")
    sys.exit(0)

tail = blob[blob.rfind(b"mochi.diag"):]
text = tail.decode("utf-8", errors="ignore")

# the value is a JSON array; take the last complete one
start = text.find("[")
log = []
while start != -1:
    depth = 0
    for index in range(start, len(text)):
        if text[index] == "[":
            depth += 1
        elif text[index] == "]":
            depth -= 1
            if depth == 0:
                candidate = text[start : index + 1]
                try:
                    parsed = json.loads(candidate)
                    if isinstance(parsed, list) and all("label" in item for item in parsed):
                        log = parsed
                except json.JSONDecodeError:
                    pass
                break
    start = text.find("[", start + 1)

if not log:
    print("mochi.diag found but not parseable (mid-write?)")
    sys.exit(0)

for entry in log[-LIMIT:]:
    extra = {k: v for k, v in entry.items() if k not in ("t", "label")}
    print(f"{entry['t']:>8} ms  {entry['label']:<18} {extra if extra else ''}")