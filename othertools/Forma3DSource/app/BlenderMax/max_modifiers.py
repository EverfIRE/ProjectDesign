# SPDX-FileCopyrightText: 2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

"""Object-space modifiers reproduced from their saved parameters.

XForm, Material, Normal, Smooth and Symmetry are baked into the mesh data;
TurboSmooth, MeshSmooth and Shell become Blender Subdivision Surface and Solidify
modifiers, which keep the base mesh editable. Decoders are pure so they can be
tested without a scene; the ``apply_*`` functions take Blender meshes.
"""

import math
import struct

import bmesh
import mathutils
import numpy as np

MATERIAL = 0x000F8612
SMOOTH = 0x000F8613
NORMAL = 0x000F8614
XFORM = 0x25215824
SYMMETRY = 0x0BE41A6E2D7E702B
TURBOSMOOTH = 0x491D29A70D727B3E
SHELL = 0x6D84E8D03B9B1A16
MESHSMOOTH = 0x00007F9E00000032

BAKED = {MATERIAL, SMOOTH, NORMAL, XFORM, SYMMETRY}
LIVE = {TURBOSMOOTH, MESHSMOOTH, SHELL}

# Subdivision levels above these are capped: each level quadruples the faces.
MAX_VIEWPORT_LEVELS = 3
MAX_RENDER_LEVELS = 5


def _int(raw):
    return struct.unpack('<i', raw)[0] if raw is not None and len(raw) == 4 else None


def _float(raw):
    if raw is None or len(raw) != 4:
        return None
    value = struct.unpack('<f', raw)[0]
    return value if math.isfinite(value) else None


# ParamBlock2 value types stored as 4-byte floats: float, angle, percent
# fraction, world unit, color channel. The other 4-byte types are integers.
_FLOAT_TYPES = {0, 5, 6, 7, 11}


def paramblock2_values(block):
    """{parameter ID: int or float} from a ParamBlock2's 4-byte records."""
    values = {}
    for record in getattr(block, 'children', ()) or ():
        raw = record.data
        if not isinstance(raw, bytes) or (record.types, len(raw)) not in {(0x000A, 15), (0x100E, 19)}:
            continue
        index, kind = struct.unpack_from('<HI', raw)
        if kind in _FLOAT_TYPES:
            value = _float(raw[-4:])
            if value is not None:
                values[index] = value
        else:
            values[index] = _int(raw[-4:])
    return values


# Decoders ----------------------------------------------------------------

def material_id(values):
    """0-based material ID from a Material modifier's legacy ParamBlock."""
    value = values.get(0)
    if not isinstance(value, int) or not 1 <= value <= 0xFFFF:
        return None
    return value - 1


def normal_settings(values):
    """(unify, flip) from a Normal modifier's legacy ParamBlock."""
    unify, flip = values.get(0, 0), values.get(1, 0)
    if not isinstance(unify, int) or not isinstance(flip, int):
        return None
    return bool(unify), bool(flip)


def smooth_settings(values):
    """(auto smooth, threshold in radians, smoothing bits) from a Smooth modifier."""
    auto, threshold, bits = values.get(0, 0), values.get(1, math.radians(30.0)), values.get(2, 0)
    if not isinstance(auto, int) or not isinstance(bits, int) or not isinstance(threshold, float):
        return None
    if not math.isfinite(threshold):
        return None
    return bool(auto), min(max(threshold, 0.0), math.pi), bits & 0xFFFFFFFF


def symmetry_settings(params):
    """Symmetry ParamBlock2: axis 0, slice 1, weld 2, threshold 3, flip 4."""
    axis = _int(params.get(0, b'\0\0\0\0'))
    threshold = _float(params.get(3, struct.pack('<f', 0.1)))
    if axis not in (0, 1, 2) or threshold is None or threshold < 0.0:
        return None
    return {
        'axis': axis,
        'slice': bool(_int(params.get(1, b'\1\0\0\0'))),
        'weld': bool(_int(params.get(2, b'\1\0\0\0'))),
        'threshold': threshold,
        'flip': bool(_int(params.get(4, b'\0\0\0\0'))),
    }


def turbosmooth_settings(params):
    """TurboSmooth ParamBlock2: iterations 0, use render iterations 1,
    render iterations 2, smooth result 4, separate by materials 5 and by
    smoothing groups 6."""
    iterations = _int(params.get(0, b'\1\0\0\0'))
    render = _int(params.get(2, b'\0\0\0\0'))
    if iterations is None or render is None or not 0 <= iterations <= 10 or not 0 <= render <= 10:
        return None
    return {
        'iterations': iterations,
        'render_iterations': render if _int(params.get(1, b'\0\0\0\0')) else iterations,
        'smooth_result': bool(_int(params.get(4, b'\1\0\0\0'))),
        'separate_materials': bool(_int(params.get(5, b'\0\0\0\0'))),
        'separate_smoothing': bool(_int(params.get(6, b'\0\0\0\0'))),
    }


# MeshSmooth subdivision method 2; the bake scenes' high-poly meshes use it.
MESHSMOOTH_NURMS = 2


def meshsmooth_settings(params):
    """MeshSmooth ParamBlock2: iterations 4, smoothness 2, subdivision method 9.

    Observed on 49 Halo modifiers, not on synthetic scenes: 4 is never 0 (the
    render-iteration default) and is 2-3 on high-poly bake meshes. Render
    iterations are not mapped, so the render level follows the viewport.
    """
    iterations = _int(params.get(4, struct.pack('<i', 1)))
    if iterations is None or not 0 <= iterations <= 10:
        return None
    smoothness = _float(params.get(2, struct.pack('<f', 1.0)))
    return {
        'iterations': iterations,
        'render_iterations': iterations,
        'method': _int(params.get(9, struct.pack('<i', MESHSMOOTH_NURMS))),
        'smoothness': 1.0 if smoothness is None else smoothness,
    }


def shell_settings(params):
    """Shell ParamBlock2: inner amount 0 and outer amount 1."""
    inner, outer = _float(params.get(0, b'\0\0\0\0')), _float(params.get(1, b'\0\0\0\0'))
    if inner is None or outer is None or inner < 0.0 or outer < 0.0:
        return None
    return {'inner': inner, 'outer': outer}


def xform_matrix(gizmo, center, context):
    """Column-vector object-space matrix of an XForm modifier.

    The gizmo transform acts in modifier-context space: object -> context,
    gizmo, context -> object. A moved gizmo center is not supported.
    """
    if center is not None and any(abs(value) > 1e-6 for value in center):
        return None
    context = np.asarray(context, dtype=np.float64)
    matrix = np.linalg.inv(context) @ np.asarray(gizmo, dtype=np.float64) @ context
    return matrix if np.isfinite(matrix).all() and abs(np.linalg.det(matrix[:3, :3])) > 1e-12 else None


def symmetry_frame(gizmo, context):
    """Object -> mirror-gizmo space matrix, or None when it is singular."""
    frame = np.linalg.inv(np.asarray(gizmo, dtype=np.float64)) @ np.asarray(context, dtype=np.float64)
    if not np.isfinite(frame).all() or abs(np.linalg.det(frame[:3, :3])) < 1e-12:
        return None
    return frame


# Baked modifiers ----------------------------------------------------------

def apply_xform(mesh, matrix):
    mesh.transform(mathutils.Matrix(matrix.tolist()))
    mesh.update()


def apply_material(mesh, indices):
    """Assign remapped material slot ``indices`` (one per polygon)."""
    indices = np.asarray(indices, dtype=np.int32)
    if len(indices) != len(mesh.polygons):
        return False
    mesh.polygons.foreach_set("material_index", indices)
    return True


def _ensure_edges(mesh):
    """BMesh cannot read polygons whose edges were never calculated."""
    if len(mesh.polygons) and not len(mesh.edges):
        mesh.update(calc_edges=True)


def apply_normal(mesh, unify, flip):
    if unify:
        _ensure_edges(mesh)
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.to_mesh(mesh)
        bm.free()
    if flip:
        mesh.flip_normals()
    mesh.update()


def apply_smooth(mesh, auto, threshold, bits, apply_smoothing_groups):
    """Rewrite smoothing: by angle when ``auto``, else every face gets ``bits``."""
    if auto:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=threshold)
        groups = mesh.attributes.get("max_smoothing_group")
        if groups is not None:
            mesh.attributes.remove(groups)
    else:
        apply_smoothing_groups(mesh, np.full(len(mesh.polygons), bits, dtype=np.uint32))
    mesh.update()


def apply_symmetry(mesh, frame, settings):
    """Slice the mesh at the mirror plane, mirror the kept half and weld the seam.

    ``frame`` maps object space to mirror-gizmo space, where the plane is
    ``axis == 0``. Without flip the positive side is kept.

    Faces come out in MAX's order, as Edit Poly face selections above a
    Symmetry show it: the kept faces in their input order, except that a
    sliced face whose first corner was cut away moves after all the others,
    then the mirrored copies in the same order. Vertices follow the same
    pattern (kept, slice points, mirrored copies), but which vertex of a
    welded pair MAX keeps is not known, nor the order of slice points.

    Returns None when not applied, else (face order known, vertex order known).
    """
    axis = settings['axis']
    row = frame[axis, :3]
    length = float(np.linalg.norm(row))
    if length < 1e-12:
        return None
    normal = mathutils.Vector((row / length).tolist())
    point = normal * (-float(frame[axis, 3]) / length)
    keep = -1.0 if settings['flip'] else 1.0
    # The weld threshold is measured in the gizmo's units along its axis.
    threshold = settings['threshold'] / length

    def distance(co):
        return (co - point).dot(normal)

    _ensure_edges(mesh)
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        extent = max((max(abs(value) for value in vert.co) for vert in bm.verts), default=1.0)
        epsilon = 1e-6 * max(extent, 1.0)
        vertex_key = bm.verts.layers.int.new("max_symmetry_order")
        face_key = bm.faces.layers.int.new("max_symmetry_order")
        vertex_count, face_count = len(bm.verts), len(bm.faces)
        side = {}
        for index, vert in enumerate(bm.verts):
            vert[vertex_key] = index
            offset = distance(vert.co) * keep
            side[vert] = 1 if offset > epsilon else (-1 if offset < -epsilon else 0)
        faces_ordered = vertices_ordered = True
        for index, face in enumerate(bm.faces):
            signs = [side[loop.vert] for loop in face.loops]
            face[face_key] = index
            if settings['slice'] and 1 in signs and -1 in signs:
                vertices_ordered = False  # slice points: their order is not known
                if signs[0] < 0:
                    face[face_key] = face_count + index
                elif signs[0] == 0:
                    faces_ordered = False
            elif settings['slice'] and not any(signs):
                faces_ordered = False  # a face in the plane: kept or not is unknown
        if settings['slice']:
            on_plane = {vert for vert, sign in side.items() if sign == 0}
            cut = bmesh.ops.bisect_plane(
                bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=epsilon,
                plane_co=point, plane_no=normal * keep, clear_inner=True,
            )
            # New slice points interpolate their neighbours' keys; put them after the kept vertices.
            for item in cut['geom_cut']:
                if isinstance(item, bmesh.types.BMVert) and item.is_valid and item not in on_plane:
                    item[vertex_key] = vertex_count + item[vertex_key]
            pieces = [face[face_key] for face in bm.faces]
            if len(pieces) != len(set(pieces)):
                faces_ordered = False  # a face sliced into several kept pieces
        if settings['weld']:
            for vert in bm.verts:
                offset = distance(vert.co)
                if abs(offset) <= max(threshold, epsilon):
                    vert.co -= normal * offset
        reflection = mathutils.Matrix.Identity(4) - 2.0 * mathutils.Matrix((
            (normal.x * normal.x, normal.x * normal.y, normal.x * normal.z, 0.0),
            (normal.y * normal.x, normal.y * normal.y, normal.y * normal.z, 0.0),
            (normal.z * normal.x, normal.z * normal.y, normal.z * normal.z, 0.0),
            (0.0, 0.0, 0.0, 0.0),
        ))
        reflection = mathutils.Matrix.Translation(point) @ reflection @ mathutils.Matrix.Translation(-point)
        duplicate = bmesh.ops.duplicate(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:])
        verts = [item for item in duplicate['geom'] if isinstance(item, bmesh.types.BMVert)]
        faces = [item for item in duplicate['geom'] if isinstance(item, bmesh.types.BMFace)]
        for vert in verts:
            vert[vertex_key] += 2 * vertex_count
        for face in faces:
            face[face_key] += 2 * face_count
        bmesh.ops.transform(bm, matrix=reflection, verts=verts)
        bmesh.ops.reverse_faces(bm, faces=faces)
        if settings['weld']:
            on_plane = [vert for vert in bm.verts if abs(distance(vert.co)) <= 2.0 * epsilon]
            if on_plane:
                vertices_ordered = False  # MAX keeps either vertex of a welded pair
                bmesh.ops.remove_doubles(bm, verts=on_plane, dist=4.0 * epsilon)
        bm.verts.sort(key=lambda vert: vert[vertex_key])
        bm.faces.sort(key=lambda face: face[face_key])
        bm.verts.layers.int.remove(vertex_key)
        bm.faces.layers.int.remove(face_key)
        bm.to_mesh(mesh)
    finally:
        bm.free()
    mesh.update()
    return faces_ordered, vertices_ordered


# Live modifiers -----------------------------------------------------------

def add_turbosmooth(obj, settings, label="TurboSmooth"):
    """Subdivision Surface modifier; returns notes for settings left out."""
    notes = []
    levels = settings['iterations']
    render = settings['render_iterations']
    modifier = obj.modifiers.new(name="MAX " + label, type='SUBSURF')
    modifier.levels = min(levels, MAX_VIEWPORT_LEVELS)
    modifier.render_levels = min(render, MAX_RENDER_LEVELS)
    if levels > MAX_VIEWPORT_LEVELS or render > MAX_RENDER_LEVELS:
        notes.append("%s iterations capped at %d viewport / %d render"
                     % (label, MAX_VIEWPORT_LEVELS, MAX_RENDER_LEVELS))
    if settings.get('separate_materials') or settings.get('separate_smoothing'):
        notes.append("%s separation by material or smoothing group not reproduced" % label)
    return notes


def add_meshsmooth(obj, settings):
    notes = add_turbosmooth(obj, settings, "MeshSmooth")
    if settings['method'] != MESHSMOOTH_NURMS:
        notes.append("MeshSmooth subdivision method %s approximated by Catmull-Clark" % settings['method'])
    if settings['smoothness'] < 1.0:
        notes.append("MeshSmooth smoothness %.2f not reproduced; every vertex is smoothed"
                     % settings['smoothness'])
    return notes


def smooth_result(mesh, apply_smoothing_groups):
    """TurboSmooth's Smooth Result: every face in smoothing group 1."""
    apply_smoothing_groups(mesh, np.ones(len(mesh.polygons), dtype=np.uint32))
    mesh.update()


def add_shell(obj, settings):
    modifier = obj.modifiers.new(name="MAX Shell", type='SOLIDIFY')
    thickness = settings['inner'] + settings['outer']
    modifier.thickness = thickness
    modifier.offset = (settings['outer'] - settings['inner']) / thickness if thickness else 0.0
    modifier.use_rim = True
    return []


def add_live(obj, spec):
    kind, settings = spec
    if kind == TURBOSMOOTH:
        return add_turbosmooth(obj, settings)
    if kind == MESHSMOOTH:
        return add_meshsmooth(obj, settings)
    if kind == SHELL:
        return add_shell(obj, settings)
    return []
