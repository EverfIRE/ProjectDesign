import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { correction } from './axes.js'
import { RigOverlay } from './rig.js'
import { MaterialPreview,readyTexture } from './materials.js'
import { sourceTopology } from './topology.js'
import { anatomy,boneBox } from './motion.js'
import { Mannequin } from './mannequin.js'
import { drawRulers } from './ruler.js'

const V=(x,y,z)=>new T.Vector3(x,y,z)
const deg=T.MathUtils.degToRad
const initial=V(.48,.34,1).normalize()
const FOV=33
const tan=Math.tan(deg(FOV/2))
function groundGrid() {
  const geometry=new T.PlaneGeometry(120,120).rotateX(-Math.PI/2)
  return new T.Mesh(geometry,new T.ShaderMaterial({
    transparent:true,depthWrite:false,side:T.DoubleSide,
    vertexShader:'varying vec2 coord; void main(){coord=position.xz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:[
      'varying vec2 coord;',
      'float line(float period){vec2 p=coord/period;vec2 q=abs(fract(p-0.5)-0.5)/max(fwidth(p),vec2(0.0001));return 1.0-min(1.,min(q.x,q.y));}',
      'void main(){float a=(.128*line(.45)+.10*line(2.25))*(1.-smoothstep(1.,10.,length(coord)));',
      'gl_FragColor=vec4(.54,.62,.69,a);}'
    ].join('\n')
  }))
}

export function infoFor(object) {
  const data={renderVertices:0,triangles:0,meshes:0,materials:new Set(),textureCount:new Set(),points:0,skinned:0,bones:[]}
  let vertices=0,faces=0,complete=true
  object.traverse(node=>{
    if(node.isLight) node.visible=false
    if(node.isBone) data.bones.push(node)
    if(node.isSkinnedMesh) {
      data.skinned++
      node.frustumCulled=false
    }
    const geometry=node.geometry
    if(!geometry?.attributes.position) return
    const count=geometry.attributes.position.count
    const n=node.isInstancedMesh ? node.count : 1
    data.renderVertices+=count*n
    const source=geometry[sourceTopology]
    if(source) {
      vertices+=source.vertices*n
      faces+=source.faces*n
    } else if(node.isMesh && n>0) complete=false
    if (node.isPoints) {
      data.points+=count
      if(node.material?.isPointsMaterial) {node.material.sizeAttenuation=false;node.material.size=2.5}
    }
    if(node.isMesh) {
      data.meshes+=n
      data.triangles+=Math.floor((geometry.index?.count ?? count)/3)*n
      node.castShadow=true
      node.receiveShadow=true
    }
    for(const mat of [node.material].flat().filter(Boolean)) {
      data.materials.add(mat)
      for(const t of Object.values(mat)) if(t?.isTexture) data.textureCount.add(t)
    }
  })
  if(!data.renderVertices && !data.bones.length) throw Error('没有可显示的网格、骨架、线条或点。')
  // OBJ uses one global vertex table even when its faces span many objects.
  // FBX totals follow the same instance convention as the triangle count.
  const source=object[sourceTopology] ?? (complete && vertices ? {vertices,faces} : null)
  data.vertices=source?.vertices ?? data.renderVertices
  data.faces=source?.faces ?? null
  const textures=[...data.textureCount]
  return {...data,materials:data.materials.size,get textures(){return textures.filter(readyTexture).length}}
}

export function release(asset) {
  if(!asset) return
  const disposable=new Set()
  asset.object.traverse(node=>{
    if(node.geometry) disposable.add(node.geometry)
    if(node.skeleton) disposable.add(node.skeleton)
    for(const mat of [node.material].flat().filter(Boolean)) {
      disposable.add(mat)
      for(const v of Object.values(mat)) if(v?.isTexture) disposable.add(v)
    }
  })
  for (const item of disposable) {
    item.dispose()
    if(item.isTexture) item.source?.data?.close?.()
  }
  asset.resources.release()
}

export class Viewer {
  constructor(host) {
    this.host=host
    this.active=true
    // Let Windows and the browser select the GPU on hybrid systems.
    const renderer=this.renderer=new T.WebGLRenderer({alpha:true,antialias:true,stencil:true})
    host.prepend(renderer.domElement)
    renderer.domElement.id='render'
    renderer.setPixelRatio(Math.min(window.devicePixelRatio,2))
    renderer.outputColorSpace=T.SRGBColorSpace
    renderer.toneMapping=T.ACESFilmicToneMapping
    renderer.toneMappingExposure=.85
    renderer.shadowMap.type=T.PCFShadowMap
    const scene=this.scene=new T.Scene()
    scene.environmentIntensity=.34
    const key=new T.DirectionalLight(0xfff6ec,2.32)
    key.position.set(4.5,8,3)
    key.castShadow=true
    Object.assign(key.shadow.camera,{left:-4.5,right:4.5,top:4.5,bottom:-4.5,near:1,far:20})
    key.shadow.camera.updateProjectionMatrix()
    key.shadow.mapSize.set(2048,2048)
    key.shadow.normalBias=.006
    key.shadow.bias=-.00024
    key.shadow.radius=5
    const rim=new T.DirectionalLight(0xddeaff,2.1)
    rim.position.set(-4,5,-6)
    scene.add(key,rim,new T.HemisphereLight(0xeef7ff,0xb8c1ce,.50))
    this.grid=groundGrid()
    this.floor=new T.Mesh(new T.PlaneGeometry(50,50).rotateX(-Math.PI/2),
      new T.ShadowMaterial({opacity:.39,transparent:true,depthWrite:false}))
    this.floor.receiveShadow=true
    this.floor.renderOrder=2
    this.center=new T.Group()
    this.aligned=new T.Group()
    this.aligned.matrixAutoUpdate=false
    this.center.add(this.aligned)
    scene.add(this.center,this.grid,this.floor)
    this.perspective=new T.PerspectiveCamera(FOV,1,.006,500)
    this.ortho=new T.OrthographicCamera(-1,1,1,-1,.001,500)
    this.camera=this.perspective
    this.camera.position.copy(initial).multiplyScalar(9)
    this.controls=new OrbitControls(this.camera,renderer.domElement)
    this.controls.enableDamping=true
    this.controls.dampingFactor=.12
    this.controls.autoRotateSpeed=1.45
    this.controls.maxDistance=140
    this.controls.minDistance=.05
    this.controls.minZoom=.035
    this.controls.maxZoom=100
    this.controls.addEventListener('change',()=>this.invalidate())
    this.axis=host.querySelector('#gizmo')
    this.axis.addEventListener('click',e=>{
      const d=e.target.closest('[data-dir]')?.dataset.dir
      if(d) this.fit(V(...d.split(',').map(Number)))
    })
    this.materials={
      // Shared edges and subpixel triangles can overlap many times. Tint
      // each visible sample only once, even on dense hair or fingers.
      wire:new T.MeshBasicMaterial({color:0x03171e,wireframe:true,transparent:true,forceSinglePass:true,
        stencilWrite:true,stencilFunc:T.EqualStencilFunc,stencilRef:0,stencilZPass:T.IncrementStencilOp,
        opacity:.55,depthWrite:false,depthTest:true,toneMapped:false,side:T.DoubleSide}),
      clay:new T.MeshStandardMaterial({color:0xafbac6,roughness:.62,metalness:.12,side:T.DoubleSide}),
      normal:new T.MeshNormalMaterial({side:T.DoubleSide})
    }
    this.mode='pbr'
    this.ruler=host.querySelector('#ruler')
    this.wire=false
    this.measure=false
    this.resize()
    new ResizeObserver(()=>this.resize()).observe(host)
  }

  get aspect() { return this.host.clientWidth/Math.max(1,this.host.clientHeight) }
  get orthographic() {return this.camera===this.ortho}
  resize() {
    const {clientWidth:w,clientHeight:h}=this.host
    if(!w || !h) return
    this.renderer.setSize(w,h,false)
    this.perspective.aspect=this.aspect
    this.perspective.updateProjectionMatrix()
    this.ortho.left=-this.ortho.top*this.aspect
    this.ortho.right=-this.ortho.left
    this.ortho.updateProjectionMatrix()
    this.composeFrame()
    this.invalidate()
  }
  composeFrame() {
    const {clientWidth:w,clientHeight:h}=this.host
    const offset=this.asset?.animations.length ? Math.min(55,h*.075) : 0
    for (const c of [this.perspective,this.ortho]) {
      if(offset && w && h) c.setViewOffset(w,h,0,offset,w,h)
      else c.clearViewOffset()
    }
  }
  setActive(value) {
    if(this.active===value) return
    this.active=value
    this.preview?.alpha?.setActive(value)
    this.last=0
    this.nextFrame=0
    if(!value) {
      cancelAnimationFrame(this.request)
      this.request=0
    } else this.invalidate()
  }
  invalidate() {
    if(this.active && !this.request) this.request=requestAnimationFrame(t=>this.draw(t))
  }
  draw(t) {
    this.request=0
    if(!this.active) return
    // High-refresh displays can otherwise render a 60 fps clip hundreds of times a second.
    if(this.playing || this.controls.autoRotate) {
      if(t+.5<this.nextFrame) { this.invalidate();return }
      this.nextFrame=Math.max(t,this.nextFrame || 0)+1000/60
    } else this.nextFrame=0
    const dt=Math.min(.05,(t-(this.last||t))/1000)
    this.last=t
    if(this.playing && this.action) {
      this.mixer.update(dt)
      this.timeChanged?.(this.action.time)
    }
    this.controls.update(dt)
    this.paint()
    if(this.playing || this.controls.autoRotate) this.invalidate()
  }
  present() {
    // A drop from Explorer may leave the source window in the foreground.
    // Paint the newly loaded pose once without resuming the animation clock.
    if(this.active)this.invalidate()
    else if(!document.hidden)this.paint()
  }
  paint() {
    // Pure joint overlays are unlit. Delay the environment pass and shadow
    // targets until there's a shaded surface (including the mannequin).
    const shaded=!!(this.meshCount || this.mannequin)
    if(shaded && !this.scene.environment) {
      const room=new RoomEnvironment()
      const pmrem=new T.PMREMGenerator(this.renderer)
      this.environment=pmrem.fromScene(room,.026)
      this.scene.environment=this.environment.texture
      room.dispose();pmrem.dispose()
    }
    this.renderer.shadowMap.enabled=shaded
    this.floor.visible=shaded
    if(this.rig || this.mannequin || this.anchor || this.measure) {
      this.center.updateMatrixWorld(true)
      if(this.anchor && this.follow) {
        const delta=V().setFromMatrixPosition(this.anchor.matrixWorld).sub(this.origin)
        if(Math.abs(delta.x)+Math.abs(delta.z)>1e-7) {
          this.center.position.x-=delta.x
          this.center.position.z-=delta.z
          this.center.updateMatrixWorld(true)
        }
      }
      this.rig?.update()
      this.mannequin?.update()
    }
    if(this.wire && (this.mannequin || this.preview?.slots.length)) this.drawWire()
    else this.renderer.render(this.scene,this.camera)
    if(this.measure && this.asset) {
      // Skinning the entire mesh on the CPU every frame is expensive. Sample
      // at 8 Hz while playing and measure the exact pose after every seek.
      const now=performance.now()
      if(!this.measureBox || (this.action && this.measuredTime!==this.action.time && (!this.playing || now-this.measuredAt>=125))) {
        this.measureBox=this.asset.skeletonOnly ? boneBox(this.bones) : new T.Box3().setFromObject(this.aligned,true)
        this.dimensions=this.measureBox.getSize(V()).divideScalar(this.center.scale.x)
        this.measuredTime=this.action?.time
        this.measuredAt=now
        this.onMeasure?.()
      }
      drawRulers(this.ruler,this.camera,this.measureBox,this.dimensions,!!this.action)
    }
    this.afterPaint?.()
    if(this.frameReady) {
      const done=this.frameReady
      this.frameReady=null
      done()
    }
    if(!this.gizmoPose?.equals(this.camera.quaternion)) {
      this.gizmo()
      this.gizmoPose=this.camera.quaternion.clone()
    }
  }
  drawWire() {
    // Keep the opaque surface and its depth buffer. Render just the source
    // meshes a second time, reusing the same skin/morph/instance buffers.
    const {renderer,scene,camera}=this
    const saved=new Map(),mask=camera.layers.mask,clear=renderer.autoClear,shadow=renderer.shadowMap.enabled
    const prime=mesh=>{
      mesh.layers.enable(1)
      for(const mat of [mesh.material].flat()) {
        if(!mat || saved.has(mat)) continue
        const {polygonOffset,polygonOffsetFactor,polygonOffsetUnits,depthWrite}=mat
        saved.set(mat,{polygonOffset,polygonOffsetFactor,polygonOffsetUnits,depthWrite})
        Object.assign(mat,{polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1,depthWrite:true})
      }
    }
    try {
      if(this.mannequin) this.mannequin.root.children.forEach(prime)
      else this.preview.slots.forEach(({mesh})=>prime(mesh))
      renderer.render(scene,camera)
      scene.overrideMaterial=this.materials.wire
      camera.layers.set(1)
      renderer.autoClear=false
      renderer.shadowMap.enabled=false
      renderer.render(scene,camera)
    } finally {
      scene.overrideMaterial=null
      renderer.autoClear=clear
      renderer.shadowMap.enabled=shadow
      camera.layers.mask=mask
      for(const [mat,state] of saved) Object.assign(mat,state)
    }
  }
  setMeasure(value) {
    this.measure=value
    this.ruler.hidden=!value
    this.measureBox=null
    this.invalidate()
  }
  setFollow(value) {
    this.follow=!!this.anchor && value
    this.center.position.copy(this.basePosition)
    this.measureBox=null
    this.invalidate()
  }
  gizmo() {
    const axis=[['X','#f07970'],['Y','#8add92'],['Z','#72acff']]
    const elements=[]
    axis.forEach(([label,color],i)=>{
      for(const sign of [-1,1]) {
        const direction=V(0,0,0).setComponent(i,sign)
        const dir=direction.toArray().join(',')
        const p=direction.applyQuaternion(this.camera.quaternion.clone().invert())
        const x=51+p.x*34,y=51-p.y*34
        const fill=sign>0?color:'#242d36'
        const r=sign>0?9:4
        const line='<line x1="51" y1="51" x2="'+x+'" y2="'+y+'" stroke="'+color+'" stroke-width="1.6" opacity="'+(sign>0?1:.46)+'"/>'
        const circle='<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+fill+'" stroke="'+color+'"/>'
        const text=sign>0?'<text x="'+x+'" y="'+(y+3.7)+'">'+label+'</text>':''
        elements.push({z:p.z,markup:'<g data-dir="'+dir+'">'+line+circle+text+'</g>'})
      }
    })
    const markup=elements.sort((a,b)=>a.z-b.z).map(o=>o.markup).join('')
    if(this.lastMarkup!==markup) {this.axis.innerHTML=markup;this.lastMarkup=markup}
  }

  showRig(enabled) {
    this.rig?.dispose()
    this.rig=enabled && this.bones?.length ? new RigOverlay(this.scene,this.bones) : null
    this.invalidate()
  }
  showMannequin(enabled) {
    this.mannequin?.dispose()
    this.mannequin=enabled && this.bones?.length>1 ? new Mannequin(this.scene,this.bones) : null
    if(this.asset) this.asset.object.visible=!this.mannequin
    if(this.mannequin) this.shade(this.mode)
    this.invalidate()
  }
  load(asset) {
    window.formaMark?.('load')
    const stats=infoFor(asset.object)
    asset.object.updateMatrixWorld(true)
    const bounds=asset.skeletonOnly ? boneBox(stats.bones) : new T.Box3().setFromObject(asset.object,true)
    const length=bounds.getSize(V()).length()
    window.formaMark?.('bounds')
    if(!Number.isFinite(length) || bounds.isEmpty() || (!asset.skeletonOnly && length<=0)) throw Error('没有有效空间范围，请检查顶点数据。')
    this.stop()
    this.showRig(false)
    this.showMannequin(false)
    this.bones=stats.bones
    this.preview?.dispose()
    this.aligned.clear()
    release(this.asset)
    this.asset=asset
    this.meshCount=stats.meshes
    this.preview=new MaterialPreview(asset.object,asset.inferAlpha?()=>this.invalidate():null)
    this.preview.alpha?.setActive(this.active)
    // MTL, FBX and some USD textures can finish after the first frame.
    // A static preview has no continuous render loop to pick those changes up.
    const repaintMaps=done=>{
      if(this.asset!==asset) return
      this.preview.update(this.preview.settings)
      this.texturesChanged?.(stats.textures,done)
      if(done) this.present()
      else this.invalidate()
    }
    asset.resources.manager.onLoad=()=>repaintMaps(true)
    if(asset.unreal) asset.resources.manager.onProgress=(_,n,total)=>{if(n<total) repaintMaps(false)}
    this.composeFrame()
    this.aligned.add(asset.object)
    this.shade(this.mode)
    this.basis=asset.basis
    this.anchor=asset.animations.length && (this.bones.find(b=>anatomy(b.name)==='pelvis') || this.bones.find(b=>!b.parent?.isBone))
    this.follow=!!this.anchor
    if(asset.animations.length) this.clip(0)
    // Automatic axes are signed permutations and uniform scale. Transforming
    // the existing bounds is exact unless a clip changed the initial pose.
    this.correct(asset.basis,[0,0,0],true,asset.animations.length?null:bounds)
    if(asset.skeletonOnly) {
      if(asset.unreal?.sequence && stats.bones.length>1) this.showMannequin(true)
      else this.showRig(true)
    }
    this.playing=!!this.action && !!(asset.skeletonOnly || asset.unreal?.sequence)
    window.formaMark?.('correct')
    return stats
  }
  correct(source,angles,home=false,bounds=null) {
    this.aligned.matrix.copy(correction(source,this.basis,angles))
    this.center.position.set(0,0,0)
    this.center.scale.setScalar(1)
    this.center.updateMatrixWorld(true)
    const box=bounds ? bounds.applyMatrix4(this.aligned.matrix) :
      this.asset.skeletonOnly ? boneBox(this.bones) : new T.Box3().setFromObject(this.aligned,true)
    const dims=this.dimensions=box.getSize(V())
    const scale=4.8/(dims.length()||1)
    this.center.scale.setScalar(scale)
    this.center.position.copy(box.getCenter(V())).multiplyScalar(-scale)
    this.center.updateMatrixWorld(true)
    this.measureBox=null
    this.basePosition=this.center.position.clone()
    if(this.anchor) this.origin=V().setFromMatrixPosition(this.anchor.matrixWorld)
    this.half=dims.clone().multiplyScalar(scale*.5)
    if(!dims.length()) this.half.setScalar(1)
    this.grid.position.y=-this.half.y-.003
    this.floor.position.y=-this.half.y-.001
    this.fit(home?initial:null)
  }
  fit(direction=null) {
    if(!this.half) return
    const c=this.camera, controls=this.controls
    const d=direction?.clone() || c.position.clone().sub(controls.target).normalize()
    controls.target.setScalar(0)
    c.position.copy(d).multiplyScalar(10)
    c.lookAt(controls.target)
    const inv=c.quaternion.clone().invert()
    const h=this.half
    const margin=this.asset?.animations.length ? Math.max(this.asset.skeletonOnly?1.62:1.42,1/Math.max(.43,1-178/this.host.clientHeight)) : 1.29
    let dist=0, height=0
    for(const x of [-h.x,h.x]) for(const y of [-h.y,h.y]) for(const z of [-h.z,h.z]) {
      const p=V(x,y,z).applyQuaternion(inv)
      const required=Math.max(Math.abs(p.x)/this.aspect,Math.abs(p.y))
      height=Math.max(height,required)
      dist=Math.max(dist,required*margin/tan+p.z)
    }
    if(this.orthographic) {
      this.ortho.zoom=1
      this.ortho.top=Math.max(.02,margin*height)
      this.ortho.bottom=-this.ortho.top
      this.resize()
    }
    c.position.copy(d).multiplyScalar(Math.max(dist,1))
    controls.update()
    this.invalidate()
  }
  projection() {
    const from=this.camera
    const to=this.camera=this.orthographic?this.perspective:this.ortho
    const center=this.controls.target
    const delta=from.position.clone().sub(center)
    if(to===this.ortho) {
      to.position.copy(from.position)
      to.top=delta.length()*tan
      to.bottom=-to.top
      to.zoom=1
    } else to.position.copy(delta.setLength(from.top/from.zoom/tan)).add(center)
    to.quaternion.copy(from.quaternion)
    this.controls.object=to
    this.controls.update()
    this.resize()
  }
  shade(mode) {
    this.mode=mode
    this.preview?.show(this.materials[mode])
    if(this.mannequin) for(const mesh of this.mannequin.root.children) mesh.material=this.materials[mode] || this.mannequin.material
    this.invalidate()
  }
  home(){this.fit(initial)}
  stop() {
    this.playing=false
    this.mixer?.stopAllAction()
    if(this.mixer) this.mixer.uncacheRoot(this.asset.object)
    this.mixer=null;this.action=null
  }
  clip(idx) {
    this.stop()
    this.measureBox=null
    this.mixer=new T.AnimationMixer(this.asset.object)
    this.action=this.mixer.clipAction(this.asset.animations[idx])
    this.action.play()
    this.mixer.update(0)
    this.invalidate()
  }
  seek(seconds) {
    if(this.action) {
      const duration=this.action.getClip().duration
      // setTime(duration) loops back to zero on a repeating clip.
      this.mixer.setTime(Math.min(seconds,Math.max(0,duration-1e-6)))
      this.invalidate()
    }
  }
  snapshot(name) {
    this.paint()
    const src=this.renderer.domElement, dst=document.createElement('canvas')
    dst.width=src.width; dst.height=src.height
    const ctx=dst.getContext('2d'),r=Math.max(dst.width,dst.height)
    const bg=ctx.createRadialGradient(dst.width*.5,dst.height*.4,0,dst.width*.5,dst.height*.4,r*.74)
    bg.addColorStop(0,'#38414a');bg.addColorStop(1,'#191d23')
    ctx.fillStyle=bg;ctx.fillRect(0,0,dst.width,dst.height);ctx.drawImage(src,0,0)
    if(this.measure) ctx.drawImage(this.ruler,0,0,dst.width,dst.height)
    dst.toBlob(blob=>{
      const a=document.createElement('a')
      a.href=URL.createObjectURL(blob)
      a.download=name.replace(/\.[^.]*$/,'')+' - Forma.png'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),10000)
    })
  }
}
