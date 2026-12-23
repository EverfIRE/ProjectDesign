import {Float32BufferAttribute,Vector3} from 'three'

export function deferShape(geo,index,shape,transform,name) {
  // Mesh.updateMorphTargets only needs a name to bind the animation tracks.
  // Expand sparse deltas once the parser knows which tracks can deform a mesh.
  const attr=new Float32BufferAttribute(0,3)
  attr.name=name || shape.attrName
  attr.expand=()=>{
    const {head,next}=index
    const ids=shape.Indexes?.a || [], values=shape.Vertices?.a || []
    const result=new Float32BufferAttribute(geo.attributes.position.count*3,3)
    result.name=attr.name
    const v=new Vector3()
    for(let i=0;i<ids.length;i++) {
      const p=i*3
      // Match the upstream Float32 staging before applying the linear transform.
      v.set(Math.fround(values[p]),Math.fround(values[p+1]),Math.fround(values[p+2])).applyMatrix4(transform)
      for(let j=head[ids[i]];j;j=next[j-1]) result.setXYZ(j-1,v.x,v.y,v.z)
    }
    return result
  }
  geo.morphAttributes.position.push(attr)
}

export function finishShapes(scene) {
  const geometries=new Set()
  let animated=false
  for(const clip of scene.animations) {
    if(clip.tracks.some(t=>t.name.includes('.morphTargetInfluences') && t.values.some(v=>v!==0))) animated=true
  }
  scene.traverse(node=>{
    if(!node.geometry?.morphAttributes.position?.[0]?.expand) return
    geometries.add(node.geometry)
    if(node.morphTargetInfluences?.some(v=>v!==0)) animated=true
  })
  // Keep the names, indices and zero-valued tracks. A static neutral mesh
  // does not need hundreds of empty layers of GPU morph textures. If even
  // one clip uses morphs, preserve the complete set and its original order.
  for(const geo of geometries) {
    if(animated) geo.morphAttributes.position=geo.morphAttributes.position.map(a=>a.expand())
    else delete geo.morphAttributes.position
  }
}
