"""Generate or verify the self-contained AiToolSet marketplace directory."""
import argparse
import json
from pathlib import Path

BASE = Path(__file__).resolve().parent
REPO = BASE.parents[1]
TARGET = REPO / "plugins" / BASE.name
RUNTIME_FILES = (
    "server.py", "library.py", "ue_export.py", "guides/catalog.tsv",
    "guides/workflow.md", "guides/functions.md", "guides/pipelines.md",
    "guides/contracts.md", "guides/maintenance.md",
)


def build(check):
    manifest = json.loads((BASE / ".codex-plugin/plugin.json").read_text(encoding="utf-8"))
    native = json.loads((BASE / "gamebuddy/manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    if (manifest["name"] != BASE.name or version != native["version"]
            or f"(`{BASE.name}`) | {version} |" not in (REPO / "README.md").read_text(encoding="utf-8")):
        raise SystemExit("Check plugin ID and versions in both manifests and the market README")
    files = {name: BASE / "src" / name for name in RUNTIME_FILES}
    files.update({name: BASE / name for name in (".codex-plugin/plugin.json", ".mcp.json", "README.md")})
    extras = {p.relative_to(TARGET).as_posix() for p in TARGET.rglob("*") if p.is_file()} - files.keys()
    if extras:
        raise SystemExit(f"Unexpected release files: {sorted(extras)}")
    for name, source in files.items():
        data = source.read_bytes().replace(b"\r\n", b"\n")
        dest = TARGET / name
        if check:
            if not dest.is_file() or dest.read_bytes().replace(b"\r\n", b"\n") != data:
                raise SystemExit(f"Missing or stale release file: {name}")
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
    print(f"{BASE.name} {version}: {len(files)} files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    build(parser.parse_args().check)
