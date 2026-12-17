"""Install user-local dependencies, bind a trusted project, optionally register with Codex."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

BASE = Path(__file__).resolve().parent
PLUGIN = BASE / "plugins" / "nextgame-materials"
PY = sys.executable
RUNTIME = Path.home() / ".nextgame-materials" / "runtime" / f"{sys.version_info.major}.{sys.version_info.minor}"


def run(*args):
    subprocess.run(args, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="Trusted directory containing NextGame.uproject")
    parser.add_argument("--alias", default="default")
    parser.add_argument("--codex", help="Optional path to Codex executable with plugin support")
    parser.add_argument("--disk-only", action="store_true", help="Skip editor export on first sync")
    args = parser.parse_args()
    if sys.version_info < (3, 11):
        parser.error("Use Python 3.11 or newer")
    if not (args.project / "NextGame.uproject").is_file():
        parser.error("Missing NextGame.uproject")
    check = ("import site,sys; site.addsitedir(sys.argv[1]); from mcp.server.fastmcp import FastMCP; "
             "from importlib.metadata import version; print('mcp=='+version('mcp'))")
    probe = [PY, "-I", "-B", "-S", "-c", check, str(RUNTIME)]
    required = (PLUGIN / "requirements.txt").read_text(encoding="utf-8").strip()
    found = subprocess.run(probe, capture_output=True, text=True)
    if found.returncode or found.stdout.strip() != required:
        run(PY, "-m", "pip", "install", "--upgrade", "--only-binary=:all:", "--target", str(RUNTIME),
            "-r", str(PLUGIN / "requirements.txt"))
        run(*probe)
    run(PY, "-B", str(PLUGIN / "library.py"), "--bind", str(args.project.resolve()),
        "--project", args.alias, *(["--disk-only"] if args.disk_only else []))
    if args.codex:
        run(args.codex, "plugin", "marketplace", "add", str(BASE), "--json")
        run(args.codex, "plugin", "add", "nextgame-materials@nextgame-ta", "--json")
    print("Generic stdio MCP configuration:")
    print(json.dumps({"mcpServers": {"nextgame_materials": {
        "command": PY, "args": ["-I", "-S", "-B", str(PLUGIN / "server.py")]
    }}}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
