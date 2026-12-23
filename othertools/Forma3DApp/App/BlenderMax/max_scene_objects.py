# SPDX-FileCopyrightText: 2026 Blender MAX Importer contributors (FengLvv/io_scene_max)
#                         2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

"""Cameras, lights and spline shapes rebuilt from their saved parameters.

Ported from FengLvv/io_scene_max ``scene_objects.py`` (GPL-2.0-or-later) and
adapted to BlenderMax's object creation, scene scale and import report.
"""

from math import cos, isfinite, pi, radians, sin, tan
from struct import Struct

import bpy
from mathutils import Vector

from .max_report import note

FREE_CAMERA = 0x1001
TARGET_CAMERA = 0x1002
PHYSICAL_CAMERA = 0x28E8008D46697218
CAMERA_TYPES = {FREE_CAMERA, TARGET_CAMERA, PHYSICAL_CAMERA}

STANDARD_LIGHTS = {
    0x1011: 'POINT',  # Omni
    0x1012: 'SPOT',   # Target Spot
    0x1013: 'SUN',    # Free Direct
    0x1014: 'SPOT',   # Free Spot
    0x1015: 'SUN',    # Target Direct
}
# Free and targeted photometric (Lightscape) lights, from the SDK's lslights.h.
PHOTOMETRIC_SHAPES = {
    0x105A1A4736507D92: 'RECTANGLE', 0x70AE52F271794F9D: 'RECTANGLE',
    0x0C4F430E5BCC6D42: 'DISK', 0x201758B338732348: 'DISK',
    0x1ABB6B327CA93582: 'SPHERE', 0x54433DC533FC7AE9: 'SPHERE',
    0x0B025CF032375FCC: 'POINT', 0x72CD4259658D4F97: 'POINT',
}

SPLINE_SHAPE = 0x000A
LINE = 0x1040
NGON = 0x1050
DONUT = 0x1060
RECTANGLE = 0x1065
ELLIPSE = 0x1097
TEXT = 0x1993
STAR = 0x1995
CIRCLE = 0x1999
SHAPE_TYPES = {SPLINE_SHAPE, LINE, NGON, DONUT, RECTANGLE, ELLIPSE, TEXT, STAR, CIRCLE}
TEXT_PLUS = 0x11634EB86C3600A5

# SimpleCamera presence chunks: orthographic view and manual clipping.
CAMERA_MANUAL_CLIP = 0x2686
CAMERA_ORTHOGRAPHIC = 0x268C
LIGHT_ON = 0x2580

_UINT = Struct('<I')
_INT = Struct('<i')
_FLOAT = Struct('<f')
# BezierShape knot record: knot type, line type, auxiliary float, point,
# in and out vectors (absolute), flags. See Ryzom Core's spline decoder.
_KNOT = Struct('<2If9fI')
# Max 3 splits the same data: 0x2908 (knot type, line type, auxiliary) and
# 0x290C (point, in, out).
_KNOT_TYPES = Struct('<2If')
_KNOT_POINTS = Struct('<9f')


def _read_scalar(chunk, fmt):
    if chunk is not None and isinstance(chunk.data, bytes) and len(chunk.data) == fmt.size:
        return fmt.unpack(chunk.data)[0]
    return None


def _references(chunk):
    from . import import_max

    if chunk is None:
        return {}
    return import_max.get_reference(chunk) or dict(enumerate(import_max.get_references(chunk)))


def _parameters(chunk, index):
    """Inline values of a legacy IParamBlock held in reference ``index``."""
    from . import import_max

    block = _references(chunk).get(index)
    if block is None or import_max.get_super_id(block) != 0x8:
        return {}
    values = import_max.get_paramblock_values(block)
    return {
        key: value for key, value in values.items()
        if (isinstance(value, tuple) and all(map(isfinite, value)))
        or (not isinstance(value, tuple) and isfinite(value))
    }


def _number(params, index, default=None):
    value = params.get(index)
    return value if isinstance(value, float) else default


# Lights -------------------------------------------------------------------

def _light_parameters(block):
    """Typed fixed-size ParamBlock2 records used by LightscapeLight."""
    values = {}
    if block is None:
        return values
    for record in block.children:
        raw = record.data
        if record.types != 0x100E or not isinstance(raw, bytes) or len(raw) < 15:
            continue
        index = int.from_bytes(raw[:2], 'little')
        kind = int.from_bytes(raw[2:6], 'little')
        if kind in (1, 4) and len(raw) == 19:  # TYPE_INT, TYPE_BOOL
            values[index] = _INT.unpack_from(raw, 15)[0]
        elif kind in (0, 7) and len(raw) == 19:  # TYPE_FLOAT, TYPE_WORLD
            value = _FLOAT.unpack_from(raw, 15)[0]
            if isfinite(value):
                values[index] = value
        elif kind == 2 and len(raw) == 27:  # TYPE_RGBA saved as three floats
            color = tuple(item[0] for item in _FLOAT.iter_unpack(raw[15:]))
            if all(map(isfinite, color)):
                values[index] = color
    return values


def photometric_light(name, source, shape):
    # LightscapeLight ParameterIDs, ExtParamIDs and SpotlightIDs. Reference 4
    # holds the shadow generator and reference 5 the extended block.
    refs = _references(source)
    general = _light_parameters(refs.get(0))
    ext = _light_parameters(refs.get(5))
    distribution = general.get(1)
    kind = 'AREA' if shape in {'RECTANGLE', 'DISK'} else 'SPOT' if distribution == 1 else 'POINT'
    light = bpy.data.lights.new(name, kind)
    if kind == 'AREA':
        light.shape = shape
        if shape == 'RECTANGLE':
            if ext.get(12, 0) > 0:
                light.size = ext[12]
            if ext.get(11, 0) > 0:
                light.size_y = ext[11]
        elif ext.get(13, 0) > 0:
            light.size = 2 * ext[13]
    elif shape == 'SPHERE' and ext.get(13, 0) > 0:
        light.shadow_soft_size = ext[13]
    elif shape == 'POINT':
        light.shadow_soft_size = 0

    if kind == 'SPOT':
        cone = _light_parameters(refs.get(2))
        field, beam = cone.get(1), cone.get(0)
        if field is not None and 0 < field <= 180:
            light.spot_size = radians(field)
            if beam is not None:
                light.spot_blend = max(0, min(1, 1 - beam / field))

    kelvin = general.get(8)
    use_kelvin = bool(general.get(10)) and kelvin is not None and kelvin > 0
    if use_kelvin:
        light['max_temperature_kelvin'] = kelvin
        if hasattr(light, 'use_temperature'):
            light.temperature = kelvin
            light.use_temperature = True
    white = (1.0, 1.0, 1.0)
    color = white if use_kelvin else general.get(4, white)
    light.color = tuple(max(0, min(1, c * f)) for c, f in zip(color, general.get(5, white)))
    if 3 in general:
        light.use_shadow = bool(general[3])
    unit = {0: 'LUMENS', 1: 'CANDELAS', 2: 'LUX_AT'}.get(general.get(14))
    if unit:
        light['max_intensity_unit'] = unit
    if 6 in general:
        light['max_intensity'] = general[6]
    if 15 in general:
        light['max_flux_lumens'] = general[15]
    if unit == 'LUX_AT' and 13 in general:
        light['max_intensity_at_distance'] = general[13]
    if general.get(2) == 0 or general.get(6) == 0:
        light.energy = 0
    if general.get(18) and 19 in general:
        light.energy *= max(0, general[19] / 100)
    message = "photometric units kept as custom properties; Blender power is approximate"
    if distribution == 3:
        message += "; IES distribution skipped"
    note("Light", message)
    return light


def standard_light(name, source, kind):
    # Standard light ParamBlock: color 0, multiplier 1, hotspot 4, falloff 5.
    params = _parameters(source, 0)
    light = bpy.data.lights.new(name, kind)
    color = params.get(0)
    if isinstance(color, tuple):
        light.color = tuple(max(0.0, min(channel, 1.0)) for channel in color)
    multiplier = _number(params, 1)
    if multiplier is not None:
        light['max_multiplier'] = multiplier
        light.energy *= max(0.0, multiplier)
    enabled = source.get_first(LIGHT_ON)
    if enabled is not None and enabled.data == b'\x00\x00':
        light.energy = 0.0
        light['max_light_off'] = True
    if kind == 'SPOT':
        falloff = _number(params, 5)
        if falloff is not None and 0 < falloff < 180:
            light.spot_size = radians(falloff)
            hotspot = _number(params, 4)
            if hotspot is not None:
                light.spot_blend = max(0.0, min(1.0, 1.0 - hotspot / falloff))
    return light


def create_light(name, source, uid):
    if uid in PHOTOMETRIC_SHAPES:
        return photometric_light(name, source, PHOTOMETRIC_SHAPES[uid])
    if uid in STANDARD_LIGHTS:
        return standard_light(name, source, STANDARD_LIGHTS[uid])
    return None


# Cameras ------------------------------------------------------------------

def create_camera(name):
    camera = bpy.data.cameras.new(name)
    camera.sensor_fit = 'HORIZONTAL'
    return camera


def finalize_camera(camera, source, uid, target_distance=None, length_scale=1.0):
    """Set lens, projection and clipping once the scene scale is known."""
    from . import import_max

    if uid == PHYSICAL_CAMERA:
        # Physical Camera's ParamBlock2: film width 4 and focal length 5, in mm.
        params = get_primitive_parameters_of(source)
        film_width = _param_float(params, 4)
        focal_length = _param_float(params, 5)
        if film_width and focal_length and film_width > 0 and focal_length > 0:
            camera.sensor_width = film_width
            camera.lens = focal_length
            note("Camera", "Physical Camera lens and film width imported; exposure and optics skipped")
        else:
            note("Camera", "Physical Camera lens or film width unavailable; Blender defaults used")
        return

    # SimpleCamera ParamBlock: FOV 0 (radians), target distance 1,
    # near clip 2, far clip 3.
    params = _parameters(source, 0)
    field_of_view = _number(params, 0)
    valid_angle = field_of_view is not None and 0 < field_of_view < pi
    if valid_angle:
        camera.angle = field_of_view
    elif import_max.get_references(source):
        note("Camera", "field of view is animated or missing; Blender default used")

    if source.get_first(CAMERA_ORTHOGRAPHIC) is not None:
        camera.type = 'ORTHO'
        if uid == FREE_CAMERA:
            target_distance = _number(params, 1, 0.0) * length_scale
        if valid_angle and target_distance is not None and isfinite(target_distance) and target_distance > 0:
            camera.ortho_scale = 2 * target_distance * tan(field_of_view / 2)
        else:
            note("Camera", "orthographic scale unavailable; Blender default used")

    if source.get_first(CAMERA_MANUAL_CLIP) is not None:
        near_clip = _number(params, 2, 0.0) * length_scale
        far_clip = _number(params, 3, 0.0) * length_scale
        if isfinite(near_clip) and isfinite(far_clip) and 0 < near_clip < far_clip:
            camera.clip_start = near_clip
            camera.clip_end = far_clip
        else:
            note("Camera", "manual clipping planes unreadable")


def get_primitive_parameters_of(source):
    from . import import_max
    from .max_primitives import get_primitive_parameters

    return get_primitive_parameters(source, import_max.get_references, import_max.get_reference)


def _param_float(params, index):
    data = params.get(index)
    if data is None:
        return None
    value = _FLOAT.unpack(data)[0]
    return value if isfinite(value) else None


# Splines ------------------------------------------------------------------

def text_plus_body(source):
    text = source.get_first(0x0100)
    characters = text.get_first(0x0210) if text is not None else None
    if characters is None or not isinstance(characters.data, bytes) or len(characters.data) < 4:
        raise ValueError("missing saved TextPlus characters")
    raw = characters.data
    count = _UINT.unpack_from(raw)[0]
    if len(raw) != 4 + 20 * count:
        raise ValueError("unsupported TextPlus character record layout")
    # Each record starts with a UTF-16 code unit followed by glyph styling.
    units = b''.join(raw[offset:offset + 2] for offset in range(4, len(raw), 20))
    return units.decode('utf-16-le', errors='replace')


def compact_splines(chunk):
    """[(knots, closed)] from the saved BezierShape (0x2900/0x290A/0x290D)."""
    stack = [chunk]
    curves = []
    while stack:
        container = stack.pop()
        children = getattr(container, 'children', None)
        if not children:
            continue
        count_chunk = container.get_first(0x2900)
        records = container.get_first(0x290A)
        types = container.get_first(0x2908)
        points = container.get_first(0x290C)
        if count_chunk is None or (records is None and (types is None or points is None)):
            stack.extend(reversed(children))
            continue
        count = _read_scalar(count_chunk, _UINT)
        closed = _read_scalar(container.get_first(0x290D), _UINT)
        if count is None or count < 1 or closed not in (0, 1):
            raise ValueError("unsupported saved spline knot layout")
        if records is not None:
            if not isinstance(records.data, bytes) or len(records.data) != count * _KNOT.size:
                raise ValueError("unsupported saved spline knot layout")
            rows = ((knot_type, line_type, fields[:9])
                    for knot_type, line_type, _, *fields in _KNOT.iter_unpack(records.data))
        else:
            if (not isinstance(types.data, bytes) or not isinstance(points.data, bytes)
                    or len(types.data) != count * _KNOT_TYPES.size
                    or len(points.data) != count * _KNOT_POINTS.size):
                raise ValueError("unsupported saved spline knot layout")
            rows = ((knot_type, line_type, coords)
                    for (knot_type, line_type, _), coords in zip(
                        _KNOT_TYPES.iter_unpack(types.data), _KNOT_POINTS.iter_unpack(points.data)))
        if count < 2:
            continue
        knots = []
        for knot_type, line_type, coords in rows:
            if knot_type > 3 or line_type > 1 or not all(isfinite(c) for c in coords):
                raise ValueError("invalid saved spline knot")
            knots.append((Vector(coords[:3]), Vector(coords[3:6]), Vector(coords[6:9]), line_type == 1))
        curves.append((knots, bool(closed)))
    return curves


def _rectangle_knots(width, length, radius):
    x, y = width / 2.0, length / 2.0
    radius = min(max(radius, 0.0), x, y)
    points = [Vector(co) for co in ((x, y, 0), (-x, y, 0), (-x, -y, 0), (x, -y, 0))]
    if radius == 0.0:
        return [(co, co, co, True) for co in points]
    handle_length = radius * 0.5517861843
    knots = []
    for index, corner in enumerate(points):
        incoming = (corner - points[index - 1]).normalized()
        outgoing = (points[(index + 1) % len(points)] - corner).normalized()
        start = corner - radius * incoming
        end = corner + radius * outgoing
        knots.append((start, start, start + handle_length * incoming, False))
        knots.append((end, end - handle_length * outgoing, end, True))
    return knots


def _ellipse_knots(radius_x, radius_y):
    # Four cubic quarter arcs, scaled separately along X and Y.
    points = [Vector(co) for co in ((radius_x, 0, 0), (0, radius_y, 0),
                                   (-radius_x, 0, 0), (0, -radius_y, 0))]
    knots = []
    for index, point in enumerate(points):
        tangent = 0.5522847498307936 * points[(index + 1) % 4]
        knots.append((point, point - tangent, point + tangent, False))
    return knots


def _radial_knots(radii, smooth=False, clockwise=False):
    count = len(radii)
    step = (-1 if clockwise else 1) * 2 * pi / count
    knots = []
    for index, radius in enumerate(radii):
        angle = index * step
        x, y = radius * cos(angle), radius * sin(angle)
        point = Vector((x, y, 0))
        tangent = (4 / 3) * tan(step / 4) * Vector((-y, x, 0)) if smooth else Vector()
        knots.append((point, point - tangent, point + tangent, not smooth))
    return knots


def parametric_splines(source, uid):
    """Rebuild a shape from its parameters when no knot cache was saved."""
    for ref_index in (1, 0):
        params = _parameters(source, ref_index)
        length = _number(params, 0, 0.0)
        width = _number(params, 1, 0.0)
        if uid == CIRCLE and length > 0.0 and set(params) == {0}:
            return [(_ellipse_knots(length, length), True)]
        # SDK iStdPlug.h: ELLIPSE_LENGTH = 0, ELLIPSE_WIDTH = 1.
        if uid == ELLIPSE and length > 0.0 and width > 0.0 and set(params) <= {0, 1, 2, 3}:
            if params.get(3):
                note("Shape", "imported the outer ellipse; the inner outline was skipped")
            return [(_ellipse_knots(width / 2, length / 2), True)]
        if uid == RECTANGLE and length > 0.0 and width > 0.0:
            return [(_rectangle_knots(width, length, _number(params, 2, 0.0)), True)]
        if uid == DONUT and length > 0.0 and width > 0.0 and set(params) == {0, 1}:
            inner, outer = sorted((length, width))
            return [(_ellipse_knots(outer, outer), True),
                    (_radial_knots([inner] * 4, smooth=True, clockwise=True), True)]
        if uid == NGON:
            sides = params.get(1)
            if isinstance(sides, int) and 3 <= sides <= 1024 and length > 0.0:
                circular = bool(params.get(2, 0))
                radius = length / cos(pi / sides) if not circular and params.get(4, 1) == 0 else length
                if params.get(3):
                    note("Shape", "imported the NGon without corner rounding")
                return [(_radial_knots([radius] * sides, smooth=circular), True)]
        if uid == STAR:
            points = params.get(2)
            if isinstance(points, int) and 3 <= points <= 1024 and length > 0.0 and width > 0.0:
                if any(params.get(index) for index in (3, 4, 5)):
                    note("Shape", "imported the base Star without distortion or corner rounding")
                return [(_radial_knots([width, length] * points), True)]
    return []


def build_curve(name, curves):
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    for knots, closed in curves:
        spline = data.splines.new('BEZIER')
        spline.use_cyclic_u = closed
        spline.bezier_points.add(len(knots) - 1)
        for index, (co, left, right, straight) in enumerate(knots):
            previous_co, _, _, previous_straight = knots[index - 1]
            if previous_straight and (closed or index > 0):
                left = co.lerp(previous_co, 1 / 3)
            if straight and (closed or index < len(knots) - 1):
                right = co.lerp(knots[(index + 1) % len(knots)][0], 1 / 3)
            point = spline.bezier_points[index]
            point.co = co
            point.handle_left_type = point.handle_right_type = 'FREE'
            point.handle_left = left
            point.handle_right = right
    return data


def _counted_string(chunk):
    """Text stored as a 16- or 32-bit byte count followed by ANSI characters."""
    raw = getattr(chunk, 'raw_data', None) if chunk is not None else None
    if not isinstance(raw, bytes):
        return None
    for width in (2, 4):
        if len(raw) >= width and int.from_bytes(raw[:width], 'little') == len(raw) - width:
            return raw[width:].split(b'\0', 1)[0].decode('cp1252', errors='replace')
    return None


def text_data(name, source):
    """A Blender text object for a Text shape.

    Text shapes save one outline per distinct character, in font units and
    without layout, so the string, font name and size are imported instead.
    """
    body = _counted_string(source.get_first(0x1010))
    if body is None:
        raise ValueError("no readable text string")
    data = bpy.data.curves.new(name, 'FONT')
    data.body = body.replace('\r\n', '\n').replace('\r', '\n')
    font = _counted_string(source.get_first(0x1000))
    if font:
        data['max_font'] = font
    # Text ParamBlock: size 0, kerning 1, leading 2.
    size = _number(_parameters(source, 0), 0)
    if size is not None and size > 0:
        data.size = size
    note("Shape", "text imported as a Blender text object; font %s and layout use Blender defaults"
         % (repr(font) if font else "unknown"))
    return data


def create_shape_data(name, source, uid):
    """Curve or text data for a shape object; raises ValueError when unreadable."""
    if uid == TEXT_PLUS:
        data = bpy.data.curves.new(name, 'FONT')
        data.body = text_plus_body(source)
        note("Shape", "TextPlus characters imported; font, layout and extrusion use Blender defaults")
        return data
    if uid == TEXT:
        return text_data(name, source)
    curves = compact_splines(source)
    if not curves:
        curves = parametric_splines(source, uid)
    if not curves:
        raise ValueError("no supported saved spline geometry")
    return build_curve(name, curves)
