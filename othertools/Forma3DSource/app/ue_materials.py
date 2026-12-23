"""Resolve editor material slots in the isolated project and export source maps."""
import re
import unreal


def prop(obj, name, default=None):
    try:
        return obj.get_editor_property(name)
    except Exception:
        return default


def prepare(package, stage, registered_many):
    # Follow declared mesh -> material -> parent/texture links only. Never
    # scan/mount an entire project, execute user scripts or stage blueprints.
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    options = unreal.AssetRegistryDependencyOptions(
        include_hard_package_references=True, include_soft_package_references=True)
    seen = {package.casefold()}
    pending = [package]
    while pending:
        parent = pending.pop()
        packages = []
        for name in registry.get_dependencies(parent, options) or []:
            name = str(name)
            if name.casefold() in seen or not name.startswith("/Game/"):
                continue
            seen.add(name.casefold())
            try:
                path = stage(name, material_only=True)
                if not path:
                    continue
                packages.append(path)
            except Exception as exc:
                unreal.log_warning("Forma material link skipped: "+str(exc))
        for path, records in registered_many(packages).items():
            if any(str(r.asset_class_path.asset_name) in ("MaterialInstanceConstant", "Material")
                   for r in records):
                pending.append(path)


def semantic(value):
    key = re.sub(r"[\s_\-.]", "", value.casefold())
    if key in ("color","d","diff","bc","alb","base","basetex","basetexture","rgb","主纹理","颜色","基础色"):
        return "map"
    for word, channel in (("basecolor","map"), ("albedo","map"), ("diffuse","map"),
                          ("basecolour","map"), ("漫反射","map"), ("法线","normalMap"),
                          ("ambientocclusion","aoMap"), ("occlusionroughnessmetal","orm"),
                          ("metallicroughness","mr"), ("emiss","emissiveMap"),
                          ("opacity","alphaMap"), ("alphamask","alphaMap"),
                          ("cutout","alphaMap"), ("透明","alphaMap")):
        if word in key:
            return channel
    if key in ("bnormal","bentnormal","bentnormals","bn","normaldetail","detailnormal"):
        return None
    if "normal" in key or key in ("nor","n","nm","nrm"):
        return "normalMap"
    for name in ("orm","arm","mra","rma","msr","mrao","raom","aorm","mraomask","ormmask"):
        if key in (name,name+"tex",name+"msk",name+"texture"):
            return name
    if key in ("r","rough","roughness","粗糙度","roughnesstex"):
        return "roughnessMap"
    if key in ("metal","metalness","metallic","m","金属度","metallictex"):
        return "metalnessMap"
    if key in ("ao","aotexture","aotex"):
        return "aoMap"
    if key in ("e","em","emission"):
        return "emissiveMap"
    return None


def texture_kind(param, texture):
    match = semantic(param)
    if match:
        return match
    pieces = re.split(r'[_\-. ]+',texture.get_name())
    for part in reversed(pieces[-3:]):
        match = semantic(part)
        if match:
            return match
    return None


def base_settings(mat):
    fields = ("blend_mode", "opacity_mask_clip_value", "two_sided")
    settings = {}
    seen = set()
    while mat and mat.get_path_name() not in seen:
        seen.add(mat.get_path_name())
        if isinstance(mat, unreal.Material):
            for field in fields:
                settings.setdefault(field, prop(mat, field))
            break
        overrides = prop(mat, "base_property_overrides")
        for field in fields:
            if field not in settings and prop(overrides, "override_"+field, False):
                value = prop(overrides, field)
                if value is not None:
                    settings[field] = value
        mat = prop(mat, "parent")
    return settings


def parameters(mat, alpha_mode):
    # Overrides are nearest first, including when instances derive from other instances.
    seen = set()
    overrides = {}
    while mat and mat.get_path_name() not in seen:
        seen.add(mat.get_path_name())
        for key in ("texture", "vector", "scalar"):
            for entry in prop(mat, key+"_parameter_values", []):
                name = str(prop(prop(entry, "parameter_info"), "name", ""))
                value = prop(entry, "parameter_value")
                if key == "texture" and isinstance(value, unreal.Texture2D):
                    overrides.setdefault(name.casefold(), value)
                yield key, name, value, None
        if isinstance(mat, unreal.Material):
            # Plain materials and inherited defaults. Prefer the input pin
            # over a filename guess for a directly wired texture sample.
            lib = unreal.MaterialEditingLibrary
            pins = [("BASE_COLOR","map"), ("NORMAL","normalMap"), ("ROUGHNESS","roughnessMap"),
                              ("METALLIC","metalnessMap"), ("AMBIENT_OCCLUSION","aoMap"),
                              ("EMISSIVE_COLOR","emissiveMap")]
            if alpha_mode != "opaque":
                pins.append(("OPACITY" if alpha_mode == "blend" else "OPACITY_MASK", "alphaMap"))
            for pin, kind in pins:
                try:
                    field = getattr(unreal.MaterialProperty, "MP_"+pin)
                    node = lib.get_material_property_input_node(mat, field)
                    parameter = str(prop(node,"parameter_name", "")).casefold()
                    texture = overrides.get(parameter, prop(node,"texture"))
                    if texture:
                        channel = None
                        if kind == "alphaMap":
                            try:
                                output = str(lib.get_material_property_input_node_output_name(mat, field)).strip().lower()
                                channel = {"red":"r", "green":"g", "blue":"b", "alpha":"a"}.get(output, output)
                                if channel not in ("r","g","b","a"):
                                    channel = None
                            except Exception:
                                pass
                        yield "pin", kind, texture, channel
                except Exception:
                    pass
            try:
                for name in lib.get_texture_parameter_names(mat):
                    yield "texture", str(name), lib.get_material_default_texture_parameter_value(mat, name), None
                for tex in lib.get_used_textures(mat):
                    yield "texture", tex.get_name(), tex, None
            except Exception:
                pass
        mat = prop(mat, "parent")


def collect(mesh, pending):
    exported = {}
    result = []

    def image(tex):
        key = tex.get_path_name()
        if key not in exported:
            filename = "surface_%03d.png" % len(exported)
            exported[key] = filename
            pending.append((tex,filename))
        return exported[key]

    for slot in prop(mesh, "materials" if isinstance(mesh, unreal.SkeletalMesh) else "static_materials", []):
        mat = prop(slot, "material_interface")
        entry = dict(slot=str(prop(slot, "material_slot_name","")), name=mat.get_name() if mat else "", maps={})
        result.append(entry)
        if not mat or not mat.get_path_name().startswith("/Game/"):
            continue
        try:
            settings = base_settings(mat)
            blend = settings.get("blend_mode")
            modes = {unreal.BlendMode.BLEND_OPAQUE:"opaque", unreal.BlendMode.BLEND_MASKED:"mask",
                     unreal.BlendMode.BLEND_TRANSLUCENT:"blend"}
            alpha_mode = modes.get(blend)
            if alpha_mode:
                entry["alphaMode"] = alpha_mode
            if settings.get("two_sided") is not None:
                entry["twoSided"] = bool(settings["two_sided"])
            if alpha_mode == "mask" and settings.get("opacity_mask_clip_value") is not None:
                entry["alphaCutoff"] = float(settings["opacity_mask_clip_value"])
            values = list(parameters(mat, alpha_mode))
            wire = any(kind == "pin" and name == "alphaMap" and isinstance(value,unreal.Texture2D)
                       and value.get_path_name().startswith('/Game/') for kind,name,value,_ in values)
            used = set()
            covered = set()
            for kind, param, value, component in values:
                token = (kind,param.casefold())
                if token in used:
                    continue
                used.add(token)
                key = re.sub(r'[\s_-]', '', param.casefold())
                if kind == 'vector' and key in ('basecolor','basecolortint','albedotint','tint','colortint','diffusecolor'):
                    entry.setdefault('tint', [value.r,value.g,value.b])
                if kind == 'scalar' and key in ('roughness','metallic','metalness'):
                    entry.setdefault('roughness' if key=='roughness' else 'metalness',float(value))
                if not isinstance(value,unreal.Texture2D) or not value.get_path_name().startswith('/Game/'):
                    continue
                channel = param if kind=='pin' else texture_kind(param,value)
                if channel=='alphaMap' and (alpha_mode=='opaque' or (wire and kind!='pin')):
                    continue
                # The nearest instance wins even if a parent supplies the
                # same data as separate grayscale textures instead of MSR.
                if not channel or channel in entry['maps'] or channel in covered:
                    continue
                packed = channel in ('msr','mr','arm','orm','ormmask','aorm','rma','mra','mrao','mraomask','raom')
                if packed and 'packed' in covered:
                    continue
                filename = image(value)
                if filename:
                    entry['maps'][channel]=filename
                    if packed:
                        covered.update(('roughnessMap','metalnessMap','packed'))
                        if channel not in ('msr','mr'):
                            covered.add('aoMap')
                    if channel=='map':
                        entry['srgb']=bool(prop(value,'srgb',True))
                    if channel=='normalMap':
                        entry['flipGreen']=bool(prop(value,'flip_green_channel',False))
                    if channel=='alphaMap' and component:
                        entry['alphaChannel']=component
        except Exception as exc:
            unreal.log_warning("Forma slot "+entry['slot']+": "+str(exc))
    return result


def write_images(folder,pending):
    staging=folder / "writing"
    staging.mkdir(exist_ok=True)
    complete=True
    for tex,filename in pending:
        try:
            dest=staging / filename
            task=unreal.AssetExportTask()
            task.object,task.filename=tex,str(dest)
            task.automated=task.replace_identical=True
            task.prompt=False
            if unreal.Exporter.run_asset_export_task(task) and dest.is_file() and dest.stat().st_size>64:
                dest.replace(folder / filename)
                continue
        except Exception as exc:
            unreal.log_warning("Forma texture export: "+str(exc))
        complete=False
    return complete
