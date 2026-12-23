"""A batch Maya session is used only when opening a Maya Binary model."""
import os
import sys
import maya.standalone

source, dest = sys.argv[1:]
maya.standalone.initialize(name="python")
try:
    from maya import cmds, mel
    cmds.loadPlugin("fbxmaya", quiet=True)
    cmds.file(source, open=True, force=True, prompt=False, executeScriptNodes=False,
              loadReferenceDepth="none", type="mayaBinary")
    if not cmds.ls(type="mesh", noIntermediate=True):
        raise ValueError("Missing polygon meshes")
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
finally:
    maya.standalone.uninitialize()
