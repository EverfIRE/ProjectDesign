"""Headless FBX regression asset with a concave n-gon, shared corners and two shapes."""
from pathlib import Path
import sys
import bpy

assert bpy.app.background
bpy.ops.wm.read_factory_settings(use_empty=True)
folder = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
folder.mkdir(exist_ok=True, parents=True)
mesh = bpy.data.meshes.new('Panel')
mesh.from_pydata([(0,0,0),(2,0,0),(2,2,0),(1,1,0),(0,2,0),(1,0,-1)],
                 [], [(0,1,2,3,4),(1,0,5)])
mesh.update()
obj = bpy.data.objects.new('Panel', mesh)
bpy.context.collection.objects.link(obj)
bpy.context.view_layer.objects.active = obj
obj.select_set(True)
obj.shape_key_add(name='Basis')
bpy.context.scene.frame_end = 25
obj.keyframe_insert('rotation_euler',frame=1)
obj.rotation_euler.z=0.5
obj.keyframe_insert('rotation_euler',frame=25)
for name,vertex,delta in [('Fold',0,0.75),('Lift',3,-0.5)]:
    key = obj.shape_key_add(name=name)
    key.data[vertex].co.z += delta
    for frame,value in ((1,0),(13,1),(25,0)):
        key.value = value
        key.keyframe_insert('value', frame=frame)
bpy.context.scene.frame_set(1)
for animate in (True, False):
    file = folder / ('morph.fbx' if animate else 'neutral.fbx')
    bpy.ops.export_scene.fbx(filepath=str(file),use_mesh_modifiers=False,
                             bake_anim=animate,bake_anim_simplify_factor=0,
                             bake_anim_use_all_actions=False,bake_anim_use_nla_strips=False)
