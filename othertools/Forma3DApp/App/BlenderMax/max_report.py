# SPDX-License-Identifier: GPL-3.0-or-later

"""Collect import diagnostics and publish them as a Blender text datablock.

Every warning is still printed to the console. After an import, the notes
are also written to a text datablock named ``MAX Import Report``, grouped
by file and scene node, so they are readable in Blender's Text Editor.
"""

from pathlib import Path

REPORT_NAME = "MAX Import Report"

_entries = []  # (file, node name or None, category, message)
_state = {"file": None, "node": None}


def clear():
    _entries.clear()
    _state["file"] = None
    _state["node"] = None


def begin_file(path):
    _state["file"] = str(path)
    _state["node"] = None


def set_node(name):
    """Attribute later notes to a scene node (None for file-level notes)."""
    _state["node"] = name


def current_node():
    return _state["node"]


def note(category, message, node=None):
    """Record one diagnostic. ``node`` overrides the current node name."""
    name = _state["node"] if node is None else node
    _entries.append((_state["file"], name, category, message))
    if name:
        print("\t%s: %s: %s" % (category, name, message))
    else:
        print("\t%s: %s" % (category, message))


def entries():
    return list(_entries)


def format_report(items=None):
    items = _entries if items is None else items
    lines = []
    current_file = object()
    for filename, node, category, message in items:
        if filename != current_file:
            if lines:
                lines.append("")
            lines.append(Path(filename).name if filename else "(no file)")
            if filename:
                lines.append(str(filename))
            current_file = filename
        prefix = "  [%s] " % category
        lines.append(prefix + ("%s: %s" % (node, message) if node else message))
    return "\n".join(lines) + ("\n" if lines else "")


def publish():
    """Write the collected notes to the report text; return it or None."""
    if not _entries:
        return None
    import bpy

    text = bpy.data.texts.get(REPORT_NAME)
    if text is None:
        text = bpy.data.texts.new(REPORT_NAME)
    else:
        text.clear()
    text.write(format_report())
    return text
