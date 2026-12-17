"""Fixed read-only NxUE exporter. Runs in the editor, never saves UE packages."""
import json
import os
from pathlib import Path
import unreal as ue


def dirty_packages():
    return {p.get_name() for p in ue.EditorLoadingAndSavingUtils.get_dirty_content_packages()}


def read_asset(path):
    asset = ue.load_asset(path)
    if not asset or asset.get_path_name().split(".")[0] != path:
        raise ValueError("Missing, redirected or mismatched asset")
    kind = asset.get_class().get_name()
    result = {"class": kind}
    opts = ue.AssetRegistryDependencyOptions(include_soft_package_references=True,
                                             include_hard_package_references=True)
    refs = ue.AssetRegistryHelpers.get_asset_registry().get_dependencies(path, opts)
    result["references"] = sorted(str(x) for x in (refs or []) if not str(x).startswith("/Script/"))
    if kind not in ("Material", "MaterialFunction"):
        return result

    lib = ue.MaterialEditingLibrary
    service = ue.MaterialNodeService
    if kind == "MaterialFunction":
        graph = json.loads(service.export_function_graph(path))
    else:
        graph = json.loads(service.export_material_graph(path))
        props = graph["material"]
        result["static_switches"] = sorted({str(x) for x in lib.get_static_switch_parameter_names(asset)})
        result["root_nodes"] = {}
        for prop in ("MP_FRONT_MATERIAL", "MP_WORLD_POSITION_OFFSET", "MP_OPACITY_MASK", "MP_REFRACTION"):
            node = lib.get_material_property_input_node(asset, getattr(ue.MaterialProperty, prop))
            if node:
                result["root_nodes"][prop] = node.get_name()
        for name in ("material_domain", "refraction_method", "refraction_coverage_mode",
                     "use_material_attributes", "two_sided"):
            value = asset.get_editor_property(name)
            props[name] = getattr(value, "name", str(value)) if not isinstance(value, bool) else value
        try:
            stats = lib.get_statistics(asset).to_dict()
            if stats.get("num_pixel_shader_instructions", 0) > 0:
                result["statistics"] = stats
            else:
                result["statistics_note"] = "No compiled pixel shader statistics available"
        except Exception as exc:
            result["statistics_note"] = str(exc)[:240]

    if not isinstance(graph.get("expressions"), list) or not graph.get("function", graph.get("material")):
        raise ValueError("Incomplete graph export")
    # The bridge assigns address-based ids. Only keep graph-local numeric indices.
    ids = {node["id"]: i for i, node in enumerate(graph["expressions"])}
    for node in graph["expressions"]:
        node["id"] = ids[node["id"]]
        node.pop("class_full", None)
    for edge in graph.get("connections", []):
        for key in ("source_id", "target_id"):
            edge[key] = ids[edge[key]]
    for edge in graph.get("output_connections", []):
        edge["expression_id"] = ids[edge["expression_id"]]
    result["graph"] = graph
    return result


def export_batch(args):
    root = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.project_dir())).resolve()
    if os.path.normcase(str(root)) != os.path.normcase(str(Path(args["project"]).resolve())):
        raise ValueError("Editor is running another checkout")
    dirty = dirty_packages()
    out = {"engine": ue.SystemLibrary.get_engine_version(), "assets": {}, "errors": {},
           "quality": str(ue.SystemLibrary.get_rendering_material_quality_level())}
    for path in args["packages"]:
        if not path.startswith(("/GameMaterials/SDCMaterials/MaterialFunction/",
                                "/GameMaterials/SDCMaterials/Material/")) or ".." in path:
            raise ValueError("Package outside material library")
        try:
            if path in dirty:
                raise ValueError("Unsaved editor changes")
            out["assets"][path] = read_asset(path)
        except Exception as exc:
            out["errors"][path] = str(exc)[:300]
    out["dirty"] = sorted(p for p in dirty_packages() if p.startswith("/GameMaterials/"))
    with open(args["result"], "x", encoding="utf-8") as stream:
        json.dump(out, stream, ensure_ascii=False, allow_nan=False)


export_batch(ue.get_nxue_args())
