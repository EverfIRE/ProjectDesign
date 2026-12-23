import { Vector3, Matrix4, Euler, MathUtils } from 'three'

export const profiles = {
  gltf: ['glTF / WebGL', '+Y', '+Z', 'R', 1],
  blender: ['Blender', '+Z', '-Y', 'R', 1],
  unreal: ['Unreal Engine', '+Z', '+X', 'L', 0.01],
  unity: ['Unity', '+Y', '+Z', 'L', 1],
  maya: ['Maya', '+Y', '+Z', 'R', 0.01],
  max: ['3ds Max', '+Z', '-Y', 'R', 0.01],
  cad: ['CAD / 3D 打印', '+Z', '-Y', 'R', 0.001],
  godot: ['Godot', '+Y', '-Z', 'R', 1],
  houdini: ['Houdini', '+Y', '+Z', 'R', 1],
}
export function preset(id) {
  const [name,up,front,hand,unit] = profiles[id]
  return {name,up,front,hand,unit}
}
export const directions = ['+X','-X','+Y','-Y','+Z','-Z']
export function vector(axis) {
  if (!directions.includes(axis)) throw Error('无效坐标轴')
  return new Vector3().setComponent('XYZ'.indexOf(axis[1]),axis[0]==='+' ? 1 : -1)
}
// Normalize to the glTF object convention. Include reflections on the outer
// scene node so skinning, animation tracks and vertex buffers remain intact.
export function correction(source, baked = {}, degrees = [0,0,0]) {
  const up = vector(source.up), front = vector(source.front)
  if (up.dot(front) !== 0) throw Error('向上轴和正面轴必须互相垂直')
  const x = new Vector3().crossVectors(up, front)
  if (source.hand === 'L') x.negate()
  const inv = new Matrix4().makeBasis(x, up, front).transpose()
  if (baked.bakedZ) inv.multiply(new Matrix4().makeRotationX(Math.PI/2))
  const scale = source.unit / (baked.bakedUnit ?? 1)
  if (!Number.isFinite(scale) || scale <= 0 || !degrees.every(Number.isFinite)) throw Error('比例或旋转值无效')
  inv.scale(new Vector3().setScalar(scale))
  return inv.premultiply(new Matrix4().makeRotationFromEuler(new Euler(...degrees.map(MathUtils.degToRad),'XYZ')))
}
