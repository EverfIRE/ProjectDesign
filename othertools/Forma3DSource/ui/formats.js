export const categories = {
  '通用与交换': 'glb gltf vrm fbx obj dae 3ds usd usda usdc usdz wrl vrml kmz',
  '工程与制造': 'step stp iges igs brep ifc 3dm stl 3mf amf dxf',
  '点云与体素': 'ply pcd xyz vtk vtp drc vox',
  '游戏与动画': 'bvh md2 md3 md5mesh mdc mdl smd iqm ms3d x b3d pmx mesh',
  '其他交换格式': 'off lwo lws lxo ase ac ac3d assbin cob scn nff ndo ogex q3o q3s sib xgl zgl hmp',
  '桌面版 · Blender': 'blend abc max',
  '桌面版 · Maya': 'ma mb',
  '桌面版 · UE5': 'uasset'
}
export const nativeFormats=['blend','abc','max','ma','mb','uasset']
export const formats = Object.values(categories).join(' ').split(' ')
export function extension(name) { return name.split('.').pop().toLowerCase() }
export const cad = ['step','stp','iges','igs','brep']
