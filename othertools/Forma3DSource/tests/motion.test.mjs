import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {anatomy,boneBox,prepareSkeleton,readMotion} from '../ui/motion.js'
import {Mannequin} from '../ui/mannequin.js'
import {bindUnreal} from '../ui/unreal.js'
import {MaterialPreview} from '../ui/materials.js'
import {metricFor} from '../ui/ruler.js'

function bone(name,parent,x,y,dx=0) {
  const key=[x,y,0,0,0,0,1,1,1,1]
  return {name,parent,keys:[...key,x+dx,...key.slice(1)]}
}
const take={name:'test',frames:1,duration:1,inferred:true,tracks:[
  bone('root','',0,0),bone('pelvis','root',0,1,2),bone('spine_01','pelvis',0,.35),
  bone('neck_01','spine_01',0,.25),bone('head','neck_01',0,.14),
  ...['l','r'].flatMap((side,i)=>[
    bone('upperarm_'+side,'spine_01',i?.23:-.23,.2),bone('lowerarm_'+side,'upperarm_'+side,0,-.21),
    bone('hand_'+side,'lowerarm_'+side,0,-.18),
    bone('thigh_'+side,'pelvis',i?.13:-.13,0),bone('calf_'+side,'thigh_'+side,0,-.46),bone('foot_'+side,'calf_'+side,0,-.43)
  ])
]}

test('bare transforms, UE and Mixamo names, inferred hierarchy, and independent clips',()=>{
  assert.equal(anatomy('mixamorig:RightForeArm'),'lowerarm_r')
  assert.equal(anatomy('lowerarm_l'),'lowerarm_l')
  assert.equal(anatomy('LeftUpLeg'),'thigh_l')
  const root=readMotion(take),bones=root.getObjectsByProperty('isBone',true)
  assert.ok(prepareSkeleton(root,root.animations))
  for(const b of bones) assert.equal(b.parent.name,take.tracks.find(t=>t.name===b.name).parent)
  const second=readMotion({...take,inferred:false},root)
  const mixer=new T.AnimationMixer(root)
  mixer.clipAction(second.animations[0]).play()
  mixer.setTime(.5)
  root.updateMatrixWorld(true)
  assert.equal(root.getObjectByName('pelvis').position.x,1)
  assert.equal(boneBox(bones).max.y.toFixed(2),'1.74')
  const scene=new T.Scene(), body=new Mannequin(scene,bones)
  const old=body.chest.instanceMatrix.array.slice()
  mixer.setTime(.65)
  root.updateMatrixWorld(true)
  body.update()
  assert.ok(body.head.count===1 && body.limbs.count>=8)
  assert.notDeepEqual(body.chest.instanceMatrix.array,old)
  for(const m of body.root.children) {
    assert.ok(m.instanceMatrix.array.every(Number.isFinite))
    assert.ok(m.count<=m.instanceMatrix.count)
  }
  body.dispose()
  assert.equal(scene.children.length,0)
  const nodes=new T.Group(),joint=new T.Group()
  joint.name='Hips'
  nodes.add(joint)
  assert.ok(prepareSkeleton(nodes,[{tracks:[{name:'Hips.position'}]}]))
  assert.ok(joint.isBone)
  assert.throws(()=>readMotion({...take,tracks:[{name:'root',keys:[0]}]}))
})

test('UE slots match by name, use packed channels, share texture storage, fall back per slot',()=>{
  const mesh=new T.Mesh(undefined,['plain','body'].map(name=>new T.MeshPhongMaterial({name})))
  const load=T.TextureLoader.prototype.load
  T.TextureLoader.prototype.load=()=>new T.DataTexture(new Uint8Array([120,170,40,255]),1,1)
  try {
    bindUnreal(mesh,[{slot:'body',maps:{map:'surface_000.png',msr:'surface_001.png',normalMap:'surface_002.png'},
      tint:[.55,.45,.35],roughness:.76},{slot:'plain',maps:{}}],new T.LoadingManager())
    const preview=new MaterialPreview(mesh)
    preview.show()
    const [fallback,skin]=mesh.material
    assert.equal(fallback.color.getHex(),0x808080)
    assert.equal(fallback.roughness,.5)
    assert.equal(skin.map.colorSpace,T.SRGBColorSpace)
    assert.deepEqual(skin.color.toArray(),[.55,.45,.35])
    assert.equal(skin.normalScale.y,-1)
    assert.equal(skin.roughness,.76)
    assert.ok(skin.roughnessMap===skin.metalnessMap)
    const shader={fragmentShader:'#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>'}
    skin.onBeforeCompile(shader)
    assert.match(shader.fragmentShader,/texelRoughness\.b/)
    assert.match(shader.fragmentShader,/texelMetalness\.r/)
    preview.update({style:'solid'})
    assert.equal(skin.map,null)
    assert.equal(skin.roughness,.5)
    preview.dispose()
  } finally {T.TextureLoader.prototype.load=load}
})
test('rulers and sidebar share metric scales',()=>{
  for(const [size,unit] of [[.00032,'μm'],[.05,'mm'],[1.731,'m'],[1050,'km']])
    assert.equal(metricFor([0,size,0])[1],unit)
})

test('reference pose has no synthetic animation or time slider',()=>{
  const model=readMotion({...take,frames:0,duration:0,inferred:false,
    tracks:take.tracks.map(b=>({...b,keys:b.keys.slice(0,10)}))})
  assert.ok(prepareSkeleton(model,model.animations))
  assert.equal(model.animations.length,0)
  assert.equal(model.getObjectByName('calf_r').parent.name,'thigh_r')
})
