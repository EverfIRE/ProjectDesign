import * as T from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { writeFile } from 'node:fs/promises'

// Original showroom asset. Mechanical assemblies are batched separately by finish.
const v=(...a)=>new T.Vector3(...a)
const yAxis=v(0,1,0)
const mat=(name,color,metalness=.4,roughness=.3)=>Object.assign(new T.MeshStandardMaterial({color,roughness,metalness}),{name})
const orange=mat('Signal orange',0xff6813,.26,.29), graphite=mat('Graphite',0x242b33,.55,.34)
const joint=mat('Carbon',0x10151e,.24,.36), silver=mat('Brushed steel',0xc9cdd3,.83,.26)
const dark=mat('Titanium',0x555e68,.82,.31), black=mat('Rubber',0x10151a,.04,.46)
const stripe=mat('Flame',0xffad27,.26,.28), blue=mat('Indicator',0x2afacc)
blue.emissive.setHex(0x27ffcd)
const scene=new T.Scene(), half=Math.PI/2
function assembly(name,x=0,y=0,z=0,a=0,owner=scene) {
  const g=new T.Group()
  g.name=name;g.position.set(x,y,z);g.rotation.z=a
  owner.add(g)
  return g
}
function part(g,geo,m,x,y,z) {
  const mesh=new T.Mesh(geo,m)
  mesh.position.set(x,y,z)
  g.add(mesh)
  return mesh
}
function box(g,m,x,y,z,w,h,d,r=0,spin=0) {
  const b=part(g,r?new RoundedBoxGeometry(w,h,d,2,r):new T.BoxGeometry(w,h,d),m,x,y,z)
  b.rotation.z=spin
  return b
}
function disk(g,m,x,y,z,r,h,axis='y',n=48,bevel=.014) {
  let geo
  const b=Math.min(h*.38,r*.26,bevel)
  if (n<14) geo=new T.CylinderGeometry(r,r,h,n)
  else {
    const profile=[[0,-h/2],[r-b,-h/2],[r-b*.27,-h/2+b*.27],[r,-h/2+b],[r,h/2-b],[r-b*.27,h/2-b*.27],[r-b,h/2],[0,h/2]]
    geo=new T.LatheGeometry(profile.map(p=>new T.Vector2(...p)),n)
  }
  const o=part(g,geo,m,x,y,z)
  if(axis==='z') o.rotation.x=half
  if(axis==='x') o.rotation.z=-half
  return o
}
function tube(g,m,r,points) {
  const curve=new T.CatmullRomCurve3(points.map(p=>v(...p)))
  return part(g,new T.TubeGeometry(curve,40,r,12,false),m,0,0,0)
}
function rod(g,m,r,a,b) {
  const p=v(...a), q=v(...b),c=p.clone().lerp(q,.5)
  const o=disk(g,m,...c.toArray(),r,q.distanceTo(p),'y',20)
  o.quaternion.setFromUnitVectors(yAxis,q.sub(p).normalize())
}
function radial(n,fn,shift=0) {
  for(let i=0;i<n;i++){const a=i/n*2*Math.PI+shift;fn(Math.cos(a),Math.sin(a),a,i)}
}
function bolt(g,x,y,z,r=.022,axis='z') {
  disk(g,joint,x,y,z,r*1.36,.012,axis,12)
  disk(g,silver,x,y+(axis==='y'?.009:0),z+(axis==='z'?Math.sign(z)*.009:0),r,.019,axis,6)
  disk(g,black,x,y+(axis==='y'?.018:0),z+(axis==='z'?Math.sign(z)*.02:0),r*.46,.004,axis,6)
}
const base=assembly('01 • Turntable',-.70)
for(const [m,y,r,h] of [[joint,.034,.715,.068],[dark,.080,.728,.045],[graphite,.13,.72,.078],
  [graphite,.192,.57,.076],[silver,.23,.535,.026],[orange,.33,.528,.18],[joint,.433,.50,.04],
  [silver,.462,.49,.03],[graphite,.51,.484,.074],[orange,.566,.45,.071]]) disk(base,m,0,y,0,r,h,'y',72,.025)
radial(12,(c,s)=>bolt(base,c*.634,.17,s*.634,.034,'y'))
radial(28,(c,s,a,i)=>{
  const k=box(base,i%7===0?stripe:dark,.719*c,.125,.719*s,.011,i%7===0?.048:.02,.009)
  k.rotation.y=-a
})
for (const side of [-1,1]) {
  box(base,orange,0,.76,.293*side,.69,.51,.205,.088)
  box(base,graphite,-.28,.755,.295*side,.226,.45,.19,.064,.2)
}
box(base,graphite,0,.326,.51,.41,.12,.054,.02)
for(let i=0;i<5;i++) box(base,i===4?blue:black,(i-2)*.06,.326,.54,.041,.044,.01,.004)
function hub(g,x,y,r,d) {
  disk(g,orange,x,y,0,r,d,'z',64,.038)
  for(const side of [-1,1]) {
    const layer=(m,z,rad,h)=>disk(g,m,x,y,(d/2+z)*side,r*rad,h,'z',56)
    layer(graphite,.012,.84,.055)
    layer(silver,.047,.754,.032)
    layer(dark,.07,.685,.034)
    layer(joint,.093,.52,.037)
    layer(graphite,.115,.427,.025)
    layer(orange,.132,.338,.018)
    layer(black,.147,.206,.02)
    layer(silver,.158,.145,.017)
    radial(8,(c,s)=>bolt(g,x+c*r*.607,y+s*r*.607,(d/2+.088)*side,r*.052),.185)
  }
}
hub(base,0,.94,.427,.78)
const elbow=[-1.29,2.50], wrist=[.866,2.36]
function link(name,a,b,w,d) {
  const len=Math.hypot(b[0]-a[0],b[1]-a[1])
  const g=assembly(name,...a,0,Math.atan2(b[1]-a[1],b[0]-a[0]))
  box(g,orange,len*.5,0,0,len,w,d,.084)
  for(const s of [-1,1]) {
    box(g,graphite,len*.50,0,(d/2-.008)*s,len*.71,w*.65,.055,.027)
    box(g,orange,len*.50,0,(d/2+.018)*s,len*.69,w*.53,.048,.021)
    box(g,stripe,len*.46,w*.15,(d/2+.044)*s,len*.41,.016,.006)
    for(let i=0;i<4;i++) box(g,graphite,len*.34+.066*i,-.015,(d/2+.044)*s,.032,w*.224,.014,.006,-.37)
    for(const t of [.216,.785]) bolt(g,len*t,0,(d/2+.041)*s,.021)
    box(g,dark,len*.515,w*.46,s*d*.275,len*.58,.068,.055,.025)
  }
  return g
}
link('02 • Shoulder',[-.70,.94],elbow,.574,.486)
const piston=assembly('03 • Linear actuator')
rod(piston,graphite,.093,[-.327,.79,0],[-.56,1.51,0])
rod(piston,silver,.056,[-.56,1.51,0],[-.762,2.121,0])
rod(piston,dark,.114,[-.537,1.407,0],[-.58,1.537,0])
disk(piston,graphite,-.329,.802,0,.138,.316,'z')
disk(piston,silver,-.33,.801,.166,.075,.03,'z')
link('04 • Forearm',elbow,wrist,.462,.411)
const joints=assembly('05 • Joints')
hub(joints,...elbow,.389,.657)
hub(joints,...wrist,.292,.512)
const wiring=assembly('06 • Power and data')
for (const [i,z] of [-.121,0,.121].entries()){
  tube(wiring,black,.048,[[-1.095,.708,z],[-1.461,.942,z],[-1.693,1.55,z],[-1.754,2.226,z],[-1.524,2.69,z]])
  tube(wiring,i===1?orange:graphite,.043,[[-1.48,2.704,z],[-1.275,2.997,z],[-.9,3.039,z],[-.23,2.917,z],[.31,2.757,z],[.476,2.533,z]])
}
for(const y of [1.385,1.956]) box(wiring,dark,y<1.5?-1.644:-1.752,y,0,.147,.092,.377,.021,y<1.5?.31:.078)
box(wiring,dark,-.427,2.93,0,.094,.143,.352,.017,-.19)
box(wiring,graphite,.435,2.595,0,.237,.176,.389,.032,-.067)
const claw=assembly('07 • Gripper',...wrist,0,-.89)
const cap=(m,x,r,w)=>disk(claw,m,x,0,0,r,w,'x',52)
for (const args of [[orange,.227,.218,.316],[graphite,.381,.228,.091],[silver,.465,.188,.098],[joint,.551,.184,.086],
  [dark,.607,.19,.045],[orange,.684,.174,.114],[dark,.764,.192,.059],[graphite,.814,.172,.061]]) cap(...args)
box(claw,graphite,.903,0,0,.161,.63,.283,.035)
box(claw,silver,.992,0,0,.052,.588,.223,.012)
const fingers=[]
for (const sign of [-1,1]){
  const finger=assembly(sign>0?'09 • Jaw L':'08 • Jaw R',...wrist,0,-.89)
  fingers.push(finger)
  const y=sign*.237
  box(finger,graphite,1.065,y,0,.135,.161,.22,.014)
  box(finger,dark,1.203,y,0,.293,.111,.167,.02)
  box(finger,silver,1.407,y*.79,0,.222,.087,.121,.014,-sign*.505)
  box(finger,graphite,1.538,y*.583,0,.147,.08,.135,.01)
  box(finger,black,1.55,y*.38,0,.139,.037,.114,.009)
  for(let i=0;i<4;i++) box(finger,silver,1.5+.033*i,y*.314,0,.009,.012,.082)
  bolt(claw,.908,y,.145,.024)
  bolt(finger,1.069,y,.112,.022)
}
tube(claw,black,.025,[[.075,.202,0],[.267,.342,.021],[.624,.302,.01],[.756,.162,.015]])
for(const g of scene.children) {
  const groups=new Map()
  for(const o of g.children) {
    o.updateMatrix()
    const geo=o.geometry.clone().applyMatrix4(o.matrix)
    const arr=groups.get(o.material) || []
    geo.deleteAttribute('uv')
    arr.push(geo.index?geo.toNonIndexed():geo)
    groups.set(o.material,arr)
  }
  g.clear()
  for(const [material,geos] of groups) {
    const mesh=new T.Mesh(mergeVertices(mergeGeometries(geos),.00001),material)
    mesh.name=material.name
    g.add(mesh)
  }
}
globalThis.FileReader=class {
  async readAsArrayBuffer(blob) { this.result=await blob.arrayBuffer();this.onloadend() }
}
// Bind the meshes in rest space. Hard components use a single joint. The
// cable loops blend across pivots so they stay attached as the arm folds.
scene.updateMatrixWorld(true)
const parts=[...scene.children]
const bones=[], rest=[]
function bone(name,parent,p) {
  const b=new T.Bone()
  b.name=name
  b.position.copy(p)
  if(parent>=0) b.position.sub(rest[parent])
  const index=bones.push(b)-1
  rest.push(p)
  if(parent<0) scene.add(b)
  else bones[parent].add(b)
  return index
}
const stand=bone('Stand',-1,v(-.70,.07,0))
const turn=bone('Turn',stand,v(-.70,.455,0))
const shoulder=bone('Shoulder',turn,v(-.70,.94,0))
const arm=bone('Elbow',shoulder,v(...elbow,0))
const tool=bone('Wrist',arm,v(...wrist,0))
const forward=v(Math.cos(-.89),Math.sin(-.89),0)
const across=v(-forward.y,forward.x,0)
const palm=bone('Palm',tool,rest[tool].clone().addScaledVector(forward,.935))
const jaws=[-1,1].map((sign,i)=>{
  const jaw=bone(i?'JawL':'JawR',palm,rest[palm].clone().addScaledVector(across,sign*.237))
  bone(i?'TipL':'TipR',jaw,rest[palm].clone().addScaledVector(forward,.64).addScaledVector(across,sign*.126))
  return jaw
})
scene.updateMatrixWorld(true)
const skeleton=new T.Skeleton(bones)
const batches=new Map()
for(const g of parts) {
  for(const mesh of g.children) {
    const geo=mesh.geometry.applyMatrix4(mesh.matrixWorld)
    const pos=geo.attributes.position
    const indices=new Uint16Array(pos.count*4), weights=new Float32Array(pos.count*4)
    for(let i=0;i<pos.count;i++) {
      const x=pos.getX(i), y=pos.getY(i)
      let a=arm,b=arm,w=0
      if(g===base) a=y<.453?stand:turn
      else if(g.name.startsWith('02')) a=shoulder
      else if(g===piston) {a=turn;b=shoulder;w=T.MathUtils.smoothstep(y,.90,2.10)}
      else if(g===joints) a=x<0?arm:tool
      else if(g===wiring) {
        if(y<2.4 && x<-1){a=turn;b=shoulder;w=T.MathUtils.smoothstep(y,.86,1.57)}
        else {a=shoulder;b=arm;w=T.MathUtils.smoothstep(x,-1.65,-.75)}
      } else if(g===claw) a=tool
      else if(fingers.includes(g)) a=jaws[fingers.indexOf(g)]
      indices[4*i]=a; indices[4*i+1]=b
      weights[4*i]=1-w; weights[4*i+1]=w
    }
    geo.setAttribute('skinIndex',new T.Uint16BufferAttribute(indices,4))
    geo.setAttribute('skinWeight',new T.Float32BufferAttribute(weights,4))
    if(!batches.has(mesh.material)) batches.set(mesh.material,[])
    batches.get(mesh.material).push(geo)
  }
  scene.remove(g)
}
for(const [material,batch] of batches) {
  const mesh=new T.SkinnedMesh(mergeGeometries(batch),material)
  mesh.name=material.name
  mesh.frustumCulled=false
  mesh.bind(skeleton)
  scene.add(mesh)
}
function movement(name,keys) {
  const times=keys.map(k=>k[0]), tracks=[]
  for(const [i,id] of [turn,shoulder,arm,tool].entries()) {
    const axis=i===0?yAxis:v(0,0,1)
    const rotations=keys.flatMap(k=>new T.Quaternion().setFromAxisAngle(axis,k[i+1]).toArray())
    tracks.push(new T.QuaternionKeyframeTrack(bones[id].name+'.quaternion',times,rotations))
  }
  jaws.forEach((id,i)=>{
    const points=keys.flatMap(k=>bones[id].position.clone().addScaledVector(across,(i?1:-1)*k[5]).toArray())
    tracks.push(new T.VectorKeyframeTrack(bones[id].name+'.position',times,points))
  })
  return new T.AnimationClip(name,-1,tracks)
}
const animations=[
  movement('抓取与转运',[
    [0,0,0,0,0,0],[.55,0,-.08,-.07,-.17,.055],[1.35,0,-.19,-.16,-.28,.055],
    [1.74,0,-.19,-.16,-.28,-.058],[2.5,.03,.035,-.04,-.51,-.058],
    [3.57,.62,.035,-.04,-.51,-.058],[4.2,.62,-.19,-.16,-.28,-.058],
    [4.54,.62,-.19,-.16,-.28,.055],[5.17,.51,-.025,-.025,-.24,.03],[6.3,0,0,0,0,0]
  ]),
  movement('关节巡检',[
    [0,0,0,0,0,0],[.9,-.38,.11,-.14,.46,.067],[1.8,0,-.12,.15,-.55,-.05],
    [2.7,.49,.06,-.18,.29,.07],[3.6,.24,-.09,.11,-.26,-.055],[4.5,0,0,0,0,0]
  ])
]
const data=await new GLTFExporter().parseAsync(scene,{binary:true,animations})
await writeFile('app/wwwroot/MX-06.glb',new Uint8Array(data))
