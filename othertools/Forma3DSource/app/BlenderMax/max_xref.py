# SPDX-FileCopyrightText: 2026 BlenderMax contributors
#
# SPDX-License-Identifier: GPL-3.0-or-later

"""XRef records: which scene and object an XRef object stands for.

An XRefObject (class 0x92AAB38C, superclass 0x60) stores no geometry. Its
record names the source scene and the object in it:

- Max 3 to 7 keep the record inline: ``0x0100`` the stored path (UTF-16),
  ``0x0110`` the source object name.
- Max 8 and later nest the same record in ``0x0170`` (``0x0180`` holds the
  proxy record, usually empty).
- From Max 2010 the nested record has no inline path; ``0x0150`` holds the
  16-byte asset GUID of the source scene, listed in the FileAssetMetaData
  table like texture paths.

XRef materials (class 0x432A414B272C0D4B) use the same record in ``0x1001``.
"""

from __future__ import annotations

from dataclasses import dataclass

XREF_OBJECT = 0x0000000092AAB38C
XREF_MATERIAL = 0x432A414B272C0D4B

_RECORD = 0x0170
_PATH = 0x0100
_NAME = 0x0110
_ASSET = 0x0150


@dataclass(frozen=True)
class XRefRecord:
    path: str | None
    asset_id: bytes | None
    name: str | None


def _text(chunk):
    if chunk is None:
        return None
    raw = getattr(chunk, "raw_data", None)
    if isinstance(raw, (bytes, bytearray)) and raw:
        text = bytes(raw[:len(raw) // 2 * 2]).decode("utf-16-le", errors="replace")
    elif isinstance(chunk.data, str):
        text = chunk.data
    else:
        return None
    text = text.split("\0", 1)[0].strip()
    return text or None


def _asset_id(chunk):
    """The first 16-byte leaf under an asset container, depth-first."""
    for child in getattr(chunk, "children", None) or ():
        if getattr(child, "children", None):
            found = _asset_id(child)
            if found is not None:
                return found
            continue
        raw = getattr(child, "raw_data", None)
        if isinstance(raw, (bytes, bytearray)) and len(raw) == 16:
            return bytes(raw)
    return None


def xref_record(obj):
    """Path, asset GUID and source object name of an XRef object or material."""
    record = obj.get_first(_RECORD) or obj.get_first(0x1001) or obj
    asset = record.get_first(_ASSET) if record is not obj else None
    return XRefRecord(
        path=_text(record.get_first(_PATH)),
        asset_id=_asset_id(asset) if asset is not None else None,
        name=_text(record.get_first(_NAME)),
    )
