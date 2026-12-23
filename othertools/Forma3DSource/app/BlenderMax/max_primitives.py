# SPDX-FileCopyrightText: 2026 Blender MAX Importer contributors (FengLvv/io_scene_max)
#                         2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

"""GeoSphere, Capsule and Tube primitives rebuilt from their parameter blocks.

Ported from FengLvv/io_scene_max (``geosphere.py`` and ``extra_primitives.py``,
GPL-2.0-or-later) and adapted to BlenderMax's mesh builder and import report.
"""

import math
import struct

import bmesh
import bpy

from .max_report import note

GEOSPHERE = 0x00007F9E00000000
CAPSULE = 0x79C939A96D3D77AC
TUBE = 0x0000000000007B21

# Packed legacy primitive parameter: index, int, 2 shorts, byte, 2 floats.
_PACKED_PARAMETER_SIZE = struct.calcsize('<HIHHBff')


def get_primitive_parameters(primitive, get_references, get_reference):
    """Parameter ID -> raw 4-byte value from a primitive's first block."""
    references = get_references(primitive)
    block = references[0] if references else get_reference(primitive).get(0)
    if block is None:
        return {}
    parameters = {}
    for child in block.children:
        data = child.data
        if isinstance(data, bytes) and (child.types, len(data)) in {(0x000A, 15), (0x000E, 19)}:
            # Legacy ParamBlock2 records keep the parameter ID and end in the value.
            parameters[struct.unpack_from('<H', data)[0]] = data[-4:]
        elif child.types == 0x100E and isinstance(data, bytes) and len(data) >= 11:
            parameters[struct.unpack_from('<H', data)[0]] = data[-4:]
        elif child.types == 0x0002:
            index = child.get_first(0x0003)
            value = child.get_first(0x0100) or child.get_first(0x0101)
            if (index is not None and value is not None and isinstance(index.data, bytes)
                    and len(index.data) == 4 and isinstance(value.data, bytes)
                    and len(value.data) == 4):
                parameters[struct.unpack('<i', index.data)[0]] = value.data
    if not parameters:
        for index, child in enumerate(block.children[1:]):
            if isinstance(child.data, bytes) and len(child.data) == _PACKED_PARAMETER_SIZE:
                parameters[index] = child.data[-4:]
    return parameters


def get_primitive_float(parameters, index, default=0.0):
    data = parameters.get(index)
    value = struct.unpack('<f', data)[0] if data is not None else default
    if not math.isfinite(value):
        raise ValueError("non-finite primitive parameter %d" % index)
    return value


def get_primitive_int(parameters, index, default):
    data = parameters.get(index)
    return struct.unpack('<i', data)[0] if data is not None else default


def get_primitive_segments(parameters, index, default, minimum=1):
    value = get_primitive_int(parameters, index, default)
    return value if minimum <= value <= 1024 else default


def get_flag(parameters, index, default):
    return get_primitive_int(parameters, index, int(default)) != 0


# GeoSphere ---------------------------------------------------------------

def _subdivide_base(mesh, base_type, segments):
    if base_type == 2:
        bmesh.ops.create_icosphere(mesh, subdivisions=1, radius=1.0)
    else:
        # A regular tetrahedron has one north pole and three vertices at
        # z = -1/3. The octahedron's middle ring lies on the equator.
        z = -1 / 3 if base_type == 0 else 0.0
        count = 3 if base_type == 0 else 4
        r = math.sqrt(1 - z * z)
        mesh.verts.new((0, 0, 1))
        for i in range(count):
            angle = math.tau * i / count
            mesh.verts.new((r * math.cos(angle), r * math.sin(angle), z))
        if base_type == 1:
            mesh.verts.new((0, 0, -1))
        bmesh.ops.convex_hull(mesh, input=list(mesh.verts))
    if segments > 1:
        bmesh.ops.subdivide_edges(mesh, edges=list(mesh.edges), cuts=segments - 1, use_grid_fill=True)
    for vertex in mesh.verts:
        vertex.co.normalize()


def _cut_hemisphere(mesh):
    bmesh.ops.bisect_plane(mesh, geom=[*mesh.verts, *mesh.edges, *mesh.faces],
                           dist=1e-6, plane_co=(0, 0, 0), plane_no=(0, 0, 1), clear_inner=True)
    rim = [vertex for vertex in mesh.verts if vertex.is_boundary]
    for vertex in rim:
        vertex.co.z = 0.0
        vertex.co.normalize()
    quads = [face for face in mesh.faces if len(face.verts) > 3]
    if quads:
        bmesh.ops.triangulate(mesh, faces=quads)
    # Seen from above, the downward-facing cap winds clockwise.
    rim.sort(key=lambda v: math.atan2(v.co.y, v.co.x), reverse=True)
    return mesh.faces.new(rim)


def _spherical_uvs(mesh, cap):
    uv_layer = mesh.loops.layers.uv.new("UVMap")
    for face in mesh.faces:
        if face == cap:
            for loop in face.loops:
                x, y, _ = loop.vert.co
                loop[uv_layer].uv = ((x + 1) / 2, (y + 1) / 2)
            continue
        corners = [loop.vert.co for loop in face.loops]
        longitudes = [math.atan2(co.y, co.x) / math.tau + 0.5 if math.hypot(co.x, co.y) > 1e-6
                      else None for co in corners]
        valid = [u for u in longitudes if u is not None]
        if max(valid) - min(valid) > 0.5:
            longitudes = [u + 1 if u is not None and u < 0.5 else u for u in longitudes]
            valid = [u for u in longitudes if u is not None]
        for loop, co, u in zip(face.loops, corners, longitudes):
            v = 0.5 + math.asin(max(-1.0, min(1.0, co.z))) / math.pi
            loop[uv_layer].uv = (sum(valid) / len(valid) if u is None else u, v)


def build_geosphere(name, parameters, build_uvs):
    """Return a Blender mesh, or None when the parameters are not usable."""
    # SDK GEOSPHERE_RADIUS .. GEOSPHERE_GENUVS.
    if not all(index in parameters for index in range(7)):
        return None
    radius = get_primitive_float(parameters, 0)
    segments, base_type, hemisphere, smooth, base_pivot, mapping = (
        get_primitive_int(parameters, i, 0) for i in range(1, 7)
    )
    if radius <= 0 or not 1 <= segments <= 200 or base_type not in (0, 1, 2):
        return None
    if any(flag not in (0, 1) for flag in (hemisphere, smooth, base_pivot, mapping)):
        return None
    mesh = bmesh.new()
    try:
        _subdivide_base(mesh, base_type, segments)
        cap = _cut_hemisphere(mesh) if hemisphere else None
        for face in mesh.faces:
            face.smooth = bool(smooth) and face != cap
        if mapping and build_uvs:
            _spherical_uvs(mesh, cap)
        offset = -min(v.co.z for v in mesh.verts) if base_pivot and not hemisphere else 0.0
        for vertex in mesh.verts:
            vertex.co.z += offset
            vertex.co *= radius
        shape = bpy.data.meshes.new(name)
        mesh.to_mesh(shape)
    finally:
        mesh.free()
    return shape


# Capsule and Tube --------------------------------------------------------

def build_capsule(mesh, parameters, build_uvs):
    """Fill a Mesh3d; return False when the parameters are not usable."""
    # Autodesk CAPSULE_* parameter IDs.
    if not {0, 1} <= parameters.keys():
        return False
    radius = abs(get_primitive_float(parameters, 0))
    height = get_primitive_float(parameters, 1)
    if not radius:
        return False
    sides = get_primitive_segments(parameters, 3, 24, minimum=3)
    height_segments = get_primitive_segments(parameters, 4, 1)
    smooth = get_flag(parameters, 5, True)
    sliced = get_flag(parameters, 6, False)
    build_uvs = build_uvs and get_flag(parameters, 9, False)
    center_height = abs(height) if get_flag(parameters, 2, False) else max(0.0, abs(height) - 2 * radius)
    total_height = center_height + 2 * radius
    cap_segments = max(2, sides // 4)
    direction = -1.0 if height < 0.0 else 1.0

    # Radial profile as (distance from the axis, height above the base).
    profile = [(0.0, 0.0)]
    for index in range(1, cap_segments + 1):
        angle = math.pi / 2 * (index / cap_segments - 1)
        profile.append((radius * math.cos(angle), radius * (1 + math.sin(angle))))
    if center_height > 0:
        profile.extend((radius, radius + center_height * index / height_segments)
                       for index in range(1, height_segments + 1))
    for index in range(1, cap_segments):
        angle = math.pi / 2 * index / cap_segments
        profile.append((radius * math.cos(angle), radius + center_height + radius * math.sin(angle)))
    profile.append((0.0, total_height))

    rows = []
    for r, z in profile:
        count = sides if r else 1
        start = len(mesh.verts) // 3
        rows.append(range(start, start + count))
        for column in range(count):
            angle = math.tau * column / sides
            mesh.verts.extend((r * math.cos(angle), r * math.sin(angle), direction * z))

    uv_coords, uv_faces = [], []
    for row, (lower, upper) in enumerate(zip(rows, rows[1:])):
        low_v, high_v = profile[row][1] / total_height, profile[row + 1][1] / total_height
        for column in range(sides):
            following = (column + 1) % sides
            u, next_u = column / sides, (column + 1) / sides
            if len(lower) == 1:
                face = [lower[0], upper[following], upper[column]]
                uv = [((u + next_u) / 2, low_v), (next_u, high_v), (u, high_v)]
            elif len(upper) == 1:
                face = [lower[column], lower[following], upper[0]]
                uv = [(u, low_v), (next_u, low_v), ((u + next_u) / 2, high_v)]
            else:
                face = [lower[column], lower[following], upper[following], upper[column]]
                uv = [(u, low_v), (next_u, low_v), (next_u, high_v), (u, high_v)]
            if direction < 0.0:
                face.reverse()
                uv.reverse()
            mesh.faces.append(face)
            mesh.smoothing.append(int(smooth))
            if build_uvs:
                start = len(uv_coords) // 3
                uv_faces.append(list(range(start, start + len(uv))))
                for u_coord, v_coord in uv:
                    uv_coords.extend((u_coord, v_coord, 0.0))
    if build_uvs:
        mesh.maps[1] = uv_coords, uv_faces
    if sliced:
        note("Primitive", "Capsule was rebuilt without its slice")
    return True


def build_tube(mesh, parameters, build_uvs):
    """Fill a Mesh3d; return False when the parameters are not usable."""
    if not {0, 1, 2} <= parameters.keys():
        return False
    inner, outer = sorted(abs(get_primitive_float(parameters, i)) for i in (0, 1))
    if outer == 0:
        return False
    signed_height = get_primitive_float(parameters, 2)
    height = abs(signed_height)
    # Indices of the saved ParamBlock2 records, not the SDK parameter IDs.
    sides = get_primitive_segments(parameters, 3, 24, minimum=3)
    cap_segments = get_primitive_segments(parameters, 4, 1)
    height_segments = get_primitive_segments(parameters, 5, 1)
    smooth = get_flag(parameters, 6, True)
    sliced = get_flag(parameters, 7, False)
    mapping = build_uvs and get_flag(parameters, 10, False)

    width = outer - inner
    if not height and not width:
        return False
    profile = []
    if height:
        profile.extend((outer, height * i / height_segments, True) for i in range(height_segments))
    if width:
        profile.extend((outer - width * i / cap_segments, height, False) for i in range(cap_segments))
        profile.append((inner, height, True))
    else:
        profile.append((outer, height, True))
    if height and width:
        if inner:
            profile.extend((inner, height * (1 - i / height_segments), True)
                           for i in range(1, height_segments))
        profile.extend((inner + width * i / cap_segments, 0.0, False) for i in range(cap_segments))
    circle = [(math.cos(math.tau * i / sides), math.sin(math.tau * i / sides)) for i in range(sides)]

    rings = []
    for radius, z, _wall in profile:
        count = sides if radius else 1
        start = len(mesh.verts) // 3
        rings.append(range(start, start + count))
        for x, y in circle[:count]:
            mesh.verts.extend((radius * x, radius * y, -z if signed_height < 0 else z))
    uv_coords, uv_faces = [], []
    closed = bool(height and width)
    for row in range(len(profile) if closed else len(profile) - 1):
        _radius, z, wall = profile[row]
        next_row = (row + 1) % len(profile)
        next_z = profile[next_row][1]
        lower, upper = rings[row], rings[next_row]
        if len(lower) == len(upper) == 1:
            continue
        for column in range(sides):
            following = (column + 1) % sides
            face = ([lower[0]] if len(lower) == 1 else [lower[column], lower[following]])
            face.extend([upper[0]] if len(upper) == 1 else [upper[following], upper[column]])
            uv = None
            if mapping and wall:
                u, next_u = column / sides, (column + 1) / sides
                v, next_v = (z / height, next_z / height) if height else (0.0, 0.0)
                uv = [(u, v), (next_u, v), (next_u, next_v), (u, next_v)][:len(face)]
            elif mapping:
                uv = [(0.5 + mesh.verts[3 * i] / (2 * outer),
                       0.5 + mesh.verts[3 * i + 1] / (2 * outer)) for i in face]
            if signed_height < 0:
                face.reverse()
                if uv is not None:
                    uv.reverse()
            mesh.faces.append(face)
            mesh.smoothing.append(int(smooth and wall))
            if uv is not None:
                start = len(uv_coords) // 3
                uv_faces.append(list(range(start, start + len(uv))))
                for u, v in uv:
                    uv_coords.extend((u, v, 0.0))
    if mapping:
        mesh.maps[1] = uv_coords, uv_faces
    if sliced:
        note("Primitive", "Tube was rebuilt without its slice")
    return True
