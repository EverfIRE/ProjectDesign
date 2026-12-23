# Run in a fresh, headless, factory-startup Blender only.
import bpy, sys, os, json

assert bpy.app.background
dst=os.path.abspath(sys.argv[sys.argv.index('--')+1])
os.makedirs(dst,exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=1)
part=bpy.context.active_object
part.name='Test'
part.dimensions=(1,2,3)
part.location=(0,0,1.5)
bpy.ops.object.transform_apply(location=True,rotation=True,scale=True)
bpy.context.scene.frame_end=24
part.keyframe_insert('rotation_euler',frame=1)
part.rotation_euler.z=1.57
part.keyframe_insert('rotation_euler',frame=24)
bpy.context.scene.frame_set(1)
def path(ext):
    return os.path.join(dst,'block.'+ext)
bpy.ops.wm.save_as_mainfile(filepath=path('blend'))
bpy.ops.export_scene.gltf(filepath=path('glb'),export_format='GLB')
bpy.ops.export_scene.gltf(filepath=path('gltf'),export_format='GLTF_SEPARATE')
bpy.ops.export_scene.gltf(filepath=path('draco.glb'),export_format='GLB',export_draco_mesh_compression_enable=True)
bpy.ops.export_scene.fbx(filepath=path('fbx'),axis_up='Z',axis_forward='Y')
bpy.ops.wm.usd_export(filepath=path('usda'))
bpy.ops.wm.usd_export(filepath=path('usdc'))
bpy.ops.wm.usd_export(filepath=path('usdz'))
bpy.ops.wm.alembic_export(filepath=path('abc'),start=1,end=24,as_background_job=False)
bpy.ops.wm.ply_export(filepath=path('ply'))
bpy.ops.wm.stl_export(filepath=path('stl'))
print(json.dumps({'blender':list(bpy.app.version),'samples':os.listdir(dst)}))
