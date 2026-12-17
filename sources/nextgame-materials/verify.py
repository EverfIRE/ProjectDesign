"""Offline plugin checks. No project access, UE process or SDK required."""
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
import library as lib


def check_graph():
    raw = {"material": {"name": "M"}, "expressions": [{"id": "a"}, {"id": "b"}],
           "connections": [{"source_id": "b", "target_id": "a"}],
           "output_connections": [{"expression_id": "b"}]}
    graph = lib.normalize_graph(json.dumps(raw), {"class": "Material"})
    assert graph["connections"] == [{"source_id": 1, "target_id": 0}]
    assert graph["output_connections"] == [{"expression_id": 1}]
    for bad_id in ("a", "c"):
        raw["expressions"][1]["id"] = bad_id
        try:
            lib.normalize_graph(json.dumps(raw), {"class": "Material"})
        except (KeyError, ValueError):
            continue
        raise AssertionError("Accepted duplicate ID or broken edge")


def check_sync(root):
    base = root / "Plugins/GameMaterials/Content/SDCMaterials"
    (root / "NextGame.uproject").touch()
    for directory in ("MaterialFunction", "Material"):
        (base / directory).mkdir(parents=True)
    source = base / "MaterialFunction/F.uasset"
    source.write_bytes(b"1")
    (base / "Material/M.uasset").touch()
    f, m = lib.PREFIX + "MaterialFunction/F", lib.PREFIX + "Material/M"
    calls = []

    def fake_export(project, group):
        calls.append(group)
        if group == [m] and interrupt:
            raise lib.ExportInterrupted("interrupted", m)
        assets = {p: {"graph": {}, "references": [f] if p == m else []} for p in group}
        return dict(engine="offline", quality="1", assets=assets, errors={}, dirty=[])

    with (patch.object(lib, "HOME", root / "data"),
          patch.object(lib, "projects", return_value={"default": str(root)}),
          patch.object(lib, "export", fake_export)):
        interrupt = True
        assert lib.sync(disk_only=True)[0]["indexed"] == 0 and not calls
        assert lib.sync()[0]["paused"] == [m]
        assert calls == [[f], [m]]
        calls.clear()
        assert lib.sync(full=True)[0]["pending"] == [m] and calls == [[f]]
        interrupt = False
        assert lib.sync(retry_failed=True)[0]["indexed"] == 2
        interrupt = True
        report = lib.sync(full=True)[0]
        assert report["paused"] == [m] and report["indexed"] == 2
        calls.clear()
        assert lib.sync()[0]["paused"] == [m] and not calls
        (base / "Material/M.uasset").write_bytes(b"changed")
        interrupt = False
        assert lib.sync()[0]["paused"] == [] and calls == [[m]]
        source.write_bytes(b"2")
        calls.clear()
        assert lib.sync(disk_only=True)[0]["affected"] == [m] and not calls
        assert lib.sync()[0]["read_back"] == 2


if __name__ == "__main__":
    check_graph()
    with tempfile.TemporaryDirectory() as tmp:
        check_sync(Path(tmp))
    print("Graph validation, inventory, dependencies and interruption recovery passed.")
