// Expensive importers live in a disposable worker, outside the UI thread.
// Neither receives filesystem access. Each request gets a fresh linear memory.
async function building(buffer) {
  importScripts('/vendor/web-ifc-api-iife.js')
  const api = new WebIFC.IfcAPI()
  await api.Init(name=>'/vendor/'+name.split('/').pop(),true)
  const id=api.OpenModel(new Uint8Array(buffer),{COORDINATE_TO_ORIGIN:true})
  if(id<0) throw Error('无法读取 IFC 数据')
  const parts=new Map(), transfer=[]
  try {
    api.StreamAllMeshes(id,flat=>{
      for(let i=0;i<flat.geometries.size();i++) {
        const placement=flat.geometries.get(i)
        if(placement.geomType!==0) continue
        const key=placement.geometryExpressID
        if(!parts.has(key)) {
          const g=api.GetGeometry(id,key)
          const vertices=api.GetVertexArray(g.GetVertexData(),g.GetVertexDataSize()).slice()
          const indices=api.GetIndexArray(g.GetIndexData(),g.GetIndexDataSize()).slice()
          g.delete()
          if(!indices.length || !vertices.length) continue
          parts.set(key,{vertices,indices,instances:[]})
          transfer.push(vertices.buffer,indices.buffer)
        }
        const {x,y,z,w}=placement.color
        parts.get(key).instances.push({matrix:placement.flatTransformation,
          rgba:placement.hasColor?[x,y,z,w]:[.63,.71,.8,1]})
      }
    },true)
  } finally { api.CloseModel(id) }
  if(!parts.size) throw Error('IFC 文件中未找到实体网格')
  postMessage({parts:[...parts.values()]},transfer)
}
self.onmessage = async ({data:{ext,name,buffer,extras,isCAD}}) => {
  try {
    if(ext==='ifc') await building(buffer)
    else if (isCAD) {
      importScripts('/vendor/occt-import-js.js')
      const oc=await occtimportjs({ locateFile: n=>'/vendor/'+n })
      const method = ext==='brep'?'ReadBrepFile':ext.startsWith('i')?'ReadIgesFile':'ReadStepFile'
      const model=oc[method](new Uint8Array(buffer), {linearUnit:'millimeter',
        linearDeflectionType:'bounding_box_ratio',linearDeflection:0.001,angularDeflection:0.4})
      if(!model.success || !model.meshes?.length) throw Error('CAD 数据中没有可三角化的曲面')
      const transfer = []
      const meshes = model.meshes.map(m => {
        const points = Float32Array.from(m.attributes.position.array)
        const normals = m.attributes.normal && Float32Array.from(m.attributes.normal.array)
        const indices = Uint32Array.from(m.index.array)
        transfer.push(points.buffer,indices.buffer)
        if(normals) transfer.push(normals.buffer)
        return {points,normals,indices,name:m.name,color:m.color,faces:m.brep_faces}
      })
      postMessage({meshes}, transfer)
    } else {
      importScripts('/vendor/assimpjs.js')
      const ai = await assimpjs({ locateFile: n=>'/vendor/'+n })
      const list = new ai.FileList()
      list.AddFile(name, new Uint8Array(buffer))
      for(const [filename,data] of extras) list.AddFile(filename, new Uint8Array(data))
      const model=ai.ConvertFileList(list,'glb2')
      if(!model.IsSuccess() || !model.FileCount()) throw Error('Assimp 无法解析此版本，或缺少关联文件')
      const glb = new Uint8Array(model.GetFile(0).GetContent()).slice().buffer
      postMessage({glb},[glb])
    }
  } catch (error) { postMessage({error:String(error?.message || error)}) }
}
