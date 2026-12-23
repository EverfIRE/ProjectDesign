# SPDX-FileCopyrightText: 2023-2026 Sebastian Schrand
#                         2017-2022 Jens M. Plonka
#                         2005-2018 Philippe Lagadec
#
# SPDX-License-Identifier: GPL-3.0-or-later

# Import is based on using information from `olefile` IO source-code
# and the FreeCAD Autodesk 3DS Max importer ImportMAX.
#
# `olefile` (formerly OleFileIO_PL) is copyright Philippe Lagadec.
# (https://www.decalage.info)
#
# ImportMAX is copyright Jens M. Plonka.
# (https://www.github.com/jmplonka/Importer3D)

import io
import os
import re
import sys
import bpy
import math
import zlib
import array
import struct
import traceback
import mathutils
import numpy as np
from pathlib import Path, PureWindowsPath
from bpy_extras.node_shader_utils import PrincipledBSDFWrapper

from .max_animation import (
    TICKS_PER_SECOND,
    EULER_ORDERS,
    ActionBuilder,
    euler_order,
    euler_quaternion,
    extract_transform_tracks,
    max_quaternion,
    max_scale_matrix,
    sample_transform,
    static_float_value,
)
from .max_materials import TextureResolver, clear_texture_cache
from .max_primitives import (
    CAPSULE,
    GEOSPHERE,
    TUBE,
    build_capsule,
    build_geosphere,
    build_tube,
    get_primitive_parameters,
)
from . import max_report
from .max_report import note
from . import max_editpoly
from . import max_modifiers
from . import max_normals
from . import max_rig
from . import max_scene_objects
from . import max_texmaps
from . import max_xref
from .max_scene_objects import (
    CAMERA_TYPES,
    PHOTOMETRIC_SHAPES,
    SHAPE_TYPES,
    STANDARD_LIGHTS,
    TEXT_PLUS,
)
from .max_uvwmap import (
    PB_MAPTYPE,
    SUPPORTED_MAP_TYPES,
    UVWMapSettings,
    map_corners,
    object_to_gizmo,
)


###################
# DATA STRUCTURES #
###################

MAGIC = b'\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1'

MIN_FILE_SIZE = 1536
UNKNOWN_SIZE = 0x7FFFFFFF
MAXFILE_SIZE = 0x7FFFFFFFFFFFFFFF
MAXREGSECT = 0xFFFFFFFA  # (-6) maximum SECT
DIFSECT = 0xFFFFFFFC  # (-4) denotes a DIFAT sector in a FAT
FATSECT = 0xFFFFFFFD  # (-3) denotes a FAT sector in a FAT
ENDOFCHAIN = 0xFFFFFFFE  # (-2) end of a virtual stream chain
FREESECT = 0xFFFFFFFF  # (-1) unallocated sector
MAX_STREAM = 2  # element is a stream object
ROOT_STORE = 5  # element is a root storage

TYP_REFS = {0x9, 0x1040, 0x2034, 0x2035}
TYP_SHORT = {0x103, 0x105, 0x99C, 0x2500, 0x3005}
TYP_LINK = {0x1020, 0x1030, 0x1050, 0x1080, 0x3002, 0x4003}
TYP_NAME = {0x340, 0x456, 0x962, 0x10A0, 0x1010, 0x1230, 0x4001}
TYP_ARRAY = {0x102, 0x96A, 0x96B, 0x96C, 0x9ED, 0x2501, 0x2503, 0x2504, 0x2505, 0x2511}
UNPACK_BOX_DATA = struct.Struct('<HIHHBff').unpack_from  # Index, int, 2short, byte, 2float
INVALID_NAME = re.compile('^[0-9].*')

MATRIX_POS = 0xFFEE238A118F7E02  # Position XYZ
MATRIX_ROT = 0x3A90416731381913  # Rotation Wire
MATRIX_SCL = 0xFEEE238B118F7C01  # Scale XYZ
BIPED_OBJ = 0x0000000000009125  # Biped Object
BIPED_ANIM = 0x78C6B2A6B147369  # Biped SubAnim
BIPED_CONTROLS = {0x9154, 0x9156}  # BipSlave and Vertical/Horizontal/Turn (Biped root)
EDIT_MESH = 0x00000000E44F10B3  # Editable Mesh
EDIT_POLY = 0x192F60981BF8338D  # Editable Poly
POLY_MESH = 0x000000005D21369A  # PolyMeshObject
CAMERA_TARGET = 0x0000000000001020  # Camera Target
LAYER_MTL = 0x8425554E65486584  # CoronaLayeredMtl
COPHY_MTL = 0x871517206912AB89  # CoronaPhysicalMtl
SURF_MTL = 0x62F74B4C7E73161F  # Standard Surface
SKIN_MTL = 0x44CFDE95bEC41C73  # CoronaSkinMtl
HAIR_MTL = 0xCA41F54622C05DD6  # CoronaHairMtl
SKIN_MODIFIER = 0x000156660095C723  # SDK SKIN_CLASSID, Class_ID(9815843, 87654)
PHYSIQUE_MODIFIER = 0x0000000000000100
EDIT_NORMALS_MODIFIER = 0x35CA1CDE4AA52AE3
UVW_MAP_MODIFIER = 0x00000000000F72B1
EDIT_MESH_MODIFIER = 0x0000000000000050
# Edit Mesh mesh-delta chunks this decoder does not understand (vertex and
# face creation, map-channel edits). Their presence disables evaluation.
EDIT_MESH_UNSUPPORTED = {0x2770, 0x2771, 0x2772, 0x2775, 0x2776, 0x2781}
UNWRAP_MODIFIERS = {
    0x72BA4E1F02DF2E3A: 'Unwrap UVW',
    0x72BA4F2902DF2E3A: 'UnwrapUVW+',
}
RAYT_MTL = 0x329B106E27190FF4  # RaytraceMtl
PHYS_MTL = 0xDEADC0013D6B1CEC  # PhysicalMtl
CORO_MTL = 0x448931DD70BE6506  # CoronaMtl
ARCH_MTL = 0x4A16365470B05735  # ArchMtl
VRAY_MTL = 0x7034695C37BF3F2F  # VRayMtl
VTWO_MTL = 0x11731B4B6066686A  # VRay2SidedMtl
SHEL_MTL = 0x0000000046EE536A  # Shellac
PHOENIX_MTL = 0x5C7B0E6C05BBE670  # !Phoenix Material (Halo Wars scripted material)
BOOLEAN = 0x1BBAC5F7BC209AF  # Boolean
DUMMY = 0x0000000000876234  # Dummy
LAYER = 0x1DBA1DF07E9858FE  # Layer (Max 5 and later)
BONE_OBJECT = 0x2ECCA84028BF6E8D  # Bone (Max 4 and later)
LEGACY_BONE = 0x00000000008A63C0  # Bone helper (Max 3 and earlier)
MARKER = 0x06AAFA23024C2C25  # Marker helper
POINT_HELPER = 0x0000000000002013  # Point helper
PLANE = 0x77566F65081F1DFC  # Plane
CONE = 0x00000000A86C23DD  # Cone

SKIPPABLE = {
    0x0000000000001040: 'Line',
    0x0000000000001065: 'Rectangle',
    0x0000000000001097: 'Ellipse',
    0x0000000000001999: 'Circle',
    0x0000000000002013: 'Point',
    0x05622B0D69011E82: 'Compass',
    0x12A822FB76A11646: 'CV Surface',
    0x1EB3430074F93B07: 'Particle View',
    0x2ECCA84028BF6E8D: 'Bone',
    0x3BDB0E0C628140F6: 'VRayPlane',
    0x4E9B599047DB14EF: 'Slider',
    0x522E47057BF61478: 'Sky',
    0x5FD602DF3C5575A1: 'VRayLight',
}

CONFIG = []
CLS_DATA = []
DLL_DIR_LIST = []
CLS_DIR3_LIST = []
VID_PST_QUE = []
SCENE_LIST = []

object_list = []
face_sources = {}  # Blender mesh pointer -> (MAX face count, kept MAX face indices)
camera_sources = {}  # Blender camera object name -> (MAX camera object, class ID)
offset_dict = {}  # object name -> MAX object offset kept outside the data (text)
instance_meshes = {}  # (MAX object, material, offset) -> shared Blender mesh
edit_mesh_outputs = set()  # pointers of meshes no longer shaped like their base object
xref_scenes = {}  # resolved source path (casefolded) -> (scene state, node by name) or None
xref_meshes = {}  # (source path, object name, offset) -> shared Blender mesh
xref_stack = []  # source paths being built, to stop XRef cycles
material_slot_maps = {}  # Blender object pointer -> MAX material ID to slot map
live_modifiers = {}  # Blender mesh pointer -> Blender modifiers to add to each user
import_options = {"use_layers": True}
parent_dict = {}  # MAX node -> parent node
matrix_dict = {}  # MAX node -> local transform matrix
target_dict = {}  # MAX node -> Look At target node


def get_valid_name(name):
    if (INVALID_NAME.match(name)):
        return "_%s" % (name.encode('utf8'))
    return "%s" % (name.encode('utf8'))


def i8(data):
    return data if data.__class__ is int else data[0]


def i16(data, offset=0):
    return struct.unpack("<H", data[offset:offset + 2])[0]


def i32(data, offset=0):
    return struct.unpack("<I", data[offset:offset + 4])[0]


def get_byte(data, offset=0):
    size = offset + 1
    value = struct.unpack('<B', data[offset:size])[0]
    return value, size


def get_short(data, offset=0):
    size = offset + 2
    value = struct.unpack('<H', data[offset:size])[0]
    return value, size


def get_long(data, offset=0):
    size = offset + 4
    value = struct.unpack('<I', data[offset:size])[0]
    return value, size


def get_float(data, offset=0):
    size = offset + 4
    value = struct.unpack('<f', data[offset:size])[0]
    return value, size


def get_bytes(data, offset=0, count=1):
    size = offset + count
    values = struct.unpack('<' + 'B' * count, data[offset:size])
    return values, size


def get_shorts(data, offset=0, count=1):
    size = offset + count * 2
    values = struct.unpack('<' + 'H' * count, data[offset:size])
    return values, size


def get_longs(data, offset=0, count=1):
    size = offset + count * 4
    values = struct.unpack('<' + 'I' * count, data[offset:size])
    return values, size


def get_floats(data, offset=0, count=1):
    size = offset + count * 4
    values = struct.unpack('<' + 'f' * count, data[offset:size])
    return values, size


def _clsid(clsid):
    """Converts a CLSID to a readable string."""
    assert len(clsid) == 16
    if not clsid.strip(b"\0"):
        return ""
    return (("%08X-%04X-%04X-%02X%02X-" + "%02X" * 6) %
            ((i32(clsid, 0), i16(clsid, 4), i16(clsid, 6)) +
            tuple(map(i8, clsid[8:16]))))


###############
# DATA IMPORT #
###############

def is_maxfile(filename):
    """Test if file is a MAX OLE2 container."""
    if hasattr(filename, 'read'):
        header = filename.read(len(MAGIC))
        filename.seek(0)
    elif isinstance(filename, bytes) and len(filename) >= MIN_FILE_SIZE:
        header = filename[:len(MAGIC)]
    else:
        with open(filename, 'rb') as fp:
            header = fp.read(len(MAGIC))
    if header == MAGIC:
        return True
    else:
        return False


class MaxStream(io.BytesIO):
    """Returns an instance of the BytesIO class as read-only file object."""
    def __init__(self, fp, sect, size, offset, sectorsize, fat, filesize):
        if size == UNKNOWN_SIZE:
            size = len(fat) * sectorsize
        nb_sectors = (size + (sectorsize - 1)) // sectorsize

        data = []
        for i in range(nb_sectors):
            try:
                fp.seek(offset + sectorsize * sect)
            except:
                break
            sector_data = fp.read(sectorsize)
            data.append(sector_data)
            try:
                sect = fat[sect] & FREESECT
            except IndexError:
                break
        data = b"".join(data)
        if len(data) >= size:
            data = data[:size]
            self.size = size
        else:
            self.size = len(data)
        io.BytesIO.__init__(self, data)


class MaxFileDirEntry:
    """Directory Entry for a stream or storage."""
    STRUCT_DIRENTRY = '<64sHBBIII16sIQQIII'
    DIRENTRY_SIZE = 128
    assert struct.calcsize(STRUCT_DIRENTRY) == DIRENTRY_SIZE

    def __init__(self, entry, sid, maxfile):
        self.sid = sid
        self.maxfile = maxfile
        self.kids = []
        self.kids_dict = {}
        self.used = False
        (
            self.name_raw,
            self.namelength,
            self.entry_type,
            self.color,
            self.sid_left,
            self.sid_right,
            self.sid_child,
            clsid,
            self.dwUserFlags,
            self.createTime,
            self.modifyTime,
            self.isectStart,
            self.sizeLow,
            self.sizeHigh
        ) = struct.unpack(MaxFileDirEntry.STRUCT_DIRENTRY, entry)

        if self.namelength > 64:
            self.namelength = 64
        self.name_utf16 = self.name_raw[:(self.namelength - 2)]
        self.name = maxfile._decode_utf16_str(self.name_utf16)
        # print('DirEntry SID=%d: %s' % (self.sid, repr(self.name)))
        if maxfile.sectorsize == 512:
            self.size = self.sizeLow
        else:
            self.size = self.sizeLow + (int(self.sizeHigh) << 32)
        self.clsid = _clsid(clsid)
        self.is_minifat = False
        if self.entry_type in (ROOT_STORE, MAX_STREAM) and self.size > 0:
            if self.size < maxfile.minisectorcutoff \
                    and self.entry_type == MAX_STREAM:  # only streams can be in MiniFAT
                self.is_minifat = True
            else:
                self.is_minifat = False
            maxfile._check_duplicate_stream(self.isectStart, self.is_minifat)
        self.sect_chain = None

    def build_sect_chain(self, maxfile):
        if self.sect_chain:
            return
        if self.entry_type not in (ROOT_STORE, MAX_STREAM) or self.size == 0:
            return
        self.sect_chain = list()
        if self.is_minifat and not maxfile.minifat:
            maxfile.loadminifat()
        next_sect = self.isectStart
        while next_sect != ENDOFCHAIN:
            self.sect_chain.append(next_sect)
            if self.is_minifat:
                next_sect = maxfile.minifat[next_sect]
            else:
                next_sect = maxfile.fat[next_sect]

    def build_storage_tree(self):
        if self.sid_child != FREESECT:
            self.append_kids(self.sid_child)
            self.kids.sort()

    def append_kids(self, child_sid):
        if child_sid == FREESECT:
            return
        elif child_sid >= len(self.maxfile.direntries):
            # Truncated directory stream: the sibling tree points past the
            # last stored entry. Keep the entries that are readable.
            note("OLE", "directory entry %d out of range (%d entries)"
                 % (child_sid, len(self.maxfile.direntries)), node="")
            return
        else:
            child = self.maxfile._load_direntry(child_sid)
            if child.used:
                return
            child.used = True
            self.append_kids(child.sid_left)
            name_lower = child.name.lower()
            self.kids.append(child)
            self.kids_dict[name_lower] = child
            self.append_kids(child.sid_right)
            child.build_storage_tree()

    def __eq__(self, other):
        return self.name == other.name

    def __lt__(self, other):
        return self.name < other.name

    def __ne__(self, other):
        return not self.__eq__(other)

    def __le__(self, other):
        return self.__eq__(other) or self.__lt__(other)


class ImportMaxFile:
    """Representing an interface for importing .max files."""
    def __init__(self, filename=None):
        self._filesize = None
        self.byte_order = None
        self.directory_fp = None
        self.direntries = None
        self.dll_version = None
        self.fat = None
        self.first_difat_sector = None
        self.first_dir_sector = None
        self.first_mini_fat_sector = None
        self.fp = None
        self.header_clsid = None
        self.header_signature = None
        self.mini_sector_shift = None
        self.mini_sector_size = None
        self.mini_stream_cutoff_size = None
        self.minifat = None
        self.minifatsect = None
        self.minisectorcutoff = None
        self.minisectorsize = None
        self.ministream = None
        self.minor_version = None
        self.nb_sect = None
        self.num_difat_sectors = None
        self.num_dir_sectors = None
        self.num_fat_sectors = None
        self.num_mini_fat_sectors = None
        self.reserved1 = None
        self.reserved2 = None
        self.root = None
        self.sector_shift = None
        self.sector_size = None
        self.transaction_signature_number = None
        if filename:
            self.open(filename)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def _decode_utf16_str(self, utf16_str, errors='replace'):
        unicode_str = utf16_str.decode('UTF-16LE', errors)
        return unicode_str

    def open(self, filename):
        if hasattr(filename, 'read'):
            self.fp = filename
        elif isinstance(filename, bytes) and len(filename) >= MIN_FILE_SIZE:
            self.fp = io.BytesIO(filename)
        else:
            self.fp = open(filename, 'rb')
        filesize = 0
        self.fp.seek(0, os.SEEK_END)
        try:
            filesize = self.fp.tell()
        finally:
            self.fp.seek(0)
        self._filesize = filesize
        self._used_streams_fat = []
        self._used_streams_minifat = []
        header = self.fp.read(512)
        if len(header) < 512 or header[:len(MAGIC)] != MAGIC:
            raise ValueError("Not an Autodesk 3ds Max OLE scene (bad header signature)")
        fmt_header = '<8s16sHHHHHHLLLLLLLLLL'
        header_size = struct.calcsize(fmt_header)
        header1 = header[:header_size]
        (
            self.header_signature,
            self.header_clsid,
            self.minor_version,
            self.dll_version,
            self.byte_order,
            self.sector_shift,
            self.mini_sector_shift,
            self.reserved1,
            self.reserved2,
            self.num_dir_sectors,
            self.num_fat_sectors,
            self.first_dir_sector,
            self.transaction_signature_number,
            self.mini_stream_cutoff_size,
            self.first_mini_fat_sector,
            self.num_mini_fat_sectors,
            self.first_difat_sector,
            self.num_difat_sectors
        ) = struct.unpack(fmt_header, header1)

        self.sector_size = 2**self.sector_shift
        self.mini_sector_size = 2**self.mini_sector_shift
        if self.mini_stream_cutoff_size != 0x1000:
            self.mini_stream_cutoff_size = 0x1000
        self.nb_sect = ((filesize + self.sector_size - 1) // self.sector_size) - 1

        # file clsid
        self.header_clsid = _clsid(header[8:24])
        self.sectorsize = self.sector_size  # i16(header, 30)
        self.minisectorsize = self.mini_sector_size   # i16(header, 32)
        self.minisectorcutoff = self.mini_stream_cutoff_size  # i32(header, 56)
        self._check_duplicate_stream(self.first_dir_sector)
        if self.num_mini_fat_sectors:
            self._check_duplicate_stream(self.first_mini_fat_sector)
        if self.num_difat_sectors:
            self._check_duplicate_stream(self.first_difat_sector)

        # Load file allocation tables
        self.loadfat(header)
        self.loaddirectory(self.first_dir_sector)
        self.minifatsect = self.first_mini_fat_sector

    def close(self):
        self.fp.close()

    def _check_duplicate_stream(self, first_sect, minifat=False):
        if minifat:
            used_streams = self._used_streams_minifat
        else:
            if first_sect in (DIFSECT, FATSECT, ENDOFCHAIN, FREESECT):
                return
            used_streams = self._used_streams_fat
        if first_sect in used_streams:
            pass
        else:
            used_streams.append(first_sect)

    def sector_array(self, sect):
        ary = array.array('I', sect)
        if sys.byteorder == 'big':
            ary.byteswap()
        return ary

    def loadfat_sect(self, sect):
        if isinstance(sect, array.array):
            fat1 = sect
        else:
            fat1 = self.sector_array(sect)
        isect = None
        for isect in fat1:
            isect = isect & FREESECT
            if isect == ENDOFCHAIN or isect == FREESECT:
                break
            sector = self.getsect(isect)
            nextfat = self.sector_array(sector)
            self.fat = self.fat + nextfat
        return isect

    def loadfat(self, header):
        sect = header[76:512]
        self.fat = array.array('I')
        self.loadfat_sect(sect)
        if self.num_difat_sectors != 0:
            nb_difat_sectors = (self.sectorsize // 4) - 1
            nb_difat = (self.num_fat_sectors - 109 + nb_difat_sectors - 1) // nb_difat_sectors
            isect_difat = self.first_difat_sector
            for i in range(nb_difat):
                sector_difat = self.getsect(isect_difat)
                difat = self.sector_array(sector_difat)
                self.loadfat_sect(difat[:nb_difat_sectors])
                isect_difat = difat[nb_difat_sectors]
        if len(self.fat) > self.nb_sect:
            self.fat = self.fat[:self.nb_sect]

    def loadminifat(self):
        stream_size = self.num_mini_fat_sectors * self.sector_size
        nb_minisectors = (self.root.size + self.mini_sector_size - 1) // self.mini_sector_size
        used_size = nb_minisectors * 4
        sect = self._open(self.minifatsect, stream_size, force_FAT=True).read()
        self.minifat = self.sector_array(sect)
        self.minifat = self.minifat[:nb_minisectors]

    def getsect(self, sect):
        try:
            self.fp.seek(self.sectorsize * (sect + 1))
        except:
            note("OLE", "sector index %d out of range" % sect, node="")
        sector = self.fp.read(self.sectorsize)
        return sector

    def loaddirectory(self, sect):
        self.directory_fp = self._open(sect, force_FAT=True)
        max_entries = self.directory_fp.size // 128
        self.direntries = [None] * max_entries
        root_entry = self._load_direntry(0)
        self.root = self.direntries[0]
        self.root.build_storage_tree()

    def _load_direntry(self, sid):
        if self.direntries[sid] is not None:
            return self.direntries[sid]
        self.directory_fp.seek(sid * 128)
        entry = self.directory_fp.read(128)
        self.direntries[sid] = MaxFileDirEntry(entry, sid, self)
        return self.direntries[sid]

    def _open(self, start, size=UNKNOWN_SIZE, force_FAT=False):
        if size < self.minisectorcutoff and not force_FAT:
            if not self.ministream:
                self.loadminifat()
                size_ministream = self.root.size
                self.ministream = self._open(self.root.isectStart,
                                             size_ministream, force_FAT=True)
            return MaxStream(fp=self.ministream, sect=start, size=size,
                             offset=0, sectorsize=self.minisectorsize,
                             fat=self.minifat, filesize=self.ministream.size)
        else:
            return MaxStream(fp=self.fp, sect=start, size=size,
                             offset=self.sectorsize, sectorsize=self.sectorsize,
                             fat=self.fat, filesize=self._filesize)

    def _find(self, filename):
        if isinstance(filename, str):
            filename = filename.split('/')
        node = self.root
        for name in filename:
            node = next(
                (kid for kid in node.kids if kid.name.casefold() == name.casefold()),
                None,
            )
            if node is None:
                raise FileNotFoundError(
                    "MAX stream not found: %s" % "/".join(filename)
                )
        return node.sid

    def openstream(self, filename):
        sid = self._find(filename)
        entry = self.direntries[sid]
        return self._open(entry.isectStart, entry.size)


###################
# DATA PROCESSING #
###################

class MaxChunk(object):
    """Representing a chunk of a .max file."""
    __slots__ = "superid", "types", "level", "number", "size", "data"

    def __init__(self, superid, types, level, number, size, data=None):
        self.superid = superid
        self.types = types
        self.data = data
        self.number = 0
        self.level = 0
        self.size = 0
        
    def __str__(self):
        return "%s[%4x]%04X:%s" % ("" * self.level, self.number, self.types, self.data)


class ByteArrayChunk(MaxChunk):
    """A byte array of a .max chunk."""
    def __init__(self, superid, types, level, number, size, data):
        MaxChunk.__init__(self, superid, types, level, number, size, data)
        self.superid = superid
        self.children = []

    def get_first(self, types):
        return None

    def set(self, data, fmt, start, end):
        try:
            self.data = struct.unpack(fmt, data[start:end])
        except Exception as exc:
            self.data = data
            # print('\tStructError: %s' % exc)

    def set_string(self, data):
        try:
            self.data = data.decode('UTF-16LE')
        except:
            self.data = data.decode('UTF-8', 'replace')
        finally:
            self.data = data.decode('UTF-16LE', 'ignore')

    def set_meta_data(self, data):
        metadict = {}
        try:
            mdatazip = list(zip(*[iter(data.split(b'\x00\x00\x00'))]*2))
            metadata = list(filter(lambda tpl: b'' not in tpl, mdatazip))
            for mdata in metadata:
                header = mdata[0]
                imgkey = header[-1]
                mtitle = b''.join(mdata[1].split(b'\x00')).decode('UTF-8', 'ignore')
                if (len(header) > ROOT_STORE):
                    size = len(header[:-ROOT_STORE])
                    head = struct.unpack('<' + 'IH' * int(size / 6), header[:size])
                    meta = get_longs(header, size, len(header[size:]) // 4)[0]
                    print("  metadata: %s '%s'...%s" % (hex(head[-1]), imgkey, mtitle))
                    metakey = meta[0]
                    metadict[metakey] = [(head[0], head[1])]
                elif metadict and metakey:
                    metadict[metakey].insert(-imgkey, (imgkey, mtitle))
                    print("  imgpath: %s -> '%s: %s'" % (hex(metakey), imgkey, mtitle))
        except:
            self.data = data
            # print('\tStructError: %s' % exc)
        finally:
            self.data = metadict

    def set_data(self, data):
        self.raw_data = data
        if (self.types in TYP_NAME):
            self.set_string(data)
        elif (self.types in TYP_LINK):
            self.set(data, '<I', 0, len(data))
        elif (self.types in TYP_REFS):
            self.set(data, '<' + 'I' * int(len(data) / 4), 0, len(data))
        elif (self.types in TYP_SHORT):
            self.set(data, '<' + 'H' * int(len(data) / 2), 0, len(data))
        elif (self.types in TYP_ARRAY):
            self.set(data, '<' + 'f' * int(len(data) / 4), 0, len(data))
        elif (self.types == 0x2510):
            self.set(data, '<' + 'f' * int(len(data) / 4 - 1) + 'I', 0, len(data))
        else:
            self.data = data


class ClassIDChunk(ByteArrayChunk):
    """The class ID subchunk of a .max chunk."""
    def __init__(self, superid, types, level, number, size, data):
        MaxChunk.__init__(self, superid, types, level, number, size, data)
        self.superid = 0x5
        self.dll = None

    def set_data(self, data):
        if (self.types == 0x2042):
            self.set_string(data)  # ClsName
        elif (self.types == 0x2060):
            self.set(data, '<IQI', 0, 16)  # DllIndex, ID, SuperID
        else:
            self.data = ":".join("%02x" % (c) for c in data)


class DirectoryChunk(ByteArrayChunk):
    """The directory chunk of a .max file."""
    def __init__(self, superid, types, level, number, size, data):
        MaxChunk.__init__(self, superid, types, level, number, size, data)
        self.superid = 0x4

    def set_data(self, data):
        if (self.types in (0x2037, 0x2039)):
            self.set_string(data)


class ContainerChunk(MaxChunk):
    """A container chunk in a .max file wich includes byte arrays."""
    def __init__(self, superid, types, level, number, size, data, primReader=ByteArrayChunk):
        MaxChunk.__init__(self, superid, types, level, number, size, data)
        self.primReader = primReader
        self.superid = superid

    def __str__(self):
        return "%s[%4x]%04X" % ("" * self.level, self.number, self.types)

    def get_first(self, types):
        for child in self.children:
            if (child.types == types):
                return child
        return None

    def set_data(self, data):
        reader = ChunkReader()
        self.children = reader.get_chunks(self.superid, data, self.level + 1, ContainerChunk, self.primReader)


class SceneChunk(ContainerChunk):
    """The scene chunk of a .max file wich includes the relevant data for blender."""
    def __init__(self, superid, types, data, number, level, size, primReader=ByteArrayChunk):
        MaxChunk.__init__(self, superid, types, data, number, level, size)
        self.primReader = primReader
        self.superid = 0x2

    def __str__(self):
        return "%s[%4x]%s" % ("" * self.level, self.number, get_cls_name(self))

    def set_data(self, data):
        # print('Scene', "%s %s" % (hex(self.types), self))
        reader = ChunkReader()
        self.children = reader.get_chunks(self.superid, data, self.level + 1, SceneChunk, ByteArrayChunk)


class ChunkReader(object):
    """The chunk reader class for decoding the byte arrays."""
    def __init__(self, name=None):
        self.name = name

    def get_chunks(self, superid, data, level, conReader, primReader):
        chunks = []
        offset = 0
        if (len(data) > ROOT_STORE and level == 0):
            root, step = get_short(data, 0)
            long, step = get_long(data, step)
            print("  reading '%s'..." % self.name, len(data))
            if (root == 0x8B1F):
                long, step = get_long(data, step)
                if (long in (0xB000000, 0xA040000, 0x8000001E)):
                    data = zlib.decompress(data, zlib.MAX_WBITS | 32)
            elif (superid in (0xA, 0xB)):
                chunk = primReader(superid, root, level, 1, len(data), data)
                chunk.set_meta_data(data)
                return [chunk]
        while offset < len(data):
            offset, chunk = self.get_next_chunk(superid, data, offset, level,
                                                len(chunks), conReader, primReader)
            chunks.append(chunk)
        return chunks

    def get_next_chunk(self, superid, data, offset, level, number, conReader, primReader):
        header = 6
        typ, siz = struct.unpack("<Hi", data[offset:offset + header])
        chunksize = siz & UNKNOWN_SIZE
        if (siz == 0):
            siz, = struct.unpack("<q", data[offset + header:offset + header + 8])
            header += 8
            chunksize = siz & MAXFILE_SIZE
        if (siz < 0):
            chunk = conReader(superid, typ, level, number, chunksize, data, primReader)
        else:
            chunk = primReader(superid, typ, level, number, chunksize, data)
        chunkdata = data[offset + header:offset + chunksize]
        chunk.set_data(chunkdata)
        return offset + chunksize, chunk


class Mesh3d(object):
    """Class representing a editable poly mesh object."""
    def __init__(self):
        self.verts = []
        self.faces = []
        self.polys = []
        # Map channel number -> (flat XYZ coordinates, per-face corner indices).
        # 1 is the first UV channel, 0 vertex color, -1 illumination, -2 alpha.
        self.maps = {}
        self.mats = []
        self.smoothing = []
        self.points = None
        self.tris = None
        self.face_source = None

    def __str__(self):
        channels = sorted(self.maps)
        return "[%d-%s][%d][%d-%s]" % (len(self.verts) // 3,
                                       '/'.join("%d" % (len(self.maps[c][0]) // 3) for c in channels),
                                       len(self.polys) // 2, len(self.faces),
                                       '/'.join("%d" % len(self.maps[c][1]) for c in channels))

    def set(self, indices):
        for point in indices:
            ply = point.points
            key = point.group
            self.mats.append(key)
            self.faces.append(ply)
            self.smoothing.append(point.flag3)


class Point3d(object):
    """Class representing a three dimensional vector plus pointflag."""
    def __init__(self):
        self.points = None
        self.flags = 0
        self.group = 0
        self.flag1 = 0
        self.flag2 = 0
        self.flag3 = 0
        self.fbits = []

    def __str__(self):
        return "[%s]:'%X'%x,%x,%x[%s]" % ('/'.join("%d" % p for p in self.points),
                                         self.group, self.flag1, self.flag2, self.flag3,
                                         ','.join("%x" % f for f in self.fbits))


class Material(object):
    """Representing a material chunk of a scene chunk."""
    def __init__(self):
        self.data = {}

    def set(self, name, value):
        self.data[name] = value

    def get(self, name, default=None):
        value = None
        if (name in self.data):
            value = self.data[name]
        if (value is None):
            return default
        return value


def get_node(index):
    if isinstance(index, tuple):
        index = index[0]
    global SCENE_LIST
    if (index < len(SCENE_LIST[0].children)):
        return SCENE_LIST[0].children[index]
    return None


def get_node_parent(node):
    parent = None
    if (node):
        chunk = node.get_first(0x0960)
        if (chunk and len(chunk.data) > 3):
            idx, offset = get_long(chunk.data, 0)
            parent = get_node(idx)
    return parent


def get_node_name(node):
    if (node):
        name = node.get_first(0x0962)
        if (name):
            return name.data
    return node.__class__.__name__


def get_class(chunk):
    global CLS_DIR3_LIST
    if chunk and (chunk.types < len(CLS_DIR3_LIST)):
        return CLS_DIR3_LIST[chunk.types]
    return None


def get_dll(chunk):
    global DLL_DIR_LIST
    dll = chunk.get_first(0x2060)
    if (dll):
        idx = dll.data[0]
        if (idx < len(DLL_DIR_LIST)):
            return DLL_DIR_LIST[idx]
    return None


def get_metadata(reference):
    """Asset path for a bitmap's asset reference, or None.

    ``reference`` is the raw reference (16-byte asset GUID or a 4-byte
    word) or a legacy integer index.
    """
    global META_DATA
    if isinstance(META_DATA, dict):
        if not isinstance(reference, bytes):
            return None
        if len(reference) >= 16 and reference[:16] in META_DATA:
            return META_DATA[reference[:16]]
        # Some layouts keep one GUID word; use it only when unambiguous.
        word = reference[-4:]
        matches = {path for uid, path in META_DATA.items() if word in (uid[:4], uid[-4:])}
        return matches.pop() if len(matches) == 1 else None
    if isinstance(reference, bytes):
        if len(reference) < 4:
            return None
        reference = struct.unpack_from("<I", reference, len(reference) - 4)[0]
    pathdata = META_DATA[0].data if META_DATA else None
    if isinstance(pathdata, dict):
        pathname = pathdata.get(reference)
        if pathname is None:
            for key, uid in pathdata.items():
                if len(uid) > 2 and reference in uid[2]:
                    return uid[0][1]
        else:
            return pathname[0][1]
    return None


def read_asset_paths(data, version, directory):
    """GUID -> path from FileAssetMetaData2/3 (Max 2010 and later).

    Each record is a 16-byte asset GUID followed by ``version`` counted
    UTF-16 strings (u32 character count, characters, NUL). Field 1 is the
    stored path; version 3 adds a resolved path in field 2, used when it
    exists and the stored path does not. Ported from FengLvv/io_scene_max.
    """
    paths = {}
    offset = 0
    while offset < len(data):
        asset_id = data[offset:offset + 16]
        if len(asset_id) != 16:
            raise ValueError("truncated asset GUID")
        offset += 16
        fields = []
        for _ in range(version):
            if offset + 4 > len(data):
                raise ValueError("truncated asset path table")
            length = struct.unpack_from('<I', data, offset)[0]
            offset += 4
            end = offset + length * 2
            if end + 2 > len(data) or data[end:end + 2] != b'\0\0':
                raise ValueError("invalid length or terminator in asset path table")
            fields.append(data[offset:end].decode('utf-16-le', errors='replace'))
            offset = end + 2
        path = fields[1] if len(fields) > 1 else ""
        if version == 3 and fields[2]:
            resolved = Path(fields[2].replace('\\', '/'))
            if not path or (resolved.is_absolute() and resolved.is_file()
                            and not (directory / path.replace('\\', '/')).is_file()):
                path = fields[2]
        if path:
            paths[asset_id] = path
    return paths


def read_meta_data(maxfile, filename):
    """Asset paths: FileAssetMetaData3/2 by name, else the legacy table."""
    names = {entry.name.casefold(): entry.name for entry in maxfile.direntries if entry is not None}
    for version in (3, 2):
        name = names.get("fileassetmetadata%d" % version)
        if name is None:
            continue
        try:
            with maxfile.openstream(name) as stream:
                return read_asset_paths(stream.read(), version, Path(filename).absolute().parent)
        except (OSError, ValueError, struct.error) as exc:
            note("Texture", "asset path table unreadable: %s" % exc, node="")
            break
    metasid = min(max(entry.sid for entry in maxfile.direntries if entry is not None), 11)
    if metasid < 0xA:
        return []
    return read_chunks(maxfile, maxfile.direntries[metasid].name, superId=metasid)


def get_guid(chunk):
    clid = get_class(chunk)
    if (clid):
        guid = clid.get_first(0x2060)
        if guid is not None:
            return guid.data[1]
    return chunk.types if chunk else 0


def get_super_id(chunk):
    clid = get_class(chunk)
    if (clid):
        suid = clid.get_first(0x2060)
        if suid is not None:
            return suid.data[2]
    return 0x0


def get_cls_name(chunk):
    clid = get_class(chunk)
    if (clid and clid.get_first(0x2042)):
        cls_name = clid.get_first(0x2042).data
        try:
            return "'%s'" % (cls_name)
        except:
            return "'%r'" % (cls_name)
    return u"%04X" % (chunk.types)


def get_references(chunk):
    references = []
    if chunk is None:
        return references
    refs = chunk.get_first(0x2034)
    if (refs):
        references = [get_node(idx) for idx in refs.data]
    return references


def get_reference(chunk):
    references = {}
    refs = chunk.get_first(0x2035)
    if (refs):
        offset = 1
        while offset < len(refs.data):
            key = refs.data[offset]
            offset += 1
            idx = refs.data[offset]
            offset += 1
            references[key] = get_node(idx)
    return references


def read_chunks(maxfile, name, conReader=ContainerChunk, primReader=ByteArrayChunk, superId=None):
    with maxfile.openstream(name) as file:
        scene = file.read()
        reader = ChunkReader(name)
        return reader.get_chunks(superId, scene, 0, conReader, primReader)


def read_class_data(maxfile, filename):
    global CLS_DATA
    CLS_DATA = read_chunks(maxfile, 'ClassData', superId=6)


def read_class_directory(maxfile, filename):
    global CLS_DIR3_LIST
    for stream_name in ('ClassDirectory3', 'ClassDirectory2', 'ClassDirectory'):
        try:
            CLS_DIR3_LIST = read_chunks(
                maxfile,
                stream_name,
                ContainerChunk,
                ClassIDChunk,
            )
            break
        except FileNotFoundError:
            continue
    else:
        raise FileNotFoundError(
            "MAX class directory stream not found in %s" % filename
        )
    for clsdir in CLS_DIR3_LIST:
        clsdir.dll = get_dll(clsdir)


def read_config(maxfile, filename):
    global CONFIG
    CONFIG = read_chunks(maxfile, 'Config', superId=7)


def get_scene_timing():
    timing = {
        "fps": None,
        "start_tick": None,
        "end_tick": None,
        "current_tick": None,
    }
    root = next((chunk for chunk in CONFIG if chunk.types == 0x20B0), None)
    if root is None:
        return timing

    for name, chunk_type in (
        ("fps", 0x0010),
        ("start_tick", 0x0050),
        ("end_tick", 0x0060),
        ("current_tick", 0x0070),
    ):
        chunk = root.get_first(chunk_type)
        if chunk is not None and isinstance(chunk.data, bytes) and len(chunk.data) >= 4:
            timing[name] = struct.unpack_from("<i", chunk.data)[0]

    if timing["fps"] is not None and not 1 <= timing["fps"] <= 1000:
        timing["fps"] = None
    if (
        timing["start_tick"] is not None
        and timing["end_tick"] is not None
        and timing["start_tick"] > timing["end_tick"]
    ):
        timing["start_tick"] = None
        timing["end_tick"] = None
    return timing


def read_directory(maxfile, filename):
    """DLL entries (0x2038) of the DllDirectory stream, which may be absent."""
    global DLL_DIR_LIST
    try:
        chunks = read_chunks(maxfile, 'DllDirectory', ContainerChunk, DirectoryChunk)
    except FileNotFoundError:
        note("File", "DllDirectory stream missing; plug-in DLL names unknown")
        chunks = []
    # Class entries index the DLL entries only, not the 0x21C0 version header.
    DLL_DIR_LIST = [chunk for chunk in chunks if chunk.types == 0x2038]


def read_video_postqueue(maxfile, filename):
    global VID_PST_QUE
    VID_PST_QUE = read_chunks(maxfile, 'VideoPostQueue', superId=8)


def calc_point(data):
    count, offset = get_long(data, 0)
    dtype = np.dtype({
        "names": ("index", "point"),
        "formats": ("<u4", ("<f4", 3)),
        "offsets": (0, 4),
        "itemsize": 16,
    })
    available = (len(data) - offset) // dtype.itemsize
    records = np.frombuffer(data, dtype=dtype, count=min(count, available), offset=offset)
    return records["point"].reshape(-1)


def calc_point_float(data):
    count, offset = get_long(data, 0)
    available = (len(data) - offset) // 12
    return np.frombuffer(
        data,
        dtype="<f4",
        count=min(count, available) * 3,
        offset=offset,
    )


def calc_point_3d(chunk):
    data = chunk.data
    count, offset = get_long(data, 0)
    pointlist = []
    while (offset < len(data)):
        pt = Point3d()
        long, offset = get_long(data, offset)
        pt.points, offset = get_longs(data, offset, long)
        pt.flags, offset = get_short(data, offset)
        if ((pt.flags & 0x01) != 0):
            (pt.flag1, pt.flag2), offset = get_shorts(data, offset, 2)
        if ((pt.flags & 0x08) != 0):
            pt.group, offset = get_short(data, offset)
        if ((pt.flags & 0x10) != 0):
            pt.flag3, offset = get_long(data, offset)
        if ((pt.flags & 0x20) != 0):
            pt.fbits, offset = get_longs(data, offset, 2 * (long - 3))
        if (len(pt.points) > 0):
            pointlist.append(pt)
    return pointlist


def get_point_array(values):
    if len(values) < 4:
        return np.empty(0, dtype=np.float32)
    count, offset = get_long(values, 0)
    available = (len(values) - offset) // 12
    return np.frombuffer(
        values,
        dtype="<f4",
        count=min(count, available) * 3,
        offset=offset,
    )


def get_mesh_polys(data):
    count, offset = get_long(data, 0)
    dtype = np.dtype({
        "names": ("vertices", "smoothing", "flags", "material"),
        "formats": (("<u4", 3), "<u4", "<u2", "<u2"),
        "offsets": (0, 12, 16, 18),
        "itemsize": 20,
    })
    available = (len(data) - offset) // dtype.itemsize
    records = np.frombuffer(data, dtype=dtype, count=min(count, available), offset=offset)
    return (
        records["vertices"],
        records["material"].astype(np.int32),
        records["smoothing"].astype(np.uint32),
    )


def get_face_chunks(chunk):
    faceflags = get_long(chunk.data)
    facechunk = chunk.get_first(0x0110)
    matlchunk = chunk.get_first(0x0130)
    size, step = get_long(facechunk.data)
    face, step = get_longs(facechunk.data, step, size)
    matid = get_short(matlchunk.data)[0] if matlchunk else 0
    return face, matid


def get_poly_data(chunk):
    offset = 0
    polylist = []
    data = chunk.data
    while (offset < len(data)):
        count, offset = get_long(data, offset)
        points, offset = get_longs(data, offset, count)
        polylist.append(points)
    return polylist


def get_poly_loops(chunk):
    looplist = []
    data = chunk.data
    counts, offset = get_long(data)
    while (offset < len(data)):
        count, offset = get_long(data, offset)
        point, offset = get_longs(data, offset, 2)
        (lp, sp), offset = get_longs(data, offset, 2)
        flags, offset = get_long(data, offset)
        loops = (*point, lp) if sp == FREESECT else point + (lp, sp)
        looplist.append(loops)
    return looplist


def get_uvw_coords(chunk, face_count=None):
    data = np.frombuffer(chunk.data, dtype="<u4")
    # Most UV-face chunks start with a face count, but legacy Editable Mesh
    # 0x0918 chunks hold exactly three indices per face with no header.
    start = 0 if (face_count is not None and len(data) == face_count * 3) else 1
    return data[start:start + ((len(data) - start) // 3) * 3].reshape(-1, 3)


def get_tri_data(chunk):
    data = chunk.data
    head, offset = get_long(data)
    count = max(0, min((head - offset) // 4, (len(data) - offset) // 4))
    indices = np.frombuffer(data, dtype="<u4", count=count, offset=offset)
    return indices[:(len(indices) // 3) * 3].reshape(-1, 3)


def get_property(properties, idx):
    for child in properties.children:
        if len(child.data) > 5 and not isinstance(child.data, tuple):
            if (get_short(child.data, 0)[0] == idx):
                return child
    return None


def get_bitmap(chunk):
    if (chunk is not None):
        pathstring = matlib = None
        parameters = get_references(chunk)
        if (len(parameters) >= 2) and parameters[1]:
            custom = parameters[1].get_first(0x3)
            if (custom is not None):
                pathchunk = custom.get_first(0x1230)
                pathlink = custom.get_first(0x1260)
                if (pathchunk and pathchunk.data):
                    pathstring = pathchunk.data
                elif (pathlink and pathlink.children):
                    matlib = pathlink.children[0]
            else:
                references = get_references(parameters[1])
                for reference in references:
                    if reference is not None:
                        for ref in reference.children:
                            imglink = ref.get_first(0x1260)
                            if imglink and imglink.children:
                                matlib = imglink.children[0]
                if matlib is None:
                    for block in parameters[1].children:
                        if (block.children and get_guid(block) == 0x3333):
                            matlib = block.children[0]
        if (matlib and matlib.data):
            pathstring = get_metadata(matlib.data) if isinstance(matlib.data, bytes) else None
        return pathstring
    return None


def get_texmap(chunk):
    texpath = None
    parameters = get_references(chunk)
    attributes = get_references(parameters[0])
    properties = get_references(attributes[1])
    for prop in properties:
        propname = next(
            (pc.data.decode("UTF-16", "ignore") for pc in prop.children if pc.types == 1), None)
        if propname == "filename":
            view = next(
                (ck.children[3] for ck in prop.children if ck.types == 3), None)
            if view:
                texpath = get_metadata(view.children[0].data)
    return texpath


def get_material_name(reference):
    mtlname = ""
    name_chunk = reference.get_first(0x100)
    if name_chunk:
        split_data = name_chunk.data.split(b'@')
        if len(split_data) >= 2:
            splitname = b''.join(split_data[1].split(b'\x00'))
            mtlname = splitname.decode("UTF-8", "ignore")
    return mtlname


def get_rgb(colors, idx):
    prop = get_property(colors, idx)
    if (prop is not None):
        if not isinstance(prop.data, bytes) or len(prop.data) < 16:
            note("Material", "RGB property 0x%X has no inline color" % idx)
            return None
        siz = len(prop.data) - 16
        rgb, offset = get_floats(prop.data, siz, 3)
        return (rgb[0], rgb[1], rgb[2])
    return None


def get_color(colors, idx):
    prop = get_property(colors, idx)
    if (prop is not None):
        if not isinstance(prop.data, bytes) or len(prop.data) < 12:
            note("Material", "color property 0x%X has no inline color" % idx)
            return None
        siz = len(prop.data) - 12
        col, offset = get_floats(prop.data, siz, 3)
        return (col[0], col[1], col[2])
    return None


def get_value(value, idx):
    prop = get_property(value, idx)
    if (prop is not None):
        if not isinstance(prop.data, bytes) or len(prop.data) < 4:
            note("Material", "value property 0x%X has no inline value" % idx)
            return None
        siz = len(prop.data) - 4
        val, offset = get_float(prop.data, siz)
        return val
    return None


def get_parameter(values, fmt):
    if (fmt == 0x1):
        if not isinstance(values.data, bytes) or len(values.data) < 12:
            return None
        siz = len(values.data) - 12
        para, offset = get_floats(values.data, siz, 3)
    else:
        if not isinstance(values.data, bytes) or len(values.data) < 4:
            return None
        siz = len(values.data) - 4
        para, offset = get_float(values.data, siz)
    return para


def get_standard_material(refs):
    material = None
    try:
        if (len(refs) > 2):
            texmaps = refs[1]
            colors = refs[2]
            material = Material()
            parameter = get_references(colors)[0]
            diffuse = set_texmap_extras(material, texmap_info(get_texmap_slot(texmaps, TEXMAP_DIFFUSE)))
            bitmap = texmap_path(diffuse)
            gloss = texmap_info(get_texmap_slot(texmaps, TEXMAP_GLOSS))
            glossmap = texmap_path(gloss)
            trans = texmap_info(get_texmap_slot(texmaps, TEXMAP_OPACITY))
            transmap = texmap_path(trans)
            for key, info in (('bitmap', diffuse), ('glossmap', gloss), ('transmap', trans)):
                set_placement(material, key, info)
            set_bump(material, texmaps)
            material.set('ambient', get_color(parameter, 0x00))
            material.set('diffuse', get_color(parameter, 0x01))
            material.set('specular', get_color(parameter, 0x02))
            material.set('shinines', get_value(parameter, 0x0B))
            material.set('emissive', get_color(parameter, 0x08))
            parablock = refs[4]  # ParameterBlock2
            material.set('glossines', get_value(parablock, 0x02))
            material.set('metallic', get_value(parablock, 0x05))
            material.set('refraction', get_value(parablock, 0x06))
            material.set('opacity', get_value(parablock, 0x01))
            if (bitmap is not None):
                material.set('bitmap', bitmap)
            if (glossmap is not None):
                material.set('glossmap', glossmap)
            if (transmap is not None):
                material.set('transmap', transmap)
    except Exception as exc:
        note("Material", "StandardMtl could not be read: %s" % exc)
    return material


def get_standard_surface(arnold):
    material = None
    try:
        if (len(arnold) >= 2):
            shader = arnold[1]
            material = Material()
            shadertree = get_references(shader)
            for shade in shadertree:
                socket_name = next(
                    (sk.data.decode("UTF-16", "ignore") for sk in shade.children if sk.types == 1), None)
                if socket_name == "base_color":
                    socket_color = next(
                        (get_parameter(sk, 1) for sk in shade.children if sk.types == 3), (0.0, 0.0, 0.0))
                    material.set('diffuse', socket_color)
                elif socket_name == "specular_color":
                    socket_color = next(
                        (get_parameter(sk, 1) for sk in shade.children if sk.types == 3), (0.0, 0.0, 0.0))
                    material.set("specular", socket_color)
                elif socket_name == "emission_color":
                    socket_color = next(
                        (get_parameter(sk, 1) for sk in shade.children if sk.types == 3), (0.0, 0.0, 0.0))
                    material.set("emissive", socket_color)
                elif socket_name == "diffuse_roughness":
                    socket_value = next(
                        (get_parameter(sk, 2) for sk in shade.children if sk.types == 3), 0.0)
                    material.set("shinines", socket_value)
                elif socket_name == "specular":
                    socket_color = next(
                        (get_parameter(sk, 2) for sk in shade.children if sk.types == 3), 0.0)
                    material.set("glossines", socket_color)
                elif socket_name == "metalness":
                    socket_color = next(
                        (get_parameter(sk, 2) for sk in shade.children if sk.types == 3), 0.0)
                    material.set("metallic", socket_color)
                elif socket_name == "opacity":
                    socket_color = next(
                        (get_parameter(sk, 2) for sk in shade.children if sk.types == 3), 0.0)
                    material.set("opacity", socket_color)
                elif socket_name == "specular_IOR":
                    socket_color = next(
                        (get_parameter(sk, 2) for sk in shade.children if sk.types == 3), 1.45)
                    material.set("refraction", socket_color)
                elif socket_name == "base_color.shader":
                    mtldata = get_references(shade)
                    if mtldata:
                        bitmap = get_texmap(mtldata[0])
                        if bitmap:
                            material.set('bitmap', bitmap)
                elif socket_name == "specular_color.shader":
                    mtldata = get_references(shade)
                    if mtldata:
                        specmap = get_texmap(mtldata[0])
                        if specmap:
                            material.set('glossmap', specmap)
                elif socket_name == "diffuse_roughness.shader":
                    mtldata = get_references(shade)
                    if mtldata:
                        shinmap = get_texmap(mtldata[0])
                        if shinmap:
                            material.set('shinmap', shinmap)
                elif socket_name == "opacity.shader":
                    mtldata = get_references(shade)
                    if mtldata:
                        opacmap = get_texmap(mtldata[0])
                        if opacmap:
                            material.set('transmap', opacmap)
                elif socket_name == "normal.shader":
                    mtldata = get_references(shade)
                    if mtldata:
                        normalmap = get_texmap(mtldata[0])
                        if normalmap:
                            material.set('normalmap', normalmap)
    except Exception as exc:
        note("Material", "StandardSurface could not be read: %s" % exc)
    return material


def get_physical_material(phys):
    material = None
    try:
        colors = phys[0]
        material = Material()
        textures = get_reference(colors)
        bitmap = get_bitmap(textures.get(1))
        glossmap = get_bitmap(textures.get(2))
        shinmap = get_bitmap(textures.get(4))
        normalmap = get_bitmap(textures.get(21))
        transmap = get_bitmap(textures.get(24))
        material.set('diffuse', get_rgb(colors, 0x02))
        material.set('metallic', get_value(colors, 0x05))
        material.set('shinines', 1.0 - get_value(colors, 0x03))
        material.set('glossines', 1.0 - get_value(colors, 0x04))
        material.set('opacity', 1.0 - get_value(colors, 0x06))
        material.set('specular', get_rgb(colors, 0x0A))
        material.set('emissive', get_rgb(colors, 0x1F))
        if (bitmap is not None):
            material.set('bitmap', bitmap)
        if (glossmap is not None):
            material.set('glossmap', glossmap)
        if (shinmap is not None):
            material.set('shinmap', shinmap)
        if (transmap is not None):
            material.set('transmap', transmap)
        if (normalmap is not None):
            material.set('normalmap', normalmap)
    except Exception as exc:
        note("Material", "PhysicalMtl could not be read: %s" % exc)
    return material


def get_raytrace_material(rays):
    material = None
    try:
        if (len(rays) >= 2):
            colors = rays[0]
            texmap = rays[2]
            values = rays[5]
            material = Material()
            parameter = get_references(texmap)[0]
            attributes = get_references(parameter)[0]
            properties = get_references(attributes)
            for color in colors.children:
                if (color.types == 0x2) and color.get_first(0x3).data[0] == 0:
                    material.set('ambient', color.get_first(0x102).data)
                if (color.types == 0x2) and color.get_first(0x3).data[0] == 3:
                    material.set('diffuse', color.get_first(0x102).data)
                if (color.types == 0x2) and color.get_first(0x3).data[0] == 7:
                    material.set('emissive', color.get_first(0x102).data)
                if (color.types == 0x2) and color.get_first(0x3).data[0] == 14:
                    material.set('specular', color.get_first(0x102).data)
            material.set('shinines', get_value(values, 0x01))
            material.set('metallic', get_value(values, 0x02))
            material.set('glossines', get_value(values, 0x03))
            material.set('opacity', 1.0 - get_value(values, 0x04))
    except Exception as exc:
        note("Material", "RaytraceMtl could not be read: %s" % exc)
    return material


def get_vray_material(vray):
    material = Material()
    try:
        parameter = vray.get(1)
        bitmap = get_bitmap(vray.get(7))
        shinmap = get_bitmap(vray.get(8))
        glossmap = get_bitmap(vray.get(11))
        transmap = get_bitmap(vray.get(19))
        normal = get_references(vray.get(10))
        material.set('diffuse', get_color(parameter, 0x01))
        material.set('specular', get_color(parameter, 0x02))
        material.set('shinines', get_value(parameter, 0x03))
        material.set('emissive', get_color(parameter, 0x33))
        material.set('glossines', get_value(parameter, 0x06))
        material.set('metallic', get_value(parameter, 0x19))
        material.set('refraction', get_value(parameter, 0x09))
        material.set('opacity', 1.0 - get_value(parameter, 0x1D))
        if (bitmap is not None):
            material.set('bitmap', bitmap)
        if (shinmap is not None):
            material.set('shinmap', shinmap)
        if (glossmap is not None):
            material.set('glossmap', glossmap)
        if (transmap is not None):
            material.set('transmap', transmap)
        if (normal and len(normal) > 0):
            material.set('strength', get_value(parameter, 0x06))
            refs = get_references(normal[0])
            if refs:
                normalmap = get_bitmap(refs[0])
                if (normalmap is not None):
                    material.set('normalmap', normalmap)
    except Exception as exc:
        note("Material", "VrayMtl could not be read: %s" % exc)
    return material


def get_corona_material(mtl):
    material = Material()
    try:
        corona = mtl[0].children
        parameter = get_reference(mtl[0])
        bitmap = get_bitmap(parameter.get(0))
        shinmap = get_bitmap(parameter.get(1))
        glossmap = get_bitmap(parameter.get(2))
        transmap = get_bitmap(parameter.get(5))
        normal = get_references(parameter.get(6))
        material.set('diffuse', get_parameter(corona[0x03], 1))
        material.set('specular', get_parameter(corona[0x05], 1))
        material.set('shinines', get_parameter(corona[0x0D], 2))
        material.set('emissive', get_parameter(corona[0x08], 1))
        material.set('glossines', get_parameter(corona[0x0A], 2))
        material.set('metallic', get_parameter(corona[0x0E], 2))
        material.set('refraction', get_parameter(corona[0x3F], 2))
        material.set('opacity', 1.0 - get_parameter(corona[0x0B], 2))
        if (bitmap is not None):
            material.set('bitmap', bitmap)
        if (shinmap is not None):
            material.set('shinmap', shinmap)
        if (glossmap is not None):
            material.set('glossmap', glossmap)
        if (transmap is not None):
            material.set('transmap', transmap)
        if (normal and len(normal) > 0):
            values = normal[0].children
            refs = get_references(normal[0])
            if refs:
                normalmap = get_bitmap(refs[0])
                material.set('strength', get_parameter(values[0x03], 2))
                if (normalmap is not None):
                    material.set('normalmap', normalmap)
    except Exception as exc:
        note("Material", "CoronaMtl could not be read: %s" % exc)
    return material


def get_skinhair_material(mtl):
    material = Material()
    try:
        corona = mtl[0].children
        parameter = get_reference(mtl[0])
        bitmap = get_bitmap(parameter.get(0))
        shinmap = get_bitmap(parameter.get(1))
        glossmap = get_bitmap(parameter.get(5))
        transmap = get_bitmap(parameter.get(2))
        normal = get_references(parameter.get(6))
        material.set('diffuse', get_parameter(corona[0x03], 1))
        material.set('specular', get_parameter(corona[0x0A], 1))
        material.set('shinines', get_parameter(corona[0x0C], 2))
        material.set('glossines', get_parameter(corona[0x08], 2))
        material.set('refraction', get_parameter(corona[0x0B], 2))
        material.set('opacity', 1.0 - get_parameter(corona[0x15], 2))
        if (bitmap is not None):
            material.set('bitmap', bitmap)
        if (shinmap is not None):
            material.set('shinmap', shinmap)
        if (glossmap is not None):
            material.set('glossmap', glossmap)
        if (transmap is not None):
            material.set('transmap', transmap)
        if (normal and len(normal) > 0):
            values = normal[0].children
            refs = get_references(normal[0])
            if refs:
                normalmap = get_bitmap(refs[0])
                material.set('strength', get_parameter(values[0x03], 2))
                if (normalmap is not None):
                    material.set('normalmap', normalmap)
    except Exception as exc:
        note("Material", "CoronaSkinMtl could not be read: %s" % exc)
    return material


def get_corophysical_material(mtl):
    material = Material()
    try:
        corona = mtl[0].children
        parameter = get_reference(mtl[0])
        ambient = get_references(parameter.get(0))
        color = get_references(parameter.get(2))
        bitmap = get_bitmap(ambient[0])
        if bitmap is None:
            bitmap = get_bitmap(parameter.get(0))
        shinmap = get_bitmap(parameter.get(18))
        specmap = get_bitmap(get_reference(color[0]).get(0)) if color else None
        normal = get_references(parameter.get(20))
        material.set('diffuse', get_parameter(corona[0x52], 1))
        material.set('specular', get_parameter(corona[0x09], 1))
        material.set('shinines', 1.0 - get_parameter(corona[0x0F], 2))
        material.set('glossines', get_parameter(corona[0x3B], 2))
        material.set('metallic', get_parameter(corona[0x56], 2))
        material.set('refraction', get_parameter(corona[0x1B], 2))
        material.set('opacity', get_parameter(corona[0x36], 2))
        if (bitmap is not None):
            material.set('bitmap', bitmap)
        if (shinmap is not None):
            material.set('shinmap', shinmap)
        if (specmap is not None):
            material.set('glossmap', specmap)
        if (normal and len(normal) > 0):
            values = normal[0].children
            material.set('strength', get_parameter(values[0x03], 2))
            refs = get_references(normal[0])
            if refs:
                normalmap = get_bitmap(refs[0])
                if (normalmap is not None):
                    material.set('normalmap', normalmap)
    except Exception as exc:
        note("Material", "CoronaPhysicalMtl could not be read: %s" % exc)
    return material


def get_legacy_material(mtl):
    material = None
    try:
        if (len(mtl) > 1):
            colors = mtl[0]
            texmap = mtl[1]
            material = Material()
            color = colors.children
            parameter = get_reference(texmap)
            bitmap = parameter.get(3)
            material.set('ambient', color[2].get_first(0x102).data)
            material.set('diffuse', color[3].get_first(0x102).data)
            material.set('specular', color[4].get_first(0x102).data)
            material.set('glossines', get_float(color[5].get_first(0x100).data)[0])
            material.set('shinines', 1.0 - get_float(color[6].get_first(0x100).data)[0])
            material.set('opacity', 1.0 - get_float(color[7].get_first(0x100).data)[0])
            if (bitmap is not None):
                texchunk = bitmap.get_first(0x5010)
                if texchunk:
                    namechunk = texchunk.get_first(0x1230)
                    if namechunk:
                        material.set('bitmap', namechunk.data)
    except:
        pass
    return material


LEGACY_PARAMBLOCK = 0x0008  # IParamBlock (pre-ParamBlock2)
LEGACY_BITMAP = 0x0240  # Bitmap texture
LEGACY_TEXMAPS = 0x1200  # StdMtl Texmaps container

# StdMtl Texmaps slots: keyed reference 2 * slot + 1 is the map, 2 * slot
# its amount controller. Bit ``slot`` of chunk 0x5003 switches a map on;
# chunk 0x5100 + slot caches the amount and is saved only when it is not 1.0.
TEXMAP_DIFFUSE = 1
TEXMAP_GLOSS = 3
TEXMAP_OPACITY = 6
TEXMAP_BUMP = 8
TEXMAP_ENABLED = 0x5003
TEXMAP_AMOUNT = 0x5100


def get_paramblock_values(pblock):
    """Return {index: value} from a legacy IParamBlock's inline values.

    Each parameter is a 0x0002 container holding its index (0x0003) and one
    inline value: float 0x0100, int 0x0101, or Point3/colour 0x0102.
    Parameters driven by a controller carry no inline value and are omitted.
    """
    values = {}
    if pblock is None:
        return values
    for entry in pblock.children:
        if entry.types != 0x0002 or not getattr(entry, "children", None):
            continue
        index_chunk = entry.get_first(0x0003)
        if index_chunk is None or len(index_chunk.data) < 4:
            continue
        index = struct.unpack_from("<i", index_chunk.data)[0]
        for child in entry.children:
            data = child.data
            if child.types == 0x0100 and isinstance(data, bytes) and len(data) >= 4:
                values[index] = struct.unpack_from("<f", data)[0]
            elif child.types == 0x0101 and isinstance(data, bytes) and len(data) >= 4:
                values[index] = struct.unpack_from("<i", data)[0]
            elif child.types == 0x0102 and isinstance(data, tuple) and len(data) >= 3:
                values[index] = tuple(data[:3])
    return values


def get_legacy_bitmap_path(bitmap):
    """Return the stored file path of a Bitmap texmap, legacy or ParamBlock2."""
    if bitmap is None:
        return None
    if get_guid(bitmap) == LEGACY_BITMAP:
        info = bitmap.get_first(0x5010)
        name = info.get_first(0x1230) if info is not None else None
        if name is not None and isinstance(name.data, str) and name.data:
            return name.data
    try:
        return get_bitmap(bitmap)
    except Exception:
        return None


def texmap_info(texmap):
    """Follow RGB Tint and Normal Bump to their Bitmap; decode a Checker."""
    return max_texmaps.resolve(texmap, get_guid, get_super_id, get_references, get_paramblock_values)


def texmap_path(info):
    """Stored file path of the Bitmap a TexmapInfo leads to, or None."""
    if info is None or info.bitmap is None:
        return None
    return get_legacy_bitmap_path(info.bitmap)


def set_texmap_extras(material, info):
    """Keep a diffuse slot's tint or checker on the material; return ``info``."""
    if info is not None:
        material.set('tint', info.tint)
        material.set('checker', info.checker)
    return info


def set_placement(material, key, info):
    """Keep the placement of the Bitmap behind map ``key`` as ``key + '_placement'``."""
    placement = info.placement if info is not None else None
    if placement is not None and texmap_path(info) is not None:
        material.set(key + '_placement', placement)


def apply_placement(shader, material, key, image_node, obj=None):
    """Map ``image_node`` through the placement kept for ``key``.

    A map channel other than 1 is used by name when ``obj`` has it.
    """
    placement = material.get(key + '_placement')
    if placement is None:
        return
    uv_map = ""
    if placement.channel != 1:
        name = uv_map_name(placement.channel)
        layers = getattr(getattr(obj, 'data', None), 'uv_layers', None)
        if layers is not None and name in layers:
            uv_map = name
        else:
            note("Texmap", "map channel %d of %s is missing; channel 1 used" % (placement.channel, key))
    max_texmaps.add_placement(shader.material.node_tree, image_node, placement, uv_map)


def get_texmap_slot(texmaps, slot):
    """Return the map in a StdMtl Texmaps slot, or None when it is empty or off."""
    if texmaps is None or get_guid(texmaps) != LEGACY_TEXMAPS:
        return None
    mask = texmaps.get_first(TEXMAP_ENABLED)
    if mask is not None and isinstance(mask.data, bytes) and len(mask.data) >= 4:
        if not (struct.unpack_from("<I", mask.data)[0] >> slot) & 1:
            return None
    return get_reference(texmaps).get(2 * slot + 1)


def get_texmap_amount(texmaps, slot):
    """The amount of a StdMtl Texmaps slot (1.0 = 100%)."""
    chunk = texmaps.get_first(TEXMAP_AMOUNT + slot) if texmaps is not None else None
    if chunk is not None and isinstance(chunk.data, bytes) and len(chunk.data) == 4:
        value = struct.unpack("<f", chunk.data)[0]
        if math.isfinite(value):
            return value
    return 1.0


def set_bump(material, texmaps):
    """Keep the bump slot: a Normal Bump as a normal map, a Bitmap as a height map.

    3ds Max scales both by the slot amount.
    """
    info = texmap_info(get_texmap_slot(texmaps, TEXMAP_BUMP))
    path = texmap_path(info)
    if path is None:
        if info is not None and info.checker is not None:
            note("Material", "a Checker in the bump slot is not reproduced")
        return
    amount = get_texmap_amount(texmaps, TEXMAP_BUMP)
    if info.normal_strength is not None:
        key = 'normalmap'
        material.set('strength', info.normal_strength * amount)
    else:
        key = 'bumpmap'
        material.set('bump_amount', amount)
    material.set(key, path)
    set_placement(material, key, info)


def get_legacy_standard_material(refs):
    """Decode a 3ds Max 2-4 Standard material: IParamBlock + Texmaps.

    ParamBlock indices: 0 ambient, 1 diffuse, 2 specular, 3 shininess,
    4 shininess strength, 5 self-illumination, 6 opacity, 10 IOR.
    """
    values = get_paramblock_values(refs[0])
    texmaps = refs[1] if len(refs) > 1 else None
    material = Material()
    diffuse = values.get(1)
    material.set('ambient', values.get(0))
    material.set('diffuse', diffuse)
    material.set('specular', values.get(2))
    material.set('shinines', values.get(3))
    strength = values.get(4)
    if strength is not None:
        material.set('glossines', min(max(strength, 0.0), 1.0))
    opacity = values.get(6)
    if opacity is not None:
        material.set('opacity', min(max(opacity, 0.0), 1.0))
    self_illum = values.get(5)
    if self_illum and diffuse is not None and isinstance(self_illum, float):
        material.set('emissive', tuple(c * self_illum for c in diffuse))
    ior = values.get(10)
    if ior is not None and ior > 0.0:
        material.set('refraction', ior)
    diffuse = set_texmap_extras(material, texmap_info(get_texmap_slot(texmaps, TEXMAP_DIFFUSE)))
    bitmap = texmap_path(diffuse)
    if bitmap:
        material.set('bitmap', bitmap)
        set_placement(material, 'bitmap', diffuse)
    trans = texmap_info(get_texmap_slot(texmaps, TEXMAP_OPACITY))
    transmap = texmap_path(trans)
    if transmap:
        material.set('transmap', transmap)
        set_placement(material, 'transmap', trans)
    set_bump(material, texmaps)
    return material


def get_arch_material(ad):
    material = Material()
    try:
        material.set('diffuse', get_rgb(ad, 0x1A))
        material.set('specular', get_color(ad, 0x05))
        material.set('shinines', get_value(ad, 0x0B))
    except:
        pass
    return material


def get_multi_material_ids(parameter_block, count):
    if parameter_block is None:
        return list(range(count))

    for chunk in parameter_block.children:
        if chunk.types == 0x000A:
            header_size = 11
        elif chunk.types == 0x000E:
            header_size = 15
        else:
            continue
        if not isinstance(chunk.data, bytes) or len(chunk.data) < header_size + 4:
            continue

        _, parameter_type = struct.unpack_from("<HH", chunk.data)
        if parameter_type != 0x0801:
            continue
        stored_count = struct.unpack_from("<I", chunk.data, header_size)[0]
        if stored_count != count:
            continue

        offset = header_size + 4
        material_ids = []
        for _ in range(stored_count):
            if offset + 5 > len(chunk.data):
                material_ids = []
                break
            material_id = struct.unpack_from("<i", chunk.data, offset + 1)[0]
            if material_id <= 0:
                material_ids = []
                break
            material_ids.append(material_id - 1)
            offset += 5
        if material_ids:
            return material_ids

    return list(range(count))


class MaterialSlotMap(dict):
    """Material-ID to slot mapping; ``cycle`` is set for dense ID tables."""

    cycle = None


def remap_material_indices(indices, slot_map):
    indices = np.asarray(indices, dtype=np.int32)
    if not len(indices) or not slot_map:
        return indices

    fallback = slot_map.get(0, min(slot_map.values()))
    remapped = np.full(indices.shape, fallback, dtype=np.int32)
    missing = []
    cycle = getattr(slot_map, "cycle", None)
    for material_id in np.unique(indices):
        slot = slot_map.get(int(material_id))
        if slot is None and cycle:
            # Dense Multi/Sub materials repeat: face ID n uses sub-material
            # n modulo the sub-material count.
            slot = slot_map.get(int(material_id) % cycle)
        if slot is None:
            missing.append(int(material_id))
        else:
            remapped[indices == material_id] = slot
    if missing:
        note(
            "Material",
            "no Multi/Sub material for face IDs %s"
            % ", ".join(str(material_id + 1) for material_id in missing),
        )
    return remapped


def adjust_multi_material(resolver, obj, mat):
    references = get_references(mat)
    parameter_block = references[0] if references and get_guid(references[0]) == 0x82 else None
    count_chunk = mat.get_first(0x4002)
    if (
        count_chunk is None
        or not isinstance(count_chunk.data, bytes)
        or len(count_chunk.data) < 4
    ):
        count = len(references) - (1 if parameter_block is not None else 0)
    else:
        count = struct.unpack_from("<I", count_chunk.data)[0]

    submaterials = references[1:] if parameter_block is not None else references
    material_ids = get_multi_material_ids(parameter_block, count)
    slot_map = MaterialSlotMap()
    if count and material_ids == list(range(count)):
        slot_map.cycle = count
    for index in range(count):
        material_id = material_ids[index]
        submaterial = submaterials[index] if index < len(submaterials) else None
        before = len(obj.data.materials)
        nested_map = (
            adjust_material(resolver, obj, submaterial)
            if submaterial is not None
            else None
        )
        if len(obj.data.materials) == before:
            placeholder_name = "BlenderMax Missing Material %d" % (material_id + 1)
            placeholder = bpy.data.materials.get(placeholder_name)
            if placeholder is None:
                placeholder = bpy.data.materials.new(placeholder_name)
            obj.data.materials.append(placeholder)
        slot = (
            nested_map.get(material_id, before)
            if isinstance(nested_map, dict)
            else before
        )
        slot_map.setdefault(material_id, slot)
    return slot_map


def remember_slot_map(obj, slot_map):
    """Keep a Multi/Sub-Object slot map for modifiers that set material IDs."""
    if obj is not None and isinstance(slot_map, dict):
        material_slot_maps[obj.as_pointer()] = slot_map
    return slot_map


def adjust_material(resolver, obj, mat, name=None, fallback_maps=None, depth=0):
    """Decode ``mat`` and append it to ``obj``.

    ``name`` replaces the material's own name and ``fallback_maps`` fills
    texture keys it leaves empty; both come from a scripted wrapper.
    """
    material = mtl_id = mtl_name = None
    if (mat is not None):
        uid = get_guid(mat)
        if (uid == 0x0002):  # Standard
            mtl_id = mat.get_first(0x4000)
            refs = get_references(mat)
            if refs and get_guid(refs[0]) == LEGACY_PARAMBLOCK:
                material = get_legacy_standard_material(refs)
            else:
                material = get_standard_material(refs)
        elif (uid == 0x0006):  # Legacy
            mtl_id = mat.get_first(0x4000)
            refs = get_references(mat)
            material = get_legacy_material(refs)
        elif (uid == VRAY_MTL):  # VRayMtl
            mtl_id = mat.get_first(0x5431)
            refs = get_reference(mat)
            if refs:
                material = get_vray_material(refs)
        elif (uid == CORO_MTL):  # CoronaMtl
            mtl_id = mat.get_first(0x0FA0)
            refs = get_references(mat)
            material = get_corona_material(refs)
        elif (uid == PHYS_MTL):  # PhysicalMtl
            id_chunk = mat.get_first(0x100)
            mtl_name = id_chunk.get_first(0x4001).data
            refs = get_references(mat)
            material = get_physical_material(refs)
        elif (uid == RAYT_MTL):  # RaytraceMtl
            mtl_name = get_material_name(mat)
            refs = get_references(mat)
            material = get_raytrace_material(refs)
        elif (uid == SURF_MTL):  # StandardSurface
            mtl_name = get_material_name(mat)
            refs = get_references(mat)
            shaders = get_references(refs[0])
            material = get_standard_surface(shaders)
        elif (uid in {HAIR_MTL, SKIN_MTL}):  # CoronaSkinMtl
            mtl_id = mat.get_first(0x0FA0)
            refs = get_references(mat)
            material = get_skinhair_material(refs)
        elif (uid == COPHY_MTL):  # CoronaPhysicalMtl
            refs = get_references(mat)
            mtl_id = mat.get_first(0x0FA0)
            material = get_corophysical_material(refs)
        elif (uid == LAYER_MTL):  # CoronaLayeredMtl
            refs = get_references(mat)
            layers = get_reference(refs[0])
            mtl_id = mat.get_first(0x0FA0)
            for layer in layers.values():
                material = adjust_material(resolver, obj, layer)
        elif (uid in {SHEL_MTL, VTWO_MTL}):  # VRay2SidedMtl
            sides = get_references(mat)
            for side in sides:
                material = adjust_material(resolver, obj, side)
        elif (uid == ARCH_MTL):  # Arch
            mtl_name = get_material_name(mat)
            refs = get_references(mat)
            material = get_arch_material(refs[0])
        elif (uid == 0x0200):  # Multi/Sub-Object
            return adjust_multi_material(resolver, obj, mat)
        elif uid == max_xref.XREF_MATERIAL and depth < 4:
            return adjust_xref_material(resolver, obj, mat, name=name, depth=depth)
        elif depth < 4 and get_super_id(mat) == 0xC00 and get_scripted_delegate(mat) is not None:
            # Scripted materials (BM!, !Phoenix Material, ...) render through
            # the material in their first reference.
            maps = get_phoenix_maps(mat) if uid == PHOENIX_MTL else None
            return adjust_material(resolver, obj, get_scripted_delegate(mat),
                                   name=name or get_material_label(mat), fallback_maps=maps or fallback_maps,
                                   depth=depth + 1)
        if isinstance(material, Material):
            for key, path in (fallback_maps or {}).items():
                if material.get(key) is None:
                    material.set(key, path)
            if name is not None:
                mtl_name = name
        if (obj is not None) and isinstance(material, Material):
            if mtl_name is None:
                matname = mtl_id.children[0].data if mtl_id else get_cls_name(mat)
            else:
                matname = mtl_name
            # Make material name unique by appending bitmap name if available
            # This prevents multiple different materials with the same name from being treated as one
            texname = material.get('bitmap', None)
            if texname is not None:
                matname = f"{matname}_{PureWindowsPath(texname).stem}"
            objMaterial = bpy.data.materials.get(matname)
            if objMaterial is None:
                objMaterial = bpy.data.materials.new(matname)
            obj.data.materials.append(objMaterial)
            shader = PrincipledBSDFWrapper(objMaterial, is_readonly=False)
            max_texmaps.detach_tint(shader)
            shader.base_color = objMaterial.diffuse_color[:3] = material.get('diffuse', (0.8, 0.8, 0.8))
            shader.specular_tint = objMaterial.specular_color[:3] = material.get('specular', (1, 1, 1))
            shader.specular = objMaterial.specular_intensity = material.get('glossines', 0.5)
            shader.roughness = objMaterial.roughness = 1.0 - material.get('shinines', 0.6)
            shader.alpha = objMaterial.diffuse_color[3] = material.get('opacity', 1.0)
            shader.metallic = objMaterial.metallic = material.get('metallic', 0.0)
            shader.emission_color = material.get('emissive', (0.0, 0.0, 0.0))
            shader.ior = material.get('refraction', 1.45)
            texname = material.get('bitmap', None)
            shinmap = material.get('shinmap', None)
            glossmap = material.get('glossmap', None)
            transmap = material.get('transmap', None)
            normalmap = material.get('normalmap', None)
            has_base_image = False
            placed = []  # (Material key, image node) of each loaded map
            if (texname is not None):
                image = resolver.load(str(texname))
                if (image is not None):
                    if image.depth in {32, 16}:
                        image.alpha_mode = 'CHANNEL_PACKED'
                    shader.base_color_texture.image = image
                    has_base_image = True
                    placed.append(('bitmap', shader.base_color_texture.node_image))
            elif material.get('checker', None) is not None:
                max_texmaps.add_checker(shader, material.get('checker'))
            if (shinmap is not None):
                image = resolver.load(str(shinmap), data=True)
                if (image is not None):
                    shader.roughness_texture.image = image
            if (glossmap is not None):
                image = resolver.load(str(glossmap), data=True)
                if (image is not None):
                    shader.specular_tint_texture.image = image
                    placed.append(('glossmap', shader.specular_tint_texture.node_image))
            if (normalmap is not None):
                shader.normalmap_strength = material.get('strength', 0.8)
                image = resolver.load(str(normalmap), data=True)
                if (image is not None):
                    shader.normalmap_texture.image = image
                    placed.append(('normalmap', shader.normalmap_texture.node_image))
            bumpmap = material.get('bumpmap', None)
            if (bumpmap is not None):
                image = resolver.load(str(bumpmap), data=True)
                if (image is not None):
                    image_node = max_texmaps.add_bump(shader, image, material.get('bump_amount', 1.0))
                    placed.append(('bumpmap', image_node))
            if (transmap is not None):
                if (transmap == texname and shader.node_principled_bsdf.inputs[0].is_linked):
                    imgwrap = shader.base_color_texture.node_image
                    shader.material.node_tree.links.new(
                        imgwrap.outputs["Alpha"],
                        shader.node_principled_bsdf.inputs["Alpha"],
                    )
                else:
                    image = resolver.load(str(transmap), data=True)
                    if (image is not None):
                        shader.alpha_texture.image = image
                        placed.append(('transmap', shader.alpha_texture.node_image))
            if (transmap or shader.node_principled_bsdf.inputs["Alpha"].default_value < 1.0):
                shader.material.surface_render_method = 'DITHERED'
            tint = material.get('tint', None)
            if has_base_image and tint is not None and tint != max_texmaps.IDENTITY_TINT:
                max_texmaps.add_tint(shader, tint)
            for key, image_node in placed:
                apply_placement(shader, material, key, image_node, obj)


# Phoenix texture labels and the Material keys their paths fill.
PHOENIX_MAPS = {"diffuse": "bitmap", "normal": "normalmap", "gloss": "glossmap", "opacity": "transmap"}
IMAGE_SUFFIXES = (".tga", ".dds", ".bmp", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".psd")


def get_material_label(mat):
    """The name of a material: ``0x4000`` > ``0x4001``, or a top-level ``0x4001``."""
    holder = mat.get_first(0x4000)
    chunk = holder.get_first(0x4001) if holder is not None else mat.get_first(0x4001)
    name = getattr(chunk, 'data', None)
    return name if isinstance(name, str) and name else None


def get_scripted_delegate(mat):
    """The delegate of a scripted material: a material in its first reference."""
    refs = get_references(mat)
    delegate = refs[0] if refs else None
    if delegate is None or delegate is mat or get_super_id(delegate) != 0xC00:
        return None
    return delegate


def get_string_parameters(pblock):
    """(ID, text) of the string parameters in a ParamBlock2's 0x000A records.

    A record is the u16 parameter ID, u32 type (8 string, 9 filename),
    four bytes, a 0x40 tag, a u32 byte count and the NUL-ended text.
    """
    strings = []
    for chunk in getattr(pblock, 'children', None) or ():
        raw = getattr(chunk, 'raw_data', None)
        if chunk.types != 0x000A or not isinstance(raw, bytes) or len(raw) < 15:
            continue
        index, kind = struct.unpack_from('<HI', raw)
        if kind in {8, 9} and raw[10] == 0x40:
            size = struct.unpack_from('<I', raw, 11)[0]
            text = raw[15:15 + size].split(b'\x00', 1)[0].decode('cp1252', errors='replace')
            strings.append((index, text))
    return strings


def get_phoenix_maps(mat):
    """Texture paths of a Halo Wars Phoenix material, keyed like Material.

    Its parameter block lists a label ("diffuse", "Normal", "Gloss", ...)
    before each texture path; parameter IDs differ between versions.
    """
    refs = get_references(mat)
    maps = {}
    label = None
    for index, text in get_string_parameters(refs[1] if len(refs) > 1 else None):
        if text.casefold().endswith(IMAGE_SUFFIXES):
            key = PHOENIX_MAPS.get(label)
            if key is not None and key not in maps:
                maps[key] = text
        elif text:
            label = text.casefold()
    return maps


def get_bezier_floats(pos, default=0.0):
    """X, Y, Z cached values of an XYZ controller's float sub-controllers.

    A missing component, or one without a saved value, keeps ``default``.
    """
    refs = list(get_references(pos))[:3]
    refs += [None] * (3 - len(refs))
    return [static_float_value(ref, default, get_guid, get_references) for ref in refs]


def get_position(pos):
    position = mathutils.Vector()
    if (pos):
        uid = get_guid(pos)
        if (uid == MATRIX_POS):  # Position XYZ
            position = mathutils.Vector(get_bezier_floats(pos))
        elif (uid == 0x2008):  # Bezier Position
            position = mathutils.Vector(pos.get_first(0x2503).data)
        elif (uid == 0x442312):  # TCB Position
            position = mathutils.Vector(pos.get_first(0x2503).data)
        elif (uid == 0x4B4B1002):  # Position List
            refs = get_references(pos)
            if (len(refs) >= 3):
                return get_position(refs[0])
    return position


def get_rotation(pos):
    rotation = mathutils.Quaternion()
    if (pos):
        uid = get_guid(pos)
        if (uid == 0x2012):  # Euler XYZ
            rot = get_bezier_floats(pos)
            order = euler_order(pos)
            if not 0 <= order < len(EULER_ORDERS):
                note("Controller", "unknown Euler axis order %d; using XYZ" % order)
            if len(rot) >= 3:
                rotation = euler_quaternion(rot[:3], order)
        elif (uid == 0x442313):  # TCB Rotation
            rot = pos.get_first(0x2504).data
            rotation = max_quaternion(rot)
        elif (uid == MATRIX_ROT):  # Rotation Wire
            return get_rotation(get_references(pos)[0])
        elif (uid == 0x4B4B1003):  # Rotation List
            refs = get_references(pos)
            if (len(refs) > 3):
                return get_rotation(refs[0])
    return rotation


def get_scale(pos):
    scale = mathutils.Vector((1.0, 1.0, 1.0))
    if (pos):
        uid = get_guid(pos)
        if (uid == MATRIX_SCL):  # ScaleXYZ
            pos = get_bezier_floats(pos, 1.0)
        elif (uid == 0x2010):  # Bezier Scale
            scl = pos.get_first(0x2501)
            if (scl is None):
                scl = pos.get_first(0x2505)
            pos = scl.data
        elif (uid == 0x442315):  # TCB Zoom
            scl = pos.get_first(0x2501)
            if (scl is None):
                scl = pos.get_first(0x2505)
            pos = scl.data
        elif (uid == 0x4B4B1004):  # Scale List
            refs = get_references(pos)
            if (len(refs) >= 3):
                return get_scale(refs[0])
        else:
            pos = (1.0, 1.0, 1.0)
        scale = mathutils.Vector(pos[:3])
    return scale


def get_scale_matrix(pos):
    values = (1.0, 1.0, 1.0)
    if pos:
        uid = get_guid(pos)
        if uid == MATRIX_SCL:
            values = get_bezier_floats(pos, 1.0)
        elif uid in {0x2010, 0x442315, 0x2004}:
            chunk = pos.get_first(0x2505) or pos.get_first(0x2501)
            if chunk is not None:
                values = chunk.data
        elif uid == 0x4B4B1004:
            refs = get_references(pos)
            if refs:
                return get_scale_matrix(refs[0])
    return max_scale_matrix(values)


def create_matrix(prc):
    uid = get_guid(prc)
    mtx = mathutils.Matrix.Identity(4)
    if (uid == 0x2005):  # Position/Rotation/Scale
        pos = get_position(get_references(prc)[0])
        rot = get_rotation(get_references(prc)[1])
        scl = get_scale_matrix(get_references(prc)[2])
        mtx = (
            mathutils.Matrix.Translation(pos)
            @ rot.to_matrix().to_4x4()
            @ scl
        )
    elif (uid == 0x9154):  # BipSlave Control
        biped = get_references(prc)[-1]
        if biped and (get_guid(biped) == BIPED_ANIM):
            ref = get_references(biped)
            scl = get_scale_matrix(get_references(ref[1])[0])
            rot = get_rotation(get_references(ref[2])[0])
            pos = get_position(get_references(ref[3])[0])
            mtx = (
                mathutils.Matrix.Translation(pos)
                @ rot.to_matrix().to_4x4()
                @ scl
            )
    elif (uid == 0x2006):  # Look At
        refs = get_references(prc)
        pos = get_position(refs[1]) if len(refs) > 1 else mathutils.Vector()
        scl = get_scale_matrix(refs[3]) if len(refs) > 3 else mathutils.Matrix.Identity(4)
        mtx = mathutils.Matrix.Translation(pos) @ scl
    return mtx


def get_matrix_mesh_material(node):
    refs = get_reference(node)
    if (refs):
        prs = refs.get(0, None)
        msh = refs.get(1, None)
        mat = refs.get(3, None)
        lyr = refs.get(6, None)
    else:
        refs = get_references(node)
        prs = refs[0] if len(refs) else None
        msh = refs[1] if len(refs) > 1 else None
        mat = refs[3] if len(refs) > 3 else None
        lyr = refs[6] if len(refs) > 6 else None
    return prs, msh, mat, lyr


def adjust_matrix(obj, node):
    mtx = create_matrix(node)
    obj.matrix_world = mtx @ obj.matrix_world.copy()
    return mtx


def sanitize_faces(mesh):
    """Drop faces Blender cannot represent and keep per-face data aligned.

    Faces with out-of-range or repeated vertex indices are removed together
    with their material ID, smoothing mask, and map-channel faces. Coincident faces,
    such as the opposite-facing copies used for double-sided walls, are kept:
    ``Mesh.validate()`` would delete them and leave the per-face arrays longer
    than the polygon list.
    """
    faces = mesh.faces
    face_count = len(faces)
    mesh.face_source = (face_count, np.arange(face_count))
    if not face_count:
        return 0
    vertex_count = np.asarray(mesh.verts).size // 3
    if isinstance(faces, np.ndarray) and faces.ndim == 2:
        keep = (
            (faces < vertex_count).all(axis=1)
            & (faces[:, 0] != faces[:, 1])
            & (faces[:, 1] != faces[:, 2])
            & (faces[:, 0] != faces[:, 2])
        )
    else:
        keep = np.fromiter(
            (
                len(face) >= 3
                and len(set(face)) == len(face)
                and all(0 <= index < vertex_count for index in face)
                for face in faces
            ),
            dtype=np.bool_,
            count=face_count,
        )
    removed = face_count - int(keep.sum())
    if not removed:
        return 0

    def filtered(values):
        if len(values) != face_count:
            return values
        if isinstance(values, np.ndarray):
            return values[keep]
        return [value for value, kept in zip(values, keep) if kept]

    mesh.face_source = (face_count, np.flatnonzero(keep))
    mesh.faces = filtered(faces)
    mesh.mats = filtered(mesh.mats)
    mesh.smoothing = filtered(mesh.smoothing)
    mesh.maps = {
        channel: (coords, filtered(faces))
        for channel, (coords, faces) in mesh.maps.items()
    }
    return removed


def draw_shape(name, mesh, faces):
    vertices = np.asarray(mesh.verts, dtype=np.float32).reshape(-1, 3)
    counts = np.fromiter((len(face) for face in faces), dtype=np.int32, count=len(faces))
    looplines = int(counts.sum())
    loopstart = np.empty(len(faces), dtype=np.int32)
    if len(loopstart):
        loopstart[0] = 0
        np.cumsum(counts[:-1], out=loopstart[1:])
    indices = (
        np.concatenate([np.asarray(face, dtype=np.int32) for face in faces])
        if looplines
        else np.empty(0, dtype=np.int32)
    )
    shape = bpy.data.meshes.new(name)
    shape.vertices.add(len(vertices))
    shape.loops.add(looplines)
    shape.polygons.add(len(faces))
    if len(vertices):
        # A mesh without vertices has no position attribute in Blender 5.
        shape.attributes["position"].data.foreach_set("vector", vertices.ravel())
    shape.polygons.foreach_set("loop_start", loopstart)
    shape.polygons.foreach_set("loop_total", counts)
    shape.loops.foreach_set("vertex_index", indices)
    return shape


def apply_smoothing_groups(shape, smoothing_groups):
    groups = np.asarray(smoothing_groups, dtype=np.uint32).reshape(-1)
    if not len(groups):
        return shape
    if len(groups) != len(shape.polygons):
        note(
            "Smoothing",
            "%d smoothing groups for %d polygons; smoothing skipped"
            % (len(groups), len(shape.polygons)),
        )
        return shape

    existing = shape.attributes.get("max_smoothing_group")
    if existing is not None:
        shape.attributes.remove(existing)
    attribute = shape.attributes.new(
        name="max_smoothing_group",
        type='INT',
        domain='FACE',
    )
    attribute.data.foreach_set("value", groups.view(np.int32))
    shape.polygons.foreach_set("use_smooth", groups != 0)
    shape.update(calc_edges=True)

    edge_groups = {}
    for polygon, group in zip(shape.polygons, groups):
        vertices = tuple(polygon.vertices)
        for index, first in enumerate(vertices):
            second = vertices[(index + 1) % len(vertices)]
            edge = (min(first, second), max(first, second))
            edge_groups.setdefault(edge, []).append(int(group))

    sharp_edges = set()
    for edge, adjacent in edge_groups.items():
        for first_index, first_group in enumerate(adjacent):
            if any(
                first_group == 0
                or second_group == 0
                or not (first_group & second_group)
                for second_group in adjacent[first_index + 1:]
            ):
                sharp_edges.add(edge)
                break

    edge_sharp = np.fromiter(
        (
            (min(edge.vertices), max(edge.vertices)) in sharp_edges
            for edge in shape.edges
        ),
        dtype=np.bool_,
        count=len(shape.edges),
    )
    shape.edges.foreach_set("use_edge_sharp", edge_sharp)
    return shape


MAP_ALPHA = -2
MAP_ILLUM = -1
MAP_COLOR = 0


def uv_map_name(channel):
    """Blender layer name for a positive MAX map channel."""
    return "UVMap" if channel == 1 else "UVMap_%d" % channel


def map_draw_order(channel):
    # Channel 1 first so it becomes the active and rendered UV map; alpha
    # before color so it can fill the color attribute's alpha component.
    if channel > 0:
        return (0, channel)
    return (1, {MAP_ALPHA: 0, MAP_COLOR: 1, MAP_ILLUM: 2}.get(channel, 3))


def map_corner_values(coords, faces, polygon_sizes):
    """Return one XYZ row per mesh corner, or a reason the channel does not fit."""
    points = np.asarray(coords, dtype=np.float32)
    if points.size % 3:
        return None, "coordinate buffer is not XYZ triples"
    points = points.reshape(-1, 3)
    if len(faces) != len(polygon_sizes):
        return None, "%d map faces for %d polygons" % (len(faces), len(polygon_sizes))
    if isinstance(faces, np.ndarray) and faces.ndim == 2:
        if (polygon_sizes != faces.shape[1]).any():
            return None, "map faces have a different corner count"
        corners = faces.reshape(-1).astype(np.int64)
    else:
        if any(len(face) != size for face, size in zip(faces, polygon_sizes)):
            return None, "map faces have a different corner count"
        corners = (
            np.concatenate([np.asarray(face, dtype=np.int64) for face in faces])
            if len(faces)
            else np.empty(0, dtype=np.int64)
        )
    if corners.size and (corners.min() < 0 or corners.max() >= len(points)):
        return None, "map face refers past %d map vertices" % len(points)
    values = points[corners]
    if not np.isfinite(values).all():
        return None, "non-finite map coordinates"
    return values, None


def draw_map(shape, channel, values, alpha=None):
    """Write one map channel's per-corner values to Blender mesh data.

    Channel 1 and up become UV maps (W, when used, in ``<name>_W``); vertex
    color (0) and illumination (-1) become float color attributes holding the
    saved values unchanged, and alpha (-2) the ``max_vertex_alpha`` attribute.
    Returns a short description of what was skipped, or None.
    """
    if channel == MAP_ALPHA:
        layer = shape.attributes.new(name="max_vertex_alpha", type='FLOAT', domain='CORNER')
        layer.data.foreach_set("value", values[:, 0])
        return None
    if channel in (MAP_COLOR, MAP_ILLUM):
        rgba = np.ones((len(values), 4), dtype=np.float32)
        rgba[:, :3] = values
        if channel == MAP_COLOR and alpha is not None:
            rgba[:, 3] = alpha
        name = "Color" if channel == MAP_COLOR else "Illumination"
        layer = shape.color_attributes.new(name=name, type='FLOAT_COLOR', domain='CORNER')
        layer.data.foreach_set("color", rgba.ravel())
        if channel == MAP_COLOR:
            shape.color_attributes.active_color = layer
            shape.color_attributes.render_color_index = shape.color_attributes.find(name)
        return None
    if channel < 0:
        return "hidden map channel %d is not imported" % channel
    name = uv_map_name(channel)
    try:
        layer = shape.uv_layers.new(name=name, do_init=False)
    except RuntimeError:
        layer = None
    if layer is None:
        # Blender caps UV maps at eight; keep the rest as plain corner data.
        attribute = shape.attributes.new(name=name, type='FLOAT_VECTOR', domain='CORNER')
        attribute.data.foreach_set("vector", values.ravel())
        return "map channel %d stored as a corner vector attribute (UV map limit)" % channel
    layer.data.foreach_set("uv", values[:, :2].ravel())
    if values[:, 2].any():
        depth = shape.attributes.new(name=name + "_W", type='FLOAT', domain='CORNER')
        depth.data.foreach_set("value", values[:, 2])
    return None


def draw_maps(shape, maps, meshname):
    polygon_sizes = np.empty(len(shape.polygons), dtype=np.int32)
    shape.polygons.foreach_get("loop_total", polygon_sizes)
    alpha = None
    for channel in sorted(maps, key=map_draw_order):
        coords, faces = maps[channel]
        values, problem = map_corner_values(coords, faces, polygon_sizes)
        if values is None:
            note("Map", "skipped map channel %d: %s" % (channel, problem))
            continue
        problem = draw_map(shape, channel, values, alpha)
        if channel == MAP_ALPHA:
            alpha = values[:, 0]
        if problem:
            note("Map", problem)
    return shape


def channel_one_layer(mesh):
    """The UV map that holds MAX map channel 1, created when missing."""
    layer = mesh.uv_layers.get("UVMap")
    if layer is None:
        layer = mesh.uv_layers.new(name="UVMap")
    if layer is not None:
        mesh.uv_layers.active = layer
        layer.active_render = True
    return layer


def create_shape(context, settings, node, mesh, mat):
    meshname = ""
    filename, obtypes, search, resolver = settings
    name = node.get_first(0x0962)
    if name is not None:
        meshname = name.data
    removed = sanitize_faces(mesh)
    if removed:
        note("Mesh", "removed %d degenerate faces" % removed)
    meshobject = draw_shape(meshname, mesh, mesh.faces)
    face_sources[meshobject.as_pointer()] = mesh.face_source
    if ('UV' in obtypes and mesh.maps):
        draw_maps(meshobject, mesh.maps, meshname)
    meshobject.update(calc_edges=True)
    apply_smoothing_groups(meshobject, mesh.smoothing)
    meshobject.update()
    obj = bpy.data.objects.new(meshname, meshobject)
    context.view_layer.active_layer_collection.collection.objects.link(obj)
    if ('MATERIAL' in obtypes):
        material_slot_map = remember_slot_map(obj, adjust_material(resolver, obj, mat))
        if (len(mesh.mats) > 0):
            try:
                material_indices = (
                    remap_material_indices(mesh.mats, material_slot_map)
                    if isinstance(material_slot_map, dict)
                    else mesh.mats
                )
                obj.data.polygons.foreach_set("material_index", material_indices)
            except Exception as exc:
                note("Material", "material IDs not applied: %s" % exc)
    object_list.append(obj)
    return object_list


def create_dummy_object(context, node, uid):
    dummy = bpy.data.objects.new(get_node_name(node), None)
    dummy.empty_display_type = 'SINGLE_ARROW' if uid == BIPED_OBJ else 'PLAIN_AXES'
    if uid in {BONE_OBJECT, LEGACY_BONE}:
        dummy["max_bone"] = True
    context.view_layer.active_layer_collection.collection.objects.link(dummy)
    return dummy


# Built-in primitives, left out on purpose when 'PRIMITIVE' is not imported.
PRIMITIVE_CLASSES = {0x10, 0x11, 0x12, 0x14, 0x19, 0x20, CONE, PLANE, GEOSPHERE, CAPSULE, TUBE}


def create_placeholder_object(context, node, msh):
    """An empty for a geometry class whose data is not decoded."""
    name = get_cls_name(msh).strip("'")
    note("Object", "%s imported as an empty" % name)
    placeholder = create_dummy_object(context, node, get_guid(msh))
    placeholder["max_class"] = name
    return placeholder


def create_camera_object(context, node, source, uid):
    name = get_node_name(node)
    obj = bpy.data.objects.new(name, max_scene_objects.create_camera(name))
    context.view_layer.active_layer_collection.collection.objects.link(obj)
    camera_sources[obj.name] = (source, uid)
    return obj


def create_light_object(context, node, source, uid):
    name = get_node_name(node)
    light = max_scene_objects.create_light(name, source, uid)
    obj = bpy.data.objects.new(name, light)
    context.view_layer.active_layer_collection.collection.objects.link(obj)
    return obj


def create_shape_object(context, node, source, uid):
    name = get_node_name(node)
    try:
        data = max_scene_objects.create_shape_data(name, source, uid)
    except (ValueError, TypeError, IndexError) as exc:
        note("Shape", "skipped: %s" % exc)
        return []
    obj = bpy.data.objects.new(name, data)
    context.view_layer.active_layer_collection.collection.objects.link(obj)
    return [obj]


def _chunk_int(chunk):
    data = chunk.data if chunk is not None else None
    if isinstance(data, bytes) and len(data) == 4:
        return struct.unpack("<i", data)[0]
    return None


def _read_map(channel, read_coords, coords_chunk, read_faces, faces_chunk):
    try:
        return read_coords(coords_chunk), read_faces(faces_chunk)
    except (struct.error, ValueError, TypeError) as exc:
        note("Map", "unreadable map channel %d: %s" % (channel, exc))
        return None


def read_mesh_map_channels(meshchunk, face_count):
    """Map channels of an Editable Mesh geometry chunk (0x08FE).

    Layouts seen across the Max 3-era ONI and Max 5-2013 corpora:

    * 0x0916/0x0918 hold channel 1 and 0x0938/0x0942 channel 0 (vertex
      color). Their face chunks may omit the leading count.
    * 0x0956 holds the number of channels. Each further channel is a
      0x2398 (support flag), 0x2394 (vertices), 0x2396 (faces) group.
      Newer files open every group with 0x0959 holding its channel number,
      channels 0 and 1 included.
    * Max 5-7 files write no 0x0959; their single extra group always sits
      at 0x0956 - 1 (0x0958 then holds 0x0956 - 3). Unnumbered groups are
      therefore numbered so the last one is channel 0x0956 - 1.

    0x0924 follows the channel 1 chunks but is not a channel number.
    """
    def read_faces(chunk):
        return get_uvw_coords(chunk, face_count)

    maps = {}
    children = meshchunk.children
    for channel, coords_type, faces_type in ((1, 0x0916, 0x0918), (MAP_COLOR, 0x0938, 0x0942)):
        coords = meshchunk.get_first(coords_type)
        faces = meshchunk.get_first(faces_type)
        if coords is not None and faces is not None:
            entry = _read_map(channel, get_point_array, coords.data, read_faces, faces)
            if entry is not None:
                maps[channel] = entry

    groups = []  # [channel number or None, vertices chunk, faces chunk]
    for chunk in children:
        if chunk.types == 0x0959:
            groups.append([_chunk_int(chunk), None, None])
        elif chunk.types in (0x2398, 0x2394):
            # Without 0x0959, a group starts at its support flag or vertices.
            if not groups or groups[-1][1] is not None:
                groups.append([None, None, None])
            if chunk.types == 0x2394:
                groups[-1][1] = chunk
        elif chunk.types == 0x2396 and groups:
            groups[-1][2] = chunk
    channel_count = _chunk_int(meshchunk.get_first(0x0956))
    unnumbered = [group for group in groups if group[0] is None]
    if unnumbered:
        if channel_count is None or channel_count - len(unnumbered) < 0:
            note("Map", "%d map channel groups without a channel number" % len(unnumbered))
        else:
            first = channel_count - len(unnumbered)
            for offset, group in enumerate(unnumbered):
                group[0] = first + offset
    for channel, coords, faces in groups:
        if channel is None or coords is None or faces is None:
            continue
        entry = _read_map(channel, get_point_array, coords.data, read_faces, faces)
        if entry is not None:
            maps[channel] = entry
    return maps


def read_poly_map_channels(polychunk):
    """Editable Poly map channels: 0x0124 channel, 0x0128 vertices, 0x012B faces."""
    maps = {}
    channel = coords = faces = None

    def flush():
        if channel is not None and coords is not None and faces is not None:
            entry = _read_map(channel, calc_point_float, coords.data, get_poly_data, faces)
            if entry is not None:
                maps[channel] = entry

    for chunk in polychunk.children:
        if chunk.types == 0x0124:
            flush()
            channel, coords, faces = _chunk_int(chunk), None, None
        elif chunk.types == 0x0128:
            coords = chunk
        elif chunk.types == 0x012B:
            faces = chunk
    flush()
    return maps


def create_editable_poly(context, settings, node, msh, mat):
    polychunk = msh.get_first(0x08FE)
    created = []
    if (polychunk):
        mesh = Mesh3d()
        mesh.maps = read_poly_map_channels(polychunk)
        for child in polychunk.children:
            if isinstance(child.data, tuple):
                created = create_shape(context, settings, node, mesh, mat)
            elif (child.types == 0x0100):
                mesh.verts = calc_point(child.data)
            elif (child.types == 0x0108):
                mesh.polys = get_poly_loops(child)
            elif (child.types == 0x010A):
                mesh.tris = get_tri_data(child)
            elif (child.types == 0x011A):
                mesh.points = calc_point_3d(child)
            elif (child.types == 0x0118):
                face, matid = get_face_chunks(child) 
                mesh.faces.append(face)
                mesh.mats.append(matid)
            elif (child.types == 0x0310):
                mesh.polys = get_poly_data(child)
        if (mesh.points is not None):
            mesh.set(mesh.points)
            created += create_shape(context, settings, node, mesh, mat)
        elif (mesh.faces is not None):
            created += create_shape(context, settings, node, mesh, mat)
        elif (mesh.tris is not None) and 'UV' not in settings[1]:
            created += create_shape(context, settings, node, mesh, mat)
    return created


def create_editable_mesh(context, settings, node, msh, mat):
    meshchunk = msh.get_first(0x08FE)
    created = []
    if (meshchunk):
        editmesh = Mesh3d()
        vertex_chunk = meshchunk.get_first(0x0914)
        faceid_chunk = meshchunk.get_first(0x0912)
        if (vertex_chunk and faceid_chunk):
            editmesh.verts = get_point_array(vertex_chunk.data)
            editmesh.faces, editmesh.mats, editmesh.smoothing = get_mesh_polys(
                faceid_chunk.data
            )
            editmesh.maps = read_mesh_map_channels(meshchunk, len(editmesh.faces))
            created += create_shape(context, settings, node, editmesh, mat)
    return created


def get_context_matrix(mod_app):
    """Column-vector ModContext matrix (object to modifier-context space)."""
    matrix = np.eye(4)
    chunk = mod_app.get_first(0x2510) if mod_app is not None else None
    if chunk is not None and isinstance(chunk.data, tuple) and len(chunk.data) >= 12:
        rows = np.asarray(chunk.data[:12], dtype=np.float64).reshape(4, 3)
        matrix[:3, :3] = rows[:3].T
        matrix[:3, 3] = rows[3]
    return matrix


def get_uvw_mapping(modifier, mod_app):
    """Decode a legacy UVW Map modifier into (settings, object-to-gizmo matrix)."""
    refs = get_references(modifier)
    if len(refs) < 2 or refs[1] is None or get_guid(refs[1]) != LEGACY_PARAMBLOCK:
        return None
    values = get_paramblock_values(refs[1])
    if PB_MAPTYPE not in values:
        return None
    mapping = UVWMapSettings.from_paramblock(values)
    if mapping.map_type not in SUPPORTED_MAP_TYPES or mapping.channel != 0:
        return None
    gizmo = np.array(create_matrix(refs[0])) if refs[0] is not None else np.eye(4)
    # 3ds Max 3+ UVW Maps pre-rotate the gizmo icon (A_PLUGIN1): 180 degrees
    # about Z for planar and box, 90 degrees for cylindrical.
    transform = object_to_gizmo(
        mapping,
        gizmo,
        get_context_matrix(mod_app),
        rotate_icon=True,
    )
    return mapping, transform


def get_unwrap_uvs(modifier):
    """Decode Unwrap UVW local data: (texture vertices (N, 3), faces (F, 3)).

    Both the 3ds Max 3 Unwrap UVW and UnwrapUVW+ classes store a full copy of
    the channel: 0x0100 vertex count, 0x0110 Point3 texture vertices,
    0x0230 face count, and 0x0240 three uint32 vertex indices per face.
    """
    chunks = [modifier.get_first(t) for t in (0x0100, 0x0110, 0x0230, 0x0240)]
    if any(c is None or not isinstance(c.data, bytes) for c in chunks):
        return None
    count_chunk, vertex_chunk, face_count_chunk, face_chunk = chunks
    if len(count_chunk.data) < 4 or len(face_count_chunk.data) < 4:
        return None
    count = struct.unpack_from("<I", count_chunk.data)[0]
    face_count = struct.unpack_from("<I", face_count_chunk.data)[0]
    if len(vertex_chunk.data) != count * 12 or len(face_chunk.data) != face_count * 12:
        note("Modifier", "inconsistent Unwrap UVW payload sizes")
        return None
    vertices = np.frombuffer(vertex_chunk.data, dtype="<f4").reshape(-1, 3)
    faces = np.frombuffer(face_chunk.data, dtype="<u4").reshape(-1, 3)
    if len(faces) and faces.max() >= count:
        note("Modifier", "Unwrap UVW face index out of range")
        return None
    return vertices, faces


def apply_unwrap(obj, unwrap):
    """Replace map channel 1 with Unwrap UVW coordinates.

    Unwrap faces pair with the incoming mesh's faces by index, so this only
    applies when the face count matches the base mesh and every polygon is a
    triangle. Returns True when applied.
    """
    mesh = obj.data
    source = face_sources.get(mesh.as_pointer())
    vertices, faces = unwrap
    if obj.type != 'MESH' or source is None or source[0] != len(faces):
        return False
    kept = source[1]
    loop_total = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get("loop_total", loop_total)
    if len(kept) != len(mesh.polygons) or (loop_total != 3).any():
        return False
    corners = faces[kept].reshape(-1)
    layer = channel_one_layer(mesh)
    if layer is None:
        return False
    layer.data.foreach_set("uv", vertices[corners, :2].astype(np.float32).ravel())
    return True


def _u32_array(chunk):
    if chunk is None or not isinstance(chunk.data, bytes) or len(chunk.data) % 4:
        return None
    return np.frombuffer(chunk.data, dtype="<u4")


def _u32(chunk):
    values = _u32_array(chunk)
    return int(values[0]) if values is not None and len(values) else None


def delete_sequence(count, deletions):
    """Indices of range(count) surviving deletion at each position in turn.

    Edit Mesh records deletions as positions in the list as it shrinks, so
    deleting [3, 3] from five items removes the original items 3 and 4.
    A Fenwick tree finds each position in O(log n), keeping large meshes
    linear in memory and fast. Returns None for an out-of-range position.
    """
    deletions = np.asarray(deletions, dtype=np.int64).ravel()
    if len(deletions) > count:
        return None
    if not len(deletions):
        return np.arange(count, dtype=np.int64)
    tree = np.ones(count + 1, dtype=np.int64)
    tree[0] = 0
    for index in range(1, count + 1):
        parent = index + (index & -index)
        if parent <= count:
            tree[parent] += tree[index]
    removed = np.zeros(count, dtype=np.bool_)
    remaining = count
    top = 1 << count.bit_length()
    for position in deletions.tolist():
        if position < 0 or position >= remaining:
            return None
        node, rank, step = 0, position + 1, top
        while step:
            candidate = node + step
            if candidate <= count and tree[candidate] < rank:
                node = candidate
                rank -= tree[candidate]
            step >>= 1
        removed[node] = True
        index = node + 1
        while index <= count:
            tree[index] -= 1
            index += index & -index
        remaining -= 1
    return np.flatnonzero(~removed)


def get_edit_mesh(mod_app, vertex_count, face_count):
    """Decode 3ds Max 3 Edit Mesh local data (ModApp 0x2512), or None.

    ``vertex_count`` and ``face_count`` describe the incoming mesh. The data
    is only decoded when its stored input counts match them, so corrupt or
    stale counts never size an allocation. Returns per-vertex offsets,
    surviving input vertices and faces, output faces in output vertex
    indices, and output smoothing groups.
    """
    local = mod_app.get_first(0x2512) if mod_app is not None else None
    delta = local.get_first(0x2765) if local is not None else None
    if delta is None:
        return None
    if any(child.types in EDIT_MESH_UNSUPPORTED for child in delta.children):
        return None
    if (
        _u32(delta.get_first(0x2820)) != vertex_count
        or _u32(delta.get_first(0x2810)) != face_count
    ):
        return None
    moves = local.get_first(0x2760)
    offsets = None
    if moves is not None:
        # One Point3 per input vertex. Shorter arrays occur but are not
        # understood (padding them with zero offsets was wrong for most
        # objects checked against exported geometry), so they are rejected.
        if not isinstance(moves.data, bytes) or len(moves.data) != vertex_count * 12:
            return None
        offsets = np.frombuffer(moves.data, dtype="<f4").reshape(-1, 3)
    vertex_deletes = _u32_array(delta.get_first(0x2790))
    face_deletes = _u32_array(delta.get_first(0x2800))
    alive_vertices = delete_sequence(
        vertex_count, [] if vertex_deletes is None else vertex_deletes.tolist()
    )
    alive_faces = delete_sequence(
        face_count, [] if face_deletes is None else face_deletes.tolist()
    )
    if alive_vertices is None or alive_faces is None:
        return None
    output_vertices = _u32(local.get_first(0x3000))
    if output_vertices is not None and output_vertices != len(alive_vertices):
        return None
    faces = _u32_array(delta.get_first(0x2780))
    if faces is not None:
        if len(faces) != len(alive_faces) * 3:
            return None
        faces = faces.reshape(-1, 3).astype(np.int64)
        if len(faces) and faces.max() >= len(alive_vertices):
            return None
    smoothing = _u32_array(delta.get_first(0x2840))
    if smoothing is not None and len(smoothing) != len(alive_faces):
        smoothing = None
    return {
        "vertex_count": vertex_count,
        "face_count": face_count,
        "offsets": offsets,
        "alive_vertices": alive_vertices,
        "alive_faces": alive_faces,
        "faces": faces,
        "smoothing": smoothing,
    }


CORNER_DATA_FIELDS = {
    'FLOAT': ("value", 1, np.float32),
    'INT': ("value", 1, np.int32),
    'FLOAT2': ("vector", 2, np.float32),
    'FLOAT_VECTOR': ("vector", 3, np.float32),
    'FLOAT_COLOR': ("color", 4, np.float32),
    'BYTE_COLOR': ("color", 4, np.float32),
}


def copy_corner_data(mesh, new, corner_loops):
    """Copy UV maps, color and other face-corner attributes to a rebuilt mesh.

    ``corner_loops`` gives, for each corner of ``new``, the source loop.
    UV maps are copied first and in order so channel 1 keeps index 0.
    """
    uv_names = [layer.name for layer in mesh.uv_layers]
    names = uv_names + [
        attribute.name for attribute in mesh.attributes
        if attribute.domain == 'CORNER'
        and not attribute.name.startswith(".")
        and attribute.name not in uv_names
    ]
    for name in names:
        attribute = mesh.attributes[name]
        field = CORNER_DATA_FIELDS.get(attribute.data_type)
        if field is None:
            continue
        key, width, dtype = field
        values = np.empty(len(mesh.loops) * width, dtype=dtype)
        attribute.data.foreach_get(key, values)
        target = new.attributes.new(name=name, type=attribute.data_type, domain='CORNER')
        target.data.foreach_set(key, values.reshape(-1, width)[corner_loops].ravel())
    if mesh.uv_layers.active is not None and mesh.uv_layers.active.name in new.uv_layers:
        new.uv_layers.active = new.uv_layers[mesh.uv_layers.active.name]
    active_color = mesh.color_attributes.active_color
    if active_color is not None and active_color.name in new.color_attributes:
        new.color_attributes.active_color = new.color_attributes[active_color.name]
    render = mesh.color_attributes.render_color_index
    if 0 <= render < len(mesh.color_attributes):
        found = new.color_attributes.find(mesh.color_attributes[render].name)
        if found >= 0:
            new.color_attributes.render_color_index = found


def apply_edit_mesh(obj, edit):
    """Rebuild obj's mesh as the Edit Mesh output. Returns True when applied.

    Output face i comes from surviving input face i: its material, UVs, and
    (unless the Edit Mesh stores new ones) smoothing groups are carried over.
    """
    mesh = obj.data
    source = face_sources.get(mesh.as_pointer()) if obj.type == 'MESH' else None
    if (
        source is None
        or source[0] != edit["face_count"]
        or len(mesh.vertices) != edit["vertex_count"]
    ):
        return False
    positions = np.empty(len(mesh.vertices) * 3, dtype=np.float64)
    mesh.vertices.foreach_get("co", positions)
    positions = positions.reshape(-1, 3)
    if edit["offsets"] is not None:
        positions = positions + edit["offsets"]
    alive_vertices = edit["alive_vertices"]
    remap = -np.ones(len(positions), dtype=np.int64)
    remap[alive_vertices] = np.arange(len(alive_vertices))

    loop_start = np.empty(len(mesh.polygons), dtype=np.int32)
    loop_total = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get("loop_start", loop_start)
    mesh.polygons.foreach_get("loop_total", loop_total)
    loop_vertices = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", loop_vertices)
    material_index = np.zeros(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get("material_index", material_index)
    groups = mesh.attributes.get("max_smoothing_group")
    old_smoothing = np.zeros(len(mesh.polygons), dtype=np.int32)
    if groups is not None and groups.domain == 'FACE':
        groups.data.foreach_get("value", old_smoothing)
    polygon_of = {int(face): index for index, face in enumerate(source[1])}

    faces, face_poly, corner_loops, smoothing, kept = [], [], [], [], []
    for out_index, in_face in enumerate(edit["alive_faces"]):
        poly = polygon_of.get(int(in_face))
        if poly is None:
            continue
        start, total = int(loop_start[poly]), int(loop_total[poly])
        loops = range(start, start + total)
        if edit["faces"] is not None:
            face = edit["faces"][out_index]
        else:
            face = remap[loop_vertices[start:start + total]]
            if (face < 0).any():
                return False
        if len(set(face.tolist())) != len(face):
            continue
        corners = []
        for vertex in face:
            match = next((loop for loop in loops if remap[loop_vertices[loop]] == vertex), None)
            corners.append(start if match is None else match)
        faces.append(face)
        kept.append(out_index)
        face_poly.append(poly)
        corner_loops.extend(corners)
        smoothing.append(
            int(edit["smoothing"][out_index]) if edit["smoothing"] is not None else int(old_smoothing[poly])
        )

    shape = Mesh3d()
    shape.verts = positions[alive_vertices].astype(np.float32).ravel()
    new = draw_shape(mesh.name, shape, faces)
    corner_loops = np.asarray(corner_loops, dtype=np.int64)
    copy_corner_data(mesh, new, corner_loops)
    for material in mesh.materials:
        new.materials.append(material)
    new.update(calc_edges=True)
    if len(face_poly):
        new.polygons.foreach_set("material_index", material_index[np.asarray(face_poly)])
    apply_smoothing_groups(new, np.asarray(smoothing, dtype=np.uint32))
    new.update()
    face_sources[new.as_pointer()] = (len(edit["alive_faces"]), np.asarray(kept, dtype=np.int64))
    edit_mesh_outputs.add(new.as_pointer())
    replace_mesh(obj, new)
    return True


def edit_poly_state(mesh):
    """A max_editpoly.PolyState of ``mesh``, whose vertices and faces are MAX's."""
    count = len(mesh.vertices)
    positions = np.empty(count * 3, dtype=np.float64)
    mesh.vertices.foreach_get("co", positions)
    loop_start = np.empty(len(mesh.polygons), dtype=np.int64)
    loop_total = np.empty(len(mesh.polygons), dtype=np.int64)
    mesh.polygons.foreach_get("loop_start", loop_start)
    mesh.polygons.foreach_get("loop_total", loop_total)
    loop_vertices = np.empty(len(mesh.loops), dtype=np.int64)
    mesh.loops.foreach_get("vertex_index", loop_vertices)
    materials = np.zeros(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get("material_index", materials)
    smoothing = np.zeros(len(mesh.polygons), dtype=np.int32)
    groups = mesh.attributes.get("max_smoothing_group")
    if groups is not None and groups.domain == 'FACE' and groups.data_type == 'INT':
        groups.data.foreach_get("value", smoothing)
    corners = [np.arange(start, start + total) for start, total in zip(loop_start, loop_total)]
    faces = [loop_vertices[corner] for corner in corners]
    state = max_editpoly.PolyState(positions, faces, corners, materials, smoothing.view(np.uint32))
    state.has_smoothing = groups is not None
    return state


def edit_poly_material_slot(obj):
    """Function mapping a 0-based MAX material ID to obj's material index."""
    slot_map = material_slot_maps.get(obj.as_pointer())

    def slot(material_id):
        if slot_map is None:
            # One material or none: every face already uses it.
            return 0 if len(obj.data.materials) <= 1 else None
        return int(remap_material_indices(np.array([material_id]), slot_map)[0])
    return slot


def apply_edit_poly(obj, mod_app, node_name, ordered=True, faces_ordered=None):
    """Replay an Edit Poly modifier's history on obj's mesh.

    ``ordered`` says the mesh still has MAX's vertex and face order, and
    ``faces_ordered`` (default: ``ordered``) its face order alone; with only
    face order, operations that select or move vertices are not replayed.
    Without either, only a history that changes nothing is accepted. Returns
    'APPLIED', 'FACES' (applied; only the face order is known to be MAX's),
    'REORDERED' (applied, but the output's element order is not known to be
    MAX's) or None when the modifier is left out.
    """
    if faces_ordered is None:
        faces_ordered = ordered
    kept_order = 'APPLIED' if ordered else 'FACES'
    mesh = obj.data
    source = face_sources.get(mesh.as_pointer())
    local = mod_app.get_first(max_editpoly.LOCAL_DATA) if mod_app is not None else None
    if local is None:
        return None
    try:
        history = max_editpoly.read_history(local)
        noop = history is not None and max_editpoly.is_noop(history, node_name)
    except ValueError as exc:
        note("Modifier", "Edit Poly not applied: %s" % exc)
        return None
    if history is None:
        return None
    if noop:
        # The output equals the input; it is MAX's only if MAX saw the same mesh.
        if not faces_ordered or source is None:
            return 'REORDERED'
        return 'REORDERED' if max_editpoly.count_mismatch(edit_poly_state(mesh), history) else kept_order
    # Primitives are rebuilt here, not read: their vertex order is not MAX's.
    if not faces_ordered or source is None:
        return None
    state = edit_poly_state(mesh)
    state.vertex_order_known = ordered
    moves_only = max_editpoly.moves_only(history)
    if source[0] != len(mesh.polygons) and not moves_only:
        # Degenerate faces were dropped on import: face selections no longer line up.
        note("Modifier", "Edit Poly not applied: %d of %d MAX faces imported"
             % (len(mesh.polygons), source[0]))
        return None
    if not state.has_smoothing and any(
            op.id in (max_editpoly.OP_SET_SMOOTHING, max_editpoly.OP_AUTOSMOOTH)
            and max_editpoly.acts(op) for op in history['operations']):
        note("Modifier", "Edit Poly not applied: the mesh has no smoothing groups to edit")
        return None
    reason = max_editpoly.replay(state, history, node_name, edit_poly_material_slot(obj))
    if reason is not None:
        note("Modifier", "Edit Poly not applied: %s" % reason)
        return None
    if state.topology_changed:
        rebuild_edit_poly_mesh(obj, state)
    else:
        mesh.vertices.foreach_set("co", state.positions.astype(np.float32).ravel())
        mesh.polygons.foreach_set("material_index", state.materials)
        if state.smoothing_changed:
            apply_smoothing_groups(mesh, state.smoothing)
        mesh.update()
    edit_mesh_outputs.add(obj.data.as_pointer())
    if not state.face_order_known:
        # Split faces were appended in an order MAX may not share.
        return 'REORDERED'
    if moves_only and max_editpoly.count_mismatch(state, history):
        # Moved in place, but MAX's mesh had other faces (joined triangles,
        # faces dropped on import), so its face order is not ours.
        return 'REORDERED'
    return kept_order


def replace_mesh(obj, new):
    """Give obj the rebuilt mesh ``new``, under the old mesh's name.

    The old mesh is removed unless another object still uses it.
    """
    mesh = obj.data
    name = mesh.name
    obj.data = new
    if mesh.users == 0:
        face_sources.pop(mesh.as_pointer(), None)
        bpy.data.meshes.remove(mesh)
        new.name = name


def rebuild_edit_poly_mesh(obj, state):
    """Replace obj's mesh with the replayed Edit Poly output."""
    mesh = obj.data
    shape = Mesh3d()
    shape.verts = state.positions.astype(np.float32).ravel()
    new = draw_shape(mesh.name, shape, state.faces)
    corner_loops = (np.concatenate(state.corners) if state.corners
                    else np.empty(0, dtype=np.int64))
    copy_corner_data(mesh, new, corner_loops)
    for material in mesh.materials:
        new.materials.append(material)
    new.update(calc_edges=True)
    if state.face_count:
        new.polygons.foreach_set("material_index", state.materials)
    if state.has_smoothing:
        apply_smoothing_groups(new, state.smoothing)
    new.update()
    face_sources[new.as_pointer()] = (state.face_count, np.arange(state.face_count))
    edit_mesh_outputs.add(new.as_pointer())
    replace_mesh(obj, new)


def evaluate_stack(obj, stack, mod_apps, uv_enabled, node_name=None):
    """Evaluate supported modifiers bottom-up; return the stack indices used.

    Modifiers are reproduced only while the mesh still equals the stack's
    state at that point; after any modifier that is not evaluated,
    geometry-dependent modifiers stop. ``ordered`` also requires MAX's
    vertex and face order, which Edit Mesh and Edit Poly need; Edit Poly can
    also replay face operations with ``faces_ordered`` alone (above a
    Symmetry, whose welded vertex order is not known). Unwrap UVW replaces the
    whole channel by face index, so it applies whenever its faces match and
    the order is still MAX's. Once a Blender modifier (TurboSmooth, Shell) is
    added, only further Blender modifiers can follow it.
    """
    used = set()
    shaped = ordered = faces_ordered = len(mod_apps) == len(stack)
    live = False
    reordered = False  # vertex or face order no longer MAX's, whatever follows
    edited = False  # an Edit Mesh below may limit later modifiers to a selection
    for index in range(len(stack) - 1, -1, -1):
        modifier = stack[index]
        uid = get_guid(modifier) if modifier is not None else None
        mod_app = mod_apps[index] if len(mod_apps) == len(stack) else None
        if uid == EDIT_MESH_MODIFIER and ordered and not live and obj.type == 'MESH':
            source = face_sources.get(obj.data.as_pointer())
            edit = (
                get_edit_mesh(mod_app, len(obj.data.vertices), source[0])
                if source is not None
                else None
            )
            if edit is not None and apply_edit_mesh(obj, edit):
                used.add(index)
                edited = True
                continue
        elif uid == max_editpoly.EDIT_POLY and shaped and not live and obj.type == 'MESH':
            result = apply_edit_poly(obj, mod_app, node_name, ordered, faces_ordered)
            if result is not None:
                used.add(index)
                edited = True
                if result != 'APPLIED':
                    ordered = False
                if result == 'REORDERED':
                    faces_ordered = False
                continue
        elif uid == UVW_MAP_MODIFIER and shaped and not live:
            if not uv_enabled:
                continue
            mapping = get_uvw_mapping(modifier, mod_app)
            if mapping is not None:
                apply_uvw_mappings(obj, [mapping])
                used.add(index)
                continue
        elif uid in UNWRAP_MODIFIERS:
            if not uv_enabled:
                continue
            if not live and not reordered:
                unwrap = get_unwrap_uvs(modifier)
                if unwrap is not None and apply_unwrap(obj, unwrap):
                    used.add(index)
            continue
        elif uid in max_modifiers.BAKED and shaped and not live and obj.type == 'MESH':
            result = apply_baked_modifier(obj, modifier, mod_app, uid, edited)
            if result is not None:
                used.add(index)
                if result != 'APPLIED':
                    ordered = False
                if result == 'REORDERED':
                    faces_ordered = False
                if result != 'APPLIED' or uid == max_modifiers.SYMMETRY:
                    # Unwrap pairs corners too; a mirrored face's first corner is not known.
                    reordered = True
                continue
        elif uid in max_modifiers.LIVE and shaped and obj.type == 'MESH':
            spec = get_live_modifier(obj, modifier, uid)
            if spec is not None:
                for message in max_modifiers.add_live(obj, spec):
                    note("Modifier", message)
                live_modifiers.setdefault(obj.data.as_pointer(), []).append(spec)
                used.add(index)
                live = reordered = True
                continue
        shaped = ordered = faces_ordered = False
    return used


def get_live_modifier(obj, modifier, uid):
    """(class ID, settings) of a TurboSmooth, MeshSmooth or Shell, or None."""
    params = get_primitive_parameters(modifier, get_references, get_reference)
    if uid == max_modifiers.TURBOSMOOTH:
        settings = max_modifiers.turbosmooth_settings(params)
        if settings is None:
            return None
        if settings['smooth_result']:
            max_modifiers.smooth_result(obj.data, apply_smoothing_groups)
            edit_mesh_outputs.add(obj.data.as_pointer())
    elif uid == max_modifiers.MESHSMOOTH:
        settings = max_modifiers.meshsmooth_settings(params)
        if settings is None:
            return None
    else:
        settings = max_modifiers.shell_settings(params)
        if settings is None or face_sources.get(obj.data.as_pointer()) is None:
            return None  # primitives keep their size in the object scale
    return uid, settings


def get_modifier_values(refs):
    """Inline values of a modifier's legacy IParamBlock or ParamBlock2."""
    block = refs[0] if refs else None
    uid = get_guid(block) if block is not None else None
    if uid == LEGACY_PARAMBLOCK:
        return get_paramblock_values(block)
    if uid == 0x82:
        return max_modifiers.paramblock2_values(block)
    return None


def apply_baked_modifier(obj, modifier, mod_app, uid, edited):
    """Bake XForm, Material, Normal, Smooth or Symmetry into obj's mesh.

    Returns None when not applied, 'REORDERED' when the mesh no longer has
    MAX's vertex and face order, 'FACES' when only its face order is still
    MAX's, and 'APPLIED' otherwise. Sub-object
    selections are not decoded: Material, Normal and Smooth affect every
    face, and are skipped above an Edit Mesh, whose selection may limit them.
    """
    mesh = obj.data
    refs = get_references(modifier)
    if uid == max_modifiers.MATERIAL:
        values = get_modifier_values(refs)
        if edited or values is None:
            return None
        material_id = max_modifiers.material_id(values)
        if material_id is None:
            return None
        slot_map = material_slot_maps.get(obj.as_pointer())
        if slot_map is None:
            # A single material: every face already uses it.
            return 'APPLIED' if len(mesh.materials) <= 1 else None
        indices = remap_material_indices(np.full(len(mesh.polygons), material_id), slot_map)
        return 'APPLIED' if max_modifiers.apply_material(mesh, indices) else None
    if uid in {max_modifiers.NORMAL, max_modifiers.SMOOTH}:
        values = get_modifier_values(refs)
        if edited or values is None:
            return None
        if uid == max_modifiers.NORMAL:
            settings = max_modifiers.normal_settings(values)
            if settings is None:
                return None
            max_modifiers.apply_normal(mesh, *settings)
            edit_mesh_outputs.add(mesh.as_pointer())
            return 'REORDERED' if any(settings) else 'APPLIED'
        settings = max_modifiers.smooth_settings(values)
        if settings is None:
            return None
        max_modifiers.apply_smooth(mesh, *settings, apply_smoothing_groups)
        edit_mesh_outputs.add(mesh.as_pointer())
        return 'APPLIED'
    # XForm and Symmetry move vertices, which only primitives do not store in
    # object space (their size lives in the object scale).
    if face_sources.get(mesh.as_pointer()) is None:
        return None
    context = get_context_matrix(mod_app)
    if uid == max_modifiers.XFORM:
        if not refs or refs[0] is None:
            return None
        center = get_position(refs[1]) if len(refs) > 1 and refs[1] is not None else None
        matrix = max_modifiers.xform_matrix(np.array(create_matrix(refs[0])), center, context)
        if matrix is None:
            note("Modifier", "XForm with a moved gizmo center not applied")
            return None
        max_modifiers.apply_xform(mesh, matrix)
        edit_mesh_outputs.add(mesh.as_pointer())
        return 'APPLIED'
    settings = max_modifiers.symmetry_settings(get_primitive_parameters(modifier, get_references, get_reference))
    if settings is None or len(refs) < 2:
        return None
    gizmo = np.array(create_matrix(refs[1])) if refs[1] is not None else np.eye(4)
    frame = max_modifiers.symmetry_frame(gizmo, context)
    source = face_sources[mesh.as_pointer()]
    # MAX's face order follows the input's only if every MAX face was imported.
    complete = source[0] == len(mesh.polygons) == len(source[1])
    result = max_modifiers.apply_symmetry(mesh, frame, settings) if frame is not None else None
    if result is None:
        return None
    edit_mesh_outputs.add(mesh.as_pointer())
    faces_ordered, vertices_ordered = result
    if not (complete and faces_ordered):
        return 'REORDERED'
    face_sources[mesh.as_pointer()] = (len(mesh.polygons), np.arange(len(mesh.polygons)))
    return 'APPLIED' if vertices_ordered else 'FACES'


def apply_uvw_mappings(obj, mappings):
    """Write UVW Map results, bottom of the stack first, to map channel 1."""
    mesh = obj.data
    if obj.type != 'MESH' or not len(mesh.polygons):
        return
    positions = np.empty(len(mesh.vertices) * 3, dtype=np.float64)
    mesh.vertices.foreach_get("co", positions)
    loop_vertices = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", loop_vertices)
    loop_start = np.empty(len(mesh.polygons), dtype=np.int32)
    loop_total = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get("loop_start", loop_start)
    mesh.polygons.foreach_get("loop_total", loop_total)
    for mapping, transform in mappings:
        uvw = map_corners(mapping, transform, positions, loop_vertices, loop_start, loop_total)
        layer = channel_one_layer(mesh)
        if layer is None:
            return
        layer.data.foreach_set("uv", uvw[:, :2].astype(np.float32).ravel())


def create_shell(context, settings, node, shell, mat, mtx):
    refs = get_references(shell)
    created = []
    if refs:
        stack = refs[:-1]
        mod_apps = [child for child in shell.children if child.types == 0x2500]
        msh = refs[-1]
        created, uid = create_mesh(context, settings, node, msh, mat, mtx)
        # Modifiers are stored top of the stack first; evaluate_stack walks
        # them bottom-up and reports which ones it could reproduce.
        applied = None
        for obj in created:
            used = evaluate_stack(obj, stack, mod_apps, 'UV' in settings[1], get_node_name(node))
            applied = used if applied is None else applied & used
        applied = applied or set()
        modifiers = [
            ref for index, ref in enumerate(stack)
            if ref is not None and index not in applied
        ]
        if modifiers:
            labels = []
            for modifier in modifiers:
                uid = get_guid(modifier)
                if uid == SKIN_MODIFIER:
                    if 'ARMATURE' in settings[1]:
                        continue  # Imported by max_rig.import_skins.
                    labels.append("Skin weights")
                elif uid == max_rig.MORPHER:
                    continue  # Imported by max_rig.import_morphers.
                elif (
                    uid == PHYSIQUE_MODIFIER
                    and get_super_id(modifier) == 0x810
                ):
                    if 'ARMATURE' in settings[1]:
                        continue  # Imported by max_rig.import_physiques.
                    labels.append("Physique weights")
                elif uid == EDIT_NORMALS_MODIFIER:
                    continue  # Reported by apply_saved_normals.
                else:
                    labels.append(get_cls_name(modifier))
            if labels:
                note("Modifier", "not applied: %s" % ", ".join(labels))
    return created


def create_plane(context, settings, node, plane, mat, mtx):
    created = []
    name = node.get_first(0x0962)
    filename, obtypes, search, resolver = settings
    parablock = get_references(plane)[0]
    if len(parablock.children[1].data) > 11:
        values = parablock.children
        length = get_float(values[1].data, len(values[1].data)-4)[0]
        width = get_float(values[2].data, len(values[2].data)-4)[0]
    else:
        try:
            length = get_float(parablock.children[2].get_first(0x100).data)[0]
            width = get_float(parablock.children[3].get_first(0x100).data)[0]    
        except:
            length = UNPACK_BOX_DATA(parablock.children[1].data)[6]
            width = UNPACK_BOX_DATA(parablock.children[2].data)[6]
    bpy.ops.mesh.primitive_plane_add(size=1.0, scale=(width, length, 0.0))
    obj = context.selected_objects[0]
    if name is not None:
        obj.name = name.data
    if ('MATERIAL' in obtypes):
        remember_slot_map(obj, adjust_material(resolver, obj, mat))
    adjust_matrix(obj, mtx)
    created.append(obj)
    return created


def create_box(context, settings, node, box, mat, mtx):
    created = []
    name = node.get_first(0x0962)
    filename, obtypes, search, resolver = settings
    parablock = get_references(box)
    if parablock:
        values = parablock[0].children
        if len(parablock[0].children[1].data) > 11:
            length = get_float(values[1].data, len(values[1].data)-4)[0]
            width = get_float(values[2].data, len(values[2].data)-4)[0]
            depth = get_float(values[3].data, len(values[3].data)-4)[0]
        else:
            try:
                length = get_float(values[2].get_first(0x100).data)[0]
                width = get_float(values[3].get_first(0x100).data)[0]
                depth = get_float(values[4].get_first(0x100).data)[0]
            except:
                length = UNPACK_BOX_DATA(values[1].data)[6]
                width  = UNPACK_BOX_DATA(values[2].data)[6]
                depth = UNPACK_BOX_DATA(values[3].data)[6]
        height = -depth if (depth < 0) else depth
        bpy.ops.mesh.primitive_cube_add(size=1.0, scale=(width, length, height))
        obj = context.selected_objects[0]
        if name is not None:
            obj.name = name.data
        if ('MATERIAL' in obtypes):
            remember_slot_map(obj, adjust_material(resolver, obj, mat))
    else:
        obj = bpy.data.objects.new(name.data, None)
        context.view_layer.active_layer_collection.collection.objects.link(obj)
        obj.empty_display_type = 'CUBE'
    adjust_matrix(obj, mtx)
    created.append(obj)
    return created


def create_sphere(context, settings, node, sphere, mat, mtx):
    created = []
    name = node.get_first(0x0962)
    filename, obtypes, search, resolver = settings
    parablock = get_references(sphere)[0]
    if len(parablock.children[1].data) > 11:
        values = parablock.children[1]
        rd = get_float(values.data, len(values.data)-4)[0]
    else:
        value = parablock.children[2].get_first(0x100)
        if value is None:
           value = parablock.children[3].get_first(0x100) 
        try:
            rd = get_float(value.data)[0]
        except:
            rd = UNPACK_BOX_DATA(parablock.children[1].data)[6]
    bpy.ops.mesh.primitive_uv_sphere_add(radius=rd)
    obj = context.selected_objects[0]
    if name is not None:
        obj.name = name.data
    if ('MATERIAL' in obtypes):
        remember_slot_map(obj, adjust_material(resolver, obj, mat))
    adjust_matrix(obj, mtx)
    created.append(obj)
    return created


def create_torus(context, settings, node, torus, mat, mtx):
    created = []
    name = node.get_first(0x0962)
    filename, obtypes, search, resolver = settings
    parablock = get_references(torus)[0]
    if len(parablock.children[1].data) > 11:
        values = parablock.children
        rd1 = get_float(values[1].data, len(values[1].data)-4)[0]
        rd2 = get_float(values[2].data, len(values[2].data)-4)[0]
    else:
        try:
            rd1 = get_float(parablock.children[2].get_first(0x100).data)[0]
            rd2 = get_float(parablock.children[3].get_first(0x100).data)[0]
        except:
            rd1 = UNPACK_BOX_DATA(parablock.children[1].data)[6]
            rd2 = UNPACK_BOX_DATA(parablock.children[2].data)[6]
    bpy.ops.mesh.primitive_torus_add(major_radius=rd1, minor_radius=rd2)
    obj = context.selected_objects[0]
    if name is not None:
        obj.name = name.data
    if ('MATERIAL' in obtypes):
        remember_slot_map(obj, adjust_material(resolver, obj, mat))
    adjust_matrix(obj, mtx)
    created.append(obj)
    return created


def create_cylinder(context, settings, node, cylinder, mat, mtx):
    created = []
    name = node.get_first(0x0962)
    filename, obtypes, search, resolver = settings
    parablock = get_references(cylinder)
    if parablock:
        values = parablock[0].children
        if len(values[1].data) > 11:
            rd = get_float(values[1].data, len(values[1].data)-4)[0]
            hg = get_float(values[2].data, len(values[2].data)-4)[0]
        else:
            try:
                rd = get_float(values[2].get_first(0x100).data)[0]
                hg = get_float(values[3].get_first(0x100).data)[0]
            except:
                rd = UNPACK_BOX_DATA(values[1].data)[6]
                hg = UNPACK_BOX_DATA(values[2].data)[6]
        rad = -rd if (rd < 0) else rd
        height = -hg if (hg < 0) else hg
        bpy.ops.mesh.primitive_cylinder_add(radius=rad, depth=height)
        obj = context.selected_objects[0]
        if name is not None:
            obj.name = name.data
        if ('MATERIAL' in obtypes):
            remember_slot_map(obj, adjust_material(resolver, obj, mat))
    else:
        obj = bpy.data.objects.new(name.data, None)
        context.view_layer.active_layer_collection.collection.objects.link(obj)
    adjust_matrix(obj, mtx)
    created.append(obj)
    return created


def create_cone(context, settings, node, cone, mat, mtx):
    created = []
    name = node.get_first(0x0962)
    filename, obtypes, search, resolver = settings
    parablock = get_references(cone)[0]
    if len(parablock.children[1].data) > 11:
        values = parablock.children
        rd1 = get_float(values[1].data, len(values[1].data)-4)[0]
        rd2 = get_float(values[2].data, len(values[2].data)-4)[0]
        hgt = get_float(values[3].data, len(values[3].data)-4)[0]
    else:
        try:
            rd1 = get_float(parablock.children[2].get_first(0x100).data)[0]
            rd2 = get_float(parablock.children[3].get_first(0x100).data)[0]
            hgt = get_float(parablock.children[4].get_first(0x100).data)[0] 
        except:
            rd1 = UNPACK_BOX_DATA(parablock.children[1].data)[6]
            rd2 = UNPACK_BOX_DATA(parablock.children[2].data)[6]
            hgt = UNPACK_BOX_DATA(parablock.children[3].data)[6]
    height = -hgt if (hgt < 0) else hgt
    bpy.ops.mesh.primitive_cone_add(radius1=rd1, radius2=rd2, depth=height)
    obj = context.selected_objects[0]
    if name is not None:
        obj.name = name.data
    if ('MATERIAL' in obtypes):
        remember_slot_map(obj, adjust_material(resolver, obj, mat))
    adjust_matrix(obj, mtx)
    created.append(obj)
    return created


def create_geosphere(context, settings, node, geosphere, mat):
    filename, obtypes, search, resolver = settings
    parameters = get_primitive_parameters(geosphere, get_references, get_reference)
    shape = build_geosphere(get_node_name(node), parameters, 'UV' in obtypes)
    if shape is None:
        note("Primitive", "GeoSphere parameters were not recognized")
        return []
    obj = bpy.data.objects.new(get_node_name(node), shape)
    context.view_layer.active_layer_collection.collection.objects.link(obj)
    if 'MATERIAL' in obtypes:
        remember_slot_map(obj, adjust_material(resolver, obj, mat))
    return [obj]


def create_rebuilt_primitive(context, settings, node, primitive, mat, builder, label):
    parameters = get_primitive_parameters(primitive, get_references, get_reference)
    mesh = Mesh3d()
    if not builder(mesh, parameters, 'UV' in settings[1]):
        note("Primitive", "%s parameters were not recognized" % label)
        return []
    return create_shape(context, settings, node, mesh, mat)


def stored_mesh_layout(source):
    """'TRI' or 'POLY' when another geometry class saves a standard mesh.

    Some plug-in objects serialize their cached mesh with the Editable Mesh
    (0x0914 vertices, 0x0912 faces) or Editable Poly (0x0100 vertices plus
    face records) chunks inside 0x08FE. Ported from FengLvv/io_scene_max.
    """
    if get_super_id(source) != 0x10 or get_guid(source) == BONE_OBJECT:
        return None
    geometry = source.get_first(0x08FE)
    if not getattr(geometry, 'children', None):
        return None

    def counted_records(kind, stride, minimum):
        chunk = geometry.get_first(kind)
        data = chunk.data if chunk is not None else None
        if not isinstance(data, bytes) or len(data) < 4:
            return False
        count = struct.unpack_from('<I', data)[0]
        return count >= minimum and len(data) == 4 + count * stride

    if counted_records(0x0914, 12, 3) and counted_records(0x0912, 20, 1):
        return 'TRI'
    if not counted_records(0x0100, 16, 3):
        return None
    faces = geometry.get_first(0x011A)
    if faces is not None and isinstance(faces.data, bytes) and len(faces.data) >= 22:
        count, degree = struct.unpack_from('<II', faces.data)
        if 0 < count <= (len(faces.data) - 4) // 18 and 3 <= degree <= (len(faces.data) - 10) // 4:
            return 'POLY'
    if counted_records(0x0108, 24, 1):
        return 'POLY'
    for chunk in geometry.children:
        if chunk.types == 0x0118 and getattr(chunk, 'children', None):
            indices = chunk.get_first(0x0110)
            if (indices is not None and isinstance(indices.data, bytes) and len(indices.data) >= 16
                    and len(indices.data) == 4 + struct.unpack_from('<I', indices.data)[0] * 4):
                return 'POLY'
        if chunk.types == 0x0310 and isinstance(chunk.data, bytes) and len(chunk.data) >= 16:
            if 3 <= struct.unpack_from('<I', chunk.data)[0] <= (len(chunk.data) - 4) // 4:
                return 'POLY'
    return None


def create_stored_mesh(context, settings, node, msh, mat):
    layout = stored_mesh_layout(msh)
    if layout is None:
        return []
    reader = create_editable_poly if layout == 'POLY' else create_editable_mesh
    created = reader(context, settings, node, msh, mat)
    if created:
        note("Object", "read the standard saved mesh of %s" % get_cls_name(msh))
    return created


def create_skipable(context, node, skip):
    name = node.get_first(0x0962)
    if name is not None:
        name = name.data
        note("Object", "skipped unsupported %s" % skip)
    return []


def create_mesh(context, settings, node, msh, mat, mtx):
    created = []
    uid = get_guid(msh)
    if msh is not None:
        object_list.clear()
        if (uid in {POLY_MESH, EDIT_POLY}):
            created = create_editable_poly(context, settings, node, msh, mat)
        elif msh.get_first(0x08FE) and (uid in {0x10, 0x11, 0x12, 0x16, 0x19, EDIT_MESH}):
            created = create_editable_mesh(context, settings, node, msh, mat)
        elif (uid in {0x10, 0x14, 0x19} and 'PRIMITIVE' in settings[1]):
            created = create_box(context, settings, node, msh, mat, mtx)
        elif (uid == 0x011 and 'PRIMITIVE' in settings[1]):
            created = create_sphere(context, settings, node, msh, mat, mtx)
        elif (uid == 0x012 and 'PRIMITIVE' in settings[1]):
            created = create_cylinder(context, settings, node, msh, mat, mtx)
        elif (uid == 0x020 and 'PRIMITIVE' in settings[1]):
            created = create_torus(context, settings, node, msh, mat, mtx)
        elif (uid == CONE and 'PRIMITIVE' in settings[1]):
            created = create_cone(context, settings, node, msh, mat, mtx)
        elif (uid == PLANE and 'PRIMITIVE' in settings[1]):
            created = create_plane(context, settings, node, msh, mat, mtx)
        elif (uid == GEOSPHERE and 'PRIMITIVE' in settings[1]):
            created = create_geosphere(context, settings, node, msh, mat)
        elif (uid == CAPSULE and 'PRIMITIVE' in settings[1]):
            created = create_rebuilt_primitive(
                context, settings, node, msh, mat, build_capsule, "Capsule")
        elif (uid == TUBE and 'PRIMITIVE' in settings[1]):
            created = create_rebuilt_primitive(
                context, settings, node, msh, mat, build_tube, "Tube")
        elif (uid in {0x2032, 0x2033}):
            created = create_shell(context, settings, node, msh, mat, mtx)
        elif (uid in {DUMMY, MARKER, POINT_HELPER} and 'EMPTY' in settings[1]):
            created = [create_dummy_object(context, node, uid)]
        elif (uid in {BIPED_OBJ, BONE_OBJECT, LEGACY_BONE} and 'ARMATURE' in settings[1]):
            created = [create_dummy_object(context, node, uid)]
        elif (uid in CAMERA_TYPES and get_super_id(msh) == 0x20 and 'CAMERA' in settings[1]):
            created = [create_camera_object(context, node, msh, uid)]
        elif (uid == CAMERA_TARGET and 'CAMERA' in settings[1]):
            created = [create_dummy_object(context, node, uid)]
        elif ((uid in STANDARD_LIGHTS or uid in PHOTOMETRIC_SHAPES)
              and get_super_id(msh) == 0x30 and 'LIGHT' in settings[1]):
            created = [create_light_object(context, node, msh, uid)]
        elif (((uid in SHAPE_TYPES and get_super_id(msh) == 0x40) or uid == TEXT_PLUS)
              and 'SHAPE' in settings[1]):
            created = create_shape_object(context, node, msh, uid)
        elif (uid == BOOLEAN):
            boolrefs = get_references(get_references(msh)[0])
            for ref in boolrefs:
                created, uid = create_mesh(context, settings, node, ref, mat, mtx)  
        else:
            created = create_stored_mesh(context, settings, node, msh, mat)
            skip = SKIPPABLE.get(uid)
            if not created and skip is not None:
                created = create_skipable(context, node, skip)
            elif (not created and get_super_id(msh) == 0x10 and 'EMPTY' in settings[1]
                  and uid not in PRIMITIVE_CLASSES):
                # Plug-in helpers and markers saved as geometry classes keep
                # their name, transform and children as a placeholder.
                created = [create_placeholder_object(context, node, msh)]
            elif not created and get_super_id(msh) in {0x10, 0x20, 0x30, 0x40}:
                note("Object", "skipped unsupported class %s" % get_cls_name(msh))
    return created, uid


TOPOLOGY_KEEPING_MODIFIERS = {
    UVW_MAP_MODIFIER, EDIT_NORMALS_MODIFIER, *UNWRAP_MODIFIERS,
}


def saved_base_object(msh):
    """The base object under derived-object (modifier) wrappers."""
    seen = set()
    while msh is not None and get_guid(msh) in {0x2032, 0x2033}:
        if id(msh) in seen:
            return None
        seen.add(id(msh))
        refs = get_references(msh)
        msh = refs[-1] if refs else None
    return msh


def apply_saved_normals(obj, msh, offset):
    """Custom split normals from Edit Normals or the base normal spec.

    A mirroring object offset, already applied to the mesh data, turns its
    polygons inside out; their winding is reversed here, after the saved
    normals (stored in MAX corner order) are mapped.
    """
    mirrored = offset is not None and offset.determinant() < 0
    applied = False
    base = saved_base_object(msh)
    if base is not None and base.get_first(0x08FE) is not None:
        uid = get_guid(base)
        poly = uid in {EDIT_POLY, POLY_MESH} or (
            uid != EDIT_MESH and stored_mesh_layout(base) == 'POLY')
        pointer = obj.data.as_pointer()
        try:
            applied, message = max_normals.apply_saved_normals(
                obj.data, msh, base, poly,
                offset if offset is not None else mathutils.Matrix.Identity(4),
                face_sources.get(pointer), pointer not in edit_mesh_outputs,
                get_guid, get_references, TOPOLOGY_KEEPING_MODIFIERS, mirrored,
            )
        except (AttributeError, IndexError, TypeError, ValueError, RuntimeError) as exc:
            applied, message = False, "saved normals not applied: %s" % exc
        if message:
            note("Normals", message)
    if mirrored and not applied:
        max_normals.flip_winding(obj.data)
    return applied


def object_offset(node):
    """The node's object offset (pivot) matrix, applied to its geometry."""
    nodeloca = node.get_first(0x96A)
    noderota = node.get_first(0x96B)
    nodesize = node.get_first(0x96C)
    quats = noderota.data if noderota else (0.0, 0.0, 0.0, 1.0)
    pivot = mathutils.Vector(nodeloca.data if nodeloca else (0.0, 0.0, 0.0))
    angle = max_quaternion(quats)
    scale = max_scale_matrix(nodesize.data if nodesize else (1.0, 1.0, 1.0))
    return mathutils.Matrix.Translation(pivot) @ angle.to_matrix().to_4x4() @ scale


def get_layer_name(layer):
    """Name of a Max 5+ layer (0x1010 holds UTF-8, older files UTF-16)."""
    if layer is None or get_guid(layer) != LAYER:
        return None
    chunk = layer.get_first(0x1010)
    raw = getattr(chunk, 'raw_data', None) if chunk is not None else None
    if not isinstance(raw, bytes) or not raw:
        return None
    if len(raw) % 2 == 0 and raw[1::2].count(0) == len(raw) // 2:
        name = raw.decode('utf-16-le', errors='replace')
    else:
        try:
            name = raw.decode('utf-8')
        except UnicodeDecodeError:
            name = raw.decode('cp1252', errors='replace')
    name = name.split('\0', 1)[0].strip()
    return name if name and name != '0' else None


def assign_layers(context, imported_nodes):
    """Move objects on named layers into child collections of that name."""
    parent = context.view_layer.active_layer_collection.collection
    collections = {}
    for node, nodename, objects in imported_nodes:
        layer = get_matrix_mesh_material(node)[3]
        name = get_layer_name(layer)
        if name is None or not objects:
            continue
        collection = collections.get(id(layer))
        if collection is None:
            collection = bpy.data.collections.new(name)
            parent.children.link(collection)
            collections[id(layer)] = collection
        for obj in objects:
            if obj.name not in collection.objects:
                collection.objects.link(obj)
            if obj.name in parent.objects:
                parent.objects.unlink(obj)
    return collections


def mark_group_heads(imported_nodes):
    """Flag the empties that head a MAX group (node flag 0x40)."""
    for node, nodename, objects in imported_nodes:
        chunk = node.get_first(0x0960)
        data = getattr(chunk, 'raw_data', None) if chunk is not None else None
        if isinstance(data, bytes) and len(data) >= 8 and struct.unpack_from('<I', data, 4)[0] & 0x40:
            for obj in objects:
                if obj.type == 'EMPTY':
                    obj['max_group_head'] = True


_SCENE_STATE = ("CONFIG", "CLS_DATA", "DLL_DIR_LIST", "CLS_DIR3_LIST", "VID_PST_QUE", "SCENE_LIST", "META_DATA")


def scene_state():
    """The module globals that tie chunks to their file's class directory."""
    return {name: globals().get(name) for name in _SCENE_STATE}


def set_scene_state(state):
    globals().update(state)


def read_xref_scene(path):
    """Scene state and first node by name of an XRef source scene, or None.

    Each source is read once per import; the importing scene's state is
    restored afterwards.
    """
    key = str(path).casefold()
    if key in xref_scenes:
        return xref_scenes[key]
    outer = scene_state()
    loaded = None
    try:
        filename = str(path)
        if not is_maxfile(filename):
            raise ValueError("not a 3ds Max scene")
        with ImportMaxFile(filename) as maxfile:
            read_class_data(maxfile, filename)
            read_config(maxfile, filename)
            read_directory(maxfile, filename)
            read_class_directory(maxfile, filename)
            set_scene_state({
                "SCENE_LIST": read_chunks(maxfile, 'Scene', SceneChunk),
                "META_DATA": read_meta_data(maxfile, filename),
            })
        names = {}
        for chunk in SCENE_LIST[0].children:
            if get_super_id(chunk) == 0x1:
                names.setdefault(get_node_name(chunk), chunk)
        loaded = (scene_state(), names)
    except (OSError, EOFError, ValueError, IndexError, KeyError, TypeError, AttributeError,
            struct.error, zlib.error) as exc:
        note("XRef", "source scene unreadable: %s (%s)" % (path, exc))
    finally:
        set_scene_state(outer)
    xref_scenes[key] = loaded
    return loaded


def xref_source(scene_path, msh):
    """Resolved source path and object name of an XRef object or material, or None.

    Relative and relocated source paths are found from ``scene_path``, the
    scene the record was read from.
    """
    record = max_xref.xref_record(msh)
    stored = record.path
    if stored is None and record.asset_id is not None:
        stored = get_metadata(record.asset_id)
    if not stored or not record.name:
        note("XRef", "record has no source %s" % ("scene" if record.name else "object name"))
        return None
    resolved = TextureResolver(scene_path, "", False).resolve(stored)
    if resolved is None:
        note("XRef", "source scene not found: %s" % stored)
        return None
    return resolved, record.name


def create_xref_object(context, settings, node, msh, p_mtx, offset_key):
    """The source object of an XRef, built from its own scene.

    The XRef node keeps its own transform and object offset (the source's,
    copied when the XRef was made); material comes from the source node.
    """
    source = xref_source(settings[0], msh)
    if source is None:
        return []
    path, name = source
    key = str(path).casefold()
    nodename = get_node_name(node)
    shared = xref_meshes.get((key, name, offset_key))
    if shared is not None:
        return [link_shared_mesh(context, nodename, shared)]
    if key in xref_stack:
        note("XRef", "skipped: %s refers back to itself" % path.name)
        return []
    loaded = read_xref_scene(path)
    if loaded is None:
        return []
    state, names = loaded
    src_node = names.get(name)
    if src_node is None:
        note("XRef", "object %r not found in %s" % (name, path.name))
        return []
    outer = scene_state()
    set_scene_state(state)
    xref_stack.append(key)
    try:
        src_prs, src_msh, src_mat, _ = get_matrix_mesh_material(src_node)
        if src_msh is not None and get_guid(src_msh) == max_xref.XREF_OBJECT:
            created = create_xref_object(context, (str(path), *settings[1:]),
                                         src_node, src_msh, p_mtx, offset_key)
        else:
            src_settings = (str(path), settings[1], settings[2], TextureResolver(
                str(path),
                str(settings[3].override_root) if settings[3].override_root else "",
                settings[3].recursive,
                prefer_source_directory=settings[3].prefer_source_directory,
            ))
            created = build_object(context, src_settings, src_node, src_msh, src_mat, src_prs, p_mtx, nodename)
    finally:
        xref_stack.pop()
        set_scene_state(outer)
    if len(created) == 1 and created[0].type == 'MESH':
        xref_meshes[(key, name, offset_key)] = created[0].data
    return created


def adjust_xref_material(resolver, obj, mat, name=None, depth=0):
    """Append the material an XRef Material stands for to ``obj``.

    The record names an object in the source scene, not a material: the
    XRef material renders as that object's material, decoded with the
    source's class directory and with textures found from the source.
    """
    source = xref_source(str(resolver.source_file), mat)
    if source is None:
        return None
    path, objname = source
    key = str(path).casefold()
    if key in xref_stack:
        note("XRef", "material skipped: %s refers back to itself" % path.name)
        return None
    loaded = read_xref_scene(path)
    if loaded is None:
        return None
    state, names = loaded
    src_node = names.get(objname)
    if src_node is None:
        note("XRef", "material object %r not found in %s" % (objname, path.name))
        return None
    outer = scene_state()
    set_scene_state(state)
    xref_stack.append(key)
    try:
        src_mat = get_matrix_mesh_material(src_node)[2]
        if src_mat is None:
            note("XRef", "material object %r in %s has no material" % (objname, path.name))
            return None
        src_resolver = TextureResolver(
            str(path),
            str(resolver.override_root) if resolver.override_root else "",
            resolver.recursive,
            prefer_source_directory=resolver.prefer_source_directory,
        )
        return adjust_material(src_resolver, obj, src_mat, name=name, depth=depth + 1)
    finally:
        xref_stack.pop()
        set_scene_state(outer)


def link_shared_mesh(context, nodename, mesh):
    obj = bpy.data.objects.new(nodename, mesh)
    context.view_layer.active_layer_collection.collection.objects.link(obj)
    for spec in live_modifiers.get(mesh.as_pointer(), ()):
        max_modifiers.add_live(obj, spec)
    return obj


def build_object(context, settings, node, msh, mat, prs, p_mtx, name=None):
    """Blender objects for a node's object, with the object offset applied."""
    created, uid = create_mesh(context, settings, node, msh, mat, prs)
    created = [idx for ob, idx in enumerate(created) if idx not in created[:ob]]
    for obj in created:
        if name is not None:
            obj.name = name
        if p_mtx is not None and obj.type in {'MESH', 'CURVE', 'FONT'}:
            if obj.type == 'FONT':
                offset_dict[obj.name] = p_mtx
            else:
                obj.data.transform(p_mtx)
        if obj.type == 'MESH' and msh is not None:
            apply_saved_normals(obj, msh, p_mtx)
    return created


def create_object(context, settings, node, transform):
    parent = get_node_parent(node)
    nodename = get_node_name(node)
    max_report.set_node(nodename)
    prs, msh, mat, lyr = get_matrix_mesh_material(node)
    p_mtx = object_offset(node) if transform else None
    # Instances reference the same object; with the same material and object
    # offset they share one Blender mesh.
    instance_key = None
    offset_key = tuple(round(v, 6) for row in p_mtx for v in row) if p_mtx else None
    if msh is not None:
        instance_key = (id(msh), id(mat), offset_key)
    shared = instance_meshes.get(instance_key)
    if shared is not None:
        created = [link_shared_mesh(context, nodename, shared)]
    elif msh is not None and get_guid(msh) == max_xref.XREF_OBJECT:
        created = create_xref_object(context, settings, node, msh, p_mtx, offset_key)
    else:
        created = build_object(context, settings, node, msh, mat, prs, p_mtx)
        if instance_key is not None and len(created) == 1 and created[0].type == 'MESH':
            instance_meshes[instance_key] = created[0].data
    matrix_dict[node] = create_matrix(prs)
    parent_dict[node] = parent
    if get_guid(prs) == 0x2006:
        refs = get_references(prs)
        if refs and refs[0] is not None:
            target_dict[node] = refs[0]
    return nodename, created


def import_animations(context, settings, imported_nodes, animation_options):
    if not animation_options["enabled"]:
        return None

    action_builder = ActionBuilder("%s|MAX" % Path(settings[0]).stem)
    unsupported = set()
    for node, nodename, objects in imported_nodes:
        prs = get_matrix_mesh_material(node)[0]
        uid = get_guid(prs)
        if uid in BIPED_CONTROLS | {0x3011}:
            unsupported.add(get_cls_name(prs))
            continue
        try:
            tracks = extract_transform_tracks(prs, get_guid, get_references)
        except ValueError as exc:
            note("Animation", "transform animation skipped: %s" % exc, node=nodename)
            continue
        for float_class in tracks.unsupported_floats:
            unsupported.add("float controller 0x%016X" % float_class)
        if not tracks.animated:
            continue

        source_anchor = create_matrix(prs)
        for obj in objects:
            samples = sample_transform(
                tracks,
                obj.matrix_basis.copy(),
                source_anchor,
                animation_options["fps"],
                animation_options["frame_offset"],
                animation_options["sampling"],
                animation_options.get("current_tick") or 0,
            )
            if samples is not None:
                action_builder.add_object(obj, samples)

    action = action_builder.finish()
    scene = context.scene
    fps = animation_options["fps"]
    scene.render.fps = round(fps)
    scene.render.fps_base = scene.render.fps / fps
    if action is not None:
        action["source_file"] = settings[0]
        action["source_fps"] = fps
        print(
            "\tAnimation: %d objects, frames %g-%g"
            % (
                action_builder.animated_objects,
                action_builder.frame_start,
                action_builder.frame_end,
            )
        )

    ticks_per_frame = TICKS_PER_SECOND / fps
    start_tick = animation_options.get("start_tick")
    end_tick = animation_options.get("end_tick")
    if start_tick is not None and end_tick is not None:
        scene.frame_start = math.floor(
            start_tick / ticks_per_frame + animation_options["frame_offset"]
        )
        scene.frame_end = math.ceil(
            end_tick / ticks_per_frame + animation_options["frame_offset"]
        )
    elif action is not None:
        scene.frame_start = math.floor(action_builder.frame_start)
        scene.frame_end = math.ceil(action_builder.frame_end)
    if action is not None or (start_tick is not None and end_tick is not None):
        scene.frame_set(scene.frame_start)
    if unsupported:
        note(
            "Animation",
            "unsupported transform controllers: %s" % ", ".join(sorted(unsupported)),
            node="",
        )
    return action


def make_scene(context, settings, mscale, transform, parent, animation_options):
    imported_nodes = []
    for chunk in parent.children:
        if (
            isinstance(chunk, SceneChunk)
            and get_guid(chunk) == 0x1
            and get_super_id(chunk) == 0x1
        ) or get_node_parent(chunk):
            try:
                nodename, created = create_object(context, settings, chunk, transform)
                imported_nodes.append((chunk, nodename, created))
            except Exception as exc:
                traceback.print_exc()
                note("Error", "import failed: %s" % exc, node=get_node_name(chunk))

    max_report.set_node(None)
    if import_options.get("use_layers", True):
        assign_layers(context, imported_nodes)
    mark_group_heads(imported_nodes)

    # Apply matrix and assign parents to objects. Nodes, not names, are the
    # keys: several MAX nodes may share a name.
    objects = {node: objs for node, nodename, objs in imported_nodes}
    for node, nodename, objs in imported_nodes:
        parent_node = parent_dict.get(node)
        parents = objects.get(parent_node)
        obj_mtx = matrix_dict.get(node, mathutils.Matrix())
        prt_mtx = matrix_dict.get(parent_node, mathutils.Matrix())
        for obj in objs:
            if parents:
                try:
                    obj.parent = parents[0]
                except TypeError as te:
                    note("Hierarchy", "parent %r not assigned: %s"
                         % (get_node_name(parent_node), te), node=nodename)
            if obj_mtx:
                if obj.parent and obj.parent.empty_display_type != 'SINGLE_ARROW':
                    trans_mtx = obj.parent.matrix_world @ obj_mtx
                else:
                    trans_mtx = prt_mtx @ obj_mtx
                if transform:
                    offset = offset_dict.get(obj.name)
                    obj.matrix_world = trans_mtx if offset is None else trans_mtx @ offset
                obj.matrix_world = mscale @ obj.matrix_world

    for source_node, target_node in target_dict.items():
        sources = objects.get(source_node, ())
        targets = objects.get(target_node, ())
        if not targets:
            continue
        for obj in sources:
            if obj.type not in {'CAMERA', 'LIGHT'}:
                continue
            constraint = obj.constraints.new('TRACK_TO')
            constraint.name = "MAX Look At"
            constraint.target = targets[0]
            constraint.track_axis = 'TRACK_NEGATIVE_Z'
            constraint.up_axis = 'UP_Y'
    finalize_cameras(objects, mscale)
    import_deformers(context, settings, objects, transform, animation_options, mscale)
    import_animations(context, settings, imported_nodes, animation_options)


def import_deformers(context, settings, objects, transform, animation_options, mscale=None):
    """Morpher shape keys and the Skin/Physique armature, once objects are placed."""
    animation = None
    if animation_options.get("enabled"):
        animation = (animation_options["fps"], animation_options["frame_offset"])
    for node, objs in objects.items():
        msh = get_matrix_mesh_material(node)[1]
        if msh is None or get_guid(msh) not in {0x2032, 0x2033}:
            continue
        max_report.set_node(get_node_name(node))
        try:
            for obj in objs:
                if obj.type == 'MESH':
                    max_rig.import_morphers(
                        obj, msh, object_offset(node) if transform else None, animation,
                        get_guid, get_super_id, get_references, get_reference,
                    )
        except (AttributeError, IndexError, TypeError, ValueError, RuntimeError) as exc:
            note("Morpher", "shape keys skipped: %s" % exc)
    max_report.set_node(None)
    if 'ARMATURE' in settings[1] and transform:
        context.view_layer.update()
        rig = max_rig.SkinRig(context)
        access = (get_guid, get_super_id, get_references, get_matrix_mesh_material, get_node_name, object_offset)
        max_rig.import_skins(context, objects, *access, rig=rig)
        max_rig.import_physiques(context, objects, *access, rig=rig, global_matrix=mscale,
                                 unposed=lambda node: get_guid(get_matrix_mesh_material(node)[0]) in BIPED_CONTROLS)


def finalize_cameras(objects, mscale):
    """Lens, projection and clipping, once positions and scale are known."""
    length_scale = mscale.col[0].xyz.length
    for node, objs in objects.items():
        nodename = get_node_name(node)
        for obj in objs:
            entry = camera_sources.get(obj.name) if obj.type == 'CAMERA' else None
            if entry is None:
                continue
            source, uid = entry
            target_distance = None
            targets = objects.get(target_dict.get(node), ())
            if targets:
                target_distance = (
                    targets[0].matrix_world.translation - obj.matrix_world.translation
                ).length
            try:
                max_report.set_node(nodename)
                max_scene_objects.finalize_camera(
                    obj.data, source, uid, target_distance, length_scale)
            except (AttributeError, IndexError, TypeError, ValueError) as exc:
                note("Camera", "parameters unreadable: %s" % exc)
            finally:
                max_report.set_node(None)


def read_scene(context, maxfile, settings, mscale, transform, animation_options):
    global SCENE_LIST, META_DATA
    SCENE_LIST = read_chunks(maxfile, 'Scene', SceneChunk)
    META_DATA = read_meta_data(maxfile, settings[0])
    make_scene(context, settings, mscale, transform, SCENE_LIST[0], animation_options)
    # For debug: Print directory
    # print('Directory', maxfile.direntries[0].kids_dict.keys())


def read(context, filename, mscale, obtypes, search, transform, texture_directory, animation_options,
         prefer_source_textures=False):
    if not is_maxfile(filename):
        raise ValueError("File is not an Autodesk 3ds Max OLE scene: %s" % filename)

    resolver = TextureResolver(
        filename,
        texture_directory,
        search,
        prefer_source_directory=prefer_source_textures,
    )
    settings = filename, obtypes, search, resolver
    max_report.begin_file(filename)
    with ImportMaxFile(filename) as maxfile:
        if not any(entry is not None and entry.name == 'Scene' for entry in maxfile.direntries):
            raise ValueError("MAX file has no Scene stream; it is empty or damaged: %s" % filename)
        read_class_data(maxfile, filename)
        read_config(maxfile, filename)
        file_animation_options = animation_options.copy()
        timing = get_scene_timing()
        if file_animation_options["use_scene_fps"] and timing["fps"] is not None:
            file_animation_options["fps"] = float(timing["fps"])
        file_animation_options["start_tick"] = timing["start_tick"]
        file_animation_options["end_tick"] = timing["end_tick"]
        file_animation_options["current_tick"] = timing["current_tick"]
        read_directory(maxfile, filename)
        read_class_directory(maxfile, filename)
        read_video_postqueue(maxfile, filename)
        read_scene(
            context,
            maxfile,
            settings,
            mscale,
            transform,
            file_animation_options,
        )


def load(operator, context, files=None, directory="", filepath="", scale_objects=1.0, use_collection=False,
         use_image_search=True, texture_directory="", object_filter=None, use_apply_matrix=True,
         use_animation=True, use_scene_fps=True, animation_fps=30.0,
         animation_sampling='BAKE', frame_offset=0.0, global_matrix=None,
         prefer_source_textures=False, use_layers=True):

    parent_dict.clear()
    matrix_dict.clear()
    target_dict.clear()
    face_sources.clear()
    camera_sources.clear()
    offset_dict.clear()
    instance_meshes.clear()
    edit_mesh_outputs.clear()
    material_slot_maps.clear()
    live_modifiers.clear()
    xref_scenes.clear()
    xref_meshes.clear()
    xref_stack.clear()
    max_report.clear()
    import_options["use_layers"] = use_layers

    if context.window:
        context.window.cursor_set('WAIT')
    mscale = mathutils.Matrix.Scale(scale_objects, 4)
    if global_matrix is not None:
        mscale = global_matrix @ mscale

    if not object_filter:
        object_filter = {
            'MATERIAL',
            'UV',
            'PRIMITIVE',
            'EMPTY',
            'ARMATURE',
            'CAMERA',
            'LIGHT',
            'SHAPE',
        }

    default_layer = context.view_layer.active_layer_collection.collection
    animation_options = {
        "enabled": use_animation,
        "use_scene_fps": use_scene_fps,
        "fps": animation_fps,
        "sampling": animation_sampling,
        "frame_offset": frame_offset,
    }

    if not files:
        files = [Path(filepath)]
        directory = Path(filepath).parent

    try:
        for fl in files:
            if use_collection:
                collection = bpy.data.collections.new(Path(fl.name).stem)
                context.scene.collection.children.link(collection)
                context.view_layer.active_layer_collection = (
                    context.view_layer.layer_collection.children[collection.name]
                )
            read(
                context,
                os.path.join(directory, fl.name),
                mscale,
                obtypes=object_filter,
                search=use_image_search,
                transform=use_apply_matrix,
                texture_directory=texture_directory,
                animation_options=animation_options,
                prefer_source_textures=prefer_source_textures,
            )
        report = max_report.publish()
        if report is not None:
            operator.report(
                {'WARNING'},
                "MAX import finished with %d notes; see the '%s' text"
                % (len(max_report.entries()), report.name),
            )
        return {'FINISHED'}
    except Exception as exc:
        traceback.print_exc()
        note("Error", "import failed: %s" % exc, node="")
        max_report.publish()
        operator.report({'ERROR'}, "MAX import failed: %s" % exc)
        return {'CANCELLED'}
    finally:
        parent_dict.clear()
        matrix_dict.clear()
        target_dict.clear()
        face_sources.clear()
        camera_sources.clear()
        offset_dict.clear()
        instance_meshes.clear()
        edit_mesh_outputs.clear()
        material_slot_maps.clear()
        live_modifiers.clear()
        xref_scenes.clear()
        xref_meshes.clear()
        xref_stack.clear()
        clear_texture_cache()
        active = context.view_layer.layer_collection.children.get(default_layer.name)
        if active is not None:
            context.view_layer.active_layer_collection = active
        if context.window:
            context.window.cursor_set('DEFAULT')
