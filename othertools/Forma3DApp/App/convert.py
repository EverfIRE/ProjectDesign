"""Single-use desktop adapter. Never execute scripts stored in a model."""
import bpy
import json
import os
import sys
from pathlib import Path

src, dest = sys.argv[sys.argv.index("--") + 1:]
if src.lower().endswith(".blend"):
    result = bpy.ops.wm.open_mainfile(filepath=src, load_ui=False, use_scripts=False)
elif src.lower().endswith(".abc"):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.wm.alembic_import(filepath=src, as_background_job=False)
elif src.lower().endswith(".max"):
    if bpy.app.version < (5, 2, 0):
        raise RuntimeError("MAX requires Blender 5.2+")
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from BlenderMax import import_max

    class ImportNotes:
        @staticmethod
        def report(level, message):
            print(str(level), message)

    # The adapter starts in Blender's factory scene. Clear its objects without
    # reloading factory settings and rebuilding a second startup scene.
    bpy.data.batch_remove(list(bpy.data.objects))
    result = import_max.load(
        ImportNotes(), bpy.context, filepath=src, use_image_search=False,
        object_filter={'MATERIAL', 'UV', 'PRIMITIVE', 'EMPTY', 'ARMATURE', 'SHAPE'},
        use_animation=True, scale_objects=1.0,
    )
    if not any(o.type == 'MESH' for o in bpy.context.scene.objects):
        raise ValueError("No supported meshes in this MAX scene")
else:
    raise ValueError("Expected .blend, .abc or .max")
if "FINISHED" not in result:
    raise ValueError("Import failed")
result = bpy.ops.export_scene.gltf(
    filepath=dest, export_format="GLB", export_yup=True, use_visible=True,
    export_animations=True, export_cameras=False, export_lights=False,
    export_apply=True, export_gn_mesh=True,
)
if "FINISHED" not in result or not os.path.isfile(dest):
    raise ValueError("Export failed")
Path(dest).with_name("geometry.ready").touch()
try:
    inputs=set(bpy.utils.blend_paths(absolute=True,packed=False))
    inputs.update(bpy.path.abspath(im.filepath,library=im.library) for im in bpy.data.images
                  if im.filepath and not im.packed_file and im.source=='FILE')
    if not any(im.source in ('SEQUENCE','TILED') for im in bpy.data.images):
        Path(dest).with_name("inputs.json").write_text(json.dumps(sorted(p for p in inputs if p)),encoding="utf8")
except Exception:
    pass
print(json.dumps({"version": list(bpy.app.version), "glbBytes": os.path.getsize(dest)}))
