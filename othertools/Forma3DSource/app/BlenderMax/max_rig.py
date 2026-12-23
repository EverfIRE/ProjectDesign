# SPDX-FileCopyrightText: 2026 Blender MAX Importer contributors (FengLvv/io_scene_max)
#                         2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

"""Skin modifier weights as an armature, and Morpher channels as shape keys.

The Skin and Morpher decoders are ported from FengLvv/io_scene_max
``rig.py`` (GPL-2.0-or-later), whose layouts were checked against Autodesk's
Arm-skinned.max and morph-completed.max samples and Ryzom Core's
``physique_skin.cpp``.

BlenderMax keeps transform animation on the imported scene objects. A Skin's
bones therefore become one armature whose bones follow those objects through
Child Of constraints. Each constraint's inverse matrix is the bone's saved bind
pose, so the Armature modifier applies ``bone(t) @ bind^-1``, as in 3ds Max,
whatever animation sampling mode was used.
"""

from math import isfinite
from struct import iter_unpack, unpack_from

import bpy
from mathutils import Matrix, Vector

from .max_report import note

SKIN = 0x000156660095C723  # SDK SKIN_CLASSID
MORPHER = 0xA5CBA2A317BB6854
DERIVED_CLASSES = {0x2032, 0x2033}
MODIFIER_SUPER_IDS = {0x810, 0x820}

LINEAR_FLOAT = 0x2001
BEZIER_FLOAT = 0x2007
LINEAR_FLOAT_KEYS = 0x2511
BEZIER_FLOAT_KEYS = 0x2525
FLOAT_KEY_SIZES = {LINEAR_FLOAT_KEYS: 12, BEZIER_FLOAT_KEYS: 28}

ARMATURE_NAME = "MAX Skin"


def _bytes(container, chunk_id):
    chunk = container.get_first(chunk_id) if container is not None else None
    if chunk is None:
        return None
    value = getattr(chunk, "raw_data", None)
    if not isinstance(value, bytes):
        value = chunk.data
    return value if isinstance(value, bytes) else None


def derived_stack(source, get_guid, get_references):
    """(wrapper, references) for each derived object, outermost first."""
    visited = set()
    wrapper = source
    while wrapper is not None and get_guid(wrapper) in DERIVED_CLASSES and id(wrapper) not in visited:
        visited.add(id(wrapper))
        refs = get_references(wrapper)
        yield wrapper, refs
        wrapper = refs[-1] if refs else None


def find_modifiers(source, class_id, get_guid, get_super_id, get_references):
    """[(modifier, its 0x2500 application or None)] for one modifier class."""
    found = []
    for wrapper, refs in derived_stack(source, get_guid, get_references):
        modifiers = [ref for ref in refs[:-1] if ref is not None and get_super_id(ref) in MODIFIER_SUPER_IDS]
        applications = [chunk for chunk in wrapper.children if chunk.types == 0x2500]
        for index, modifier in enumerate(modifiers):
            if get_guid(modifier) == class_id:
                application = applications[index] if len(applications) == len(modifiers) else None
                found.append((modifier, application))
    return found


# Skin ---------------------------------------------------------------------

def skin_bone_slots(modifier, references):
    """The Skin's bone list as nodes (None for deleted bones)."""
    count = _bytes(modifier, 0x0020)
    table = _bytes(modifier, 0x0030)
    if count is None or len(count) != 4 or table is None:
        raise ValueError("Skin bone table is missing")
    bone_count = unpack_from("<I", count)[0]
    if bone_count > len(table) // 18:
        raise ValueError("Skin bone table is truncated")
    bones = []
    offset = 0
    for bone_index in range(bone_count):
        if offset + 4 > len(table):
            raise ValueError("Skin bone %d is truncated" % bone_index)
        sections = unpack_from("<i", table, offset)[0]
        record = offset + 4 + 12 * sections
        offset = record + 14
        if sections < 0 or offset > len(table):
            raise ValueError("Skin bone %d has an invalid section table" % bone_index)
        deleted = table[record] & 64
        slot = unpack_from("<i", table, record + 2)[0]
        bones.append(references[slot] if not deleted and 0 <= slot < len(references) else None)
    if offset != len(table):
        raise ValueError("Skin bone table has a different record format")
    return bones


def read_skin_weights(modifier, application, bones):
    """One {bone node: normalized weight} row per vertex."""
    local = application.get_first(0x2512) if application is not None else None
    count = _bytes(local, 0x0040)
    records = _bytes(local, 0x0490)
    closest = _bytes(local, 0x0540)
    if count is None or len(count) != 4 or records is None:
        raise ValueError("Skin vertex-weight layout is unsupported")
    vertex_count = unpack_from("<I", count)[0]
    if vertex_count > len(records) // 8:
        raise ValueError("Skin vertex table is truncated")
    rows = []
    offset = 0
    for vertex in range(vertex_count):
        if offset + 8 > len(records):
            raise ValueError("Skin vertex %d is truncated" % vertex)
        influence_count = unpack_from("<i", records, offset)[0]
        offset += 8
        if influence_count < 0 or offset + 44 * influence_count > len(records):
            raise ValueError("Skin vertex %d has a truncated influence table" % vertex)
        weights = {}
        for position in range(offset, offset + 44 * influence_count, 44):
            bone_index, weight = unpack_from("<if", records, position)
            if not isfinite(weight) or weight < 0.0:
                raise ValueError("Skin vertex %d has an invalid weight" % vertex)
            if weight == 0.0:
                continue
            if not 0 <= bone_index < len(bones) or bones[bone_index] is None:
                raise ValueError("Skin vertex %d refers to a missing bone" % vertex)
            bone = bones[bone_index]
            weights[bone] = weights.get(bone, 0.0) + weight
        if not weights and closest is not None and 4 * (vertex + 1) <= len(closest):
            index = unpack_from("<i", closest, 4 * vertex)[0]
            if 0 <= index < len(bones) and bones[index] is not None:
                weights[bones[index]] = 1.0
        total = sum(weights.values())
        rows.append({bone: weight / total for bone, weight in weights.items()})
        offset += 44 * influence_count
    if offset != len(records):
        raise ValueError("Skin vertex table has a different record format")
    return rows


def stored_matrix(container):
    """A Matrix3 saved as 12 floats (rows) in 0x03E8, as a column-convention 4x4."""
    data = _bytes(container, 0x03E8)
    if data is None or len(data) != 48:
        return None
    values = unpack_from("<12f", data)
    if not all(map(isfinite, values)):
        return None
    return Matrix([(*values[index:index + 3], float(index == 9)) for index in range(0, 12, 3)]).transposed()


def _invertible(matrix):
    return matrix is not None and abs(matrix.determinant()) > 1e-12


def read_skin_binding(modifier, application, bones, mesh_world, mesh_offset, object_offset):
    """{bone node: Blender world bind matrix}, or {} when none is saved.

    Skin saves, at binding time, the mesh's object transform (``0x0010`` in
    its local data; ``0x0500`` holds the node transform) and, per bone, the
    inverse of the bone's object transform (``0x0025``; ``0x0480`` holds the
    node transform). An object transform is the node transform times the
    object offset. A deformed point is then, in world space,

        bone object(t) @ 0x0025 @ 0x0010 @ point,

    independent of where the mesh node is now. The imported objects carry
    node transforms, and the mesh data has its object offset applied, so the
    Child Of bind that reproduces this for the Armature modifier is

        mesh_world @ mesh_offset @ inverse(0x0010) @ inverse(0x0025) @ inverse(bone_offset).

    It reduces to the bone's saved node transform when neither the mesh nor
    any object offset has changed since binding.
    """
    local = application.get_first(0x2512) if application is not None else None
    if local is None:
        return {}
    mesh_bind = stored_matrix(local.get_first(0x0010))
    if mesh_bind is None:
        node_bind = stored_matrix(local.get_first(0x0500))
        mesh_bind = node_bind @ mesh_offset if node_bind is not None else None
    if not _invertible(mesh_bind) or not _invertible(mesh_offset):
        return {}
    to_world = mesh_world @ mesh_offset @ mesh_bind.inverted()
    inverses = [chunk for chunk in modifier.children if chunk.types == 0x0025]
    if len(bones) != len(inverses):
        return {}
    result = {}
    for node, inverse in zip(bones, inverses):
        if node is None:
            continue
        inverse_bind = stored_matrix(inverse)
        offset = object_offset(node)
        if not _invertible(inverse_bind) or not _invertible(offset):
            return {}
        result[node] = to_world @ inverse_bind.inverted() @ offset.inverted()
    return result


class SkinRig:
    """One armature per imported file, holding every Skin's bones."""

    def __init__(self, context):
        self.context = context
        self.armature = None
        self.bones = {}  # bone node -> bone name
        self.binds = {}  # bone node -> Blender world bind matrix

    def _ensure_armature(self):
        if self.armature is None:
            data = bpy.data.armatures.new(ARMATURE_NAME)
            self.armature = bpy.data.objects.new(ARMATURE_NAME, data)
            self.context.view_layer.active_layer_collection.collection.objects.link(self.armature)
            self.armature.show_in_front = True
        return self.armature

    def add_bones(self, targets, binds, get_node_name):
        """Create bones for nodes not in the armature yet.

        ``targets`` maps bone node -> the Blender object it follows; ``binds``
        maps bone node -> world bind matrix.
        """
        new = [node for node in targets if node not in self.bones]
        if not new:
            return
        armature = self._ensure_armature()
        view_layer = self.context.view_layer
        active = view_layer.objects.active
        selected = list(self.context.selected_objects)
        for obj in selected:
            obj.select_set(False)
        armature.select_set(True)
        view_layer.objects.active = armature
        heads = {node: binds[node].translation for node in targets}
        try:
            bpy.ops.object.mode_set(mode='EDIT')
            try:
                for node in new:
                    matrix = binds[node]
                    head = matrix.translation
                    axis = (matrix.to_3x3() @ Vector((1.0, 0.0, 0.0))).normalized()
                    # Bone length: the nearest other head along the bone's X axis.
                    ahead = [(other - head).dot(axis) for other in heads.values()]
                    length = min((d for d in ahead if d > 1e-5), default=0.0)
                    if not length:
                        distances = [(other - head).length for other in heads.values()]
                        length = 0.25 * min((d for d in distances if d > 1e-5), default=4.0)
                    bone = armature.data.edit_bones.new(get_node_name(node) or "Bone")
                    bone.head = head
                    bone.tail = head + axis * max(length, 1e-3)
                    bone.align_roll(matrix.to_3x3() @ Vector((0.0, 0.0, 1.0)))
                    self.bones[node] = bone.name
            finally:
                bpy.ops.object.mode_set(mode='OBJECT')
        finally:
            armature.select_set(False)
            for obj in selected:
                obj.select_set(True)
            view_layer.objects.active = active

        for node in new:
            pose_bone = armature.pose.bones[self.bones[node]]
            constraint = pose_bone.constraints.new('CHILD_OF')
            constraint.name = "MAX Bone"
            constraint.target = targets[node]
            constraint.set_inverse_pending = False
            constraint.inverse_matrix = binds[node].inverted_safe()
            self.binds[node] = binds[node]

    def bind_skin(self, obj, weights, modifier_name="MAX Skin"):
        """Vertex groups and an Armature modifier for one skinned mesh."""
        if obj.data.users > 1:
            obj.data = obj.data.copy()
        groups = {}
        for index, row in enumerate(weights):
            for node, weight in row.items():
                group = groups.get(node)
                if group is None:
                    group = obj.vertex_groups.get(self.bones[node]) or obj.vertex_groups.new(name=self.bones[node])
                    groups[node] = group
                group.add([index], weight, 'REPLACE')
        modifier = obj.modifiers.new(name=modifier_name, type='ARMATURE')
        modifier.object = self.armature
        # Skin deforms the base vertices, below TurboSmooth or Shell.
        obj.modifiers.move(len(obj.modifiers) - 1, 0)


def import_skins(context, objects, get_guid, get_super_id, get_references,
                 get_matrix_mesh_material, get_node_name, object_offset, rig=None):
    """Build the Skin rig for every imported node whose stack holds a Skin.

    ``objects`` maps each imported MAX node to its Blender objects; their
    world matrices must already be set. ``object_offset(node)`` is the node's
    object offset matrix, as applied to imported mesh data. Pass ``rig`` to
    share one armature with :func:`import_physiques`.
    """
    rig = rig or SkinRig(context)
    for node, objs in objects.items():
        msh = get_matrix_mesh_material(node)[1]
        skins = find_modifiers(msh, SKIN, get_guid, get_super_id, get_references)
        if not skins:
            continue
        name = get_node_name(node)
        if len(skins) > 1:
            note("Skin", "only the topmost of %d Skin modifiers was imported" % len(skins), node=name)
        modifier, application = skins[0]
        meshes = [obj for obj in objs if obj.type == 'MESH']
        try:
            if len(meshes) != 1:
                raise ValueError("Skin needs exactly one imported mesh")
            mesh = meshes[0]
            bones = skin_bone_slots(modifier, get_references(modifier))
            weights = read_skin_weights(modifier, application, bones)
            if len(weights) != len(mesh.data.vertices):
                raise ValueError("Skin has %d vertices, the imported mesh %d"
                                 % (len(weights), len(mesh.data.vertices)))
            used = set().union(*(row.keys() for row in weights))
            if not used:
                raise ValueError("Skin assigns no weights")
            targets = {}
            for bone in used:
                followed = next(iter(objects.get(bone) or ()), None)
                if followed is None:
                    raise ValueError("bone %r was not imported" % get_node_name(bone))
                targets[bone] = followed
            binds = read_skin_binding(modifier, application, bones, mesh.matrix_world, object_offset(node),
                                      object_offset)
            if not binds or not used <= binds.keys():
                binds = {bone: targets[bone].matrix_world.copy() for bone in used}
                note("Skin", "saved bind pose could not be read; the imported pose is the bind pose",
                     node=name)
            # A bone shared by several Skins keeps the first bind it received.
            binds = {bone: rig.binds.get(bone, binds[bone]) for bone in used}
            rig.add_bones(targets, binds, get_node_name)
            rig.bind_skin(mesh, weights)
        except (RuntimeError, ValueError) as exc:
            note("Skin", "weights skipped: %s" % exc, node=name)
    return rig.armature


# Physique -----------------------------------------------------------------
#
# Character Studio Physique keeps its link hierarchy in the modifier and the
# per-vertex assignments in the modifier's local data.
#
# Modifier: references are the link nodes, one per link, with None for
# branch links. 0x2703 > 0x2704 holds one 0x3204 per link, in reference order.
# Each 0x3204 > 0x3206 holds the link's topology in 0x2500 (u16, u16 0xFFFF
# for a branch link, then int32 parent, first child, next sibling and
# previous sibling link, -1 for none). Its 0x2513 > 0x3000 is the link
# node's transform when Physique was initialized (4x4 floats, rows, MAX
# order); 0x2501 > 0x3000 is the frame the rigid offsets below are saved in,
# which has the node's position but not its rotation. Early Physique
# versions save no 0x2513, or save it as zeros; the rotation then is
# rotation(0x2501) @ transpose(0x2511 > 0x03E8), which matches 0x2513 on
# every link that has one, up to the sign of mirrored nodes.
# A node with several children gets one sibling link per child; the extra
# ones are branch links with no node of their own.
#
# Local data: 0x2510 is the mesh's object transform at initialization.
# 0x2512 > 0x2504 holds one record per vertex, in vertex order: 0x2506 >
# 0x0989 (int32 count, then count x (int32 link, 3 floats, float weight)) or,
# in older files, 0x2503 > 0x0988 (int32 link, 3 floats). Other children of
# 0x2504 (headers, cached positions, selections) are skipped.
#
# A link value v >= 0 assigns the vertex to link v, which the node of v's
# parent link moves. A value v < 0 assigns it to link ~v, moved by that
# link's own node; for a leaf link (no child), Physique uses the first
# named link above the leaf's nearest branch link. The three floats are the
# vertex in the driving link's 0x2501 frame (rigid vertices) or its position
# along the link (deformable ones); the import does not need them.
# Weights of a multi-link vertex are normalized by their sum. These rules
# were checked against SMD exports of the same scenes and the stored rigid
# offsets.

PHYSIQUE = 0x00000100
PHYSIQUE_SUPER_ID = 0x810
_LINK_TOPOLOGY = "<HH4i"


def _first(container, *path):
    for chunk_id in path:
        container = container.get_first(chunk_id) if container is not None else None
    return container


def _max_matrix(data):
    """A MAX matrix saved as 16 floats (4 rows) or 12 floats (Matrix3 rows), as a 4x4."""
    if data is None or len(data) not in (48, 52, 64):
        return None
    if len(data) == 64:
        values = unpack_from("<16f", data)
        rows = [values[index:index + 3] for index in range(0, 16, 4)]
    else:
        values = unpack_from("<12f", data)
        rows = [values[index:index + 3] for index in range(0, 12, 3)]
    if not all(isfinite(value) for row in rows for value in row):
        return None
    return Matrix([(*row, float(index == 3)) for index, row in enumerate(rows)]).transposed()


class PhysiqueLink:
    __slots__ = ("node", "parent", "child", "next", "previous", "matrix")

    def __init__(self, node, topology, matrix):
        self.node = node
        self.parent, self.child, self.next, self.previous = topology
        self.matrix = matrix


def _link_matrix(data):
    """A link node's transform at initialization, or None."""
    matrix = _max_matrix(_bytes(_first(data, 0x2513), 0x3000))
    if _invertible(matrix):
        return matrix
    frame = _max_matrix(_bytes(_first(data, 0x2501), 0x3000))
    turn = _max_matrix(_bytes(_first(data, 0x2511), 0x03E8))
    if not _invertible(frame) or not _invertible(turn):
        return None
    rotation = frame.to_3x3().normalized() @ turn.to_3x3().normalized().transposed()
    return Matrix.Translation(frame.translation) @ rotation.to_4x4()


def physique_links(modifier, references):
    """One PhysiqueLink per reference slot."""
    tree = _first(modifier, 0x2703, 0x2704)
    records = [chunk for chunk in tree.children if chunk.types == 0x3204] if tree is not None else []
    if not records or len(records) != len(references):
        raise ValueError("Physique link table is missing or does not match its %d nodes" % len(references))
    links = []
    for index, record in enumerate(records):
        data = _first(record, 0x3206)
        topology = _bytes(data, 0x2500)
        if topology is None or len(topology) < 20:
            raise ValueError("Physique link %d has no topology" % index)
        values = unpack_from(_LINK_TOPOLOGY, topology)[2:]
        if any(not -1 <= value < len(records) for value in values):
            raise ValueError("Physique link %d refers to a missing link" % index)
        links.append(PhysiqueLink(references[index], values, _link_matrix(data)))
    return links


def _named_link(links, index):
    """The link carrying a node for ``index``: itself, or a sibling of a branch link."""
    if links[index].node is not None:
        return index
    for step in ("previous", "next"):
        current = getattr(links[index], step)
        for _ in range(len(links)):
            if current < 0:
                break
            if links[current].node is not None:
                return current
            current = getattr(links[current], step)
    return None


def physique_driver(links, value):
    """Index of the link whose node and initialization transform move ``value``."""
    index = ~value if value < 0 else value
    if not 0 <= index < len(links):
        raise ValueError("Physique vertex refers to missing link %d" % index)
    link = links[index]
    if value >= 0:
        return _named_link(links, link.parent if link.parent >= 0 else index)
    if link.child < 0:
        current, passed = link.parent, False
        for _ in range(len(links)):
            if current < 0:
                break
            if links[current].node is None:
                passed = True
            elif passed:
                return current
            current = links[current].parent
    return _named_link(links, index)


def _physique_local(application):
    """The Physique local-data container of a modifier application."""
    if application is None:
        return None
    if application.get_first(0x2512) is not None:
        return application
    return application.get_first(0x2500)


def read_physique_weights(application, links):
    """One {driving link index: normalized weight} row per vertex."""
    table = _first(_physique_local(application), 0x2512, 0x2504)
    if table is None:
        raise ValueError("Physique vertex table is missing")
    rows = []
    for chunk in table.children:
        if chunk.types == 0x2506:
            data = _bytes(chunk, 0x0989)
            count = unpack_from("<i", data)[0] if data is not None and len(data) >= 4 else -1
            if count < 1 or len(data) != 4 + 20 * count:
                raise ValueError("Physique vertex %d has an unsupported layout" % len(rows))
            entries = [unpack_from("<i12xf", data, 4 + 20 * slot) for slot in range(count)]
            if count == 1:
                entries = [(entries[0][0], 1.0)]  # A single link's weight is not used.
        elif chunk.types == 0x2503:
            data = _bytes(chunk, 0x0988)
            if data is None or len(data) != 16:
                raise ValueError("Physique vertex %d has an unsupported layout" % len(rows))
            entries = [(unpack_from("<i", data)[0], 1.0)]
        else:
            continue
        weights = {}
        for value, weight in entries:
            if not isfinite(weight) or weight < 0.0:
                raise ValueError("Physique vertex %d has an invalid weight" % len(rows))
            driver = physique_driver(links, value)
            if driver is None:
                raise ValueError("Physique vertex %d has a link without a node" % len(rows))
            weights[driver] = weights.get(driver, 0.0) + weight
        total = sum(weights.values())
        if total > 0.0:
            rows.append({driver: weight / total for driver, weight in weights.items() if weight > 0.0})
        else:
            rows.append({driver: 1.0 / len(weights) for driver in weights})
    header = _bytes(table, 0x2501)
    if header is not None and len(header) >= 8 and unpack_from("<i", header, 4)[0] != len(rows):
        raise ValueError("Physique vertex table is incomplete")
    return rows


def read_physique_binding(application, links, drivers, mesh_world, mesh_offset):
    """{driving link: Blender world bind matrix}, or {} when none is saved.

    As for Skin, 0x2510 is the mesh's object transform at initialization and
    each link keeps its node transform from then (0x2513), so the bind is
    mesh_world @ mesh_offset @ inverse(0x2510) @ link transform, the link
    transform without its scale (see _without_node_scale).
    """
    mesh_bind = _max_matrix(_bytes(_physique_local(application), 0x2510))
    if not _invertible(mesh_bind) or not _invertible(mesh_offset):
        return {}
    to_world = mesh_world @ mesh_offset @ mesh_bind.inverted()
    binds = {}
    for driver in drivers:
        matrix = links[driver].matrix
        if not _invertible(matrix):
            return {}
        rigid = Matrix.Translation(matrix.translation) @ matrix.to_3x3().normalized().to_4x4()
        binds[driver] = to_world @ rigid
    return binds


def _without_node_scale(bind, target, global_matrix):
    """``bind`` adjusted so the bone ignores its node's own scale, as Physique does.

    Physique moves vertices with each link node's position and rotation
    only. The bone follows the node's full transform G @ T @ R @ S (G being
    the import's global matrix), so the node's scale S, taken as constant,
    moves into the bind.
    """
    node_matrix = global_matrix.inverted_safe() @ target.matrix_world
    return bind @ Matrix.Diagonal((*node_matrix.to_scale(), 1.0))


def _place_at_init_pose(placements, global_matrix):
    """Move objects to {object: MAX world matrix}, parents before children."""
    def depth(obj):
        count = 0
        while obj.parent is not None and count < 10000:
            obj, count = obj.parent, count + 1
        return count

    for obj in sorted(placements, key=depth):
        obj.matrix_world = global_matrix @ placements[obj]


def import_physiques(context, objects, get_guid, get_super_id, get_references,
                     get_matrix_mesh_material, get_node_name, object_offset, rig=None,
                     global_matrix=None, unposed=None):
    """Weights and bind pose of every Physique modifier, on the shared rig.

    Arguments are those of :func:`import_skins`; ``global_matrix`` is the
    import's axis and scale matrix. ``unposed(node)`` is true for a node whose
    imported transform is only a placeholder (Biped parts): a link node like
    that is moved to the transform Physique saved for it at initialization,
    so the mesh imports in that pose. Deformable vertices bend along
    Physique's link splines in 3ds Max; here they follow the link's node
    rigidly, as an SMD export would assign them.
    """
    rig = rig or SkinRig(context)
    global_matrix = global_matrix if global_matrix is not None else Matrix.Identity(4)
    jobs = []
    placements = {}
    for node, objs in objects.items():
        msh = get_matrix_mesh_material(node)[1]
        physiques = [
            found for found in find_modifiers(msh, PHYSIQUE, get_guid, get_super_id, get_references)
            if get_super_id(found[0]) == PHYSIQUE_SUPER_ID
        ]
        if not physiques:
            continue
        name = get_node_name(node)
        if len(physiques) > 1:
            note("Physique", "only the topmost of %d Physique modifiers was imported" % len(physiques), node=name)
        modifier, application = physiques[0]
        meshes = [obj for obj in objs if obj.type == 'MESH']
        try:
            if len(meshes) != 1:
                raise ValueError("Physique needs exactly one imported mesh")
            mesh = meshes[0]
            links = physique_links(modifier, get_references(modifier))
            rows = read_physique_weights(application, links)
            if len(rows) != len(mesh.data.vertices):
                raise ValueError("Physique has %d vertices, the imported mesh %d"
                                 % (len(rows), len(mesh.data.vertices)))
            drivers = set().union(*(row.keys() for row in rows))
            if not drivers:
                raise ValueError("Physique assigns no vertices")
            targets = {}
            for driver in drivers:
                bone = links[driver].node
                followed = next(iter(objects.get(bone) or ()), None)
                if followed is None:
                    raise ValueError("link %r was not imported" % get_node_name(bone))
                targets[bone] = followed
        except (RuntimeError, ValueError, IndexError) as exc:
            note("Physique", "weights skipped: %s" % exc, node=name)
            continue
        if unposed is not None:
            for link in links:
                followed = next(iter(objects.get(link.node) or ()), None) if link.node is not None else None
                if followed is not None and followed not in placements and unposed(link.node)                         and _invertible(link.matrix):
                    placements[followed] = link.matrix
        jobs.append((node, name, mesh, application, links, rows, drivers, targets))

    if placements:
        _place_at_init_pose(placements, global_matrix)
        context.view_layer.update()

    for node, name, mesh, application, links, rows, drivers, targets in jobs:
        try:
            binds = read_physique_binding(application, links, drivers, mesh.matrix_world, object_offset(node))
            if binds:
                # Several links can share a node (root links); keep the first.
                by_node = {}
                for driver in sorted(binds):
                    bone = links[driver].node
                    if bone not in by_node:
                        by_node[bone] = _without_node_scale(binds[driver], targets[bone], global_matrix)
                binds = by_node
            else:
                binds = {bone: target.matrix_world.copy() for bone, target in targets.items()}
                note("Physique", "initial pose could not be read; the imported pose is the bind pose", node=name)
            binds = {bone: rig.binds.get(bone, binds[bone]) for bone in targets}
            rig.add_bones(targets, binds, get_node_name)
            weights = []
            for row in rows:
                merged = {}
                for driver, weight in row.items():
                    bone = links[driver].node
                    merged[bone] = merged.get(bone, 0.0) + weight
                weights.append(merged)
            rig.bind_skin(mesh, weights, "MAX Physique")
        except (RuntimeError, ValueError, IndexError) as exc:
            note("Physique", "weights skipped: %s" % exc, node=name)
    if placements:
        note("Physique", "%d Biped part(s) placed at the pose saved by Physique" % len(placements))
    return rig.armature


# Morpher ------------------------------------------------------------------

def _decode_label(raw):
    if not raw:
        return None
    if len(raw) % 2 == 0 and raw[1::2].count(0) >= len(raw) // 4:
        text = raw.decode("utf-16-le", errors="replace")
    else:
        text = raw.decode("cp1252", errors="replace")
    return text.split("\0", 1)[0].strip() or None


def read_float_keys(controller, get_guid):
    """(ticks, values, interpolation) of a Linear or Bezier Float controller."""
    uid = get_guid(controller)
    if uid == LINEAR_FLOAT:
        chunk_id, interpolation = LINEAR_FLOAT_KEYS, 'LINEAR'
    elif uid == BEZIER_FLOAT:
        chunk_id, interpolation = BEZIER_FLOAT_KEYS, 'BEZIER'
    else:
        raise ValueError("unsupported weight controller")
    payload = _bytes(controller, chunk_id)
    if payload is None:
        default = _bytes(controller, 0x2501)
        if default is not None and len(default) >= 4:
            return (), (unpack_from("<f", default)[0],), interpolation
        return (), (), interpolation
    size = FLOAT_KEY_SIZES[chunk_id]
    if len(payload) % size:
        raise ValueError("unsupported float key layout")
    keys = {}
    for offset in range(0, len(payload), size):
        tick, _flags, value = unpack_from("<iIf", payload, offset)
        if not isfinite(value):
            raise ValueError("non-finite float key")
        keys[tick] = value
    ticks = tuple(sorted(keys))
    return ticks, tuple(keys[tick] for tick in ticks), interpolation


def read_morph_channels(modifier, vertex_count, get_guid, get_references, get_reference):
    """[(name, deltas bytes, (ticks, percents, interpolation))] for usable channels."""
    refs = get_reference(modifier) or dict(enumerate(get_references(modifier)))
    channels = []
    for channel in modifier.children:
        index = channel.types - 0x0200
        count = _bytes(channel, 0x0101) if 0 <= index < 100 else None
        if count is None or len(count) != 4:
            continue
        size = unpack_from("<I", count)[0]
        if not size:
            continue
        name = _decode_label(_bytes(channel, 0x0120)) or "Morph %d" % (index + 1)
        deltas = _bytes(channel, 0x0160)
        progress = _bytes(channel, 0x0180)
        state = _bytes(channel, 0x0130)
        if size != vertex_count or deltas is None or len(deltas) != 12 * size:
            note("Morpher", "channel %r skipped: its vertex count does not match the mesh" % name)
            continue
        if progress and (len(progress) != 4 or unpack_from("<I", progress)[0]):
            note("Morpher", "channel %r skipped: progressive targets are not supported" % name)
            continue
        active = True
        if state is not None and len(state) == 28:
            enabled, modded, _, selection, _, _, override = unpack_from("<4I2fI", state)
            if selection:
                note("Morpher", "channel %r skipped: vertex selections are not supported" % name)
                continue
            active = bool(enabled and modded and override)
        if not all(isfinite(value) for (value,) in iter_unpack("<f", deltas)):
            note("Morpher", "channel %r skipped: invalid delta coordinates" % name)
            continue
        weights = ((), (0.0,), 'LINEAR')
        if active:
            controllers = get_references(refs.get(index + 1))
            controller = controllers[0] if len(controllers) == 1 else None
            try:
                weights = read_float_keys(controller, get_guid)
            except ValueError as exc:
                note("Morpher", "channel %r weight skipped: %s" % (name, exc))
        channels.append((name, deltas, weights))
    return channels


def import_morphers(obj, msh, offset, animation, get_guid, get_super_id, get_references, get_reference):
    """Shape keys for every Morpher on ``msh``; returns the number added.

    ``animation`` is None or (fps, frame offset) for weight keyframes.
    """
    morphers = find_modifiers(msh, MORPHER, get_guid, get_super_id, get_references)
    if not morphers or obj.type != 'MESH':
        return 0
    mesh = obj.data
    channels = []
    # Stacked Morphers combine as relative shape keys, bottom of the stack first.
    for modifier, _application in reversed(morphers):
        channels += read_morph_channels(modifier, len(mesh.vertices), get_guid, get_references, get_reference)
    if not channels:
        return 0
    if mesh.users > 1:
        obj.data = mesh = mesh.copy()
    rotation = offset.to_3x3() if offset is not None else Matrix.Identity(3)
    basis = obj.shape_key_add(name="Basis", from_mix=False)
    approximate = False
    for name, deltas, (ticks, percents, interpolation) in channels:
        key = obj.shape_key_add(name=name, from_mix=False)
        for index, delta in enumerate(iter_unpack("<3f", deltas)):
            # Deltas are stored per percent of the channel weight.
            key.data[index].co = basis.data[index].co + rotation @ (Vector(delta) * 100.0)
        values = [percent * 0.01 for percent in percents] or [0.0]
        key.slider_min = max(-10.0, min(0.0, *values))
        key.slider_max = min(10.0, max(1.0, *values))
        key.value = max(key.slider_min, min(key.slider_max, values[0]))
        if animation is not None and ticks:
            fps, frame_offset = animation
            ticks_per_frame = 4800.0 / fps
            for tick, value in zip(ticks, values):
                key.value = max(key.slider_min, min(key.slider_max, value))
                key.keyframe_insert("value", frame=tick / ticks_per_frame + frame_offset)
            approximate |= interpolation == 'BEZIER'
            if interpolation == 'LINEAR':
                _set_interpolation(mesh.shape_keys, key, 'LINEAR')
    if len(morphers) > 1:
        note("Morpher", "stacked Morpher channels were combined as relative shape keys")
    if approximate:
        note("Morpher", "Bezier channel weights use Blender's automatic handles")
    return len(channels)


def _set_interpolation(shape_keys, key, interpolation):
    action = shape_keys.animation_data.action if shape_keys.animation_data else None
    if action is None:
        return
    path = 'key_blocks["%s"].value' % key.name
    curves = []
    if getattr(action, "layers", None):
        slot = shape_keys.animation_data.action_slot
        for layer in action.layers:
            for strip in layer.strips:
                bag = strip.channelbag(slot) if slot is not None else None
                if bag is not None:
                    curves.extend(bag.fcurves)
    else:
        curves = list(getattr(action, "fcurves", ()))
    for curve in curves:
        if curve.data_path == path:
            for point in curve.keyframe_points:
                point.interpolation = interpolation
