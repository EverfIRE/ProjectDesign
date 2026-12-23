# SPDX-FileCopyrightText: 2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

"""Edit Poly modifier: replay of its saved operation history.

An Edit Poly modifier does not save its result. Its per-node local data
(ModApp chunk 0x2512) holds the operations committed so far, oldest first,
and MAX replays them on the incoming mesh at every evaluation. Each operation
is an ID chunk (0x0230), a settings chunk (0x0234) holding the sub-object
selection it acted on and the values of the modifier parameters it used, and
for some operations a local-data chunk (0x0238). After the history come the
modifier's own vertex, edge and face selections (0x0200, 0x0210, 0x0220),
whose bit counts are the output mesh's vertex, edge and face counts.

Only operations whose effect the saved data itself shows are replayed, and
a history is applied only if every operation in it is one of them. Every
selection must match the element count at its step and the result must
match the stored output counts; anything else leaves the modifier
unapplied rather than guessing. Operation and parameter IDs are the SDK's
``epolyModButtonOp`` and ``epolyModParameters`` enums (iEPolyMod.h); every ID
seen in Halo scenes behaves as its SDK name says (see ``EVIDENCE``).
"""

import struct

import numpy as np

EDIT_POLY = 0x71A075B779AA6E1D

LOCAL_DATA = 0x2512
OP_ID = 0x0230
OP_SETTINGS = 0x0234
OP_LOCAL = 0x0238
PENDING_ID = 0x0260
PENDING_LOCAL = 0x0268
VERTEX_SELECTION = 0x0200
EDGE_SELECTION = 0x0210
FACE_SELECTION = 0x0220
BIT_ARRAY = 0x2700
SETTINGS_RECORD = 0x0600
SETTINGS_SELECTION = 0x0400
SETTINGS_VALUE = 0x0410
TRANSFORM_COUNT = 0x12C3
TRANSFORM_OFFSETS = 0x12C4
TRANSFORM_NODE = 0x12C5

# epolyModButtonOp values (iEPolyMod.h) of the operations replayed here.
OP_DELETE_VERTEX = 10     # ep_op_delete_vertex
OP_DELETE_FACE = 11       # ep_op_delete_face
OP_FLIP_FACE = 30         # ep_op_flip_face
OP_FLIP_ELEMENT = 31      # ep_op_flip_element
OP_CONNECT_VERTEX = 44    # ep_op_connect_vertex
OP_TRANSFORM = 53         # ep_op_transform
OP_CLONE_FACES = 65       # ep_op_clone_face
OP_AUTOSMOOTH = 68        # ep_op_autosmooth
OP_SET_SMOOTHING = 69     # ep_op_smooth
OP_SET_MATERIAL = 70      # ep_op_set_material

# epolyModParameters IDs an operation saves with itself.
PARAM_DELETE_ISOLATED = 26  # epm_delete_isolated_verts
PARAM_SMOOTHING_SET = 56    # epm_smooth_group_set
PARAM_SMOOTHING_CLEAR = 57  # epm_smooth_group_clear
PARAM_MATERIAL = 58         # epm_material

EVIDENCE = {
    OP_DELETE_VERTEX: "vertex selection; the vertex count falls by the selected "
                      "count plus vertices left without faces",
    OP_DELETE_FACE: "face selection; the next selection is shorter by exactly "
                    "the selected count",
    OP_TRANSFORM: "one Point3 offset per vertex, count equal to the vertex "
                  "count at that step, tagged with the node name",
    OP_AUTOSMOOTH: "face selection and a 45-degree threshold; replayed only "
                   "when no face is selected",
    OP_SET_SMOOTHING: "face selection, set bits and clear mask",
    OP_SET_MATERIAL: "face selection and a 0-based material ID",
    OP_FLIP_FACE: "face selection, no parameters; every count unchanged",
    OP_FLIP_ELEMENT: "face selection, no parameters; every count unchanged",
    OP_CONNECT_VERTEX: "vertex selection of two or more vertices, no parameters; "
                       "the vertex count is unchanged. Replayed when every face "
                       "holds at most two selected vertices; the order of the "
                       "split faces is not known",
    OP_CLONE_FACES: "face selection; k selected faces append k faces, and with "
                    "none selected the next face selection is as long as before. "
                    "Replayed only when no face is selected: the order of the "
                    "appended vertices is not known",
}

SUPPORTED = set(EVIDENCE)
SELECTION_OPS = SUPPORTED - {OP_TRANSFORM}


def _raw(chunk):
    if chunk is None:
        return None
    data = getattr(chunk, 'raw_data', None)
    if data is None:
        data = chunk.data
    return data if isinstance(data, bytes) else None


def _children(chunk):
    return getattr(chunk, 'children', None) or []


def _first(chunk, types):
    return next((child for child in _children(chunk) if child.types == types), None)


def _u32(chunk):
    data = _raw(chunk)
    return struct.unpack('<I', data)[0] if data is not None and len(data) == 4 else None


def bit_array(chunk):
    """Boolean array from a BitArray chunk (0x2700): bit count, then bits LSB first.

    Bits are read bytewise, so 32-bit and 64-bit word layouts decode the
    same. Returns None when the payload is shorter than the bit count needs.
    """
    data = _raw(chunk)
    if data is None or len(data) < 4:
        return None
    count = struct.unpack_from('<I', data)[0]
    if len(data) - 4 < (count + 7) // 8:
        return None
    bits = np.unpackbits(np.frombuffer(data, dtype=np.uint8, offset=4), bitorder='little')
    return bits[:count].astype(np.bool_)


def selection_size(chunk):
    """Bit count of a selection chunk's BitArray, or None."""
    data = _raw(_first(chunk, BIT_ARRAY))
    return struct.unpack_from('<I', data)[0] if data is not None and len(data) >= 4 else None


class Operation:
    __slots__ = ("id", "selection", "params", "local")

    def __init__(self, op_id, selection, params, local):
        self.id = op_id
        self.selection = selection
        self.params = params
        self.local = local

    def int_param(self, index, default=None):
        raw = self.params.get(index)
        return struct.unpack('<i', raw)[0] if raw is not None else default


def read_settings(chunk):
    """(selection or None, {param ID: 4 raw bytes}) from an operation's 0x0234."""
    record = _first(chunk, SETTINGS_RECORD)
    selection, params = None, {}
    for child in _children(record):
        if child.types == SETTINGS_SELECTION:
            bits = _first(child, BIT_ARRAY)
            if bits is not None:
                selection = bit_array(bits)
                if selection is None:
                    raise ValueError("truncated operation selection")
        elif child.types == SETTINGS_VALUE:
            data = _raw(child)
            if data is None or len(data) != 8:
                raise ValueError("operation value is not 8 bytes")
            params[struct.unpack_from('<I', data)[0]] = data[4:]
    return selection, params


def read_history(local):
    """Operations and output counts from Edit Poly local data, or None.

    Returns {'operations': [...], 'counts': (vertices, edges, faces),
    'pending': (op ID, has local data) or None}. Raises ValueError for
    malformed records.
    """
    if local is None or local.types != LOCAL_DATA:
        return None
    operations, current, pending_id, pending_local = [], None, None, None
    for child in _children(local):
        if child.types == OP_ID:
            op_id = _u32(child)
            if op_id is None:
                raise ValueError("operation ID is not 4 bytes")
            current = Operation(op_id, None, {}, None)
            operations.append(current)
        elif child.types == OP_SETTINGS:
            if current is None:
                raise ValueError("operation settings before an operation ID")
            current.selection, current.params = read_settings(child)
        elif child.types == OP_LOCAL:
            if current is None:
                raise ValueError("operation data before an operation ID")
            current.local = child
        elif child.types == PENDING_ID:
            pending_id = _u32(child)
        elif child.types == PENDING_LOCAL:
            pending_local = child
    counts = tuple(selection_size(_first(local, types))
                   for types in (VERTEX_SELECTION, EDGE_SELECTION, FACE_SELECTION))
    pending = None
    if pending_id is not None:
        pending = (pending_id, bool(_children(pending_local)) or bool(_raw(pending_local)))
    return {'operations': operations, 'counts': counts, 'pending': pending}


def transform_offsets(local, node_name):
    """Per-vertex offsets of a transform operation for ``node_name``.

    The local data repeats (vertex count, offsets, node name) per node the
    modifier is applied to. Returns an (n, 3) array, an empty array when the
    operation saved nothing, or None when no record fits the node.
    """
    records, count, offsets = [], None, None
    for child in _children(local):
        if child.types == TRANSFORM_COUNT:
            count = _u32(child)
        elif child.types == TRANSFORM_OFFSETS:
            offsets = _raw(child)
        elif child.types == TRANSFORM_NODE:
            name = _raw(child)
            name = name.decode('utf-16-le', 'replace') if name is not None else None
            if count is None or offsets is None or len(offsets) != count * 12:
                raise ValueError("transform offsets do not match their vertex count")
            records.append((name, np.frombuffer(offsets, dtype='<f4').reshape(-1, 3)))
            count = offsets = None
    if not records:
        return np.empty((0, 3), dtype=np.float32)
    named = [values for name, values in records if name == node_name]
    if len(named) == 1:
        return named[0]
    if len(records) == 1:
        # Nodes are often renamed after editing; one record is unambiguous.
        return records[0][1]
    return None


class PolyState:
    """The mesh an Edit Poly operation history is replayed on.

    ``faces`` holds each face's vertex indices and ``corners`` the source
    loop each face corner came from, so map channels can follow the faces.
    """

    def __init__(self, positions, faces, corners, materials, smoothing):
        self.positions = np.asarray(positions, dtype=np.float64).reshape(-1, 3)
        self.faces = [np.asarray(face, dtype=np.int64) for face in faces]
        self.corners = [np.asarray(corner, dtype=np.int64) for corner in corners]
        self.materials = np.asarray(materials, dtype=np.int32)
        self.smoothing = np.asarray(smoothing, dtype=np.uint32)
        self.has_smoothing = True  # False when the mesh carries no smoothing groups
        self.topology_changed = False
        self.smoothing_changed = False
        self.face_order_known = True  # False once faces were split in an unknown order
        self.vertex_order_known = True  # False when the input's vertex order is not MAX's

    @property
    def vertex_count(self):
        return len(self.positions)

    @property
    def face_count(self):
        return len(self.faces)

    def edge_count(self):
        if not self.faces:
            return 0
        first = np.concatenate(self.faces)
        second = np.concatenate([np.roll(face, -1) for face in self.faces])
        pairs = np.stack((np.minimum(first, second), np.maximum(first, second)), axis=1)
        return len(np.unique(pairs, axis=0))

    def _keep_faces(self, keep):
        self.faces = [face for face, kept in zip(self.faces, keep) if kept]
        self.corners = [corner for corner, kept in zip(self.corners, keep) if kept]
        self.materials = self.materials[keep]
        self.smoothing = self.smoothing[keep]

    def _keep_vertices(self, keep):
        remap = -np.ones(len(keep), dtype=np.int64)
        remap[keep] = np.arange(int(keep.sum()))
        self.positions = self.positions[keep]
        self.faces = [remap[face] for face in self.faces]

    def _used_vertices(self):
        used = np.zeros(self.vertex_count, dtype=np.bool_)
        for face in self.faces:
            used[face] = True
        return used

    def delete_faces(self, selected, delete_isolated):
        self._keep_faces(~selected)
        if delete_isolated:
            self._keep_vertices(self._used_vertices())
        self.topology_changed = True

    def delete_vertices(self, selected, delete_isolated):
        keep = np.fromiter((not selected[face].any() for face in self.faces),
                           dtype=np.bool_, count=self.face_count)
        self._keep_faces(keep)
        survivors = ~selected
        if delete_isolated:
            survivors &= self._used_vertices()
        self._keep_vertices(survivors)
        self.topology_changed = True


    def flip_faces(self, selected):
        """Reverse the winding of the selected faces, keeping each first corner."""
        for index in np.flatnonzero(selected):
            order = np.concatenate(([0], np.arange(len(self.faces[index]) - 1, 0, -1)))
            self.faces[index] = self.faces[index][order]
            self.corners[index] = self.corners[index][order]
        self.topology_changed = True

    def elements(self, selected):
        """Faces sharing a vertex, directly or through other faces, with a selected face."""
        parent = np.arange(self.vertex_count)

        def root(vertex):
            while parent[vertex] != vertex:
                parent[vertex] = parent[parent[vertex]]
                vertex = parent[vertex]
            return vertex

        for face in self.faces:
            first = root(face[0])
            for vertex in face[1:]:
                other = root(vertex)
                if other != first:
                    parent[other] = first
        roots = np.array([root(face[0]) for face in self.faces], dtype=np.int64)
        return np.isin(roots, roots[selected])

    def connect_vertices(self, selected):
        """Split each face between its two selected, non-adjacent vertices.

        Returns the number of faces split; raises Unsupported for a face with
        more than two selected vertices.
        """
        split = 0
        for index in range(self.face_count):
            face = self.faces[index]
            hits = np.flatnonzero(selected[face])
            if len(hits) < 2:
                continue
            if len(hits) > 2:
                raise Unsupported("connecting %d vertices of one face" % len(hits))
            first, second = hits
            if second - first in (1, len(face) - 1):
                continue  # Already joined by an edge of this face.
            keep = np.arange(first, second + 1)
            new = np.concatenate((np.arange(second, len(face)), np.arange(0, first + 1)))
            corner = self.corners[index]
            self.faces.append(face[new])
            self.corners.append(corner[new])
            self.faces[index] = face[keep]
            self.corners[index] = corner[keep]
            self.materials = np.append(self.materials, self.materials[index])
            self.smoothing = np.append(self.smoothing, self.smoothing[index])
            split += 1
        if split:
            self.topology_changed = True
            self.face_order_known = False
        return split


class Unsupported(Exception):
    """The history holds something this replay does not reproduce."""


def _face_selection(state, operation):
    if not state.face_order_known and operation.selection is not None and operation.selection.any():
        raise Unsupported("operation %d selects faces whose order is not known" % operation.id)
    if operation.selection is None or len(operation.selection) != state.face_count:
        raise Unsupported("operation %d selects %s faces of %d"
                          % (operation.id, None if operation.selection is None
                             else len(operation.selection), state.face_count))
    return operation.selection


def _vertex_selection(state, operation):
    if not state.vertex_order_known and operation.selection is not None and operation.selection.any():
        raise Unsupported("operation %d selects vertices whose order is not known" % operation.id)
    if operation.selection is None or len(operation.selection) != state.vertex_count:
        raise Unsupported("operation %d selects %s vertices of %d"
                          % (operation.id, None if operation.selection is None
                             else len(operation.selection), state.vertex_count))
    return operation.selection


def apply_operation(state, operation, node_name, material_slot):
    """Apply one operation to ``state``.

    ``material_slot`` maps a 0-based MAX material ID to the mesh's material
    index, or returns None when it cannot.
    """
    op_id = operation.id
    if not acts(operation):
        return  # Nothing selected: the operation changed nothing.
    if op_id == OP_TRANSFORM:
        offsets = transform_offsets(operation.local, node_name) if operation.local is not None else None
        if offsets is None and operation.local is not None:
            raise Unsupported("transform saved for other nodes only")
        if offsets is None or not len(offsets):
            return
        if len(offsets) != state.vertex_count:
            raise Unsupported("transform moves %d vertices of %d" % (len(offsets), state.vertex_count))
        if not np.isfinite(offsets).all():
            raise Unsupported("transform offsets are not finite")
        if not state.vertex_order_known and (offsets != 0).any():
            raise Unsupported("transform moves vertices whose order is not known")
        state.positions += offsets
    elif op_id == OP_DELETE_FACE:
        selected = _face_selection(state, operation)
        if selected.any():
            state.delete_faces(selected, operation.int_param(PARAM_DELETE_ISOLATED, 1) != 0)
    elif op_id == OP_DELETE_VERTEX:
        selected = _vertex_selection(state, operation)
        if selected.any():
            state.delete_vertices(selected, operation.int_param(PARAM_DELETE_ISOLATED, 1) != 0)
    elif op_id == OP_SET_MATERIAL:
        selected = _face_selection(state, operation)
        material = operation.int_param(PARAM_MATERIAL)
        if material is None or not 0 <= material < 0x10000:
            raise Unsupported("material ID %s" % material)
        if selected.any():
            slot = material_slot(material)
            if slot is None:
                raise Unsupported("no material slot for ID %d" % (material + 1))
            state.materials[selected] = slot
    elif op_id == OP_SET_SMOOTHING:
        selected = _face_selection(state, operation)
        bits = operation.int_param(PARAM_SMOOTHING_SET)
        clear = operation.int_param(PARAM_SMOOTHING_CLEAR)
        if bits is None or clear is None:
            raise Unsupported("smoothing operation without its groups")
        if selected.any():
            groups = state.smoothing[selected]
            state.smoothing[selected] = (groups & np.uint32(~clear & 0xFFFFFFFF)) | np.uint32(bits & 0xFFFFFFFF)
            state.smoothing_changed = True
    elif op_id == OP_AUTOSMOOTH:
        if _face_selection(state, operation).any():
            raise Unsupported("auto smooth on selected faces")
    elif op_id == OP_FLIP_FACE:
        selected = _face_selection(state, operation)
        if selected.any():
            state.flip_faces(selected)
    elif op_id == OP_FLIP_ELEMENT:
        selected = _face_selection(state, operation)
        if selected.any():
            state.flip_faces(state.elements(selected))
    elif op_id == OP_CONNECT_VERTEX:
        state.connect_vertices(_vertex_selection(state, operation))
    elif op_id == OP_CLONE_FACES:
        selected = _face_selection(state, operation)
        if selected.any():
            raise Unsupported("cloning %d selected faces" % selected.sum())
    else:
        raise Unsupported("operation %d" % op_id)


def acts(operation):
    """False for a selection operation that saved an empty selection."""
    return not (operation.id in SELECTION_OPS and operation.selection is not None
                and not operation.selection.any())


def moves_only(history):
    """True when the history's only effective operations are transforms."""
    return all(op.id == OP_TRANSFORM or not acts(op) for op in history['operations'])


def is_noop(history, node_name):
    """True when replaying ``history`` cannot change any mesh.

    Every operation is a supported one that acted on an empty selection or
    moved nothing, and no uncommitted operation carries data.
    """
    pending = history['pending']
    if pending is not None and pending[1]:
        return False
    for operation in history['operations']:
        if operation.id == OP_TRANSFORM:
            if operation.local is None:
                continue
            offsets = transform_offsets(operation.local, node_name)
            if offsets is None or (offsets != 0).any():
                return False
        elif acts(operation):
            return False
    return True


def replay(state, history, node_name, material_slot):
    """Replay a history on ``state``; returns None or the reason it stopped."""
    pending = history['pending']
    if pending is not None and pending[1]:
        return "an uncommitted operation %d with its own data" % pending[0]
    unknown = sorted({op.id for op in history['operations']} - SUPPORTED)
    if unknown:
        return "operations %s not reproduced" % ", ".join(str(op) for op in unknown)
    try:
        for operation in history['operations']:
            apply_operation(state, operation, node_name, material_slot)
    except Unsupported as exc:
        return str(exc)
    if not history['operations']:
        return None
    if moves_only(history):
        # Each transform already matched the vertex count; faces are untouched.
        vertices = history['counts'][0]
        if vertices is not None and vertices != state.vertex_count:
            return "result has %d vertices; MAX saved %d" % (state.vertex_count, vertices)
        return None
    return count_mismatch(state, history)


def count_mismatch(state, history):
    """None when ``state`` has the saved output's vertex, edge and face counts."""
    vertices, edges, faces = history['counts']
    if vertices is None or edges is None or faces is None:
        return "no saved output counts"
    result = (state.vertex_count, state.edge_count(), state.face_count)
    if (vertices, edges, faces) != result:
        return "result has %d vertices, %d edges, %d faces; MAX saved %d, %d, %d" % (
            result + (vertices, edges, faces))
    return None
