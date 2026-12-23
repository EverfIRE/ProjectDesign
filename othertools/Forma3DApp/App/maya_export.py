"""Isolated batch conversion of Maya ASCII and Binary scenes."""
import os
import sys
import json
from pathlib import Path
import maya.standalone

def convert(source, dest):
    cmds.file(source, open=True, force=True, prompt=False, executeScriptNodes=False,
              loadReferenceDepth="none", type="mayaAscii" if source.lower().endswith(".ma") else "mayaBinary")
    if not cmds.ls(type="mesh", noIntermediate=True) and not cmds.ls(type="joint"):
        raise ValueError("Missing polygon meshes or joints")
    for command in [
        "FBXResetExport", "FBXExportUpAxis y", "FBXExportSkins -v true",
        "FBXExportShapes -v true", "FBXExportBakeComplexAnimation -v true",
        "FBXExportCameras -v false", "FBXExportLights -v false",
        "FBXExportEmbeddedTextures -v true", "FBXExportInAscii -v false",
    ]:
        mel.eval(command)
    # The FBX translator receives a filesystem argument, never a MEL expression with a model path.
    cmds.file(dest, exportAll=True, force=True, prompt=False, type="FBX export")
    if os.path.getsize(dest) < 64:
        raise RuntimeError("FBX export failed")
    folder=Path(dest).parent
    (folder/"geometry.ready").touch()
    try:
        inputs=set(cmds.file(query=True,list=True) or [])
        for node in cmds.ls(type="file"):
            path=cmds.getAttr(node+".fileTextureName")
            if path:
                inputs.add(cmds.workspace(expandName=path))
        if not any("<" in p or "#" in p for p in inputs):
            (folder/"inputs.json").write_text(json.dumps(sorted(inputs)),encoding="utf8")
    except Exception:
        pass
    # Release geometry, handles, units and animation state before the next file.
    cmds.file(new=True, force=True)
    (folder/"session.ready").touch()


maya.standalone.initialize(name="python")
try:
    from maya import cmds, mel
    cmds.loadPlugin("fbxmaya", quiet=True)
    if sys.argv[1:] == ["--session"]:
        for line in sys.stdin.buffer:
            convert(*json.loads(line))
    else:
        convert(*sys.argv[1:])
finally:
    maya.standalone.uninitialize()
