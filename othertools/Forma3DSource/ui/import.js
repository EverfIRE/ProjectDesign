import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js'
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'
import { TGALoader } from 'three/addons/loaders/TGALoader.js'
import { DDSLoader } from 'three/addons/loaders/DDSLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js'
import { formats, extension, cad, nativeFormats } from './formats.js'
import { sourceTopology } from './topology.js'
import { bindUnreal,readUnrealMesh } from './unreal.js'
import { preset } from './axes.js'
import { readMotion,prepareSkeleton } from './motion.js'

const string = b => new TextDecoder().decode(b)
const color = 0x808080
const surface = (g, tint=color) => {
  if (!g.getAttribute('position')?.count) throw Error('模型没有顶点')
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  const vertexColors=!!g.getAttribute('color')
  return new T.Mesh(g,new T.MeshStandardMaterial({
    color:vertexColors?0xffffff:tint,vertexColors,roughness:0.5,metalness:0,side:T.DoubleSide
  }))
}
function cloud(geometry) {
  return new T.Points(geometry,new T.PointsMaterial({
    size:2,sizeAttenuation:false,vertexColors:!!geometry.getAttribute('color')
  }))
}
function normalize(name) {
  try { name=decodeURIComponent(name) } catch {}
  return name.replace(/\\/g,'/').replace(/[?#].*$/,'').replace(/^(?:\.\/)+/,'')
}
export function assetsFor(info) {
  const urls=new Set(), refs=new Map(), missing=new Set()
  const label = f => f.webkitRelativePath || f.relativePath || f.name
  const add = (key,url) => refs.set(normalize(key).toLowerCase(),url)
  for (const file of info.files || []) {
    const url=URL.createObjectURL(file)
    urls.add(url)
    add(file.name,url)
    add(label(file),url)
  }
  const prefix=info.file ? label(info.file).slice(0,-info.file.name.length) : ''
  const urlFor = path => {
    if(info.ext==='fbx' && path.startsWith('blob:')) urls.add(path)
    if (/^(data|blob):/i.test(path)) return path
    const key=normalize(path)
    const leaf=key.split('/').pop()
    const local=refs.get((prefix+key).toLowerCase()) || refs.get(key.toLowerCase()) || refs.get(leaf.toLowerCase())
    if(local) return local
    if(info.url) {
      const safe=key.startsWith('/') || key.includes(':') || key.split('/').includes('..') ? leaf : key
      return info.url+'res/'+safe.split('/').map(encodeURIComponent).join('/')
    }
    missing.add(leaf)
    return 'data:application/octet-stream,'
  }
  const manager=new T.LoadingManager()
  manager.unrealSlots=!!info.unreal?.slots?.length
  manager.setURLModifier(urlFor)
  manager.addHandler(/\.tga$/i,new TGALoader(manager))
  manager.addHandler(/\.dds$/i,new DDSLoader(manager))
  manager.onError=url=>{
    if(!/^(data|blob):/i.test(url)) missing.add(normalize(url).split('/').pop().slice(0,90))
    else if(!missing.size) missing.add('无法解码贴图')
  }
  return {manager,urlFor,missing,release:()=>urls.forEach(url=>URL.revokeObjectURL(url))}
}

async function wasmConvert(info,buffer,signal) {
  const isCAD=cad.includes(info.ext)
  const extras=[]
  if(!isCAD && info.ext!=='ifc') for(const file of info.files||[]) {
    if(file!==info.file && !formats.includes(extension(file.name))) extras.push([file.name,await file.arrayBuffer()])
  }
  signal.throwIfAborted()
  const worker=new Worker('/convert-worker.js')
  let timeout, cancel
  try {
    return await new Promise((resolve,reject)=>{
      cancel=()=>reject(signal.reason)
      signal.addEventListener('abort',cancel,{once:true})
      timeout=setTimeout(()=>reject(Error('转换超时，请简化模型后重试。')),150000)
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data)
      worker.onerror=e=>reject(Error(e.message || '无法启动格式转换器'))
      worker.postMessage({isCAD,ext:info.ext,name:info.name,buffer,extras},[buffer,...extras.map(e=>e[1])])
    })
  } finally { clearTimeout(timeout);signal.removeEventListener('abort',cancel);worker.terminate() }
}
function ifcObject(parts) {
  const group=new T.Group(), finishes=new Map()
  for(const {vertices,indices,instances} of parts) {
    const geo=new T.BufferGeometry()
    const attributes=new T.InterleavedBuffer(vertices,6)
    geo.setAttribute('position',new T.InterleavedBufferAttribute(attributes,3,0))
    geo.setAttribute('normal',new T.InterleavedBufferAttribute(attributes,3,3))
    geo.setIndex(new T.BufferAttribute(indices,1))
    for(const {matrix,rgba} of instances) {
      const key=rgba.join()
      if(!finishes.has(key)) finishes.set(key,new T.MeshStandardMaterial({
        color:new T.Color(...rgba.slice(0,3)),side:T.DoubleSide,roughness:.58,
        transparent:rgba[3]<1,opacity:rgba[3]
      }))
      const mesh=new T.Mesh(geo,finishes.get(key))
      mesh.matrixAutoUpdate=false
      mesh.matrix.fromArray(matrix)
      group.add(mesh)
    }
  }
  return group
}
function cadObject(meshes) {
  const group=new T.Group()
  for(const m of meshes) {
    const g=new T.BufferGeometry()
    g.setAttribute('position',new T.BufferAttribute(m.points,3))
    if(m.normals) g.setAttribute('normal',new T.BufferAttribute(m.normals,3))
    g.setIndex(new T.BufferAttribute(m.indices,1))
    const mesh=surface(g, m.color ? new T.Color(...m.color) : color)
    if(m.faces?.some(face=>face.color)) {
      const materials=[mesh.material], indices=new Map()
      let previous=0
      for (const f of m.faces) {
        const a=f.first*3, b=(f.last+1)*3
        if(a>previous) g.addGroup(previous,a-previous,0)
        let id=0
        if(f.color) {
          const key=f.color.join()
          if(!indices.has(key)) {
            const mat=mesh.material.clone()
            mat.color.setRGB(...f.color)
            indices.set(key,materials.push(mat)-1)
          }
          id=indices.get(key)
        }
        g.addGroup(a,b-a,id)
        previous=b
      }
      if(previous<m.indices.length) g.addGroup(previous,m.indices.length-previous,0)
      mesh.material=materials
    }
    mesh.name=m.name||'Part'
    group.add(mesh)
  }
  return group
}

let ktx
const draco=new DRACOLoader().setDecoderPath('/libs/draco/').setWorkerLimit(3)
export async function readModel(info, renderer, signal, progress) {
  const {ext}=info
  const motion=ext==='motion' && info.sourceExt==='uasset'
  const mesh=ext==='fmesh' && info.sourceExt==='uasset' && info.unreal?.geometry
  if(!motion && !mesh && !formats.includes(ext)) throw Error('暂不支持此格式，请查看帮助中的可用格式。')
  if(nativeFormats.includes(ext)) throw Error('请在 Forma 3D 桌面版中打开此格式，转换需要本机软件。')
  let buffer=info.bytes
  delete info.bytes
  if(buffer) window.formaMark?.('shared')
  else {
    const response=info.file || await fetch(info.demo?'/MX-06.glb':info.url+'main',{signal})
    if(!info.file && !response.ok) throw Error('无法读取文件，请检查文件是否存在。')
    buffer=await response.arrayBuffer()
  }
  window.formaMark?.('bytes')
  if(!buffer.byteLength) throw Error('空文件无法预览')
  let basis=motion?{...preset('unreal'),note:'Unreal 骨骼轨道 · 厘米'}:info.basis
  if(mesh) basis={name:'UE 源网格',up:'+Z',front:'-Y',hand:'R',unit:.01,note:'已校正 UE 坐标 · 厘米'}
  if(!basis) {
    const probe=await fetch('/api/probe/'+ext, {
      signal,method:'POST',headers:{'Content-Type':'application/octet-stream'},body:buffer.slice(0,131072)
    })
    if(!probe.ok) throw Error('无法分析模型坐标，请重试。')
    basis=await probe.json()
  }
  window.formaMark?.('probe')
  if(info.sourceExt==='max') Object.assign(basis,{name:'3ds Max',note:'已校正 Z 轴 · 厘米为推定值',
    up:'+Z',front:'-Y',bakedZ:true,unit:.01})
  if(info.sourceExt==='uasset' && ext==='glb') {
    basis.name='UE → glTF'
    basis.note='已转换为 glTF 标准坐标 · 米'
  } else if(['ma','mb'].includes(info.sourceExt) || (info.sourceExt==='uasset' && ext==='fbx')) {
    basis.name=info.sourceExt==='uasset'?'UE → FBX':'Maya → FBX'
    basis.note='按导出的 FBX 轴向和单位校正'
  }
  if(info.name.match(/\.(blend|abc)$/i)) {basis.name='Blender → glTF';basis.note='已转换为 glTF 标准坐标'}
  progress(cad.includes(ext)?'正在三角化 CAD 曲面':'正在解析 '+ext.toUpperCase())
  signal.throwIfAborted()
  const resources=assetsFor(info), {manager,urlFor,missing}=resources
  let object, animations=[], adapter=ext.toUpperCase()
  const gltf=async bytes=>{
    ktx??=new KTX2Loader().setTranscoderPath('/libs/basis/').detectSupport(renderer)
    const result=await new GLTFLoader(manager).setDRACOLoader(draco).setKTX2Loader(ktx)
      .setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes,'')
    animations=result.animations
    return result.scene || result.scenes[0]
  }
  const fallback=async()=>{
    progress('正在用 Assimp 转换')
    const result=await wasmConvert(info,ext==='fbx'?buffer.slice(0):buffer,signal)
    adapter='Assimp'
    basis.bakedZ=false
    basis.bakedUnit=1
    return gltf(result.glb)
  }
  const size=info.size || buffer.byteLength
  try {
    window.formaMark?.('parse')
    switch(ext) {
      case 'fmesh':
        object=readUnrealMesh(buffer,info.unreal,manager)
        adapter='源网格直读'
        break
      case 'motion':
        object=readMotion(JSON.parse(string(buffer)))
        adapter='骨骼轨道'
        break
      case 'glb': case 'gltf': case 'vrm':
        object=await gltf(buffer)
        adapter='glTF'
        break
      case 'obj': {
        const text=string(buffer)
        const obj=new OBJLoader(manager)
        const libs=[...text.matchAll(/^\s*mtllib[ \t]+([^\r\n]+)/gmi)].map(m=>m[1].trim())
        let combined
        for(const lib of libs) {
          try {
            const req=await fetch(urlFor(lib),{signal})
            if(!req.ok) throw Error()
            const root=normalize(lib).split('/').slice(0,-1)
            const mtl=new MTLLoader(manager).parse(await req.text(),root.length ? root.join('/')+'/':'')
            if(!combined) combined=mtl
            else Object.assign(combined.materialsInfo,mtl.materialsInfo)
          } catch { missing.add(lib) }
        }
        if(combined) obj.setMaterials(combined)
        object=obj.parse(text)
        break
      }
      case 'fbx':
        try {
          object=new FBXLoader(manager).parse(buffer,'')
          const unit=object.userData.unitScaleFactor
          if(unit>0 && Number.isFinite(+unit)) basis.unit=Number(unit)/100
        } catch { object=await fallback() }
        break
      case 'stl': object=surface(new STLLoader().parse(buffer)); break
      case 'ply': {
        const geo=new PLYLoader().parse(buffer)
        object=geo.index?.count || geo[sourceTopology]?.faces ? surface(geo) : cloud(geo)
        break
      }
      case 'dae': {
        const {ColladaLoader}=await import('three/addons/loaders/ColladaLoader.js')
        const parsed=new ColladaLoader(manager).parse(string(buffer),'')
        object=parsed.scene
        animations=object.animations
        break
      }
      case '3ds': {
        const {TDSLoader}=await import('three/addons/loaders/TDSLoader.js')
        object=new TDSLoader(manager).parse(buffer,'')
        break
      }
      case '3mf': {
        const {ThreeMFLoader}=await import('three/addons/loaders/3MFLoader.js')
        const {unzipSync}=await import('fflate')
        const docs=unzipSync(new Uint8Array(buffer), {filter: f=>/3d\/[^/]+\.model$/i.test(f.name)})
        const xml=Object.values(docs)[0]
        const unit=xml && string(xml.subarray(0,4096)).match(/\bunit\s*=\s*["']([^"']+)/i)?.[1]
        basis.unit=({micron:1e-6,millimeter:0.001,centimeter:0.01,meter:1,inch:0.0254,foot:0.3048})[unit] || 0.001
        basis.note='3MF 打印坐标'
        object=new ThreeMFLoader(manager).parse(buffer)
        break
      }
      case 'amf': {
        const {AMFLoader}=await import('three/addons/loaders/AMFLoader.js')
        object=new AMFLoader(manager).parse(buffer)
        basis.note='AMF · 已换算为毫米'
        break
      }
      case 'usd': case 'usda': case 'usdc': case 'usdz': {
        const {USDLoader}=await import('three/addons/loaders/USDLoader.js')
        object=new USDLoader(manager).parse(buffer,'')
        break
      }
      case 'wrl': case 'vrml': {
        const {VRMLLoader}=await import('three/addons/loaders/VRMLLoader.js')
        object=new VRMLLoader(manager).parse(string(buffer),'')
        break
      }
      case 'kmz': {
        const {KMZLoader}=await import('three/addons/loaders/KMZLoader.js')
        object=new KMZLoader(manager).parse(buffer).scene
        break
      }
      case 'vox': {
        const {VOXLoader,buildMesh}=await import('three/addons/loaders/VOXLoader.js')
        object=new T.Group()
        for(const chunk of new VOXLoader().parse(buffer)) object.add(buildMesh(chunk))
        break
      }
      case 'pcd': {
        const {PCDLoader}=await import('three/addons/loaders/PCDLoader.js')
        object=new PCDLoader().parse(buffer)
        break
      }
      case 'xyz': {
        const {XYZLoader}=await import('three/addons/loaders/XYZLoader.js')
        object=cloud(new XYZLoader().parse(string(buffer)))
        break
      }
      case 'drc': {
        const geo=await new Promise((ok,fail)=>draco.parse(buffer,ok,fail))
        object=geo.index ? surface(geo) : cloud(geo)
        break
      }
      case 'vtk':case 'vtp': {
        const {VTKLoader}=await import('three/addons/loaders/VTKLoader.js')
        // VTKLoader reads 250 bytes even for a smaller valid ASCII document.
        const input=buffer.byteLength<250?new Uint8Array(250).fill(32):null
        if(input) input.set(new Uint8Array(buffer))
        object=surface(new VTKLoader().parse(input?.buffer || buffer))
        break
      }
      case 'bvh': {
        const {BVHLoader}=await import('three/addons/loaders/BVHLoader.js')
        const {skeleton,clip}=new BVHLoader().parse(string(buffer))
        object=new T.Group()
        const bone=skeleton.bones[0]
        object.add(bone)
        object.updateMatrixWorld(true)
        animations=[clip]
        break
      }
      case '3dm': {
        const {Rhino3dmLoader}=await import('three/addons/loaders/3DMLoader.js')
        const loader=new Rhino3dmLoader()
        loader.workerSourceURL='/rhino-worker.js'
        const wasm=await fetch('/vendor/rhino3dm.wasm',{signal})
        loader.libraryConfig.wasmBinary=await wasm.arrayBuffer()
        loader.libraryPending=Promise.resolve()
        let timeout
        try {
          object=await new Promise((ok,fail)=>{
            timeout=setTimeout(()=>fail(Error('Rhino 文档解析超时')),120000)
            signal.addEventListener('abort',()=>fail(signal.reason),{once:true})
            loader.parse(buffer,ok,fail)
          })
        } finally {clearTimeout(timeout);loader.dispose()}
        const units=object.userData.settings?.modelUnitSystem?.value
        const ratio=({1:1e-6,2:.001,3:.01,4:1,5:1000,8:.0254,9:.3048})[units]
        if(ratio) {basis.unit=ratio; basis.note='Rhino 文档单位'}
        break
      }
      case 'ifc':
        adapter='web-ifc'
        object=ifcObject((await wasmConvert(info,buffer,signal)).parts)
        break
      default:
        if(cad.includes(ext)) {
          adapter='Open CASCADE'
          object=cadObject((await wasmConvert(info,buffer,signal)).meshes)
        } else object=await fallback()
    }
    if(!object) throw Error('场景中没有可预览的对象')
    if(!animations?.length) animations=object.animations||[]
    if(info.unreal?.slots?.length) bindUnreal(object,info.unreal.slots,manager,ext==='glb')
    if(info.unreal?.sequence && animations.length===1) animations[0].name=info.unreal.sequence
    for(const {name,file} of info.unreal?.clips || []) {
      if(!/^clip_\d+\.(motion|fbx|glb)$/.test(file)) continue
      try {
        const response=await fetch(info.url+file,{signal})
        if(!response.ok) throw Error('无法读取动画片段')
        const secondary=motion ? readMotion(await response.json(),object) :
          file.endsWith('.glb') ? await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(),'') :
          new FBXLoader(manager).parse(await response.arrayBuffer(),'')
        const clip=secondary.animations?.[0]
        if(!clip?.tracks.length) throw Error('无骨骼轨道')
        clip.name=name
        animations.push(clip)
      } catch {
        signal.throwIfAborted()
        missing.add(name)
      }
    }
    const skeletonOnly=prepareSkeleton(object,animations)
    const inferAlpha=!['glb','gltf','vrm','blend','abc'].includes(info.sourceExt || ext)
    if(info.converter) adapter=info.converter+' → '+adapter
    return {object,animations,basis,size,adapter,resources,skeletonOnly,inferAlpha,unreal:info.unreal}
  } catch (e) {
    resources.release()
    if(missing.size) throw Error('缺少关联文件，请一起拖入模型及其资源。缺少 '+[...missing].slice(0,3).join('、'))
    throw e
  }
}
