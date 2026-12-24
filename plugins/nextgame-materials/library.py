"""Local, branch-isolated material index. No project or asset writes."""
import argparse
import csv
import hashlib
import html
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
SDC_DIRECTORY = Path("Plugins/GameMaterials/Content/SDCMaterials")
FORMAT = 2
with (HERE / "guides/catalog.tsv").open(encoding="utf-8-sig") as f:
    PURPOSE = {PREFIX + row["path"]: row["purpose"] for row in csv.DictReader(f, delimiter="\t")}


def saved_projects():
    return json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.is_file() else {}


def projects():
    roots = saved_projects()
    default = os.environ.get("NEXTGAME_MATERIALS_PROJECT")
    if default and "default" not in roots:
        if not Path(default).is_absolute():
            raise ValueError("NEXTGAME_MATERIALS_PROJECT must be an absolute path")
        roots["default"] = default
    return roots


def check_root(root):
    base = root / SDC_DIRECTORY
    if not (root / "NextGame.uproject").is_file() or not base.is_dir():
        raise ValueError("NextGame.uproject or SDCMaterials missing. Check the configured checkout.")
    return base


def bind(name, directory):
    root = Path(directory).resolve(strict=True)
    check_root(root)
    if not name.strip():
        raise ValueError("Invalid project name")
    saved = saved_projects()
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


def inventory_marker(files):
    """Stable across machines. Reuse the saved material hashes from scan()."""
    data = json.dumps(files, sort_keys=True, separators=(",", ":")).encode()
    return "<!-- SDC material SHA256 " + hashlib.sha256(data).hexdigest() + " -->"


def keeper_route(root, files, pending):
    """Optional agent handoff. Never discover a parent pack or start Keeper."""
    base = root / SDC_DIRECTORY
    pack = base / "docs/project-design"
    try:
        if not (pack / "manifest.json").is_file() or not (pack / "index.md").is_file():
            return None
        reference = base / "SDCReference.md"
        for path in (pack / "manifest.json", pack / "index.md", reference):
            if path.resolve() != path.absolute():
                return None
        route = {"root": str(base), "index": "docs/project-design/index.md",
                 "module": "sdc-materials", "material_snapshot": "unavailable"}
        if pending:
            route["material_snapshot"] = "pending"
        elif reference.is_file():
            with reference.open("rb") as f:
                marker = f.readline(160).rstrip(b"\r\n")
            route["material_snapshot"] = "matched" if marker == inventory_marker(files).encode() else "changed"
        return route
    except (OSError, RuntimeError):
        return None


def sdc_reference(project):
    """Render local evidence for a manual refresh. No editor, pack or project writes."""
    report, files, index = sync(project, disk_only=True)
    if report["pending"] or report["paused"] or report["warning"]:
        raise ValueError("SDC snapshot incomplete. Check materials_search and sync pending packages before export.")
    base = check_root(Path(report["root"]))
    rows = [inventory_marker(files), "# SDC 材质资产摘要", "",
            "由 materials_guide 的 sdc 主题生成。仅含已保存的图快照和配套资产文件名。"
            "首行指纹只覆盖 Material 和 MaterialFunction。参数为图中声明，含可能未启用的分支。", ""]
    for folder in ("Material", "MaterialFunction"):
        paths = sorted(p for p in files if p.startswith(PREFIX + folder + "/"))
        rows.extend([f"## {folder}（{len(paths)}）", ""])
        for path in paths:
            item = index[path]
            label = path.removeprefix(PREFIX)
            if folder == "Material":
                switches = ", ".join(sorted(item["static_switches"]))
                rows.append(f"- {label} · {item['metadata'].get('blend_mode')} · {switches}")
            else:
                pins = [", ".join(str(pin["name"]) for pin in item[key]) for key in ("inputs", "outputs")]
                rows.append(f"- {label} · {pins[0]} → {pins[1]}")
        rows.append("")
    rows.extend(["## 主图、遮罩和精修的直接参数声明", ""])
    names = {"BaseTexChannel", "BaseAlphaChannel", "BaseAlphaMulMask", "Opacity_Refine", "MaskChannelWeights"}
    for path in sorted(files):
        params = [f"{p['name']}={p['default']}" for p in index[path]["parameters"] if p["name"] in names]
        if params:
            rows.append(f"- {path.removeprefix(PREFIX)} · " + " · ".join(params))
    rows.extend(["", "## 资产内的参数说明（同文合并，仅作参考）", ""])
    notes = {}
    for path in sorted(files):
        for param in index[path]["parameters"]:
            if param["name"] in names or param["name"] == "MaskTex":
                desc = " ".join(param["description"].split())
                if desc:
                    notes.setdefault((param["name"], desc), []).append(path.rsplit("/", 1)[1])
    for (name, desc), owners in sorted(notes.items()):
        rows.append(f"- {name} · {', '.join(owners)} · {html.escape(desc)}")
    rows.extend(["", "## 配套资产（仅列文件，不推断用途或引用）", ""])
    for folder in sorted(base.iterdir()):
        if folder.name not in {"BaseTexture", "Curve", "MaterialParameterCollection", "PhysicsMaterial", "RuntimeVirtualTexture"} or not folder.is_dir():
            continue
        if folder.resolve() != folder.absolute():
            continue
        names = sorted(p.relative_to(folder).as_posix() for p in folder.rglob("*.uasset"))
        if names:
            rows.append(f"- {folder.name} · " + ", ".join(names))
    return "\n".join(rows) + "\n"


class ExportInterrupted(RuntimeError):
    def __init__(self, message, package=None):
        super().__init__(message)
        self.package = package


def normalize_graph(raw, item):
    """Decode only in the external interpreter. Reject broken edges before indexing."""
    graph = json.loads(raw)
    key = {"Material": "material", "MaterialFunction": "function"}[item["class"]]
    if not isinstance(graph.get("expressions"), list) or not isinstance(graph.get(key), dict) or not graph[key]:
        raise ValueError("Incomplete graph export")
    graph[key].update(item.pop("properties", {}))
    nodes = graph["expressions"]
    ids = {node["id"]: i for i, node in enumerate(nodes)}
    if len(ids) != len(nodes):
        raise ValueError("Duplicate expression ID")
    for node in nodes:
        node["id"] = ids[node["id"]]
        node.pop("class_full", None)
    for edge in graph.get("connections", []):
        for k in ("source_id", "target_id"):
            edge[k] = ids[edge[k]]
    for edge in graph.get("output_connections", []):
        edge["expression_id"] = ids[edge["expression_id"]]
    return graph


def export(root, paths):
    cli = root / "Tools/nxue/nxue.py"
    if not cli.is_file():
        raise ExportInterrupted("NxUE bridge unavailable in this checkout")
    with tempfile.TemporaryDirectory(prefix="ngm-") as tmp:
        result = Path(tmp) / "result.json"
        args_file = Path(tmp) / "args.json"
        args_file.write_text(json.dumps({"packages": paths, "project": str(root),
                                         "result": str(result)}), encoding="utf-8")
        try:
            proc = subprocess.run([sys.executable, "-B", str(cli), "--timeout", "65", "exec-python",
                                   "--file", str(HERE / "ue_export.py"), "--allow-outside-project",
                                   "--args-file", str(args_file)], cwd=root, stdin=subprocess.DEVNULL,
                                  capture_output=True, encoding="utf-8", errors="replace", timeout=75,
                                  env={**os.environ, "PYTHONUTF8": "1"})
        except (OSError, subprocess.SubprocessError):
            proc = None
        if not proc or proc.returncode or not result.is_file():
            marker = result.with_name("current")
            current = marker.read_text(encoding="utf-8") if marker.is_file() else None
            if current in paths:
                raise ExportInterrupted("Editor export interrupted at " + current, current)
            if proc and "another checkout" in proc.stderr:
                raise ExportInterrupted("Editor is running another checkout")
            raise ExportInterrupted("Editor unavailable. Check NxUE, UE Python and VibeUE.")
        batch = json.loads(result.read_text(encoding="utf-8"))
        assets, errors = batch["assets"], batch["errors"]
        if set(assets) | set(errors) != set(paths) or set(assets) & set(errors):
            raise ExportInterrupted("Mismatched editor response")
        for i, path in enumerate(paths):
            if path in assets:
                try:
                    raw = result.with_name(f"{i}.graph").read_text(encoding="utf-8")
                    assets[path]["graph"] = normalize_graph(raw, assets[path])
                except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError) as exc:
                    errors[path] = f"Invalid graph: {exc}"[:300]
                    del assets[path]
        return batch


def chunks(paths):
    # A material may block on shader compilation. Isolate it and limit the
    # cheaper function batches so editor work is released between requests.
    funcs = sorted(p for p in paths if p.startswith(PREFIX + "MaterialFunction/"))
    for i in range(0, len(funcs), 6):
        yield funcs[i:i + 6]
    for path in sorted(set(paths) - set(funcs)):
        yield [path]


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


def sync(project="default", full=False, disk_only=False, retry_failed=False):
    if disk_only and (full or retry_failed):
        raise ValueError("Disk inventory cannot refresh or retry editor exports")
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
        initial_paths = set(records)
        affected = related(modified | removed | created, records) & files.keys()
        pending = (created | modified | affected | (files.keys() - records.keys()))
        if old.get("format") != FORMAT:
            pending = set(files)
        # A failed manual refresh must not erase valid unchanged saved snapshots.
        unchanged = (records.keys() & files.keys()) - pending if full else set()
        if full:
            pending = set(files)
        stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
        for p in (removed | pending) - unchanged:
            records.pop(p, None)
            db.execute("DELETE FROM graphs WHERE path=?", (p,))
        errors, problem, updated = {}, None, []
        paused = {p: h for p, h in old.get("paused", {}).items() if files.get(p) == h}
        if retry_failed and not disk_only:
            pending.update(paused)
        for p in paused if not retry_failed else ():
            errors[p] = "Export paused after interruption. Check editor, then use retry_failed=true."
        # Catalog changes should reach existing snapshots without opening UE.
        for p, record in records.items():
            if record.get("purpose_source") != "editor":
                record["purpose"] = PURPOSE.get(p, "")
                record["purpose_source"] = "reference" if record["purpose"] else "unknown"
        dirty = set()
        if pending and not disk_only:
            context = None
            for group in chunks(pending if retry_failed else pending - paused.keys()):
                try:
                    batch = export(root, group)
                    env = batch["engine"], batch["quality"]
                    if context and context != env:
                        raise RuntimeError("Engine or quality changed during export. Retry synchronization.")
                    context = env
                    dirty.update(batch["dirty"])
                    errors.update(batch["errors"])
                    for p, item in batch["assets"].items():
                        item["engine"], item["quality"] = env
                        try:
                            info, graph = summary(p, item, stamp)
                        except (KeyError, TypeError, ValueError, AttributeError) as exc:
                            errors[p] = f"Invalid metadata: {exc}"[:300]
                            continue
                        db.execute("INSERT OR REPLACE INTO graphs VALUES(?,?)",
                                   (p, json.dumps(graph, ensure_ascii=False)))
                        paused.pop(p, None)
                        records[p] = info
                        updated.append(p)
                except ExportInterrupted as exc:
                    problem = str(exc)
                    if exc.package:
                        paused[exc.package] = files[exc.package]
                        errors[exc.package] = "Interrupted. Check editor before retry_failed=true."
                    break
                except (OSError, ValueError, KeyError, TypeError) as exc:
                    problem = f"Export stopped: {exc}"[:320]
                    break
            if files != scan(root):
                raise RuntimeError("Checkout changed during export. Retry synchronization.")
            # A newly exported caller may reference an earlier failed batch.
            blocked = dirty | (files.keys() - records.keys())
            invalid = (dirty | related(blocked, records)) & files.keys()
            # An older caller can have been refreshed against a failed dependency.
            invalid.update(related(set(errors), records) & set(updated))
            for p in invalid:
                records.pop(p, None)
                db.execute("DELETE FROM graphs WHERE path=?", (p,))
                errors.setdefault(p, "Unsaved or unavailable dependency")
            if full and (problem or errors) and unchanged:
                problem = (problem or "Incomplete refresh.") + " Some unchanged records are previous snapshots."
        if paused:
            problem = (problem or "") + " Interrupted assets paused. Inspect paused before retry_failed=true."
        if disk_only and files.keys() - records.keys():
            problem = (problem or "") + " Saved packages pending. Use materials_sync to read from the editor."
        change = {"added": sorted(created), "modified": sorted(modified),
                  "removed": sorted(removed), "affected": sorted(affected)}
        if created or modified or removed or (full and not problem) or updated:
            event = {"at": stamp, "full": full, **change, "exported": len(set(updated) & records.keys())}
            db.execute("INSERT INTO history(payload) VALUES(?)", (json.dumps(event),))
            db.execute("DELETE FROM history WHERE id <= (SELECT max(id)-100 FROM history)")
        if ref != branch(root):
            raise RuntimeError("Branch changed during sync")
        if (updated or created or modified or removed or records.keys() != initial_paths
                or old.get("catalog") != PURPOSE or old.get("paused") != paused or old.get("format") != FORMAT):
            state = {"format": FORMAT, "files": files, "records": records, "paused": paused, "catalog": PURPOSE}
            db.execute("INSERT OR REPLACE INTO state VALUES(1,?)", (json.dumps(state, ensure_ascii=False),))
        db.commit()
        report = {"project": project, "root": str(root), "branch": ref, "cache": str(db_path),
                  "packages": len(files), "indexed": len(records), "read_back": len(set(updated) & records.keys()),
                  "pending": sorted(files.keys() - records.keys()), "paused": sorted(paused), "errors": errors, "warning": problem,
                  "scope": "Saved MaterialFunction/ and Material/ packages. UE facts are last read-back snapshots.",
                  **change}
        route = keeper_route(root, files, report["pending"])
        if route:
            report["keeper"] = route
        return report, files, records
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", type=Path, help="Trust and bind a local NextGame project root")
    parser.add_argument("--project", default="default")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--disk-only", action="store_true")
    parser.add_argument("--retry-failed", action="store_true")
    args = parser.parse_args()
    if args.disk_only and (args.full or args.retry_failed):
        parser.error("--disk-only cannot be combined with --full or --retry-failed")
    if args.bind:
        bind(args.project, args.bind)
    print(json.dumps(sync(args.project, args.full, args.disk_only, args.retry_failed)[0], ensure_ascii=False, indent=2))
