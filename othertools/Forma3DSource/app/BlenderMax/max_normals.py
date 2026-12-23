# SPDX-FileCopyrightText: 2026 Blender MAX Importer contributors (FengLvv/io_scene_max)
#                         2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

"""Saved explicit normals: the base mesh's normal specification and Edit Normals.

Max 6 and later can save a MeshNormalSpec (Editable Mesh, chunk 0x23A0) or
MNNormalSpec (Editable Poly, chunk 0x0300) with the base geometry, and the
Edit Normals modifier keeps its own specification in its local data
(0x2512 -> 0x0250 for triangle meshes, 0x0240 for poly meshes).

Ported from FengLvv/io_scene_max ``mesh_normals.py`` (GPL-2.0-or-later) and
adapted to BlenderMax's face bookkeeping: imported polygons map back to MAX
faces through the kept-face list recorded when degenerate faces are removed.
"""

import math
import struct

from mathutils import Vector

EDIT_NORMALS = 0x35CA1CDE4AA52AE3
DERIVED_CLASSES = {0x2032, 0x2033}
ZERO_NORMAL = (0.0, 0.0, 0.0)

BASE_SPEC_TRI = 0x23A0
BASE_SPEC_POLY = 0x0300
EDIT_SPEC_TRI = 0x0250
EDIT_SPEC_POLY = 0x0240


def modifier_spec(source, base, poly, get_guid, get_references, transparent):
    """The topmost usable Edit Normals specification, and a note.

    Edit Normals is used only when every modifier below it either is
    another Edit Normals or keeps the topology (``transparent`` class IDs,
    such as UVW Map), so its face indices still describe the base mesh.
    """
    wrappers = []
    seen = set()
    current = source
    while current is not base and get_guid(current) in DERIVED_CLASSES and id(current) not in seen:
        seen.add(id(current))
        references = get_references(current)
        if not references:
            break
        applications = [child for child in current.children if child.types == 0x2500]
        wrappers.append((references[:-1], applications))
        current = references[-1]

    blocked = False
    specification = None
    note = None
    # Wrappers are outermost first; each one's modifiers are top first.
    for references, applications in reversed(wrappers):
        for slot in range(len(references) - 1, -1, -1):
            reference = references[slot]
            uid = get_guid(reference) if reference is not None else None
            if uid != EDIT_NORMALS:
                if uid not in transparent:
                    blocked = True
                continue
            if blocked:
                note = "Edit Normals sits above a modifier that changes the mesh; its normals were skipped"
                continue
            if len(applications) != len(references):
                note = "Edit Normals data could not be matched to its stack position"
                continue
            local = applications[slot].get_first(0x2512)
            candidate = local.get_first(EDIT_SPEC_POLY if poly else EDIT_SPEC_TRI) if local else None
            if candidate is None:
                note = "Edit Normals has no saved normals for this mesh type"
            else:
                specification = candidate
                note = None
    return specification, note


def _read_integer(chunk):
    data = getattr(chunk, 'raw_data', None) if chunk is not None else None
    if not isinstance(data, bytes):
        data = chunk.data if chunk is not None else None
    if not isinstance(data, bytes) or len(data) != 4:
        raise ValueError("invalid integer field")
    return struct.unpack("<I", data)[0]


def _bytes(chunk):
    data = getattr(chunk, 'raw_data', None)
    if not isinstance(data, bytes):
        data = chunk.data
    return data if isinstance(data, bytes) else None


def _read_mask(chunk, expected_size):
    if chunk is None:
        return b""
    bits = chunk.get_first(0x2700)
    data = _bytes(bits) if bits is not None else None
    if data is None or len(data) < 4:
        raise ValueError("missing normal bit array")
    count = struct.unpack_from("<I", data)[0]
    byte_count = (count + 7) // 8
    # Older writers pad the bit payload to machine-word boundaries. The array
    # can be longer than the vector list (seen after normals were removed);
    # only its first ``expected_size`` bits are used.
    lengths = {byte_count, (byte_count + 3) & ~3, (byte_count + 7) & ~7}
    if count < expected_size or len(data) - 4 not in lengths:
        raise ValueError("invalid normal bit array size")
    return data[4:4 + byte_count]


def _face_normal_ids(face, degree, poly):
    corner = face.get_first(0x0200)
    data = _bytes(corner) if corner is not None else None
    if data is None:
        raise ValueError("missing face-corner normal indices")
    if poly:
        if len(data) < 4 or struct.unpack_from("<I", data)[0] != degree:
            raise ValueError("normal face degree differs from the imported mesh")
        data = data[4:]
    elif degree != 3:
        raise ValueError("triangle normal specification on a non-triangle face")
    if len(data) != degree * 4:
        raise ValueError("incomplete face-corner normal indices")
    return struct.unpack("<%di" % degree, data)


def loop_normals(mesh, spec, poly, normal_matrix, source_face_count, face_map):
    """Per-loop normals (zero where unspecified) and whether any were found.

    ``face_map`` maps MAX face index -> imported polygon index.
    """
    # Some writers omit the version chunk; the layout is then version 1's.
    version = spec.get_first(0x0130)
    if version is not None and _read_integer(version) != 1:
        raise ValueError("unsupported normal specification version")
    vector_chunk = spec.get_first(0x0110)
    if vector_chunk is None:
        return (), False
    data = _bytes(vector_chunk)
    if data is None or len(data) < 4:
        raise ValueError("missing saved normal vectors")
    vector_count = struct.unpack_from("<I", data)[0]
    if len(data) != 4 + vector_count * 12:
        raise ValueError("incomplete saved normal vectors")
    if _read_integer(spec.get_first(0x0120)) != source_face_count:
        raise ValueError("normal face count differs from the imported mesh")

    # Built and computed normals can be used as saved. When the cached
    # directions were invalidated before saving, only explicit ones are kept.
    flags = spec.get_first(0x0100)
    all_valid = flags is not None and _read_integer(flags) & 0x03 == 0x03
    explicit = _read_mask(spec.get_first(0x0114), vector_count)
    vectors = []
    for index, xyz in enumerate(struct.iter_unpack("<3f", data[4:])):
        if not all_valid and not (explicit and explicit[index // 8] & (1 << (index % 8))):
            vectors.append(ZERO_NORMAL)
            continue
        direction = normal_matrix @ Vector(xyz)
        if direction.length_squared and all(map(math.isfinite, direction)):
            vectors.append(tuple(direction.normalized()))
        else:
            vectors.append(ZERO_NORMAL)

    normals = [ZERO_NORMAL] * len(mesh.loops)
    seen_faces = set()
    face_index = None
    found = False
    for chunk in spec.children:
        if chunk.types == 0x0124:
            if face_index is not None:
                raise ValueError("normal face index is missing its corner list")
            face_index = _read_integer(chunk)
        elif chunk.types == 0x0128:
            if face_index is None or face_index >= source_face_count or face_index in seen_faces:
                raise ValueError("invalid or duplicate normal face index")
            seen_faces.add(face_index)
            imported = face_map.get(face_index)
            face_index = None
            if imported is None:
                continue
            polygon = mesh.polygons[imported]
            ids = _face_normal_ids(chunk, polygon.loop_total, poly)
            for loop_index, normal_id in zip(polygon.loop_indices, ids):
                if normal_id == -1:
                    continue
                if not 0 <= normal_id < vector_count:
                    raise ValueError("out-of-range face-corner normal index")
                vector = vectors[normal_id]
                normals[loop_index] = vector
                found |= vector != ZERO_NORMAL
    if face_index is not None:
        raise ValueError("normal face index is missing its corner list")
    return normals, found


def apply_saved_normals(mesh, source, base, poly, offset, face_source, base_topology,
                        get_guid, get_references, transparent, flip=False):
    """Set custom split normals from Edit Normals or the base specification.

    ``face_source`` is (MAX face count, kept MAX face indices) for the
    mesh's current topology; ``base_topology`` says whether that topology is
    still the base object's (no Edit Mesh applied). With ``flip`` the
    polygons' winding is reversed once the normals are mapped, as it must be
    after a mirroring offset; this happens only when normals are applied.
    Returns (applied, note).
    """
    if base is None or face_source is None:
        return False, None
    geometry = base.get_first(0x08FE)
    if geometry is None or not getattr(geometry, 'children', None):
        return False, None
    edit_spec, note = modifier_spec(source, base, poly, get_guid, get_references, transparent)
    if not base_topology:
        if edit_spec is not None:
            return False, "Edit Normals skipped: an Edit Mesh below it changed the mesh"
        return False, None
    source_face_count, kept = face_source
    face_map = {int(source_index): imported for imported, source_index in enumerate(kept)}
    normal_matrix = offset.to_3x3().inverted_safe().transposed()
    base_spec = geometry.get_first(BASE_SPEC_POLY if poly else BASE_SPEC_TRI)
    for spec in (edit_spec, base_spec):
        if spec is None or not getattr(spec, 'children', None):
            continue
        try:
            normals, found = loop_normals(mesh, spec, poly, normal_matrix, source_face_count, face_map)
        except (ValueError, struct.error, IndexError) as exc:
            note = "saved normals not applied: %s" % exc
            continue
        if found:
            if flip:
                normals = flip_winding(mesh, normals)
            mesh.normals_split_custom_set(normals)
            return True, note
    return False, note


def flip_winding(mesh, normals=None):
    """Reverse every polygon's winding; ``normals`` (per loop) follow their corners."""
    if normals is None:
        mesh.flip_normals()
        return None
    loops = mesh.loops
    by_corner = {}
    for polygon in mesh.polygons:
        for loop_index in polygon.loop_indices:
            by_corner[polygon.index, loops[loop_index].vertex_index] = normals[loop_index]
    mesh.flip_normals()
    result = [ZERO_NORMAL] * len(loops)
    for polygon in mesh.polygons:
        for loop_index in polygon.loop_indices:
            result[loop_index] = by_corner.get((polygon.index, loops[loop_index].vertex_index), ZERO_NORMAL)
    return result
