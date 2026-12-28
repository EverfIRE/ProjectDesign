"""Run against a local, uncooked SkeletalMesh without opening a window."""
import argparse
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import time
from urllib.parse import urlparse, parse_qs
from urllib.request import urlopen
from urllib.error import HTTPError


def check(core, source, invalid=False, refresh=False):
    env = dict(os.environ, FORMA_NATIVE_HOST="1", FORMA_REFRESH=str(int(refresh)))
    with subprocess.Popen([core, source], env=env, stdout=subprocess.PIPE, text=True) as process:
        try:
            line = process.stdout.readline().strip()
            assert line.startswith("FORMA_URL="), line
            url = urlparse(line.split("=", 1)[1])
            key = parse_qs(url.query)["session"][0]
            origin = "http://" + url.netloc
            api = origin + "/api/session/" + key
            main = origin + "/model/" + key + "/main"
            deadline = time.monotonic() + 250
            while True:
                with urlopen(api, timeout=5) as response:
                    info = json.load(response)
                assert info["name"] == source.name, info
                if info["kind"] != "converting":
                    break
                assert time.monotonic() < deadline, "conversion timeout"
                time.sleep(.2)
            if invalid:
                assert info["kind"] == "error" and info["text"], info
                try:
                    with urlopen(main, timeout=5):
                        raise AssertionError("failed session served raw input")
                except HTTPError as exc:
                    assert exc.code == 404
                print("Invalid input:", info["text"])
                return
            assert info["kind"] == "file" and info["sourceExt"] == "uasset", info
            assert info["ext"] == "glb" and info["url"] == "/model/" + key + "/", info
            with urlopen(main, timeout=10) as response:
                magic, version, total, length, kind = struct.unpack("<4sIII4s", response.read(20))
                assert magic == b"glTF" and version == 2 and kind == b"JSON"
                model = json.loads(response.read(length))
                assert len(response.read()) + 20 + length == total
            assert model["skins"][0]["joints"]
            triangles = 0
            for mesh in model["meshes"]:
                for part in mesh["primitives"]:
                    assert {"POSITION", "JOINTS_0", "WEIGHTS_0"} <= part["attributes"].keys()
                    triangles += model["accessors"][part["indices"]]["count"] // 3
            assert triangles > 0
            print(source.name, "triangles", triangles, "joints", len(model["skins"][0]["joints"]),
                  "cached", info["cached"])
        finally:
            process.terminate()
            try:
                assert process.wait(10) == 0
            except subprocess.TimeoutExpired:
                process.kill()
                raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("asset", type=Path)
    parser.add_argument("--core", type=Path, default=Path("out/package/Forma3D.app/Contents/Resources/Forma3D"))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        bad = Path(temp) / "无效 资源.uasset"
        bad.write_bytes(b"invalid package")
        check(args.core, bad, invalid=True)
    check(args.core, args.asset.resolve(), refresh=True)
    check(args.core, args.asset.resolve())
