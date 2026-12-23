import * as T from 'three'
import {useChannels} from './unreal.js'
import {AlphaInspection,dataCutout} from './base-color-alpha.js'

export const defaults=Object.freeze({color:'#808080',roughness:.5,metalness:0})

export function readyTexture(tex) {
  const img=tex?.image
  return !!(tex?.isTexture && img && img.complete!==false && img.width && img.height &&
    (img.data!==null || tex.isCompressedTexture))
}

const maps=['map','normalMap','roughnessMap','metalnessMap','aoMap','alphaMap',
  'bumpMap','displacementMap','emissiveMap','lightMap','envMap']
const physicalMaps=['specularColorMap','specularIntensityMap','clearcoatMap','clearcoatNormalMap',
  'clearcoatRoughnessMap','sheenColorMap','sheenRoughnessMap','transmissionMap','thicknessMap',
  'anisotropyMap','iridescenceMap','iridescenceThicknessMap','diffuseRoughnessMap']
const allMaps=[...maps,...physicalMaps]
const black=new T.Color(0)

function createPreview(source) {
  // MeshStandardMaterial evaluates emission + reflected radiance in linear RGB
  // with direct lights and PMREM. Color maps keep their sRGB decode, data maps
  // keep linear samples and the loader's UV channel, transform and handedness.
  const extended=source.specularMap || physicalMaps.some(k=>source[k])
  const mat=extended ? new T.MeshPhysicalMaterial() : new T.MeshStandardMaterial()
  for(const k of ['name','side','shadowSide','flatShading','visible','normalMapType',
    'bumpScale','displacementScale','displacementBias','aoMapIntensity','lightMapIntensity',
    'emissiveIntensity','polygonOffset','polygonOffsetFactor','polygonOffsetUnits']) {
    if(source[k]!==undefined) mat[k]=source[k]
  }
  if(source.normalScale) mat.normalScale.copy(source.normalScale)
  if(source.userData?.ueSurface) useChannels(mat,source.userData.ueSurface.channels)
  if(extended && source.isMeshPhysicalMaterial) {
    for(const key of ['clearcoatRoughness','sheenRoughness','thickness','attenuationDistance',
      'anisotropyRotation','iridescenceIOR','iridescenceThicknessMinimum','iridescenceThicknessMaximum',
      'specularIntensity']) mat[key]=source[key]
    for(const key of ['specularColor','clearcoatNormalScale','sheenColor','attenuationColor']) mat[key].copy(source[key])
  }
  return mat
}

function bindMaps(source,mat,auto,channels,cutoff) {
  let recompile=mat.transparent!==(auto && source.transparent)
  for(const key of mat.isMeshPhysicalMaterial ? allMaps : maps) {
    const map=source[key] ?? (key==='specularColorMap' ? source.specularMap : null)
    const tex=auto && readyTexture(map) ? map : null
    if(tex) channels.add(key)
    if(mat[key]!==tex) {
      mat[key]=tex
      recompile=true
    }
  }
  if(mat.isMeshPhysicalMaterial && source.isMeshPhysicalMaterial) {
    for(const key of ['clearcoat','sheen','transmission','anisotropy','iridescence','diffuseRoughness'])
      mat[key]=auto ? source[key] : 0
  }
  mat.transparent=auto && source.transparent
  mat.opacity=auto ? source.opacity : 1
  const side=cutoff && source.userData.ueSurface?.twoSided!==false ? T.DoubleSide : source.side
  if(mat.side!==side) {mat.side=side;recompile=true}
  mat.alphaTest=auto ? (cutoff || source.alphaTest) : 0
  mat.depthWrite=auto ? source.depthWrite : true
  mat.emissive.copy(mat.emissiveMap && source.emissive ? source.emissive : black)
  if(recompile) mat.needsUpdate=true
}

// Material copies own no textures. Restore the source materials before the
// asset is released so shared maps and ImageBitmaps are freed exactly once.
export class MaterialPreview {
  constructor(root, onCutout) {
    this.slots=[]
    this.copies=new Map()
    this.settings={style:'auto'}
    if(onCutout) this.alpha=new AlphaInspection(()=>{
      this.update(this.settings)
      onCutout()
    })
    const preview=source=>{
      if(!source) return source
      if(!this.copies.has(source)) this.copies.set(source,createPreview(source))
      return this.copies.get(source)
    }
    root.traverse(mesh=>{
      if(!mesh.isMesh) return
      const original=mesh.material
      const material=Array.isArray(original)?original.map(preview):preview(original)
      this.slots.push({mesh,original,material})
    })
    this.update(this.settings)
  }

  update(settings,rebind=true) {
    this.settings={...settings}
    const auto=settings.style==='auto'
    const displayed={}
    const candidates=new Set()
    if(rebind) this.mapped=new Set()
    for(const [source,mat] of this.copies) {
      if(rebind) {
        const ue=source.userData.ueSurface
        const cutoff=ue?.alphaMode ? ue.guessCutoff : .5
        const inspect=this.alpha && auto && cutoff>0 &&
          !source.transparent && source.opacity===1 && !source.alphaTest && !source.alphaMap &&
          !source.transmission && readyTexture(source.map)
        if(inspect) {
          // Native UE previews already have RGBA bytes. Sample before painting
          // to avoid an opaque first frame while the idle queue starts.
          if(ue && source.map.isDataTexture && !this.alpha.results.has(source.map.image))
            this.alpha.results.set(source.map.image,dataCutout(source.map))
          candidates.add(source.map)
        }
        bindMaps(source,mat,auto,this.mapped,inspect && this.alpha.results.get(source.map.image)===true ? cutoff : 0)
      }
      // A gray multiplier would darken albedo and zero would erase metal maps.
      // An edited channel becomes a multiplier until the user resets it.
      const unreal=auto && source.userData?.ueSurface
      const color=settings.color ?? (mat.map ? unreal?'#'+source.color.getHexString():'#ffffff' : defaults.color)
      mat.color.set(color)
      if(mat.map && unreal && settings.color===undefined) mat.color.copy(source.color)
      for(const key of ['roughness','metalness']) {
        mat[key]=settings[key] ?? (mat[key+'Map'] || (mat.map && unreal) ? source[key] ?? 1 : defaults[key])
      }
      // When all slots agree, show the actual multiplier in the editor.
      // Mixed selections show the untextured fallback until edited.
      for(const key of ['color','roughness','metalness']) {
        const value=key==='color' ? color : mat[key]
        if(!(key in displayed)) displayed[key]=value
        else if(displayed[key]!==value) displayed[key]=defaults[key]
      }
    }
    if(rebind) this.alpha?.update(candidates)
    this.values={...defaults,...displayed}
  }

  show(override) {
    const active=override || this.settings.style
    if(this.active===active) return
    this.active=active
    for(const {mesh,original,material} of this.slots) {
      mesh.material=override || (this.settings.style==='original' ? original : material)
    }
  }
  dispose() {
    this.alpha?.dispose()
    for(const {mesh,original} of this.slots) mesh.material=original
    for(const mat of this.copies.values()) mat.dispose()
    this.copies.clear()
    this.slots.length=0
  }
}
