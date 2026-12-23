// FBX positions, weights and morph deltas are keyed by control point. UVs,
// colors and normals may instead differ at every face corner. Never use XYZ
// as a key: even exactly coincident control points can move independently.
function matches(dst,src,id,corner,size) {
  for(let k=0;k<size;k++) {
    if(!Object.is(dst[id*size+k],src[corner*size+k])) return false
  }
  return true
}

function copy(dst,src,corner,size) {
  const start=corner*size
  for(let k=0;k<size;k++) dst.push(src[start+k])
}

function sameCorner(b,info,id,i,normals,colors,uvs) {
  if(info.normal && !matches(b.normal,normals,id,i,3)) return false
  if(info.color && !matches(b.colors,colors,id,i,3)) return false
  for(let j=0;j<uvs.length;j++) if(!matches(b.uvs[j],uvs[j],id,i,2)) return false
  return true
}

// Keep Three's triangulation, winding and material runs. The one-based
// control-point lists double as the reverse index for deferred blend shapes.
export function emitFace(b,info,positions,material,normals,colors,uvs,weights,bones,triangles) {
  const {head,next}=b.points
  const grouped=info.material && info.material.mappingType!=='AllSame'
  for(const tri of triangles) {
    for(let k=0;k<3;k++) {
      const i=tri[k], point=positions[i*3]/3
      let link=head[point]
      // Bound work for adversarial fans with a different UV at every corner.
      let remaining=16
      while(link && !sameCorner(b,info,link-1,i,normals,colors,uvs)) {
        link=--remaining ? next[link-1] : 0
      }
      if(!link) {
        next.push(head[point])
        link=head[point]=next.length
        copy(b.vertex,info.vertexPositions,point,3)
        if(info.normal) copy(b.normal,normals,i,3)
        if(info.color) copy(b.colors,colors,i,3)
        if(info.skeleton) {
          copy(b.vertexWeights,weights,i,4)
          copy(b.weightsIndices,bones,i,4)
        }
        for(let j=0;j<uvs.length;j++) copy(b.uvs[j]??=[],uvs[j],i,2)
      }
      b.indices.push(link-1)
      if(grouped) b.materialIndex.push(material)
    }
  }
}
