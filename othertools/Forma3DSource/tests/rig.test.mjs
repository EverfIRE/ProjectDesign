import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'
import { AnimationMixer,Vector3,Box3 } from 'three'
const raw=async file=>{
  const data=await readFile(file)
  return data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)
}
function validate(scene,clips) {
  const meshes=[]
  scene.traverse(obj=>{if(obj.isSkinnedMesh) meshes.push(obj)})
  assert.ok(meshes.length>0)
  assert.ok(clips.length>0)
  function points() {
    scene.updateMatrixWorld(true)
    const vs=[]
    for(const m of meshes) {
      const g=m.geometry
      for(let i=0;i<g.attributes.position.count;i+=7) {
        const p=m.getVertexPosition(i,new Vector3()).applyMatrix4(m.matrixWorld)
        assert.ok(p.toArray().every(Number.isFinite))
        vs.push(p)
      }
    }
    return vs
  }
  const rest=points()
  const size=new Box3().setFromPoints(rest).getSize(new Vector3()).length()
  const mixer=new AnimationMixer(scene)
  for(const clip of clips) {
    const action=mixer.clipAction(clip).play()
    let moved=0
    for(const f of [.27,.43,.57,.81]) {
      mixer.setTime(clip.duration*f)
      const pose=points()
      moved=Math.max(moved,pose.filter((p,i)=>p.distanceTo(rest[i])>size*.015).length)
    }
    assert.ok(moved>rest.length*.05,'No substantial skin deformation in '+clip.name)
    action.stop()
    const restored=points()
    assert.ok(restored.every((p,i)=>p.distanceTo(rest[i])<size*1e-4))
    console.log(clip.name,'moved',moved,'of',rest.length,'sampled vertices')
  }
  return meshes
}
test('Both MX-06 actions deform real skin weights and return to bind pose',async()=>{
  const {scene,animations}=await new GLTFLoader().parseAsync(await raw('app/wwwroot/MX-06.glb'),'')
  assert.equal(animations.length,2)
  const meshes=validate(scene,animations)
  assert.equal(meshes.length,8)
  assert.equal(meshes[0].skeleton.bones.length,10)
  let mixed=0
  for(const m of meshes) {
    const g=m.geometry
    const w=g.attributes.skinWeight
    for(let i=0;i<w.count;i++) {
      assert.ok(Math.abs(w.getX(i)+w.getY(i)+w.getZ(i)+w.getW(i)-1)<1e-5)
      if(w.getY(i)>.01 && w.getY(i)<.99) mixed++
    }
  }
  assert.ok(mixed>100)
  console.log(mixed,'blended cable/actuator vertices')
})
if(process.env.FORMA_TEST_MAYA) test('Maya Binary through FBX deforms skin',async()=>{
  const scene=new FBXLoader().parse(await raw(process.env.FORMA_TEST_MAYA),'')
  const meshes=validate(scene,scene.animations)
  assert.equal(meshes[0].skeleton.bones.length,3)
})
