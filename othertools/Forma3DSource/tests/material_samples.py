"""Run after tests/fixtures.mjs using a headless, factory-startup Blender."""
import bpy
import shutil
import sys
from pathlib import Path

assert bpy.app.background
root = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
folder = root / 'external' / '资源' / 'Textures'
folder.mkdir(parents=True, exist_ok=True)
for sub in ('embedded', 'missing', 'relocated'):
    (root / sub).mkdir(exist_ok=True)
image = folder / 'color map.png'
shutil.copyfile(root / 'map.png', image)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=2)
cube = bpy.context.active_object
mat = bpy.data.materials.new(name='Textured')
mat.use_nodes = True
nodes = mat.node_tree.nodes
tex = nodes.new('ShaderNodeTexImage')
tex.image = bpy.data.images.load(str(image))
bsdf = nodes.get('Principled BSDF')
mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
cube.data.materials.append(mat)

def export(name, mode, embed=False):
    result = bpy.ops.export_scene.fbx(filepath=str(root / name), path_mode=mode,
                                      embed_textures=embed, bake_anim=False)
    assert 'FINISHED' in result

export('embedded/embedded.fbx', 'COPY', True)
export('external/external.fbx', 'RELATIVE')
shutil.copyfile(root / 'external/external.fbx', root / 'missing/missing.fbx')
shutil.copyfile(root / 'external/external.fbx', root / 'relocated/relocated.fbx')
shutil.copyfile(image, root / 'relocated/color map.png')
bpy.ops.export_scene.gltf(filepath=str(root / 'embedded/embedded.glb'),export_format='GLB')
