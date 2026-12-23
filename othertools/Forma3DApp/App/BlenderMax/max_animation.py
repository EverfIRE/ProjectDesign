# SPDX-FileCopyrightText: 2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

from __future__ import annotations

import struct
from dataclasses import dataclass, replace
from typing import Callable, Iterable, Literal

import bpy
import numpy as np
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Matrix, Quaternion, Vector


TICKS_PER_SECOND = 4800.0

PRS_CONTROL = 0x0000000000002005
LOOK_AT_CONTROL = 0x0000000000002006
POSITION_LIST = 0x000000004B4B1002
ROTATION_LIST = 0x000000004B4B1003
POSITION_WIRE = 0xFFEE238A118F7E02
ROTATION_WIRE = 0x3A90416731381913
SCALE_WIRE = 0xFEEE238B118F7C01

LINEAR_POSITION_KEYS = 0x2513
LINEAR_ROTATION_KEYS = 0x2514
LINEAR_SCALE_KEYS = 0x2515
TCB_POSITION_KEYS = 0x2521
TCB_ROTATION_KEYS = 0x2522
TCB_SCALE_KEYS = 0x2523
LEGACY_BEZIER_POSITION_KEYS = 0x2524
BEZIER_POSITION_KEYS = 0x2526
BEZIER_SCALE_KEYS = 0x2528
LEGACY_BEZIER_SCALE_KEYS = 0x2519

POSITION_XYZ = POSITION_WIRE
SCALE_XYZ = SCALE_WIRE
EULER_XYZ = 0x0000000000002012
BEZIER_FLOAT = 0x0000000000002007
FLOAT_WIRE = 0x71F11549498702E7
BEZIER_POSITION = 0x0000000000002008
TCB_POSITION = 0x0000000000442312

LEGACY_BEZIER_FLOAT_KEYS = 0x2516
BEZIER_FLOAT_KEYS = 0x2525
FLOAT_VALUE = 0x2501
FLOAT_VALUE_CONTAINER = 0x7127
EULER_ORDER = 0x1003

# Bezier key tangent types, stored in flag bits 7..9 (in) and 10..12 (out).
TANGENT_LINEAR = 1
TANGENT_STEP = 2
TANGENT_FLAT = 6

# 3ds Max Euler axis orders. Each string lists axes in application order.
EULER_ORDERS = ("XYZ", "XZY", "YZX", "YXZ", "ZXY", "ZYX", "XYX", "YZY", "ZXZ")

Interpolation = Literal["LINEAR", "BEZIER", "TCB"]


@dataclass(frozen=True)
class KeyFormat:
    chunk_type: int
    dtype: np.dtype
    interpolation: Interpolation
    tangent_time_scale: float = 1.0


def _key_dtype(
    itemsize: int,
    components: int,
    **fields: tuple[int, int],
) -> np.dtype:
    names = ["time", "flags", "value"]
    formats = ["<i4", "<u4", ("<f4", components)]
    offsets = [0, 4, 8]
    for name, (offset, field_components) in fields.items():
        names.append(name)
        formats.append("<f4" if field_components == 1 else ("<f4", field_components))
        offsets.append(offset)
    return np.dtype(
        {
            "names": names,
            "formats": formats,
            "offsets": offsets,
            "itemsize": itemsize,
        }
    )


_POSITION_KEY_FORMATS = (
    KeyFormat(LINEAR_POSITION_KEYS, _key_dtype(20, 3), "LINEAR"),
    KeyFormat(TCB_POSITION_KEYS, _key_dtype(64, 3, tcb=(20, 5)), "TCB"),
    KeyFormat(
        LEGACY_BEZIER_POSITION_KEYS,
        _key_dtype(56, 3, in_tangent=(20, 3), out_tangent=(32, 3)),
        "BEZIER",
    ),
    KeyFormat(
        BEZIER_POSITION_KEYS,
        _key_dtype(80, 3, in_tangent=(20, 3), out_tangent=(32, 3)),
        "BEZIER",
    ),
)
_ROTATION_KEY_FORMATS = (
    KeyFormat(LINEAR_ROTATION_KEYS, _key_dtype(24, 4), "LINEAR"),
    KeyFormat(TCB_ROTATION_KEYS, _key_dtype(92, 4, tcb=(24, 5)), "TCB"),
)
_SCALE_KEY_FORMATS = (
    KeyFormat(LINEAR_SCALE_KEYS, _key_dtype(36, 7), "LINEAR"),
    KeyFormat(TCB_SCALE_KEYS, _key_dtype(112, 7, tcb=(36, 5)), "TCB"),
    KeyFormat(
        LEGACY_BEZIER_SCALE_KEYS,
        _key_dtype(92, 7, in_tangent=(36, 3), out_tangent=(64, 3)),
        "BEZIER",
        1.0 / TICKS_PER_SECOND,
    ),
    KeyFormat(
        BEZIER_SCALE_KEYS,
        _key_dtype(148, 7, in_tangent=(36, 3), out_tangent=(64, 3)),
        "BEZIER",
        1.0 / TICKS_PER_SECOND,
    ),
)


def _float_key_dtype(itemsize: int, lengths: bool) -> np.dtype:
    names = ["time", "flags", "value", "in_tangent", "out_tangent"]
    formats = ["<i4", "<u4", "<f4", "<f4", "<f4"]
    offsets = [0, 4, 8, 12, 16]
    if lengths:
        names += ["in_length", "out_length"]
        formats += ["<f4", "<f4"]
        offsets += [20, 24]
    return np.dtype(
        {"names": names, "formats": formats, "offsets": offsets, "itemsize": itemsize}
    )


_FLOAT_KEY_FORMATS = (
    (BEZIER_FLOAT_KEYS, _float_key_dtype(28, True)),
    (LEGACY_BEZIER_FLOAT_KEYS, _float_key_dtype(20, False)),
)


def euler_quaternion(angles: Iterable[float], order: int = 0) -> Quaternion:
    """Convert 3ds Max Euler angles (radians) in a Max axis order to a quaternion."""
    angles = tuple(angles)
    axes = EULER_ORDERS[order] if 0 <= order < len(EULER_ORDERS) else EULER_ORDERS[0]
    quaternion = Quaternion()
    for axis, angle in zip(axes, angles):
        vector = Vector((axis == "X", axis == "Y", axis == "Z"))
        quaternion = Quaternion(vector, angle) @ quaternion
    return quaternion


def max_quaternion(values: Iterable[float]) -> Quaternion:
    x, y, z, w = values
    quaternion = Quaternion((w, -x, -y, -z))
    if sum(component * component for component in quaternion) <= np.finfo(np.float32).eps:
        return Quaternion()
    quaternion.normalize()
    return quaternion


def max_scale_matrix(values: Iterable[float]) -> Matrix:
    values = tuple(values)
    if len(values) < 3:
        return Matrix.Identity(4)
    scale = Matrix.Diagonal(Vector((*values[:3], 1.0)))
    if len(values) < 7:
        return scale

    x, y, z, w = values[3:7]
    axis = Quaternion((w, x, y, z))
    if sum(component * component for component in axis) <= np.finfo(np.float32).eps:
        return scale
    axis.normalize()
    axis_matrix = axis.to_matrix().to_4x4()
    return axis_matrix.transposed() @ scale @ axis_matrix


def _segment_parameters(
    key_times: np.ndarray,
    sample_times: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    upper = np.searchsorted(key_times, sample_times, side="right")
    lower = np.clip(upper - 1, 0, len(key_times) - 1)
    upper = np.clip(upper, 0, len(key_times) - 1)
    spans = key_times[upper] - key_times[lower]
    factors = np.divide(
        sample_times - key_times[lower],
        spans,
        out=np.zeros_like(sample_times, dtype=np.float64),
        where=spans != 0.0,
    )
    return lower, upper, spans, np.clip(factors, 0.0, 1.0)


def _tcb_factors(
    parameters: np.ndarray,
    times: np.ndarray,
    index: int,
) -> tuple[float, float, float, float]:
    tension, continuity, bias = parameters[index, :3]
    if index == 0 or index == len(times) - 1:
        previous_time_factor = next_time_factor = 1.0
    else:
        half_span = 0.5 * (times[index + 1] - times[index - 1])
        previous_time_factor = (times[index] - times[index - 1]) / half_span
        next_time_factor = (times[index + 1] - times[index]) / half_span
        continuity_magnitude = abs(continuity)
        previous_time_factor += continuity_magnitude * (1.0 - previous_time_factor)
        next_time_factor += continuity_magnitude * (1.0 - next_time_factor)

    half_tension = 0.5 * (1.0 - tension)
    continuity_minus = 1.0 - continuity
    continuity_plus = 1.0 + continuity
    bias_minus = 1.0 - bias
    bias_plus = 1.0 + bias
    return (
        half_tension * continuity_minus * bias_plus * previous_time_factor,
        half_tension * continuity_plus * bias_minus * previous_time_factor,
        half_tension * continuity_plus * bias_plus * next_time_factor,
        half_tension * continuity_minus * bias_minus * next_time_factor,
    )


def _tcb_vector_tangents(
    times: np.ndarray,
    values: np.ndarray,
    parameters: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    incoming = np.zeros_like(values)
    outgoing = np.zeros_like(values)
    if len(times) <= 1:
        return incoming, outgoing
    if len(times) == 2:
        delta = values[1] - values[0]
        outgoing[0] = delta * (1.0 - parameters[0, 0])
        incoming[1] = delta * (1.0 - parameters[1, 0])
        return incoming, outgoing

    for index in range(1, len(times) - 1):
        incoming_previous, incoming_next, outgoing_previous, outgoing_next = _tcb_factors(
            parameters,
            times,
            index,
        )
        previous_delta = values[index] - values[index - 1]
        next_delta = values[index + 1] - values[index]
        incoming[index] = (
            previous_delta * incoming_previous + next_delta * incoming_next
        )
        outgoing[index] = (
            previous_delta * outgoing_previous + next_delta * outgoing_next
        )

    outgoing[0] = 0.5 * (1.0 - parameters[0, 0]) * (
        3.0 * (values[1] - values[0]) - incoming[1]
    )
    incoming[-1] = 0.5 * (1.0 - parameters[-1, 0]) * (
        3.0 * (values[-1] - values[-2]) - outgoing[-2]
    )
    return incoming, outgoing


def _tcb_ease(
    factors: np.ndarray,
    ease_out: np.ndarray,
    ease_in: np.ndarray,
) -> np.ndarray:
    ease_out = np.asarray(ease_out, dtype=np.float64).copy()
    ease_in = np.asarray(ease_in, dtype=np.float64).copy()
    ease_sum = ease_out + ease_in
    normalize = ease_sum > 1.0
    ease_out[normalize] /= ease_sum[normalize]
    ease_in[normalize] /= ease_sum[normalize]

    eased = factors.copy()
    active = (factors > 0.0) & (factors < 1.0) & ((ease_out + ease_in) != 0.0)
    scale = 1.0 / (2.0 - ease_out - ease_in)
    ease_start = active & (ease_out != 0.0) & (factors < ease_out)
    ease_middle = active & ~ease_start & (factors < 1.0 - ease_in)
    ease_end = active & ~ease_start & ~ease_middle & (ease_in != 0.0)
    eased[ease_start] = (
        scale[ease_start] / ease_out[ease_start] * factors[ease_start] ** 2
    )
    eased[ease_middle] = scale[ease_middle] * (
        2.0 * factors[ease_middle] - ease_out[ease_middle]
    )
    remaining = 1.0 - factors[ease_end]
    eased[ease_end] = 1.0 - scale[ease_end] / ease_in[ease_end] * remaining**2
    return eased


def _normalize_quaternion(value: np.ndarray) -> np.ndarray:
    length = np.linalg.norm(value)
    if length <= np.finfo(np.float64).eps:
        return np.asarray((1.0, 0.0, 0.0, 0.0), dtype=np.float64)
    return value / length


def _multiply_quaternions(left: np.ndarray, right: np.ndarray) -> np.ndarray:
    lw, lx, ly, lz = left
    rw, rx, ry, rz = right
    return np.asarray(
        (
            lw * rw - lx * rx - ly * ry - lz * rz,
            lw * rx + lx * rw + ly * rz - lz * ry,
            lw * ry - lx * rz + ly * rw + lz * rx,
            lw * rz + lx * ry - ly * rx + lz * rw,
        ),
        dtype=np.float64,
    )


def _quaternion_log_difference(start: np.ndarray, end: np.ndarray) -> np.ndarray:
    difference = _multiply_quaternions(
        np.asarray((start[0], -start[1], -start[2], -start[3])),
        end,
    )
    difference = _normalize_quaternion(difference)
    vector_length = np.linalg.norm(difference[1:])
    if vector_length <= np.finfo(np.float64).eps:
        return np.zeros(3, dtype=np.float64)
    return difference[1:] * (np.arctan2(vector_length, difference[0]) / vector_length)


def _quaternion_exp(vector: np.ndarray) -> np.ndarray:
    angle = np.linalg.norm(vector)
    if angle <= np.finfo(np.float64).eps:
        return np.asarray((1.0, 0.0, 0.0, 0.0), dtype=np.float64)
    return np.asarray(
        (np.cos(angle), *(vector * (np.sin(angle) / angle))),
        dtype=np.float64,
    )


def _quaternion_slerp(start: np.ndarray, end: np.ndarray, factor: float) -> np.ndarray:
    start = _normalize_quaternion(start)
    end = _normalize_quaternion(end)
    cosine = float(np.dot(start, end))
    if cosine < 0.0:
        end = -end
        cosine = -cosine
    cosine = float(np.clip(cosine, -1.0, 1.0))
    if cosine > 1.0 - 1e-8:
        return _normalize_quaternion(start + factor * (end - start))
    angle = np.arccos(cosine)
    sine = np.sin(angle)
    return _normalize_quaternion(
        start * (np.sin((1.0 - factor) * angle) / sine)
        + end * (np.sin(factor * angle) / sine)
    )


def _quaternion_squad(
    start: np.ndarray,
    start_control: np.ndarray,
    end_control: np.ndarray,
    end: np.ndarray,
    factor: float,
) -> np.ndarray:
    endpoints = _quaternion_slerp(start, end, factor)
    controls = _quaternion_slerp(start_control, end_control, factor)
    return _quaternion_slerp(endpoints, controls, 2.0 * factor * (1.0 - factor))


def _tcb_quaternion_controls(
    times: np.ndarray,
    values: np.ndarray,
    parameters: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    quaternions = np.asarray(
        [_normalize_quaternion(value) for value in values],
        dtype=np.float64,
    )
    for index in range(1, len(quaternions)):
        if np.dot(quaternions[index - 1], quaternions[index]) < 0.0:
            quaternions[index] *= -1.0

    incoming = quaternions.copy()
    outgoing = quaternions.copy()
    if len(quaternions) <= 1:
        return quaternions, incoming, outgoing

    for index, quaternion in enumerate(quaternions):
        previous_log = (
            _quaternion_log_difference(quaternions[index - 1], quaternion)
            if index > 0
            else None
        )
        next_log = (
            _quaternion_log_difference(quaternion, quaternions[index + 1])
            if index + 1 < len(quaternions)
            else None
        )
        if previous_log is None:
            previous_log = next_log
        if next_log is None:
            next_log = previous_log

        incoming_previous, incoming_next, outgoing_previous, outgoing_next = _tcb_factors(
            parameters,
            times,
            index,
        )
        incoming_delta = 0.5 * (
            previous_log * (1.0 - incoming_previous) - next_log * incoming_next
        )
        outgoing_delta = 0.5 * (
            previous_log * outgoing_previous + next_log * (outgoing_next - 1.0)
        )
        incoming[index] = _normalize_quaternion(
            _multiply_quaternions(quaternion, _quaternion_exp(incoming_delta))
        )
        outgoing[index] = _normalize_quaternion(
            _multiply_quaternions(quaternion, _quaternion_exp(outgoing_delta))
        )
    return quaternions, incoming, outgoing


@dataclass(frozen=True)
class KeyTrack:
    times: np.ndarray
    values: np.ndarray
    interpolation: Interpolation = "LINEAR"
    flags: np.ndarray | None = None
    in_tangents: np.ndarray | None = None
    out_tangents: np.ndarray | None = None
    tcb: np.ndarray | None = None
    tangent_time_scale: float = 1.0

    @property
    def animated(self) -> bool:
        return len(self.times) > 1

    def evaluate_vectors(self, times: np.ndarray) -> np.ndarray:
        times = np.asarray(times, dtype=np.float64)
        if (
            self.interpolation == "BEZIER"
            and self.in_tangents is not None
            and self.out_tangents is not None
        ):
            lower, upper, spans, factors = _segment_parameters(self.times, times)
            result = (
                self.values[lower] * (1.0 - factors[:, None])
                + self.values[upper] * factors[:, None]
            )
            component_count = self.in_tangents.shape[1]
            start = self.values[lower, :component_count]
            end = self.values[upper, :component_count]
            start_control = (
                start
                + self.out_tangents[lower]
                * (spans * self.tangent_time_scale)[:, None]
                / 3.0
            )
            end_control = (
                end
                + self.in_tangents[upper]
                * (spans * self.tangent_time_scale)[:, None]
                / 3.0
            )
            inverse = 1.0 - factors
            result[:, :component_count] = (
                start * inverse[:, None] ** 3
                + 3.0 * start_control * (inverse**2 * factors)[:, None]
                + 3.0 * end_control * (inverse * factors**2)[:, None]
                + end * factors[:, None] ** 3
            )
            if self.flags is not None:
                step = ((self.flags[lower] >> 10) & 0x7) == 2
                result[step] = self.values[lower[step]]
            return result

        if self.interpolation == "TCB" and self.tcb is not None:
            lower, upper, _spans, factors = _segment_parameters(self.times, times)
            eased = _tcb_ease(
                factors,
                self.tcb[lower, 4],
                self.tcb[upper, 3],
            )
            result = (
                self.values[lower] * (1.0 - eased[:, None])
                + self.values[upper] * eased[:, None]
            )
            component_count = min(3, self.values.shape[1])
            incoming, outgoing = _tcb_vector_tangents(
                self.times,
                self.values[:, :component_count],
                self.tcb,
            )
            squared = eased * eased
            cubed = squared * eased
            blend = 3.0 * squared - 2.0 * cubed
            result[:, :component_count] = (
                self.values[lower, :component_count] * (1.0 - blend)[:, None]
                + self.values[upper, :component_count] * blend[:, None]
                + outgoing[lower] * (cubed - 2.0 * squared + eased)[:, None]
                + incoming[upper] * (cubed - squared)[:, None]
            )
            return result

        return np.column_stack(
            [np.interp(times, self.times, self.values[:, axis]) for axis in range(self.values.shape[1])]
        )

    def evaluate_quaternions(self, times: np.ndarray) -> list[Quaternion]:
        if self.interpolation == "TCB" and self.tcb is not None:
            quaternions, incoming, outgoing = _tcb_quaternion_controls(
                self.times,
                self.values,
                self.tcb,
            )
            lower, upper, _spans, factors = _segment_parameters(
                self.times,
                np.asarray(times, dtype=np.float64),
            )
            eased = _tcb_ease(
                factors,
                self.tcb[lower, 4],
                self.tcb[upper, 3],
            )
            return [
                Quaternion(
                    _quaternion_squad(
                        quaternions[start],
                        outgoing[start],
                        incoming[end],
                        quaternions[end],
                        float(factor),
                    )
                )
                for start, end, factor in zip(lower, upper, eased)
            ]

        keys = [Quaternion(value) for value in self.values]
        result = []
        for time in times:
            upper = int(np.searchsorted(self.times, time, side="right"))
            if upper <= 0:
                result.append(keys[0].copy())
                continue
            if upper >= len(self.times):
                result.append(keys[-1].copy())
                continue
            lower = upper - 1
            span = self.times[upper] - self.times[lower]
            factor = 0.0 if span == 0.0 else float((time - self.times[lower]) / span)
            result.append(keys[lower].slerp(keys[upper], factor))
        return result


def _sanitize_handle_lengths(lengths: np.ndarray | None, count: int) -> np.ndarray:
    if lengths is None:
        return np.full(count, 1.0 / 3.0)
    lengths = np.asarray(lengths, dtype=np.float64)
    valid = np.isfinite(lengths) & (lengths > 0.0) & (lengths <= 1.0)
    return np.where(valid, lengths, 1.0 / 3.0)


def _solve_bezier_time(
    factors: np.ndarray,
    out_lengths: np.ndarray,
    in_lengths: np.ndarray,
) -> np.ndarray:
    """Find the Bezier parameter whose time coordinate equals each segment factor.

    The time axis has control points 0, out_length, 1 - in_length, 1. With the
    default one-third handles the mapping is the identity.
    """
    parameters = factors.copy()
    weighted = (np.abs(out_lengths - 1.0 / 3.0) > 1e-6) | (
        np.abs(in_lengths - 1.0 / 3.0) > 1e-6
    )
    if not np.any(weighted):
        return parameters

    target = factors[weighted]
    first = out_lengths[weighted]
    second = 1.0 - in_lengths[weighted]
    low = np.zeros_like(target)
    high = np.ones_like(target)
    for _ in range(40):
        middle = 0.5 * (low + high)
        inverse = 1.0 - middle
        time = (
            3.0 * inverse * inverse * middle * first
            + 3.0 * inverse * middle * middle * second
            + middle**3
        )
        below = time < target
        low = np.where(below, middle, low)
        high = np.where(below, high, middle)
    parameters[weighted] = 0.5 * (low + high)
    return parameters


@dataclass(frozen=True)
class FloatTrack:
    """Keys of a Bezier Float controller (one scalar per key)."""

    times: np.ndarray
    values: np.ndarray
    flags: np.ndarray
    in_tangents: np.ndarray
    out_tangents: np.ndarray
    in_lengths: np.ndarray | None = None
    out_lengths: np.ndarray | None = None

    @property
    def animated(self) -> bool:
        return len(self.times) > 1

    def evaluate(self, times: np.ndarray) -> np.ndarray:
        times = np.asarray(times, dtype=np.float64)
        if len(self.times) == 1:
            return np.full(len(times), self.values[0], dtype=np.float64)

        lower, upper, spans, factors = _segment_parameters(self.times, times)
        start = self.values[lower]
        end = self.values[upper]
        out_type = (self.flags[lower] >> 10) & 0x7
        in_type = (self.flags[upper] >> 7) & 0x7

        slope = np.divide(
            end - start,
            spans,
            out=np.zeros_like(spans, dtype=np.float64),
            where=spans != 0.0,
        )
        out_tangent = np.where(
            out_type == TANGENT_LINEAR,
            slope,
            np.where(out_type == TANGENT_FLAT, 0.0, self.out_tangents[lower]),
        )
        in_tangent = np.where(
            in_type == TANGENT_LINEAR,
            -slope,
            np.where(in_type == TANGENT_FLAT, 0.0, self.in_tangents[upper]),
        )
        out_length = _sanitize_handle_lengths(self.out_lengths, len(self.times))[lower]
        in_length = _sanitize_handle_lengths(self.in_lengths, len(self.times))[upper]

        parameter = _solve_bezier_time(factors, out_length, in_length)
        inverse = 1.0 - parameter
        start_control = start + out_tangent * spans * out_length
        end_control = end + in_tangent * spans * in_length
        result = (
            start * inverse**3
            + 3.0 * start_control * inverse**2 * parameter
            + 3.0 * end_control * inverse * parameter**2
            + end * parameter**3
        )
        step = (out_type == TANGENT_STEP) & (factors < 1.0)
        result[step] = start[step]
        return result


@dataclass(frozen=True)
class ComponentTrack:
    """Position XYZ, Scale XYZ or Euler XYZ: one float track or constant per axis."""

    components: tuple[FloatTrack | float, ...]
    euler_order: int | None = None

    @property
    def times(self) -> np.ndarray:
        tracks = [
            component.times
            for component in self.components
            if isinstance(component, FloatTrack) and component.animated
        ]
        return np.unique(np.concatenate(tracks)) if tracks else np.empty(0, dtype=np.float64)

    @property
    def animated(self) -> bool:
        return any(
            isinstance(component, FloatTrack) and component.animated
            for component in self.components
        )

    def evaluate_vectors(self, times: np.ndarray) -> np.ndarray:
        times = np.asarray(times, dtype=np.float64)
        return np.column_stack(
            [
                component.evaluate(times)
                if isinstance(component, FloatTrack)
                else np.full(len(times), float(component))
                for component in self.components
            ]
        )

    def evaluate_quaternions(self, times: np.ndarray) -> list[Quaternion]:
        order = self.euler_order or 0
        return [euler_quaternion(angles, order) for angles in self.evaluate_vectors(times)]


@dataclass(frozen=True)
class TransformTracks:
    position: KeyTrack | ComponentTrack | None = None
    rotation: KeyTrack | ComponentTrack | None = None
    scale: KeyTrack | ComponentTrack | None = None
    unsupported_floats: frozenset[int] = frozenset()

    @property
    def animated(self) -> bool:
        return any(track and track.animated for track in (self.position, self.rotation, self.scale))

    def key_times(self) -> np.ndarray:
        tracks = [track.times for track in (self.position, self.rotation, self.scale) if track and track.animated]
        return np.unique(np.concatenate(tracks)) if tracks else np.empty(0, dtype=np.float64)


@dataclass(frozen=True)
class AnimationSamples:
    frames: np.ndarray
    locations: np.ndarray
    rotations: np.ndarray
    scales: np.ndarray


def _read_track(chunk, key_format: KeyFormat, label: str) -> KeyTrack | None:
    if chunk is None:
        return None
    if not isinstance(chunk.data, bytes):
        raise ValueError(f"{label} key data is not a byte array")
    if len(chunk.data) % key_format.dtype.itemsize:
        raise ValueError(
            f"{label} key data has {len(chunk.data)} bytes; "
            f"expected a multiple of {key_format.dtype.itemsize}"
        )
    if not chunk.data:
        return None

    records = np.frombuffer(chunk.data, dtype=key_format.dtype)
    arrays = {
        "times": records["time"].astype(np.float64),
        "values": records["value"].astype(np.float64),
        "flags": records["flags"].astype(np.uint32),
        "in_tangents": (
            records["in_tangent"].astype(np.float64)
            if "in_tangent" in records.dtype.names
            else None
        ),
        "out_tangents": (
            records["out_tangent"].astype(np.float64)
            if "out_tangent" in records.dtype.names
            else None
        ),
        "tcb": (
            records["tcb"].astype(np.float64)
            if "tcb" in records.dtype.names
            else None
        ),
    }
    order = np.argsort(arrays["times"], kind="stable")
    arrays = {
        name: values[order] if values is not None else None
        for name, values in arrays.items()
    }

    if len(arrays["times"]) > 1:
        keep = np.r_[arrays["times"][1:] != arrays["times"][:-1], True]
        arrays = {
            name: values[keep] if values is not None else None
            for name, values in arrays.items()
        }

    return KeyTrack(
        **arrays,
        interpolation=key_format.interpolation,
        tangent_time_scale=key_format.tangent_time_scale,
    )


def _read_controller_track(controller, formats, label: str) -> KeyTrack | None:
    if controller is None:
        return None
    for key_format in formats:
        chunk = controller.get_first(key_format.chunk_type)
        if chunk is not None:
            return _read_track(chunk, key_format, label)
    return None


def _first_reference(controller, references: Callable) -> object | None:
    refs = references(controller)
    return refs[0] if refs else None


_POSITION_KEY_CLASSES = {BEZIER_POSITION, TCB_POSITION, POSITION_LIST, PRS_CONTROL}
_SCALE_KEY_CLASSES = {0x2010, 0x442315, 0x2004}


def _wraps(controller, classes: set[int], guid: Callable, references: Callable) -> bool:
    """Whether an XYZ-class controller wraps a whole-vector controller instead of floats."""
    first = _first_reference(controller, references)
    return first is not None and guid(first) in classes


def _unwrap_controller(controller, expected: str, guid: Callable, references: Callable):
    seen = set()
    while controller is not None and id(controller) not in seen:
        seen.add(id(controller))
        uid = guid(controller)
        if expected == "position" and (
            uid == POSITION_LIST
            or (
                uid == POSITION_XYZ
                and _wraps(controller, _POSITION_KEY_CLASSES, guid, references)
            )
        ):
            controller = _first_reference(controller, references)
        elif expected == "rotation" and uid in {ROTATION_LIST, ROTATION_WIRE}:
            controller = _first_reference(controller, references)
        elif expected == "scale" and (
            uid == SCALE_XYZ
            and _wraps(controller, _SCALE_KEY_CLASSES, guid, references)
        ):
            controller = _first_reference(controller, references)
        else:
            break
    return controller


def _float_static_value(controller, default: float) -> float:
    chunk = controller.get_first(FLOAT_VALUE)
    if chunk is None:
        container = controller.get_first(FLOAT_VALUE_CONTAINER)
        chunk = container.get_first(FLOAT_VALUE) if container is not None else None
    if chunk is None:
        return default
    data = chunk.data
    if isinstance(data, bytes):
        return struct.unpack_from("<f", data)[0] if len(data) >= 4 else default
    return float(data[0]) if len(data) else default


def static_float_value(controller, default: float, guid: Callable, references: Callable) -> float:
    """A float controller's cached value, through Float Wires; ``default`` if none is saved."""
    seen = set()
    while controller is not None and guid(controller) == FLOAT_WIRE and id(controller) not in seen:
        seen.add(id(controller))
        controller = _first_reference(controller, references)
    if controller is None:
        return default
    try:
        return _float_static_value(controller, default)
    except (struct.error, TypeError, IndexError, ValueError):
        return default


def _read_float_track(
    controller,
    default: float,
    guid: Callable,
    references: Callable,
    unsupported: set[int],
) -> FloatTrack | float:
    seen = set()
    while controller is not None and guid(controller) == FLOAT_WIRE and id(controller) not in seen:
        seen.add(id(controller))
        controller = _first_reference(controller, references)
    if controller is None:
        return default

    for chunk_type, dtype in _FLOAT_KEY_FORMATS:
        chunk = controller.get_first(chunk_type)
        if chunk is None:
            continue
        data = getattr(chunk, "raw_data", chunk.data)
        if not isinstance(data, bytes):
            raise ValueError("float key data 0x%04X is not a byte array" % chunk_type)
        if len(data) % dtype.itemsize:
            raise ValueError(
                "float key data 0x%04X has %d bytes; expected a multiple of %d"
                % (chunk_type, len(data), dtype.itemsize)
            )
        if not data:
            break
        records = np.frombuffer(data, dtype=dtype)
        order = np.argsort(records["time"], kind="stable")
        records = records[order]
        times = records["time"].astype(np.float64)
        keep = np.r_[times[1:] != times[:-1], True] if len(times) > 1 else np.ones(1, bool)
        records = records[keep]
        names = records.dtype.names
        return FloatTrack(
            times=records["time"].astype(np.float64),
            values=records["value"].astype(np.float64),
            flags=records["flags"].astype(np.uint32),
            in_tangents=records["in_tangent"].astype(np.float64),
            out_tangents=records["out_tangent"].astype(np.float64),
            in_lengths=records["in_length"].astype(np.float64) if "in_length" in names else None,
            out_lengths=records["out_length"].astype(np.float64) if "out_length" in names else None,
        )

    if guid(controller) != BEZIER_FLOAT:
        unsupported.add(guid(controller))
    return _float_static_value(controller, default)


def euler_order(controller) -> int:
    chunk = controller.get_first(EULER_ORDER)
    if chunk is None:
        return 0
    data = getattr(chunk, "raw_data", chunk.data)
    if isinstance(data, bytes):
        return struct.unpack_from("<i", data)[0] if len(data) >= 4 else 0
    return int(data[0]) if len(data) else 0


def _read_component_track(
    controller,
    default: float,
    guid: Callable,
    references: Callable,
    unsupported: set[int],
    euler_order: int | None = None,
) -> ComponentTrack:
    refs = list(references(controller))[:3]
    refs += [None] * (3 - len(refs))
    return ComponentTrack(
        components=tuple(
            _read_float_track(ref, default, guid, references, unsupported) for ref in refs
        ),
        euler_order=euler_order,
    )


def extract_transform_tracks(
    prs,
    guid: Callable,
    references: Callable,
) -> TransformTracks:
    if prs is None:
        return TransformTracks()

    controllers = references(prs)
    uid = guid(prs)
    if uid == PRS_CONTROL:
        position_index, rotation_index, scale_index = 0, 1, 2
    elif uid == LOOK_AT_CONTROL:
        position_index, rotation_index, scale_index = 1, None, 3
    else:
        return TransformTracks()

    position = _unwrap_controller(
        controllers[position_index] if len(controllers) > position_index else None,
        "position",
        guid,
        references,
    )
    rotation = _unwrap_controller(
        controllers[rotation_index]
        if rotation_index is not None and len(controllers) > rotation_index
        else None,
        "rotation",
        guid,
        references,
    )
    scale = _unwrap_controller(
        controllers[scale_index] if len(controllers) > scale_index else None,
        "scale",
        guid,
        references,
    )

    unsupported: set[int] = set()
    if position is not None and guid(position) == POSITION_XYZ:
        position_track = _read_component_track(position, 0.0, guid, references, unsupported)
    else:
        position_track = _read_controller_track(position, _POSITION_KEY_FORMATS, "position")
    if rotation is not None and guid(rotation) == EULER_XYZ:
        rotation_track = _read_component_track(
            rotation, 0.0, guid, references, unsupported, euler_order(rotation)
        )
    else:
        rotation_track = _read_controller_track(rotation, _ROTATION_KEY_FORMATS, "rotation")
    if scale is not None and guid(scale) == SCALE_XYZ:
        scale_track = _read_component_track(scale, 1.0, guid, references, unsupported)
    else:
        scale_track = _read_controller_track(scale, _SCALE_KEY_FORMATS, "scale")

    if isinstance(rotation_track, KeyTrack):
        source = rotation_track.values
        converted = np.column_stack((source[:, 3], -source[:, :3]))
        lengths = np.linalg.norm(converted, axis=1)
        valid = lengths > np.finfo(np.float64).eps
        converted[valid] /= lengths[valid, None]
        converted[~valid] = (1.0, 0.0, 0.0, 0.0)
        rotation_track = replace(rotation_track, values=converted)

    return TransformTracks(
        position=position_track,
        rotation=rotation_track,
        scale=scale_track,
        unsupported_floats=frozenset(unsupported),
    )


def _sample_times(tracks: TransformTracks, ticks_per_frame: float, sampling: str) -> np.ndarray:
    key_times = tracks.key_times()
    if not len(key_times):
        return key_times
    if sampling == "KEYS":
        return key_times

    first_frame = np.floor(key_times[0] / ticks_per_frame)
    last_frame = np.ceil(key_times[-1] / ticks_per_frame)
    return np.arange(first_frame, last_frame + 1.0, dtype=np.float64) * ticks_per_frame


def sample_transform(
    tracks: TransformTracks,
    target_anchor: Matrix,
    source_anchor: Matrix,
    fps: float,
    frame_offset: float,
    sampling: str,
    anchor_tick: float = 0.0,
) -> AnimationSamples | None:
    ticks_per_frame = TICKS_PER_SECOND / fps
    times = _sample_times(tracks, ticks_per_frame, sampling)
    if not len(times):
        return None

    default_location, default_rotation, default_scale = source_anchor.decompose()
    locations = (
        tracks.position.evaluate_vectors(times)
        if tracks.position
        else np.tile(default_location, (len(times), 1))
    )
    rotations = (
        tracks.rotation.evaluate_quaternions(times)
        if tracks.rotation
        else [default_rotation.copy() for _ in times]
    )
    scale_values = (
        tracks.scale.evaluate_vectors(times)
        if tracks.scale
        else np.tile((*default_scale, 0.0, 0.0, 0.0, 1.0), (len(times), 1))
    )

    # Static controller values are cached at the scene's current tick, so the
    # imported static pose corresponds to the curve sampled there.
    anchor_time = float(anchor_tick)
    anchor_location = (
        Vector(tracks.position.evaluate_vectors(np.array([anchor_time]))[0])
        if tracks.position
        else default_location
    )
    anchor_rotation = (
        tracks.rotation.evaluate_quaternions(np.array([anchor_time]))[0]
        if tracks.rotation
        else default_rotation
    )
    anchor_scale_value = (
        tracks.scale.evaluate_vectors(np.array([anchor_time]))[0]
        if tracks.scale
        else (*default_scale, 0.0, 0.0, 0.0, 1.0)
    )
    sampled_anchor = (
        Matrix.Translation(anchor_location)
        @ anchor_rotation.to_matrix().to_4x4()
        @ max_scale_matrix(anchor_scale_value)
    )
    sampled_anchor_inverse = sampled_anchor.inverted_safe()

    output_locations = np.empty((len(times), 3), dtype=np.float32)
    output_rotations = np.empty((len(times), 4), dtype=np.float32)
    output_scales = np.empty((len(times), 3), dtype=np.float32)
    previous_rotation = None

    for index, (location, rotation, scale_value) in enumerate(
        zip(locations, rotations, scale_values)
    ):
        source_matrix = (
            Matrix.Translation(Vector(location))
            @ rotation.to_matrix().to_4x4()
            @ max_scale_matrix(scale_value)
        )
        matrix = target_anchor @ sampled_anchor_inverse @ source_matrix
        target_location, target_rotation, target_scale = matrix.decompose()
        if previous_rotation is not None and previous_rotation.dot(target_rotation) < 0.0:
            target_rotation.negate()
        previous_rotation = target_rotation.copy()
        output_locations[index] = target_location
        output_rotations[index] = target_rotation
        output_scales[index] = target_scale

    return AnimationSamples(
        frames=times / ticks_per_frame + frame_offset,
        locations=output_locations,
        rotations=output_rotations,
        scales=output_scales,
    )


class ActionBuilder:
    def __init__(self, name: str):
        self.action = bpy.data.actions.new(name=name)
        self.animated_objects = 0
        self.frame_start = None
        self.frame_end = None

    def add_object(self, obj: bpy.types.Object, samples: AnimationSamples) -> None:
        obj.rotation_mode = "QUATERNION"
        slot = self.action.slots.new(id_type="OBJECT", name=obj.name)
        obj.animation_data_create()
        obj.animation_data.action = self.action
        obj.animation_data.action_slot = slot
        channelbag = action_ensure_channelbag_for_slot(self.action, slot)

        self._add_channels(channelbag, "location", samples.frames, samples.locations)
        self._add_channels(
            channelbag,
            "rotation_quaternion",
            samples.frames,
            samples.rotations,
        )
        self._add_channels(channelbag, "scale", samples.frames, samples.scales)

        sample_start = float(samples.frames[0])
        sample_end = float(samples.frames[-1])
        self.frame_start = sample_start if self.frame_start is None else min(self.frame_start, sample_start)
        self.frame_end = sample_end if self.frame_end is None else max(self.frame_end, sample_end)
        self.animated_objects += 1

    @staticmethod
    def _add_channels(channelbag, data_path: str, frames: np.ndarray, values: np.ndarray) -> None:
        for axis in range(values.shape[1]):
            fcurve = channelbag.fcurves.ensure(
                data_path=data_path,
                index=axis,
                group_name="Transform",
            )
            points = fcurve.keyframe_points
            points.add(len(frames))
            coordinates = np.column_stack((frames, values[:, axis])).astype(np.float32, copy=False)
            points.foreach_set("co", coordinates.ravel())
            for point in points:
                point.interpolation = "LINEAR"
            fcurve.update()

    def finish(self) -> bpy.types.Action | None:
        if self.animated_objects:
            return self.action
        bpy.data.actions.remove(self.action)
        return None
