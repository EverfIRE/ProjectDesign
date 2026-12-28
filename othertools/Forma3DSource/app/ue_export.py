"""Runs inside a new, content-only Unreal project, never the original user project."""
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import unreal

project = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))
sys.path.insert(0,str(project))
import ue_materials
import ue_motion
dest = project / "model.fbx"
# With -nullrhi, UE 5.8's FBX exporter requires a renderable component
# for skeletal meshes. glTF reads the skin directly without a GPU.
skinned = dest.with_suffix(".glb") if sys.platform == "darwin" else dest
selection = json.loads((project / "selection.json").read_text(encoding="utf-8-sig"))
registry = unreal.AssetRegistryHelpers.get_asset_registry()
mesh_types = (unreal.StaticMesh, unreal.SkeletalMesh)
staged = {selection["package"].casefold()}
content_names = None
dependencies=set()
asset_records={}


def fail(code):
    (project / "problem.txt").write_text(code, encoding="utf-8")
    raise ValueError("Forma UE preview: " + code)


def local_file(path):
    # Refuse symlinks, junctions and cloud placeholders in dependency paths.
    info = path.lstat()
    if os.name == "nt":
        return not (info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    return stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)


def content_index():
    # A migrated project can keep a dependency under a different folder.
    # Index names once, lazily. Ambiguous names are never guessed.
    global content_names
    if not selection["content"]:
        return {}
    if content_names is None:
        content_names = {}
        pending = [Path(selection["content"])]
        while pending:
            folder = pending.pop()
            try:
                if not local_file(folder):
                    continue
                dependencies.add(str(folder))
                with os.scandir(folder) as files:
                    for f in files:
                        if f.is_dir(follow_symlinks=False):
                            pending.append(Path(f.path))
                        elif f.name.lower().endswith(".uasset") and f.is_file(follow_symlinks=False):
                            key=f.name[:-7].casefold()
                            content_names[key] = None if key in content_names else Path(f.path)
            except OSError:
                continue
    return content_names


def moved_folder(name):
    path=content_index().get(name.casefold())
    if path and path.is_file() and local_file(path):
        return path.parent
    return None


def reference_folder(parts):
    # Resolve the original package path first, then the selected file's
    # sibling directory for assets that were moved or sent as a flat set.
    candidates = []
    if selection["content"]:
        candidates.append((Path(selection["content"]), parts[:-1]))
    candidates.append((Path(selection["folder"]), []))
    for folder, subdirs in candidates:
        dependencies.add(str(folder.joinpath(*subdirs) / (parts[-1]+".uasset")))
        try:
            for part in [""] + subdirs:
                folder /= part
                if not local_file(folder):
                    break
            else:
                source = folder / (parts[-1] + ".uasset")
                if source.is_file() and local_file(source):
                    return folder
        except OSError:
            continue
    try:
        return moved_folder(parts[-1])
    except OSError:
        return None


def stage_reference(value, material_only=False, sequence_only=False):
    """Copy only a declared /Game package and its sidecars, never mount user Content."""
    if not value:
        return None
    # Tags may contain Class'/Game/Dir/Asset.Asset' or a bare object path.
    ref = str(value).split("'")[1] if "'" in str(value) else str(value)
    package, _, obj = ref.partition(".")
    if not package.startswith("/Game/") or len(package) > 512 or "/" in obj or "\\" in obj:
        return None
    parts = package[6:].split("/")
    reserved = getattr(os.path, "isreserved", lambda p: Path(p).is_reserved())
    if any(not part or not all(c.isalnum() or c in "_-" for c in part)
           or reserved(part) for part in parts):
        return None
    if package.casefold() in staged:
        return package
    folder = reference_folder(parts)
    if folder is None:
        return None
    try:
        target = project.joinpath("Content", *parts)
        if material_only or sequence_only:
            with (folder / (parts[-1]+".uasset")).open('rb') as stream:
                header=stream.read(1024*1024)
            classes = (b"AnimSequence",) if sequence_only else (b"Material",b"MaterialInstanceConstant",b"Texture2D")
            if not any(kind+b"\0" in header for kind in classes):
                return None
        for ext in selection["extensions"]:
            src = folder / (parts[-1] + ext)
            dependencies.add(str(src))
            if not src.is_file() or not local_file(src):
                if ext == ".uasset":
                    return None
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, target.with_suffix(ext))
        staged.add(package.casefold())
        return package
    except OSError as exc:
        unreal.log_warning("Forma dependency unavailable: " + str(exc))
        return None


def registered_many(packages):
    fresh = {package.casefold():package for package in packages if package.casefold() not in asset_records}
    if fresh:
        registry.scan_files_synchronous([(project / "Content" / (package[6:] + ".uasset")).as_posix()
                                         for package in fresh.values()], True)
        for key, package in fresh.items():
            asset_records[key] = list(registry.get_assets_by_package_name(package) or [])
    return {package:asset_records[package.casefold()] for package in packages}


def registered(package):
    return registered_many([package])[package]


def direct_mesh(package):
    # Unknown plugin versions can exclude an otherwise readable package from
    # the Asset Registry. Ask UE's normal package loader to validate it. Never
    # change package version fields or accept a mesh from another package.
    try:
        loaded = unreal.load_package(package)
        if loaded:
            for cls in mesh_types:
                for candidate in unreal.ObjectIterator(cls):
                    if candidate.get_outer() == loaded:
                        return candidate
    except Exception as exc:
        unreal.log_warning("Forma package load: " + str(exc))
    return None


def resolve_mesh(package, visited):
    if package.casefold() in visited or len(visited) >= 5:
        fail("redirect")
    visited.add(package.casefold())
    records = registered(package)
    for info in records:
        kind = str(info.asset_class_path.asset_name)
        if kind not in ("StaticMesh", "SkeletalMesh"):
            continue
        if kind == "SkeletalMesh":
            for tag in ("Skeleton", "LODSettings"):
                stage_reference(info.get_tag_value(tag))
        try:
            ue_materials.prepare(package,stage_reference,registered_many)
        except Exception as exc:
            unreal.log_warning("Forma material scan: "+str(exc))
        try:
            mesh = info.get_asset()
            if isinstance(mesh, mesh_types):
                return mesh
        except Exception as exc:
            unreal.log_warning("Forma registry load: " + str(exc))
    if records:
        kind = str(records[0].asset_class_path.asset_name)
        if kind in ("Skeleton", "PhysicsAsset", "ObjectRedirector"):
            redirect = kind == "ObjectRedirector"
            tag = "DestinationObject" if redirect else "PreviewSkeletalMesh"
            target = stage_reference(records[0].get_tag_value(tag))
            if not target:
                fail("redirect" if redirect else "preview")
            return resolve_mesh(target, visited)
        if not any(str(r.asset_class_path.asset_name).endswith(("StaticMesh", "SkeletalMesh")) for r in records):
            fail("type:" + kind[:80])
    mesh = direct_mesh(package)
    if mesh is None:
        fail("load")
    return mesh


def neighboring_meshes(skeleton):
    # Some USkeleton assets have no preview entry. Restrict the fallback to
    # nearby packages that actually name this Skeleton, then check its tag.
    parts = skeleton[6:].split("/")
    base = reference_folder(parts)
    if not base:
        return
    prefix = skeleton.rsplit("/",1)[0]
    folders = [(base,prefix)]
    if base.name.casefold() in ("skeleton","skeletons") and selection["content"] and len(parts)>2:
        folders.append((base.parent/"Meshes",prefix.rsplit("/",1)[0]+"/Meshes"))

    def candidates():
        def priority(p):
            return (not p.stem.lower().startswith(("skm_", "sk_")),len(p.stem),p.name)
        for folder, path in folders:
            if folder.is_dir() and local_file(folder):
                dependencies.add(str(folder))
                for src in sorted(folder.glob("*.uasset"),key=priority):
                    yield src,path+"/"+src.stem
        # Last resort for projects with separate Skeleton and Character
        # trees. Inspect headers only, and require an exact Skeleton tag.
        for key,src in content_index().items():
            if not src or not key.startswith(("skm_","sk_")) or any(src.parent==folder for folder,_ in folders):
                continue
            relative=src.relative_to(selection["content"]).with_suffix("")
            yield src,"/Game/"+relative.as_posix()

    for src,package in candidates():
        try:
            if src.stem==parts[-1] or not local_file(src):
                continue
            with src.open("rb") as f:
                header=f.read(131072)
            if b"SkeletalMesh\0" not in header or not any(skeleton.encode(c) in header for c in ("utf-8","utf-16le")):
                continue
            staged_path=stage_reference(package)
            if not staged_path:
                continue
            for row in registered(staged_path):
                if str(row.asset_class_path.asset_name)!="SkeletalMesh":
                    continue
                if stage_reference(row.get_tag_value("Skeleton"))==skeleton:
                    yield staged_path
        except Exception as exc:
            unreal.log_warning("Forma compatible mesh: "+str(exc))


def sequences(data):
    for info in data:
        kind=str(info.asset_class_path.asset_name)
        if kind=="AnimSequence":
            return [info],None
        if kind in ("AnimMontage","AnimComposite","BlendSpace","BlendSpace1D","AimOffsetBlendSpace","AimOffsetBlendSpace1D"):
            options=unreal.AssetRegistryDependencyOptions(include_hard_package_references=True,
                                                         include_soft_package_references=True)
            clips=[]
            skeleton=info.get_tag_value("Skeleton")
            for name in registry.get_dependencies(str(info.package_name),options) or []:
                path=stage_reference(str(name),sequence_only=True)
                if not path:
                    continue
                for row in registered(path):
                    if str(row.asset_class_path.asset_name)=="AnimSequence" and (
                            not skeleton or skeleton==row.get_tag_value("Skeleton")):
                        clips.append(row)
            if not clips:
                fail("sequence")
            return clips,kind
    return [],None


def load_sequence(info):
    try:
        return info.get_asset()
    except Exception:
        # UE can reject registration on a missing skeleton *after* loading
        # the sequence and its editor data model into this scratch package.
        return unreal.find_object(None,str(info.package_name)+"."+str(info.asset_name))


def animation(info):
    # Explicit sequence preview has priority over the skeleton's default.
    skeleton = stage_reference(info.get_tag_value("Skeleton"))
    candidates = [info.get_tag_value("PreviewSkeletalMesh"),info.get_tag_value("PreviewMesh")]
    if skeleton:
        for sk in registered(skeleton):
            candidates.append(sk.get_tag_value("PreviewSkeletalMesh"))
    def references():
        yield from candidates
        if skeleton:
            yield from neighboring_meshes(skeleton)
    mesh = None
    for ref in references():
        path = stage_reference(ref)
        if not path:
            continue
        try:
            obj = resolve_mesh(path,set())
            if isinstance(obj,unreal.SkeletalMesh):
                mesh = obj
                break
        except Exception as exc:
            unreal.log_warning("Forma preview mesh: "+str(exc))
    anim = load_sequence(info)
    if not isinstance(anim,unreal.AnimSequence):
        fail("motion")
    if mesh and anim.get_skeleton():
        try:
            anim.set_preview_skeletal_mesh(mesh)
            if ue_motion.export(anim,skinned,True):
                return mesh
        except Exception as exc:
            unreal.log_warning("Forma animated FBX: "+str(exc))
    try:
        if ue_motion.write(anim,project):
            return None
    except Exception as exc:
        unreal.log_warning("Forma motion: "+str(exc))
    fail("motion")


def nanite_geometry(mesh):
    if not isinstance(mesh, unreal.StaticMesh):
        return None
    get_count = getattr(mesh, "get_num_nanite_triangles", None)
    triangles = get_count() if get_count else 0
    settings = ue_materials.prop(mesh, "nanite_settings")
    if not (triangles or ue_materials.prop(settings, "enabled", False)):
        return None
    return dict(triangles=triangles, fallbackTriangles=mesh.get_num_triangles(0))


def main():
    package = selection["package"]
    data = registered(package)
    clips,container = sequences(data)
    sequence = clips[0] if clips else None
    visited = set()
    nanite = None
    if sequence:
        mesh = animation(sequence)
    elif data and str(data[0].asset_class_path.asset_name)=="Skeleton" and not stage_reference(data[0].get_tag_value("PreviewSkeletalMesh")):
        mesh = None
        if not ue_motion.reference(data[0].get_asset(),project):
            fail("preview")
    else:
        mesh = resolve_mesh(package, visited)
        nanite = nanite_geometry(mesh)
        # The editor's FBX exporter reads the highest available source LOD
        # for Nanite (including a separate HiRes mesh), preserving material slots.
        output = skinned if isinstance(mesh,unreal.SkeletalMesh) else dest
        if output.suffix == ".glb" and not hasattr(unreal, "GLTFExporter"):
            fail("gltf")
        if not ue_motion.export(mesh,output,source_mesh=nanite is not None):
            fail("export")
    details = dict(sequence=str(sequence.asset_name) if sequence else None, slots=[],container=container,clips=[])
    if nanite is not None:
        details["nanite"] = nanite
    for i,row in enumerate(clips[1:]):
        try:
            anim=load_sequence(row)
            out=project/("clip_%03d" % i+(skinned.suffix if mesh else ".motion"))
            if mesh:
                anim.set_preview_skeletal_mesh(mesh)
                ok=ue_motion.export(anim,out)
            else:
                ok=ue_motion.write(anim,project,out)
            if ok:
                details["clips"].append(dict(name=str(row.asset_name),file=out.name))
        except Exception as exc:
            unreal.log_warning("Forma secondary sequence: "+str(exc))
    images=[]
    if mesh:
        try:
            details["slots"] = ue_materials.collect(mesh,images)
        except Exception as exc:
            unreal.log_warning("Forma material export: "+str(exc))
    name = mesh.get_name() if mesh and (len(visited)>1 or sequence) else ""
    details["mesh"]=name
    (project/"preview.json").write_text(json.dumps(details,allow_nan=False),encoding="utf8")
    # The mesh and slot names are final. WebView can already display, animate
    # and inspect the mesh while UE encodes the source textures one by one.
    (project/"geometry.ready").touch()
    complete=ue_materials.write_images(project,images)
    if complete:
        (project/"inputs.json").write_text(json.dumps(sorted(dependencies)),encoding="utf-8")
    (project/"exported.txt").write_text(name,encoding="utf-8")
    unreal.log("FORMA_EXPORT_OK "+str(details)[:1000])


main()
