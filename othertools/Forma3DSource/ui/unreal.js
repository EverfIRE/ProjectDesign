import * as T from 'three'

// Unreal material instances frequently pack unrelated grayscale channels
// into a single source texture. Swizzle in the shader instead of creating
// three decompressed copies or sending 4K pixels back through the CPU.
const packs={
  orm:'rgb',arm:'rgb',aorm:'rgb',ormmask:'rgb',mr:'-gb',msr:'-br',
  rma:'brg',mra:'bgr',mrao:'bgr',mraomask:'bgr',raom:'grb'
}

export function useChannels(mat,channels) {
  const {aoMap:a='r',roughnessMap:r='g',metalnessMap:m='b',alphaMap:opacity='g',ignoreBaseAlpha=false}=channels
  if(a+r+m+opacity==='rgbg' && !ignoreBaseAlpha) return
  mat.onBeforeCompile=shader=>{
    for(const [chunk,src,out] of [['roughnessmap_fragment','texelRoughness.g','texelRoughness.'+r],
        ['metalnessmap_fragment','texelMetalness.b','texelMetalness.'+m],
        ['aomap_fragment','vAoMapUv ).r','vAoMapUv ).'+a],
        ['alphamap_fragment','vAlphaMapUv ).g','vAlphaMapUv ).'+opacity],
        ['map_fragment','diffuseColor *= sampledDiffuseColor',ignoreBaseAlpha?
          'diffuseColor.rgb *= sampledDiffuseColor.rgb':'diffuseColor *= sampledDiffuseColor']]) {
      if(src!==out) shader.fragmentShader=shader.fragmentShader.replace('#include <'+chunk+'>',T.ShaderChunk[chunk].replace(src,out))
    }
  }
  mat.customProgramCacheKey=()=>a+r+m+opacity+Number(ignoreBaseAlpha)
}

export function bindUnreal(root,slots,manager) {
  if(!slots?.length) return
  const loader=new T.TextureLoader(manager), cache=new Map(), materials=new Map()
  const load=(file,srgb=false)=>{
    if(!/^surface_\d+\.png$/.test(file)) return null
    const id=file+srgb
    if(!cache.has(id)) {
      const texture=loader.load(file)
      texture.colorSpace=srgb ? T.SRGBColorSpace : T.NoColorSpace
      texture.name=file
      cache.set(id,texture)
    }
    return cache.get(id)
  }
  const key=s=>s?.replace(/[^\p{L}\d]/gu,'').toLowerCase()
  function surface(source,i) {
    if(materials.has(source)) return materials.get(source)
    const name=key(source.name)
    const slot=slots.find(s=>name && key(s.slot)===name) ??
      slots.find(s=>name && key(s.name)===name) ?? slots[i]
    const mat=new T.MeshStandardMaterial({name:slot?.name || source.name,color:0x808080,
      roughness:.5,metalness:0,side:source.side,vertexColors:false})
    materials.set(source,mat)
    const maps=slot?.maps || {}
    const alphaMode=slot?.alphaMode
    const opacity=['r','g','b','a'].includes(slot?.alphaChannel)?slot.alphaChannel:'g'
    const baseOpacity=!!maps.map && maps.alphaMap===maps.map && opacity==='a'
    const channels={}
    for(const [type,file] of Object.entries(maps)) {
      if(!Object.hasOwn(packs,type)) continue
      const texture=load(file)
      ;['aoMap','roughnessMap','metalnessMap'].forEach((field,index)=>{
        const channel=packs[type][index]
        if(channel!=='-') {mat[field]=texture;channels[field]=channel}
      })
    }
    for(const field of ['map','normalMap','emissiveMap','alphaMap','aoMap','roughnessMap','metalnessMap']) {
      if(!maps[field]) continue
      if(field==='alphaMap' && (alphaMode==='opaque' || baseOpacity)) continue
      mat[field]=load(maps[field],field==='emissiveMap'||(field==='map' && slot.srgb!==false))
      if(['aoMap','roughnessMap','metalnessMap'].includes(field)) channels[field]='r'
    }
    // UE tangent normals use the opposite green component to WebGL.
    if(mat.normalMap) mat.normalScale.y=slot.flipGreen ? 1 : -1
    if(mat.emissiveMap) mat.emissive.set(0xffffff)
    if(mat.alphaMap) {channels.alphaMap=opacity;channels.ignoreBaseAlpha=true}
    const cutoff=Number.isFinite(slot?.alphaCutoff)?T.MathUtils.clamp(slot.alphaCutoff,0,1):.3333
    const guessCutoff=alphaMode==='mask' && !mat.alphaMap && !baseOpacity ? cutoff : 0
    if(alphaMode==='blend') {mat.transparent=true;mat.depthWrite=false}
    else if(mat.alphaMap || (alphaMode==='mask' && baseOpacity)) mat.alphaTest=cutoff
    if(slot?.twoSided ?? !!mat.alphaMap) mat.side=T.DoubleSide
    if(mat.map) {
      mat.color.fromArray(slot.tint ?? [1,1,1])
      mat.roughness=T.MathUtils.clamp(slot.roughness ?? (mat.roughnessMap ? 1 : .5),0,1)
      mat.metalness=T.MathUtils.clamp(slot.metalness ?? (mat.metalnessMap ? 1 : 0),0,1)
    } else {
      mat.metalness=0
      mat.roughness=mat.roughnessMap ? 1 : .5
    }
    mat.userData.ueSurface={channels,alphaMode,guessCutoff,twoSided:slot?.twoSided}
    useChannels(mat,channels)
    return mat
  }
  root.traverse(o=>{
    if(o.isMesh) o.material=Array.isArray(o.material)?o.material.map(surface):surface(o.material,0)
  })
  const textures=new Set()
  for(const source of materials.keys()) {
    for(const item of Object.values(source)) if(item?.isTexture) textures.add(item)
    source.dispose()
  }
  for(const t of textures) t.dispose()
}
