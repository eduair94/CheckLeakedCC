"""Build checkleaked-chatgpt-plugin.zip for platform.openai.com/plugins.

The skill, icon and license come from plugins/checkleaked, so the repo keeps one copy of each.
Usage: python integrations/chatgpt-plugin/build.py [--demo-url URL] [--out PATH]
"""
import argparse
import json
import pathlib
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PLUGIN = ROOT / "plugins" / "checkleaked"

ap = argparse.ArgumentParser()
ap.add_argument("--demo-url", default="")
ap.add_argument("--out", default=str(ROOT / "checkleaked-chatgpt-plugin.zip"))
args = ap.parse_args()

manifest = json.loads((HERE / "plugin.json").read_text(encoding="utf-8"))
review = manifest["extensions"]["com.openai"]["review"]
if args.demo_url:
    review["demo_recording_url"] = args.demo_url
elif review.get("demo_recording_url", "").startswith("__"):
    del review["demo_recording_url"]

files = {
    "plugin.json": json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
    "mcp.json": (HERE / "mcp.json").read_bytes(),
    "assets/icon.png": (PLUGIN / ".claude-plugin" / "icon.png").read_bytes(),
    "skills/checkleaked-connector/SKILL.md": (PLUGIN / "skills" / "checkleaked-connector" / "SKILL.md").read_bytes(),
    "LICENSE": (PLUGIN / "LICENSE").read_bytes(),
}
with zipfile.ZipFile(args.out, "w", zipfile.ZIP_DEFLATED) as z:
    for name, data in files.items():
        z.writestr(name, data)
print(args.out)
