import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdir,readFile,unlink} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {AnimationMixer,Texture,TextureLoader,Vector3} from 'three'
import {FBXLoader as Reference} from 'three/addons/loaders/FBXLoader.js'
import {fbxLoader} from '../tools/fbx-loader.mjs'
import {emitFace} from '../ui/fbx-index.js'
import {topologyLoaders} from '../tools/topology-loaders.mjs'

test('FBX index distinguishes control points, normals, colors and every UV layer',()=>{
  const b={vertex:[],indices:[],colors:[],normal:[],uvs:[],materialIndex:[],points:{head:new Uint32Array(4),next:[]}}
  // Points 0 and 3 occupy exactly the same position.
  const info={vertexPositions:[0,0,0, 1,0,0, 0,1,0, 0,0,0],normal:true,color:true,material:{mappingType:'ByPolygon'}}
  const emit=(p,mat,n=0,c=0,u=0)=>emitFace(b,info,[p*3,0,0,3,4,5,6,7,8],mat,
    [n,0,1,0,0,1,0,0,1],[c,0,0,0,0,0,0,0,0],[[0,0,1,0,0,1],[u,0,1,0,0,1]],[],[],[[0,1,2]])
  emit(0,0);emit(3,0);emit(0,1,1);emit(0,1,0,1);emit(0,1,0,0,1e-7);emit(0,1)
  assert.deepEqual(b.indices,[0,1,2,3,1,2,4,1,2,5,1,2,6,1,2,0,1,2])
  assert.deepEqual(b.materialIndex,[...Array(6).fill(0),...Array(12).fill(1)])
  assert.equal(b.vertex.length,7*3)
  assert.deepEqual([...b.points.head],[7,2,3,4])
  assert.deepEqual(b.points.next,[0,0,0,0,1,5,6])
})

async function adapted() {
  await mkdir('artifacts',{recursive:true})
  const outfile=resolve('artifacts/fbx-test-'+process.pid+'.mjs')
  const contents=[
    "export {infoFor} from './ui/viewer.js'",
    ...['FBX','OBJ','PLY'].map(name=>"export {"+name+"Loader} from './node_modules/three/examples/jsm/loaders/"+name+"Loader.js'")
  ].join('\n')
  await build({stdin:{contents,resolveDir:resolve('.')},bundle:true,
    external:['three'],platform:'node',format:'esm',outfile,plugins:[fbxLoader,topologyLoaders]})
  try {return await import(pathToFileURL(outfile))}
  finally {await unlink(outfile)}
}

const {FBXLoader:Fast,OBJLoader,PLYLoader,infoFor}=await adapted()
test('OBJ counts global vertices once across groups, before triangulation',()=>{
  const scene=new OBJLoader().parse('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 0\ng a\nf 1 2 3 4\ng b\nf -1 2 3\n')
  const {vertices,faces,triangles,renderVertices}=infoFor(scene)
  assert.deepEqual([vertices,faces,triangles,renderVertices],[5,2,3,9])
})
test('PLY retains quad count',()=>{
  const bytes=new TextEncoder().encode(['ply','format ascii 1.0','element vertex 4','property float x','property float y',
    'property float z','element face 1','property list uchar int vertex_indices','end_header',
    '0 0 0','1 0 0','1 1 0','0 1 0','4 0 1 2 3',''].join('\n'))
  const geometry=new PLYLoader().parse(bytes.buffer)
  const {vertices,faces,triangles}=infoFor({traverse:fn=>fn({geometry,isMesh:true})})
  assert.deepEqual([vertices,faces,triangles],[4,1,2])
})

const meshList=root=>{
  const meshes=[]
  root.traverse(o=>{if(o.isMesh)meshes.push(o)})
  return meshes
}
const samples=[['morph','artifacts/samples/morph.fbx'],['neutral','artifacts/samples/neutral.fbx']]
if(process.env.FORMA_COMPARE_FBX) samples.push(['local',process.env.FORMA_COMPARE_FBX])
for(const [name,file] of samples) if(existsSync(file)) test(name+' preserves FBX topology, clip tracks and sampled poses',async()=>{
  const src=await readFile(file)
  const bytes=src.buffer.slice(src.byteOffset,src.byteOffset+src.byteLength)
  // No image decoding or disk access via the model's external references.
  const load=TextureLoader.prototype.load
  let a,b
  try {
    TextureLoader.prototype.load=()=>new Texture()
    a=new Reference().parse(bytes,'')
    b=new Fast().parse(bytes,'')
  } finally {TextureLoader.prototype.load=load}
  const left=meshList(a), right=meshList(b)
  const {vertices,faces,triangles,renderVertices}=infoFor(b)
  assert.ok(faces>0 && vertices>0)
  if(name!=='local') assert.deepEqual([vertices,faces,triangles],[6,2,4])
  if(file.endsWith('body_head_grid_v2.fbx')) {
    assert.deepEqual([vertices,faces,triangles],[16370,16831,32494])
    assert.ok(renderVertices>=vertices && renderVertices<20000)
  }
  assert.equal(left.length,right.length)
  assert.equal(a.animations.length,b.animations.length)
  if(name==='morph') assert.ok(b.animations.some(c=>c.tracks.some(t=>t.name.includes('morphTargetInfluences')&&t.values.some(v=>v))))
  let targets=0,checked=0,oldBytes=0,newBytes=0
  for(const [index,obj] of left.entries()){
    const other=right[index]
    assert.deepEqual(obj.morphTargetDictionary,other.morphTargetDictionary)
    assert.deepEqual(obj.morphTargetInfluences,other.morphTargetInfluences)
    targets+=obj.morphTargetInfluences?.length||0
    assert.deepEqual(obj.geometry.groups,other.geometry.groups)
    const expanded=other.geometry.index?other.geometry.toNonIndexed():other.geometry
    newBytes+=other.geometry.index?.array.byteLength||0
    for(const [key,attr] of Object.entries(obj.geometry.attributes)) {
      assert.deepEqual(expanded.attributes[key].array,attr.array,key)
      oldBytes+=attr.array.byteLength
      newBytes+=other.geometry.attributes[key].array.byteLength
    }
    if(name==='neutral') assert.equal(other.geometry.morphAttributes.position,undefined)
    if(expanded.morphAttributes.position)
      for(const [j,delta] of expanded.morphAttributes.position.entries())
        assert.deepEqual(delta.array,obj.geometry.morphAttributes.position[j].array)
  }
  const ma=new AnimationMixer(a), mb=new AnimationMixer(b)
  const v=new Vector3(),w=new Vector3()
  for(let n=0;n<Math.max(a.animations.length,1);n++){
    const clip=a.animations[n]
    if(clip) {
      assert.equal(clip.duration,b.animations[n].duration)
      assert.deepEqual(clip.tracks.map(t=>t.name),b.animations[n].tracks.map(t=>t.name))
      ma.clipAction(clip).play();mb.clipAction(b.animations[n]).play()
    }
    const poses=!clip?1:(name==='local'?5:25)
    for(let k=0;k<poses;k++) {
      const time=(clip?.duration||0)*k/poses
      ma.setTime(time);mb.setTime(time)
      a.updateMatrixWorld(true);b.updateMatrixWorld(true)
      for(const [i,obj] of left.entries()) for(let j=0;j<obj.geometry.attributes.position.count;j++) {
        obj.getVertexPosition(j,v).applyMatrix4(obj.matrixWorld)
        right[i].getVertexPosition(right[i].geometry.index?.getX(j)??j,w).applyMatrix4(right[i].matrixWorld)
        assert.ok(v.distanceToSquared(w)<1e-12,'Different deformed vertex')
        checked++
      }
    }
    ma.stopAllAction();mb.stopAllAction()
  }
  if(name!=='local') assert.ok(targets>0)
  console.log(name,{vertices,faces,triangles,renderVertices,oldBytes,newBytes,targets,checked})
})
