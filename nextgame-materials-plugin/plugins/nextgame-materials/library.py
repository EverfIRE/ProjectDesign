"""Local, branch-isolated material index. No project or asset writes."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

HERE = Path(__file__).resolve().parent
# GameBuddy gives managed commands a private USERPROFILE. Its local installer
# supplies the same explicit data directory that Codex and stdio use by default.
HOME = Path(os.environ.get("NEXTGAME_MATERIALS_HOME", Path.home() / ".nextgame-materials"))
if not HOME.is_absolute():
    raise ValueError("NEXTGAME_MATERIALS_HOME must be an absolute path")
CONFIG = HOME / "projects.json"
PREFIX = "/GameMaterials/SDCMaterials/"
FORMAT = 2
with (HERE / "guides/catalog.tsv").open(encoding="utf-8-sig") as f:
    PURPOSE = {PREFIX + row["path"]: row["purpose"] for row in csv.DictReader(f, delimiter="\t")}


def projects():
    return json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.is_file() else {}


def check_root(root):
    base = root / "Plugins/GameMaterials/Content/SDCMaterials"
    if not (root / "NextGame.uproject").is_file() or not base.is_dir():
        raise ValueError("NextGame.uproject or SDCMaterials missing. Check the configured checkout.")
    return base


def bind(name, directory):
    root = Path(directory).resolve(strict=True)
    check_root(root)
    if not name.strip():
        raise ValueError("Invalid project name")
    saved = projects()
    saved[name] = str(root)
    HOME.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=HOME, delete=False, mode="w", encoding="utf-8") as f:
        json.dump(saved, f, ensure_ascii=False, indent=2)
    os.replace(f.name, CONFIG)


def branch(root):
    gitdir = root / ".git"
    if not gitdir.exists():
        return "no-git"
    if gitdir.is_file():
        marker = gitdir.read_text(encoding="utf-8").strip()
        if not marker.startswith("gitdir: "):
            raise ValueError("Cannot resolve Git worktree")
        gitdir = root / marker[8:]
    head = (gitdir / "HEAD").read_text(encoding="utf-8").strip()
    if head.startswith("ref: refs/heads/"):
        return head.removeprefix("ref: refs/heads/")
    return "detached-" + head


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def scan(root):
    base = check_root(root)
    files = {}
    for folder in ("MaterialFunction", "Material"):
        directory = base / folder
        if not directory.is_dir():
            raise ValueError(f"Missing {folder} directory. Existing cache retained.")
        for p in sorted(directory.rglob("*.uasset")):
            files[PREFIX + p.relative_to(base).with_suffix("").as_posix()] = digest(p)
    if not files:
        raise ValueError("No packages found. Verify workspace sync before rebuilding.")
    return files


def export(root, paths):
    cli = root / "Tools/nxue/nxue.py"
    if not cli.is_file():
        raise ValueError("NxUE bridge unavailable in this checkout")
    with tempfile.TemporaryDirectory(prefix="ngm-") as tmp:
        result = Path(tmp) / "result.json"
        args_file = Path(tmp) / "args.json"
        args_file.write_text(json.dumps({"packages": sorted(paths), "project": str(root),
                                         "result": str(result)}), encoding="utf-8")
        proc = subprocess.run([sys.executable, "-B", str(cli), "--timeout", "65", "exec-python",
                               "--file", str(HERE / "ue_export.py"), "--allow-outside-project",
                               "--args-file", str(args_file)], cwd=root, stdin=subprocess.DEVNULL, capture_output=True,
                              encoding="utf-8", errors="replace", timeout=75,
                              env={**os.environ, "PYTHONUTF8": "1"})
        if proc.returncode or not result.is_file():
            msg = "Editor is running another checkout" if "another checkout" in proc.stderr else (
                "Editor export unavailable. Check NxUE status, UE Python and VibeUE.")
            raise ValueError(msg)
        return json.loads(result.read_text(encoding="utf-8"))


def summary(path, data, stamp):
    graph = data.pop("graph", {})
    nodes = graph.get("expressions", [])
    meta = graph.get("function", graph.get("material", {}))
    inputs, outputs, params, dynamics, calls = [], [], [], [], set()
    for n in nodes:
        kind, props = n["class"], n.get("properties", {})
        if kind in ("FunctionInput", "FunctionOutput"):
            entry = {"name": n.get("input_name", n.get("output_name")), "node": n["id"],
                     "description": n.get("description", ""), "order": n.get("sort_priority", 0)}
            if kind == "FunctionInput":
                entry.update(type=n.get("input_type_name"), preview=props.get("PreviewValue"),
                             use_preview=n.get("use_preview_value_as_default"))
                inputs.append(entry)
            else:
                outputs.append(entry)
        if n.get("parameter_name"):
            params.append({"name": n["parameter_name"], "type": kind, "group": n.get("group"),
                           "node": n["id"], "default": props.get("DefaultValue", props.get("Texture")),
                           "order": props.get("SortPriority"), "description": props.get("Desc", "")})
        if kind == "DynamicParameter":
            dynamics.append({"node": n["id"], "index": props.get("ParameterIndex"),
                             "channels": n.get("outputs", [])[:4], "default": props.get("DefaultValue")})
        if n.get("function_path"):
            calls.add(n["function_path"].split(".")[0])
    desc = meta.get("description", "").strip()
    purpose = desc.split("\n", 1)[-1] if desc else PURPOSE.get(path, "")
    data.update(observed=stamp, metadata=meta, purpose=purpose,
                purpose_source="editor" if desc else ("reference" if purpose else "unknown"),
                inputs=sorted(inputs, key=lambda x: x["order"]),
                outputs=sorted(outputs, key=lambda x: x["order"]), parameters=params,
                dynamic_parameters=dynamics, calls=sorted(calls), node_count=len(nodes))
    return data, graph


def related(changed, records, incoming=True):
    seen, queue = set(changed), list(changed)
    links = {}
    for src, record in records.items():
        for dest in set(record["calls"]) | set(record["references"]):
            a, b = (dest, src) if incoming else (src, dest)
            links.setdefault(a, set()).add(b)
    while queue:
        for item in links.get(queue.pop(), ()):
            if item not in seen:
                queue.append(item)
                seen.add(item)
    return seen - set(changed)


def sync(project="default", full=False, disk_only=False):
    roots = projects()
    if project not in roots:
        raise ValueError(f"Unknown project alias. Bind locally first. Available: {list(roots)}")
    root = Path(roots[project]).resolve()
    ref = branch(root)
    key = hashlib.sha256((os.path.normcase(str(root)) + "\0" + ref).encode()).hexdigest()[:24]
    db_path = HOME / "cache" / key / "index.sqlite"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(db_path, timeout=85)
    try:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY, payload TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS graphs(path TEXT PRIMARY KEY, payload TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, payload TEXT)")
        row = db.execute("SELECT payload FROM state WHERE id=1").fetchone()
        old = json.loads(row[0]) if row else {}
        files = scan(root)
        previous = old.get("files", {})
        created = files.keys() - previous.keys()
        removed = previous.keys() - files.keys()
        modified = {p for p in files.keys() & previous.keys() if files[p] != previous[p]}
        records = old.get("records", {})
        affected = related(modified | removed | created, records) & files.keys()
        pending = (created | modified | affected | (files.keys() - records.keys()))
        if old.get("format") != FORMAT:
            pending = set(files)
        # A failed manual refresh must not erase valid unchanged saved snapshots.
        unchanged = {p: rec for p, rec in records.items() if p in files and p not in pending} if full else {}
        if full:
            pending = set(files)
        stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
        for p in (removed | pending) - unchanged.keys():
            records.pop(p, None)
            db.execute("DELETE FROM graphs WHERE path=?", (p,))
        errors, problem, updated = {}, None, []
        if pending and not disk_only:
            try:
                batch = export(root, pending)
                if files != scan(root) or ref != branch(root):
                    raise RuntimeError("Checkout changed during export. Retry synchronization.")
                errors = batch["errors"]
                dirty = set(batch["dirty"])
                for p, item in batch["assets"].items():
                    if p not in pending:
                        raise RuntimeError("Unexpected package in export")
                    item["engine"] = batch["engine"]
                    item["quality"] = batch["quality"]
                    info, graph = summary(p, item, stamp)
                    db.execute("INSERT OR REPLACE INTO graphs VALUES(?,?)",
                               (p, json.dumps(graph, ensure_ascii=False)))
                    records[p] = info
                    updated.append(p)
                blocked = dirty | set(errors)
                for p in (blocked | related(blocked, records)) & files.keys():
                    records.pop(p, None)
                    db.execute("DELETE FROM graphs WHERE path=?", (p,))
                    errors.setdefault(p, "Unsaved or unavailable dependency")
            except (OSError, subprocess.SubprocessError, ValueError) as exc:
                problem = str(exc)[:320]
                if full and unchanged:
                    problem += " Full refresh failed. Unchanged records are previous snapshots."
        change = {"added": sorted(created), "modified": sorted(modified),
                  "removed": sorted(removed), "affected": sorted(affected)}
        if created or modified or removed or (full and not problem) or updated:
            event = {"at": stamp, "full": full, **change, "exported": len(set(updated) & records.keys())}
            db.execute("INSERT INTO history(payload) VALUES(?)", (json.dumps(event),))
            db.execute("DELETE FROM history WHERE id <= (SELECT max(id)-100 FROM history)")
        if ref != branch(root):
            raise RuntimeError("Branch changed during sync")
        if pending or removed:
            state = {"format": FORMAT, "files": files, "records": records}
            db.execute("INSERT OR REPLACE INTO state VALUES(1,?)", (json.dumps(state, ensure_ascii=False),))
        db.commit()
        report = {"project": project, "root": str(root), "branch": ref, "cache": str(db_path),
                  "packages": len(files), "indexed": len(records), "read_back": len(set(updated) & records.keys()),
                  "pending": sorted(files.keys() - records.keys()), "errors": errors, "warning": problem,
                  "scope": "Saved MaterialFunction/ and Material/ packages. UE facts are last read-back snapshots.",
                  **change}
        return report, files, records
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", type=Path, help="Trust and bind a local NextGame project root")
    parser.add_argument("--project", default="default")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--disk-only", action="store_true")
    args = parser.parse_args()
    if args.full and args.disk_only:
        parser.error("--full and --disk-only are mutually exclusive")
    if args.bind:
        bind(args.project, args.bind)
    print(json.dumps(sync(args.project, args.full, args.disk_only)[0], ensure_ascii=False, indent=2))
