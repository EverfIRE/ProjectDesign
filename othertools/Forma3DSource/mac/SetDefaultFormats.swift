import Foundation
import UniformTypeIdentifiers
import CoreServices

let bundleID = CommandLine.arguments.dropFirst().first ?? "com.forma3d.preview"
let formats = [
    "glb", "gltf", "vrm", "fbx", "obj", "dae", "3ds", "usd", "usda", "usdc", "usdz",
    "wrl", "vrml", "kmz", "step", "stp", "iges", "igs", "brep", "ifc", "3dm", "stl",
    "3mf", "amf", "dxf", "ply", "pcd", "xyz", "vtk", "vtp", "drc", "vox", "bvh", "md2",
    "md3", "md5mesh", "mdc", "mdl", "smd", "iqm", "ms3d", "x", "b3d", "pmx", "mesh",
    "off", "lwo", "lws", "lxo", "ase", "ac", "ac3d", "assbin", "cob", "scn", "nff", "ndo",
    "ogex", "q3o", "q3s", "sib", "xgl", "zgl", "hmp", "uasset"
]

let requested = Array(CommandLine.arguments.dropFirst(2))
var failed = false
for ext in requested.isEmpty ? formats : requested {
    guard formats.contains(ext) else { exit(2) }
    guard let type = UTType(filenameExtension: ext) else {
        failed = true
        fputs("无法识别扩展名 .\(ext)\n", stderr)
        continue
    }
    let status = LSSetDefaultRoleHandlerForContentType(type.identifier as CFString,
                                                        LSRolesMask.all,
                                                        bundleID as CFString)
    if status != noErr {
        failed = true
        fputs("无法注册 .\(ext)，错误码 \(status)\n", stderr)
    }
}
exit(failed ? 1 : 0)
