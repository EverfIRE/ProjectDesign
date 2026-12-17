"""Bind a trusted project and prepare GameBuddy, Codex or generic stdio MCP."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

BASE = Path(__file__).resolve().parent
PLUGIN = BASE / "plugins" / "nextgame-materials"
PY = sys.executable
HOME = Path(os.environ.get("NEXTGAME_MATERIALS_HOME", Path.home() / ".nextgame-materials"))
RUNTIME = HOME / "runtime" / f"{sys.version_info.major}.{sys.version_info.minor}"


def run(*args):
    subprocess.run(args, check=True)


def package_gamebuddy():
    """Install an immutable local server and package its GameBuddy command."""
    manifest = json.loads((BASE / "gamebuddy/manifest.json").read_text(encoding="utf-8"))
    version = json.loads((PLUGIN / "plugin.json").read_text(encoding="utf-8"))["version"]
    if manifest["version"] != version:
        raise ValueError("Update both GameBuddy and Codex manifest versions before packaging")

    # A command runtime starts in the host's private data directory. Pin the
    # server outside the checkout so pulling changes cannot alter a live plugin.
    files = ["server.py", "library.py", "ue_export.py", "guides/catalog.tsv",
             "guides/workflow.md", "guides/functions.md", "guides/pipelines.md",
             "guides/contracts.md", "guides/maintenance.md"]
    data = {name: (PLUGIN / name).read_bytes().replace(b"\r\n", b"\n") for name in files}
    digest = hashlib.sha256()
    for name, content in data.items():
        digest.update(name.encode() + b"\0" + hashlib.sha256(content).digest())
    root = HOME / "gamebuddy"
    root.mkdir(parents=True, exist_ok=True)
    server = root / f"{version}-{digest.hexdigest()[:16]}"
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        if not server.exists():
            stage = Path(tmp) / "server"
            (stage / "guides").mkdir(parents=True)
            for name, content in data.items():
                (stage / name).write_bytes(content)
            stage.rename(server)
        if any((server / name).read_bytes() != content for name, content in data.items()):
            raise ValueError(f"Local GameBuddy server differs from the release: {server}")
        runtime, = manifest["managedRuntimes"]
        runtime["command"] = PY
        runtime["args"][-1] = str(server / "server.py")
        runtime["env"]["NEXTGAME_MATERIALS_HOME"] = str(HOME)
        archive = root / f"nextgame-materials-{version}.zip"
        staged_zip = Path(tmp) / archive.name
        with zipfile.ZipFile(staged_zip, "w") as package:
            package.writestr(zipfile.ZipInfo("manifest.json"), json.dumps(
                manifest, ensure_ascii=False, indent=2).encode("utf-8"))
        staged_zip.replace(archive)
    print(f"GameBuddy local install ZIP (this user and machine only): {archive}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="Trusted directory containing NextGame.uproject")
    parser.add_argument("--alias", default="default")
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--codex", help="Path to Codex executable with plugin support")
    target.add_argument("--gamebuddy", action="store_true", help="Build a local GameBuddy plugin ZIP")
    parser.add_argument("--disk-only", action="store_true", help="Skip editor export on first sync")
    args = parser.parse_args()
    if sys.version_info < (3, 11):
        parser.error("Use Python 3.11 or newer")
    if not HOME.is_absolute():
        parser.error("NEXTGAME_MATERIALS_HOME must be an absolute path")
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
    if args.gamebuddy:
        package_gamebuddy()
        return
    if args.codex:
        run(args.codex, "plugin", "marketplace", "add", str(BASE), "--json")
        run(args.codex, "plugin", "add", "nextgame-materials@nextgame-ta", "--json")
    print("Generic stdio MCP configuration:")
    print(json.dumps({"mcpServers": {"nextgame_materials": {
        "command": PY, "args": ["-I", "-S", "-B", str(PLUGIN / "server.py")]
    }}}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
