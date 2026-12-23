import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {MaterialPreview} from '../ui/materials.js'

function texture(space=T.NoColorSpace) {
  const t=new T.DataTexture(new Uint8Array([255,192,0,255]),1,1)
  t.colorSpace=space
  return t
}
test('plain surfaces use sRGB mid-gray in the linear lighting pipeline',()=>{
  const source=new T.MeshPhongMaterial({color:0xff0000,side:T.DoubleSide})
  const mesh=new T.Mesh(undefined,source)
  const preview=new MaterialPreview(mesh)
  preview.show()
  assert.ok(mesh.material.isMeshStandardMaterial)
  assert.equal(mesh.material.color.getHex(),0x808080)
  assert.ok(Math.abs(mesh.material.color.r-.21586)<.00001)
  assert.equal(mesh.material.roughness,.5)
  assert.equal(mesh.material.metalness,0)
  assert.equal(mesh.material.side,T.DoubleSide)
  const copy=mesh.material
  preview.update({style:'auto',color:'#4090FF',roughness:.14,metalness:.76})
  assert.equal(mesh.material,copy)
  assert.equal(copy.color.getHex(),0x4090ff)
  assert.equal(copy.roughness,.14)
  assert.equal(copy.metalness,.76)
  assert.equal(source.color.getHex(),0xff0000)
})
test('PBR channels, UVs, transparency and shared multi-material slots survive toggles',()=>{
  const color=texture(T.SRGBColorSpace), orm=texture(), normal=texture()
  normal.channel=1
  normal.repeat.set(4,2)
  const src=new T.MeshStandardMaterial({map:color,metalnessMap:orm,roughnessMap:orm,metalness:.9,roughness:.75,
    normalMap:normal,aoMap:orm,alphaMap:orm,transparent:true,opacity:.7,alphaTest:.25})
  src.normalScale.set(1,-1)
  const sources=[src,new T.MeshBasicMaterial(),src]
  const mesh=new T.Mesh(undefined,sources)
  const view=new MaterialPreview(mesh)
  view.show()
  const [a,b,c]=mesh.material
  assert.equal(a,c)
  assert.equal(view.copies.size,2)
  assert.equal(a.color.getHex(),0xffffff)
  assert.equal(b.color.getHex(),0x808080)
  for(const k of ['map','normalMap','aoMap','metalnessMap','roughnessMap','alphaMap',
    'transparent','alphaTest','opacity','metalness','roughness']) assert.equal(a[k],src[k],k)
  assert.deepEqual(a.normalScale.toArray(),[1,-1])
  view.update({style:'solid'})
  assert.equal(a.map,null)
  assert.equal(a.normalMap,null)
  assert.equal(a.transparent,false)
  assert.equal(a.color.getHex(),0x808080)
  view.update({style:'original'})
  view.show()
  assert.equal(mesh.material,sources)
  view.update({style:'auto',color:'#00ffff',metalness:.4,roughness:.3})
  view.show()
  assert.equal(a.map,color)
  assert.equal(a.color.getHex(),0x00ffff)
  assert.equal(a.metalness,.4)
  assert.equal(a.roughness,.3)
  assert.equal(src.roughness,.75)
  assert.equal(orm.colorSpace,T.NoColorSpace)
  let releases=0
  for(const item of [a,b,color,orm,src]) item.addEventListener('dispose',()=>releases++)
  view.dispose()
  assert.equal(releases,2)
  assert.equal(mesh.material,sources)
})
test('unresolved FBX maps stay gray and are rebound when decoded',()=>{
  const src=new T.MeshLambertMaterial({map:new T.Texture()})
  const mesh=new T.Mesh(undefined,src)
  const view=new MaterialPreview(mesh)
  view.show()
  const preview=mesh.material
  assert.equal(preview.map,null)
  assert.equal(preview.color.getHex(),0x808080)
  const version=preview.version
  src.map.image={complete:true,width:512,height:512}
  view.update(view.settings)
  assert.equal(preview.map,src.map)
  assert.equal(preview.color.getHex(),0xffffff)
  assert.ok(preview.version>version)
})
test('Phong specular and physical extension maps remain active only in texture mode',()=>{
  const specular=texture(T.SRGBColorSpace)
  const phong=new T.MeshPhongMaterial({specularMap:specular})
  const lacquer=new T.MeshPhysicalMaterial({clearcoat:.65,clearcoatMap:texture(),clearcoatNormalMap:texture()})
  const mesh=new T.Mesh(undefined,[phong,lacquer])
  const view=new MaterialPreview(mesh)
  view.show()
  const [a,b]=mesh.material
  assert.equal(a.specularColorMap,specular)
  assert.equal(b.clearcoat,.65)
  assert.equal(b.clearcoatMap,lacquer.clearcoatMap)
  assert.equal(b.clearcoatNormalMap,lacquer.clearcoatNormalMap)
  const version=b.version
  view.update({style:'auto',roughness:.8},false)
  assert.equal(b.version,version)
  assert.equal(b.roughness,.8)
  view.update({style:'solid'})
  assert.equal(a.specularColorMap,null)
  assert.equal(b.clearcoat,0)
  assert.equal(b.clearcoatMap,null)
  assert.equal(lacquer.clearcoat,.65)
})
