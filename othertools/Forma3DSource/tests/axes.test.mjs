import test from 'node:test'
import assert from 'node:assert/strict'
import {Vector3,Matrix4} from 'three'
import {profiles,preset,correction,vector,directions} from '../ui/axes.js'
const near = (a,b) => assert.ok(a.distanceTo(b)<1e-8, JSON.stringify({a,b}))
for(const id in profiles) test(id+' → glTF',()=>{
  const p=preset(id), m=correction(p)
  near(vector(p.up).applyMatrix4(m),new Vector3(0,p.unit,0))
  near(vector(p.front).applyMatrix4(m),new Vector3(0,0,p.unit))
  assert.equal(m.determinant()<0, p.hand==='L')
})
test('Unreal centimeters and left-handed reflection',()=>{
  const m=correction(preset('unreal'))
  near(new Vector3(100,200,300).applyMatrix4(m),new Vector3(-2,3,1))
})
test('Loader-baked Z and mm will not be applied twice',()=>{
  const m=correction(preset('cad'),{bakedZ:true,bakedUnit:0.001})
  m.elements.forEach((v,i)=>assert.ok(Math.abs(v-new Matrix4().elements[i])<1e-10))
})
test('Only 48 orthogonal signed bases allowed',()=>{
  let count=0
  for (const up of directions) for(const front of directions) for(const hand of ['R','L']) {
    const p={up,front,hand,unit:1}
    if(up[1]===front[1]) assert.throws(()=>correction(p))
    else {count++;assert.equal(Math.abs(correction(p).determinant()),1)}
  }
  assert.equal(count,48)
})
test('Per-axis rotation',()=>{
  near(vector('+Y').applyMatrix4(correction(preset('gltf'),{},[90,0,0])),vector('+Z'))
})
