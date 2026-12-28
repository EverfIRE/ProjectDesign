"""Extract local skeletal transforms when a preview mesh is unavailable."""
import bisect
import json
import re
import unreal


def export(obj, file, preview=False, source_mesh=False):
    if file.suffix == ".glb":
        options = unreal.GLTFExportOptions()
        options.set_editor_property("bake_material_inputs", unreal.GLTFMaterialBakeMode.DISABLED)
        options.set_editor_property("export_vertex_skin_weights", True)
        if isinstance(obj,unreal.AnimSequence):
            options.set_editor_property("export_preview_mesh", preview)
        unreal.GLTFExporter.export_to_gltf(obj, str(file), options, set())
        return file.is_file() and file.stat().st_size > 64
    task = unreal.AssetExportTask()
    task.object, task.filename = obj, str(file)
    task.automated = task.replace_identical = True
    task.prompt = task.selected = False
    if file.suffix == ".fbx":
        task.options = unreal.FbxExportOption()
        for key in ("ascii", "level_of_detail", "collision"):
            task.options.set_editor_property(key, False)
        if source_mesh:
            try:
                task.options.set_editor_property("export_source_mesh", True)
            except Exception as exc:
                unreal.log_warning("Forma source mesh export unavailable: "+str(exc))
        if isinstance(obj,unreal.AnimSequence):
            task.options.set_editor_property("export_preview_mesh", preview)
    return unreal.Exporter.run_asset_export_task(task) and file.is_file() and file.stat().st_size > 64


def sample(anim, skeleton, frames, duration):
    ref = skeleton.get_reference_pose()
    names = [n for n in ref.get_bone_names() if not str(n).startswith("VB ")]
    lib = unreal.AnimationLibrary
    tracks = []
    for n in names:
        path = lib.find_bone_path_to_root(anim, n)
        tracks.append(dict(name=str(n), parent=str(path[1]) if len(path)>1 else "", keys=[]))
    opts = unreal.AnimPoseEvaluationOptions()
    for i in range(frames+1):
        pose = anim.get_anim_pose_at_time(duration*i/frames,opts)
        for name, track in zip(names,tracks):
            tf = pose.get_bone_pose(name, unreal.AnimPoseSpaces.LOCAL)
            p,q,s = tf.translation, tf.rotation, tf.scale3d
            track["keys"].extend(round(v,7) for v in (p.x,p.y,p.z,q.x,q.y,q.z,q.w,s.x,s.y,s.z))
    return tracks


def reference(skeleton, folder):
    # The UE parent-path API takes a sequence. Create an unsaved asset in
    # the isolated scratch project solely to access the exact hierarchy.
    factory=unreal.AnimSequenceFactory()
    factory.set_editor_property("target_skeleton",skeleton)
    seq=unreal.AssetToolsHelpers.get_asset_tools().create_asset("Reference","/Game/FormaPreview",unreal.AnimSequence,factory)
    pose=skeleton.get_reference_pose()
    tracks=[]
    for bone in pose.get_bone_names():
        if str(bone).startswith("VB "):
            continue
        path=unreal.AnimationLibrary.find_bone_path_to_root(seq,bone)
        tf=pose.get_ref_bone_pose(bone,unreal.AnimPoseSpaces.LOCAL)
        p,q,s=tf.translation,tf.rotation,tf.scale3d
        tracks.append(dict(name=str(bone),parent=str(path[1]) if len(path)>1 else "",
                           keys=[p.x,p.y,p.z,q.x,q.y,q.z,q.w,s.x,s.y,s.z]))
    if not tracks:
        return False
    (folder / "model.motion").write_text(json.dumps(dict(name=skeleton.get_name(),duration=0,frames=0,
                                                        tracks=tracks),allow_nan=False),encoding="utf-8")
    return True


def curve(text, frames, default):
    # The editor's FK section stores nine scalar channels per transform.
    # Entries at time zero can omit Value entirely in the text export.
    match = re.search(r'DefaultValue=([-\d.eE+]+)',text)
    if match:
        default = float(match.group(1))
    def values(field):
        start = text.find(field+'=(')
        if start < 0:
            return []
        data = text[start+len(field)+2:]
        result = []
        depth = 0
        for i,c in enumerate(data):
            if c == '(':
                if depth == 0:
                    first = i
                depth += 1
            elif c == ')':
                if not depth:
                    break
                depth -= 1
                if not depth:
                    number = re.search(r'\bValue=([-\d.eE+]+)',data[first:i])
                    result.append(float(number.group(1)) if number else 0.)
        return result
    times, keys = values("Times"), values("Values")
    if not keys:
        return [default]*(frames+1)
    if len(times)!=len(keys):
        times = list(range(len(keys)))
    result = []
    for i in range(frames+1):
        j = bisect.bisect_right(times,i)
        if j==0 or j==len(keys):
            result.append(keys[0 if j==0 else -1])
        else:
            a=(i-times[j-1])/(times[j]-times[j-1])
            result.append(keys[j-1]*(1-a)+keys[j]*a)
    return result


def detached(anim, folder, frames):
    # With no USkeleton the evaluated pose and Sequencer channel proxy are
    # empty. The serialized FK curves are still available through UE's T3D
    # exporter. This is data only, no source text is ever evaluated.
    file = folder / "tracks.t3d"
    if not export(anim,file):
        return []
    data = file.read_bytes()
    file.unlink()
    text = data.decode("utf-16" if data[:2] in (b'\xff\xfe',b'\xfe\xff') else "utf-8",errors="replace")
    tracks=[]
    for line in text.splitlines():
        if "TransformParameterNamesAndCurves(" not in line:
            continue
        name = re.search(r'ParameterName="([^"]+)"',line)
        if not name:
            continue
        axes = {}
        splits = re.split(r'(Translation|Rotation|Scale)\[(\d)\]=',line)
        for i in range(1,len(splits),3):
            group, axis, raw = splits[i:i+3]
            axes[(group,int(axis))] = curve(raw, frames, 1 if group=="Scale" else 0)
        if not axes:
            continue
        keys = []
        for i in range(frames+1):
            r,p,y = (axes[("Rotation",k)][i] if ("Rotation",k) in axes else 0 for k in range(3))
            q = unreal.Rotator(roll=r,pitch=p,yaw=y).quaternion()
            keys.extend(axes[("Translation",k)][i] if ("Translation",k) in axes else 0 for k in range(3))
            keys.extend(round(v,7) for v in (q.x,q.y,q.z,q.w))
            keys.extend(axes[("Scale",k)][i] if ("Scale",k) in axes else 1 for k in range(3))
        tracks.append(dict(name=name.group(1).removesuffix("_CONTROL"),keys=keys))
    return tracks


def write(anim, folder, output=None):
    model = anim.get_editor_property("data_model_interface")
    duration = float(anim.get_play_length())
    frames = max(1, int(model.get_number_of_frames()) if model else round(duration*30))
    skeleton = anim.get_skeleton()
    tracks = sample(anim,skeleton,frames,duration) if skeleton else detached(anim,folder,frames)
    if not tracks:
        return False
    with (output or folder / "model.motion").open('w',encoding="utf8") as stream:
        json.dump(dict(name=anim.get_name(),duration=duration,frames=frames,tracks=tracks,
                       inferred=not bool(skeleton)),stream,ensure_ascii=False,allow_nan=False,separators=(',',':'))
    return True
