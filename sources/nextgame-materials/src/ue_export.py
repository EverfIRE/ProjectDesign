"""Read a bounded set of saved packages. Never build graph dictionaries in UE."""
import json
import os
from pathlib import Path
import unreal as ue


def dirty_packages():
    return {p.get_name() for p in ue.EditorLoadingAndSavingUtils.get_dirty_content_packages()}


def read_asset(path, graph_file):
    asset = ue.load_asset(path)
    if not asset or asset.get_path_name().split(".")[0] != path:
        raise ValueError("Missing, redirected or mismatched asset")
    kind = asset.get_class().get_name()
    opts = ue.AssetRegistryDependencyOptions(include_soft_package_references=True,
                                             include_hard_package_references=True)
    refs = ue.AssetRegistryHelpers.get_asset_registry().get_dependencies(path, opts)
    item = {"class": kind, "references": sorted(str(r) for r in (refs or []) if not str(r).startswith("/Script/"))}
    service = ue.MaterialNodeService
    if kind == "MaterialFunction":
        raw = service.export_function_graph(path)
    elif kind == "Material":
        raw = service.export_material_graph(path)
        lib = ue.MaterialEditingLibrary
        item["static_switches"] = sorted({str(x) for x in lib.get_static_switch_parameter_names(asset)})
        item["root_nodes"] = {}
        for prop in ("MP_FRONT_MATERIAL", "MP_WORLD_POSITION_OFFSET", "MP_OPACITY_MASK", "MP_REFRACTION"):
            node = lib.get_material_property_input_node(asset, getattr(ue.MaterialProperty, prop))
            if node:
                item["root_nodes"][prop] = node.get_name()
        props = item["properties"] = {}
        for name in ("material_domain", "refraction_method", "refraction_coverage_mode",
                     "use_material_attributes", "two_sided", "translucency_lighting_mode", "translucency_pass"):
            value = asset.get_editor_property(name)
            props[name] = value if isinstance(value, bool) else getattr(value, "name", str(value))
        try:
            stats = lib.get_statistics(asset)
            if stats.num_pixel_shader_instructions > 0:
                item["statistics"] = {name: getattr(stats, name) for name in (
                    "num_vertex_shader_instructions", "num_pixel_shader_instructions", "num_samplers",
                    "num_vertex_texture_samples", "num_pixel_texture_samples", "num_virtual_texture_samples",
                    "num_uv_scalars", "num_interpolator_scalars")}
            else:
                item["statistics_note"] = "No compiled pixel shader statistics available"
        except Exception as exc:
            item["statistics_note"] = str(exc)[:240]
    else:
        raise ValueError("Unsupported asset class: " + kind)

    # UE 5.8.4 can crash in Python weakref GC during json.loads of a large
    # graph. Write the native string directly. Parsing belongs to the host.
    with graph_file.open("x", encoding="utf-8") as stream:
        stream.write(raw)
    return item


def export_batch(args):
    root = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.project_dir())).resolve()
    if os.path.normcase(str(root)) != os.path.normcase(str(Path(args["project"]).resolve())):
        raise ValueError("Editor is running another checkout")
    result = Path(args["result"])
    current = result.with_name("current")
    dirty = dirty_packages()
    out = {"engine": ue.SystemLibrary.get_engine_version(), "assets": {}, "errors": {},
           "quality": str(ue.SystemLibrary.get_rendering_material_quality_level())}
    for i, path in enumerate(args["packages"]):
        if not path.startswith(("/GameMaterials/SDCMaterials/MaterialFunction/",
                                "/GameMaterials/SDCMaterials/Material/")) or ".." in path:
            raise ValueError("Package outside material library")
        current.write_text(path, encoding="utf-8")
        try:
            if path in dirty:
                raise ValueError("Unsaved editor changes")
            out["assets"][path] = read_asset(path, result.with_name(f"{i}.graph"))
        except Exception as exc:
            out["errors"][path] = str(exc)[:300]
    out["dirty"] = sorted(p for p in dirty | dirty_packages() if p.startswith("/GameMaterials/"))
    with result.open("x", encoding="utf-8") as stream:
        json.dump(out, stream, ensure_ascii=False, allow_nan=False)


export_batch(ue.get_nxue_args())
