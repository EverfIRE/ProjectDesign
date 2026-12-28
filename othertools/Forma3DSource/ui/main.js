import { Vector3 } from 'three'
import { Minus,Square,Copy,Ruler,PersonStanding } from 'lucide'
import { metricFor } from './ruler.js'
import { createIcons,createElement,FolderOpen,RotateCcw,FileBox,Axis3d,Play,Pause,Camera,Bone,SlidersHorizontal,
  Box,CircleHelp,PanelRight,Orbit,Grid3x3,SunMedium,Scan,Waypoints,Aperture,Circle,Blend,X,ShieldCheck,Mouse } from 'lucide'
import { Viewer,release } from './viewer.js'
import { BoneTree } from './bone-tree.js'
import { ListTree,Search,ChevronsDownUp,ChevronsUpDown,RefreshCw } from 'lucide'
import { readModel } from './import.js'
import { directions,preset,profiles } from './axes.js'
import { categories,formats,extension,nativeFormats } from './formats.js'

const $=id=>document.getElementById(id)
const view=document.body
const desktop=window.chrome?.webview
const mac=window.webkit?.messageHandlers?.forma
const help=$('help-dialog')
const buttons=[...document.querySelectorAll('#modes button')]
const angles=[$('rx'),$('ry'),$('rz')]
const source=$('source')
const unit=$('unit')
const units=[[1,'米 (m)'],[.01,'厘米 (cm)'],[.001,'毫米 (mm)'],[.0254,'英寸 (in)'],[.3048,'英尺 (ft)'],[1e-6,'微米 (μm)'],[1000,'千米 (km)']]
const text=(id,s)=>$(id).textContent=s
const toggle=(id,v)=>$(id).classList.toggle('active',v)
const option=(target,name,key)=>target.add(new Option(name,key))
const values=()=>({up:$('up').value,front:$('front').value,hand:$('hand').value,unit:Number(unit.value)})
createIcons({icons:{FolderOpen,RotateCcw,FileBox,Axis3d,Play,Camera,Bone,SlidersHorizontal,Box,CircleHelp,PanelRight,Orbit,Grid3x3,
  SunMedium,Scan,Waypoints,Aperture,Circle,Blend,X,ShieldCheck,Mouse,Minus,Square,Ruler,PersonStanding,
  ListTree,Search,ChevronsDownUp,ChevronsUpDown,Copy,RefreshCw}})
let viewer,asset,selection,loading,noticeTimer,tree
let selectionId=0, pendingDrop
let preferredMode='pbr'
function setMode(mode) {
  viewer.shade(mode)
  buttons.forEach(btn=>btn.classList.toggle('active',btn.dataset.mode===mode))
}
function pressed(id,enabled) {
  if(id!=='wire') toggle(id,enabled)
  $(id).setAttribute('aria-pressed',String(enabled))
}
function syncRig() {
  pressed('tree-rig',!!viewer.rig)
  pressed('tree-body',!!viewer.mannequin)
  $('tree-body').disabled=viewer.bones.length<2
  pressed('rig',!!viewer.rig)
  pressed('mannequin',!!viewer.mannequin)
  pressed('follow',!!viewer.follow)
  $('follow').hidden=!viewer.anchor
  $('mannequin').disabled=viewer.bones.length<2
  $('modes').hidden=asset.skeletonOnly && !viewer.mannequin
  $('material').hidden=!!viewer.mannequin || !viewer.preview.copies.size
  $('dimensions').parentElement.querySelector('label').firstChild.textContent=asset.skeletonOnly?'骨架范围 ':'包围盒尺寸 '
}
const finishes=[...document.querySelectorAll('#finishes button')]
function showMaterial() {
  const {settings,values,mapped,copies}=viewer.preview
  $('material').hidden=!!viewer.mannequin || !copies.size
  const original=settings.style==='original'
  for(const b of finishes) b.setAttribute('aria-pressed',String(b.dataset.style===settings.style))
  $('material-fields').hidden=original
  $('base-color').value=values.color
  $('color-hex').value=values.color.toUpperCase()
  for(const key of ['roughness','metalness']) {
    $(key).value=values[key]
    $(key).style.setProperty('--amount',values[key]*100+'%')
    $(key+'-value').value=values[key].toFixed(2)
  }
  const note=original?'使用导入的材质、贴图和顶点色。':
    mapped.has('map')?'调色会影响基础色贴图，白色保留原色。':
    mapped.size?'已应用贴图，调整对应参数可改变强度。':''
  text('material-note',note)
  $('material-note').hidden=!note
}
function setupMaterial() {
  const applyMaterial=(patch,reset=false)=>{
    if(!viewer.preview) return
    const next=reset ? {style:'auto'} : {...viewer.preview.settings,...patch}
    viewer.preview.update(next,reset || next.style!==viewer.preview.settings.style)
    preferredMode='pbr'
    setMode(preferredMode)
    showMaterial()
  }
  viewer.texturesChanged=(count,done)=>{text('textures',count);streamStatus(count,done);showMaterial()}
  $('reset-material').onclick=()=>applyMaterial({},true)
  for(const b of finishes) b.onclick=()=>applyMaterial({style:b.dataset.style})
  $('base-color').oninput=e=>applyMaterial({color:e.target.value})
  const hex=$('color-hex')
  hex.onchange=()=>{
    const code=hex.value.trim().replace(/^#/,'')
    if(/^[0-9a-f]{6}$/i.test(code)) applyMaterial({color:'#'+code})
    else showMaterial()
  }
  for(const key of ['roughness','metalness']) {
    $(key).oninput=e=>applyMaterial({[key]:e.target.valueAsNumber})
    const input=$(key+'-value')
    input.onchange=()=>{
      const n=input.valueAsNumber
      if(Number.isFinite(n)) applyMaterial({[key]:Math.round(Math.max(0,Math.min(1,n))*100)/100})
      else showMaterial()
    }
  }
  for(const input of document.querySelectorAll('#material-fields input:is([type=number],[type=text])')) {
    input.onfocus=()=>input.select()
    input.onkeydown=e=>{
      if(e.key==='Escape') showMaterial()
      if(e.key==='Enter' || e.key==='Escape') input.blur()
    }
  }
}
function notice(s,hold=false) {
  clearTimeout(noticeTimer)
  $('notice').querySelector('span').textContent=s
  $('notice').hidden=false
  if(!hold) noticeTimer=setTimeout(()=>$('notice').hidden=true,7000)
}
let clock,expectedMaps=0
function streamStatus(count,done=false) {
  $('streaming').hidden=done || count>=expectedMaps
  $('streaming').querySelector('span').textContent='贴图加载中　'+count+' / '+expectedMaps
}
function wait(message='',name='') {
  clearInterval(clock)
  text('elapsed','')
  $('thumbnail').hidden=true
  $('thumbnail').removeAttribute('src')
  $('busy-name').hidden=!name
  text('busy-name',name)
  if(name) {
    const start=performance.now()
    clock=setInterval(()=>text('elapsed',Math.floor((performance.now()-start)/1000)+' s'),1000)
  }
  $('busy').hidden=!message
  $('busy').querySelector('span').textContent=message
}
function report(error) {
  console.error(error)
  const reason=String(error?.message||error).slice(0,200)
  wait()
  view.dataset.state='error'
  notice('打开失败 · '+reason,true)
}
async function status() {
  try {
    const res=await fetch('/api/status',{cache:'no-store'})
    const {service}=await res.json()
    $('status').classList.toggle('online',service)
    $('status').querySelector('span').textContent=service?'Windows 服务在线':desktop?'本地独立模式':'本地预览'
  } catch { $('status').querySelector('span').textContent='服务不可用' }
}

function apply(home=false) {
  if(!asset) return
  try {
    viewer.correct(values(),angles.map(i=>Number(i.value)||0),home)
    showDimensions()
  } catch(error) {notice(error.message)}
}
function showDimensions() {
  const size=viewer.dimensions.toArray()
  const [k,metric]=metricFor(size)
  text('metric',metric)
  document.querySelectorAll('#dimensions span').forEach((el,i)=>{
    const n=size[i]*k
    el.textContent=String(Number(n.toPrecision(4)))
    el.title=n+' '+metric
  })
}
function updateDirections() {
  for(const o of $('front').options) o.disabled=o.value[1]===$('up').value[1]
  if($('front').selectedOptions[0]?.disabled) $('front').value=$('up').value[1]==='Z'?'-Y':'+Z'
}
function choose(id) {
  if(!asset) return
  const basis=id==='auto'?asset.basis:id==='manual'?values():preset(id)
  source.value=id
  for(const field of ['up','front','hand']) $(field).value=basis[field]
  unit.replaceChildren()
  for(const [k,v] of units) option(unit,v,k)
  if(!units.some(([k])=>k===basis.unit)) option(unit,basis.unit+' m',basis.unit)
  unit.value=basis.unit
  text('hint',id==='auto'?basis.note:id==='manual'?'自定义原始文件的坐标和单位':'已应用 '+basis.name+' 原始坐标')
  updateDirections()
}
function resetAxes() {
  angles.forEach(i=>i.value=0)
  choose('auto')
  apply()
}
function updatePlayback() {
  $('play').replaceChildren(createElement(viewer.playing?Pause:Play))
  $('play').setAttribute('aria-label',viewer.playing?'暂停':'播放')
}
function timeline(t=0) {
  const duration=Number($('time').max)
  $('time').value=t
  text('seconds',t.toFixed(1)+' / '+duration.toFixed(1)+' s')
}
function initClip() {
  if(!asset?.animations.length) return
  const index=Number($('clip').value)
  $('time').max=asset.animations[index].duration
  timeline()
  updatePlayback()
}
function describe(info,stats) {
  $('refresh').hidden=!info.converter || !(desktop || mac)
  expectedMaps=new Set((info.unreal?.slots||[]).flatMap(s=>Object.values(s.maps||{}))).size
  streamStatus(stats.textures)
  text('filename',info.name)
  $('filename').title=info.name
  $('demo').hidden=!info.demo
  text('type',extension(info.name).toUpperCase())
  text('size',asset.size>=1048576?(asset.size/1048576).toFixed(2)+' MB':(asset.size/1024).toFixed(1)+' KB')
  const hasTopology=stats.faces!==null
  text('vertex-label',hasTopology?'顶点数':'渲染顶点')
  $('vertex-count').title=hasTopology
    ? '源网格顶点，保留接缝和独立顶点。渲染顶点数为 '+stats.renderVertices.toLocaleString('en-US')
    : '导入后的顶点缓冲区计数。此格式或转换路径未保留建模拓扑。'
  $('face-count').hidden=!hasTopology
  text('faces',hasTopology?stats.faces.toLocaleString('en-US'):'—')
  const max=Math.max(stats.vertices,stats.faces??0,stats.triangles)
  $('counts').classList.toggle('compact',hasTopology && max>=100000)
  $('counts').classList.toggle('stacked',max>=(hasTopology?1000000:10000000))
  $('counts').hidden=$('mesh-stat').hidden=$('map-stat').hidden=asset.skeletonOnly
  text('vertices',stats.vertices.toLocaleString('en-US'))
  text('triangles',stats.triangles.toLocaleString('en-US'))
  text('parts',stats.meshes.toLocaleString('en-US')+' / '+stats.materials)
  text('textures',stats.textures)
  $('rig-info').hidden=$('rig-controls').hidden=!stats.bones.length
  text('binding',stats.bones.length+' / '+stats.skinned)
  text('clips-count',asset.animations.length ? asset.animations.length+' 段动画':'静态姿态')
  syncRig()
  const slots=asset.unreal?.slots || []
  const gray=slots.filter(s=>!s.maps?.map).length
  let note=''
  if(asset.skeletonOnly) note=asset.object.userData.inferred?'缺少骨架文件，按骨名推测层级':asset.animations.length?'仅骨架动画，可切换小白人预览':'仅骨架姿态'
  else if(asset.unreal) note=!slots.length ? '未找到基础色贴图，已使用中灰' :
    gray ? gray+' 个材质槽缺少基础色，已使用中灰' : '已匹配 '+slots.length+' 个材质槽'
  const nanite=asset.unreal?.nanite
  if(nanite) {
    if(stats.triangles>nanite.fallbackTriangles) note='Nanite 源网格 · '+note
    else if(nanite.triangles>stats.triangles) note='当前为 Nanite 回退网格 · '+note
    else note='Nanite · '+note
  }
  if(asset.unreal?.container) note=asset.unreal.container+' 分段预览 · '+note
  $('asset-note').hidden=!note
  text('asset-note',note)
  $('asset-note').title=slots.map(s=>(s.slot||'—')+' · '+(s.name||'—')+' · '+(s.maps?.map?'基础色贴图':'中灰')).join('\n')
  setMode(preferredMode)
  showMaterial()
  text('engine',asset.adapter+(info.cached?'   ·   已用缓存':'')+'   ·   ACES Filmic   ·   WebGL 2')
  source.options[0].text='自动识别 · '+asset.basis.name
  choose('auto')
  angles.forEach(i=>i.value=0)
  showDimensions()
  $('views').value='free'
  $('animation').hidden=!asset.animations.length
  $('clip').replaceChildren()
  asset.animations.forEach((a,i)=>option($('clip'),a.name||'动画 '+(i+1),i))
  initClip()
}
function cancel() {
  selectionId++
  pendingDrop=null
  loading?.abort()
  desktop?.postMessage('cancel')
  wait()
  view.dataset.state=asset?'loaded':'idle'
}
// Only native selections and the built-in sample have a durable source.
// Browser File handles (including multi-file drops) must stay in memory.
function sleepState() {
  if(view.dataset.state!=='loaded'||(!selection?.demo && !selection?.url)||help.open) return null
  return {
    demo:!!selection.demo,url:selection.url,source:source.value,...values(),
    angles:angles.map(i=>i.value),mode:viewer.mode,preferredMode,grid:viewer.grid.visible,rig:!!viewer.rig,
    mannequin:!!viewer.mannequin,wire:viewer.wire,measure:viewer.measure,follow:viewer.follow,
    tree:tree.state(),
    orbit:viewer.controls.autoRotate,exposure:viewer.renderer.toneMappingExposure,material:viewer.preview.settings,
    clip:$('clip').selectedIndex,time:viewer.action?.time || 0,playing:viewer.playing,
    panel:!view.classList.contains('collapsed'),views:$('views').value,
    position:viewer.camera.position.toArray(),target:viewer.controls.target.toArray(),
    ortho:viewer.orthographic,top:viewer.ortho.top,zoom:viewer.camera.zoom
  }
}
function resumeState(s) {
  if(!s) return
  view.classList.toggle('collapsed',!s.panel)
  toggle('panel',s.panel)
  if(s.source==='manual') {
    for(const key of ['up','front','hand','unit']) $(key).value=s[key]
    updateDirections()
  }
  choose(s.source)
  angles.forEach((el,i)=>el.value=s.angles[i])
  apply()
  preferredMode=s.preferredMode
  if(s.material) {
    viewer.preview.update(s.material)
    showMaterial()
  }
  setMode(s.mode)
  if(s.grid!==viewer.grid.visible) $('grid').click()
  $('exposure').value=s.exposure
  $('exposure').oninput()
  if(s.ortho!==viewer.orthographic) $('projection').click()
  viewer.ortho.top=s.top
  viewer.ortho.bottom=-s.top
  viewer.camera.zoom=s.zoom
  viewer.controls.target.fromArray(s.target)
  viewer.camera.position.fromArray(s.position)
  viewer.controls.update()
  viewer.resize()
  $('views').value=s.views
  viewer.showMannequin(s.mannequin)
  viewer.showRig(s.rig)
  viewer.setFollow(s.follow)
  if(!!s.wire!==viewer.wire) $('wire').click()
  if(!!s.measure!==viewer.measure) $('measure').click()
  syncRig()
  if(s.clip>=0 && s.clip<asset.animations.length) {
    $('clip').selectedIndex=s.clip
    viewer.clip(s.clip)
    initClip()
    viewer.seek(s.time)
    timeline(s.time)
    if(s.playing) $('play').click()
  }
  if(s.orbit) $('auto').click()
}
async function openModel(info,saved=null) {
  window.formaMark?.('open')
  loading?.abort()
  const controller=loading=new AbortController()
  view.dataset.state='loading'
  $('notice').hidden=true
  wait('正在打开 '+info.name)
  let next
  try {
    next=await readModel(info,viewer.renderer,controller.signal,msg=>{if(!controller.signal.aborted)wait(msg)})
    controller.signal.throwIfAborted()
    const stats=viewer.load(next)
    asset=next
    selection=info
    describe(info,stats)
    resumeState(saved)
    tree.load(stats.bones,saved?.tree)
    window.formaMark?.('described')
    window.formaMeasure?.(viewer,stats)
    wait()
    viewer.present()
    view.dataset.state='loaded'
    desktop?.postMessage(info.url?'loaded:'+info.url:'local:'+(info.demo?'':info.name))
    setTimeout(()=>{
      if(asset!==next || !asset.resources.missing.size) return
      const paths=[...asset.resources.missing].map(s=>s.split('/').pop()).filter(Boolean).slice(0,3)
      notice('已预览几何体，部分资源未加载。'+paths.join('、'))
    },900)
  } catch (err) {
    if(next && next!==asset) release(next)
    if(!controller.signal.aborted) {
      if(info.url) desktop?.postMessage('cancel')
      report(err)
    }
  }
}
function demo() { return openModel({name:'MX-06.glb',ext:'glb',demo:true}) }
async function openSession(key) {
  const url='/api/session/'+encodeURIComponent(key)
  const controller=loading=new AbortController()
  const {signal}=controller
  const stop=()=>fetch(url+'/cancel',{method:'POST'}).catch(()=>{})
  let converting=false
  view.dataset.state='loading'
  wait('正在读取模型')
  try {
    while(!signal.aborted) {
      const response=await fetch(url,{cache:'no-store',signal})
      if(!response.ok) throw Error('无法读取本地模型会话')
      const info=await response.json()
      signal.throwIfAborted()
      if(info.kind==='error') throw Error(info.name+' · '+info.text)
      if(info.kind==='file') {
        loading=null
        return openModel(info)
      }
      if(info.kind!=='converting') throw Error('未能识别模型会话')
      if(!converting) {
        converting=true
        wait(info.converter+' 正在转换',info.name)
      }
      await new Promise(resolve=>setTimeout(resolve,250))
    }
  } catch(error) {
    if(!signal.aborted) report(error)
  } finally {
    if(signal.aborted) stop()
  }
}
function pick(files,id,allowBridge=true) {
  if(id!==selectionId) return
  const file=files.find(f=>formats.includes(extension(f.name)))
  if(!file) {report('未找到支持的模型，请打开帮助查看格式。');return}
  if(allowBridge && desktop?.postMessageWithAdditionalObjects && (files.length===1 || nativeFormats.includes(extension(file.name)))) {
    pendingDrop=files
    view.dataset.state='loading'
    wait('正在打开 '+file.name)
    try {
      desktop.postMessageWithAdditionalObjects('drop:'+id,[file])
      return
    } catch {
      pendingDrop=null
    }
  }
  if(desktop && nativeFormats.includes(extension(file.name))) {
    report('无法获取模型路径，请将文件解压到本机，或使用“打开模型”选择文件。')
    return
  }
  openModel({name:file.name,ext:extension(file.name),file,files,size:file.size})
}
async function getFiles(entry,id) {
  if(id!==selectionId) return []
  if(entry.isFile) {
    const file=await new Promise((ok,fail)=>entry.file(ok,fail))
    file.relativePath=entry.fullPath.slice(1)
    return [file]
  }
  if(!entry.isDirectory) return []
  const reader=entry.createReader(), out=[]
  for(;;) {
    const entries=await new Promise((ok,fail)=>reader.readEntries(ok,fail))
    if(!entries.length) break
    for(const item of entries) {
      if(id!==selectionId) return []
      out.push(...await getFiles(item,id))
    }
  }
  return out
}
function installDrop() {
  // Capture over the whole client area, including the property pane and the busy overlay.
  const containsFiles=e=>Array.from(e.dataTransfer?.types||[]).includes('Files')
  const hide=()=>$('drop').hidden=true
  const over=e=>{
    e.preventDefault()
    if(!containsFiles(e)) return
    e.dataTransfer.dropEffect='copy'
    $('drop').hidden=false
  }
  for(const type of ['dragenter','dragover']) window.addEventListener(type,over,true)
  window.addEventListener('dragleave',e=>{if(!e.relatedTarget) hide()},true)
  window.addEventListener('dragend',hide,true)
  window.addEventListener('drop',async e=>{
    e.preventDefault()
    hide()
    const data=e.dataTransfer
    if(!data || (!containsFiles(e) && !data.files.length)) return
    if(help.open) help.close()
    cancel()
    const id=selectionId
    desktop?.postMessage('activate-drop')
    try {
      const files=Array.from(data.files)
      const entries=Array.from(data.items||[],item=>item.webkitGetAsEntry?.()).filter(Boolean)
      if(entries.some(e=>e.isDirectory)) {
        view.dataset.state='loading'
        wait('正在读取文件夹')
        pick((await Promise.all(entries.map(item=>getFiles(item,id)))).flat(),id)
      } else pick(files,id)
    } catch (err) {if(id===selectionId)report(err)}
  },true)
}
function panel(expand) {
  const open=expand ?? view.classList.contains('collapsed')
  view.classList.toggle('collapsed',!open)
  toggle('panel',open)
  requestAnimationFrame(()=>viewer.fit())
}
function setup() {
  tree=new BoneTree(viewer,notice)
  viewer.afterPaint=()=>tree.paint()
  setupMaterial()
  for(const [category,list] of Object.entries(categories)) {
    const row=document.createElement('div'),names=document.createElement('span')
    row.textContent=category; names.textContent=list.toUpperCase()
    row.append(names)
    $('format-list').append(row)
  }
  option(source,'自动识别','auto')
  for(const [key,[label]] of Object.entries(profiles)) option(source,label,key)
  option(source,'自定义','manual')
  for(const axis of directions) for(const id of ['up','front']) option($(id),axis,axis)
  source.onchange=()=>{choose(source.value);apply()}
  for (const id of ['up','front','hand','unit']) $(id).onchange=()=>{
    updateDirections(); choose('manual');apply()
  }
  for (const i of angles) {
    i.onchange=()=>{i.value=Number(i.value)%360 || 0; apply()}
    i.onkeydown=e=>{if(e.key==='Enter') i.blur()}
  }
  $('reset-axis').onclick=resetAxes
  $('help').onclick=()=>{
    help.showModal()
    desktop?.postMessage('associations')
  }
  $('close-help').onclick=()=>help.close()
  $('load-demo').onclick=()=>{help.close();cancel();demo()}
  $('dismiss').onclick=()=>$('notice').hidden=true
  $('cancel').onclick=cancel
  $('panel').onclick=()=>panel()
  if(innerWidth<841) panel(false)
  $('open').onclick=()=>desktop?desktop.postMessage('open'):mac?mac.postMessage('open'):$('picker').click()
  $('picker').onchange=()=>{cancel();pick([...$('picker').files],selectionId);$('picker').value=''}
  installDrop()
  $('grid').onclick=()=>{viewer.grid.visible=!viewer.grid.visible;toggle('grid',viewer.grid.visible);viewer.invalidate()}
  $('measure').onclick=()=>{viewer.setMeasure(!viewer.measure);pressed('measure',viewer.measure)}
  viewer.onMeasure=showDimensions
  $('auto').onclick=()=>{viewer.controls.autoRotate=!viewer.controls.autoRotate;toggle('auto',viewer.controls.autoRotate);$('views').value='free';viewer.invalidate()}
  $('light').onclick=()=>{
    const exposure=document.querySelector('.exposure')
    exposure.hidden=!exposure.hidden;toggle('light',!exposure.hidden)
  }
  $('exposure').oninput=()=>{
    const n=Number($('exposure').value)
    text('exposure-value',n.toFixed(2))
    viewer.renderer.toneMappingExposure=n;viewer.invalidate()
  }
  $('fit').onclick=()=>viewer.fit()
  $('reset-camera').onclick=()=>{
    if(viewer.controls.autoRotate) $('auto').click()
    viewer.home()
    $('views').value='free'
  }
  $('render').ondblclick=()=>viewer.fit()
  $('render').onpointerdown=()=>{
    if(!document.querySelector('.exposure').hidden) $('light').click()
    $('views').value='free'
  }
  $('gizmo').addEventListener('click',()=>{$('views').value='free'})
  $('projection').onclick=()=>{viewer.projection();text('projection-text',viewer.orthographic?'正交':'透视')}
  $('views').onchange=()=>{
    const directions={left:[-1,0,0],right:[1,0,0],top:[0,1,0],bottom:[0,-1,0],front:[0,0,1],back:[0,0,-1]}
    const key=$('views').value
    if(viewer.controls.autoRotate) $('auto').click()
    $('views').value=key
    if(key==='free') viewer.home()
    else viewer.fit(new Vector3(...directions[key]))
  }
  $('snapshot').onclick=()=>{if(selection) viewer.snapshot(selection.name)}
  buttons.forEach(b=>b.onclick=()=>{
    if(b.id==='wire'){
      viewer.wire=!viewer.wire
      pressed('wire',viewer.wire)
      viewer.invalidate()
      return
    }
    preferredMode=b.dataset.mode
    setMode(preferredMode)
  })
  $('play').onclick=()=>{
    if(!viewer.action)return
    viewer.playing=!viewer.playing;updatePlayback();viewer.invalidate()
  }
  $('rig').onclick=()=>{
    if(!viewer.bones?.length)return
    if(asset.skeletonOnly) {
      if(viewer.bones.length<2) return
      viewer.showMannequin(!!viewer.rig)
    }
    viewer.showRig(!viewer.rig)
    syncRig()
  }
  $('mannequin').onclick=()=>{
    if(!viewer.bones?.length) return
    viewer.showMannequin(!viewer.mannequin)
    if(asset.skeletonOnly) viewer.showRig(!viewer.mannequin)
    syncRig()
  }
  $('follow').onclick=()=>{
    viewer.setFollow(!viewer.follow)
    syncRig()
  }
  $('clip').onchange=()=>{
    const playing=viewer.playing
    viewer.clip(Number($('clip').value))
    apply()
    viewer.playing=playing
    initClip()
    $('clip').blur()
  }
  $('time').oninput=()=>{
    if(viewer.playing)$('play').click()
    const t=Number($('time').value)
    viewer.seek(t);timeline(t)
  }
  viewer.timeChanged=timeline
  document.addEventListener('keydown',e=>{
    if(help.open || e.altKey || (e.metaKey && !mac)) return
    const key=e.key.toLowerCase()
    if(e.ctrlKey || e.metaKey) {
      if(key==='r' && (desktop || mac)){e.preventDefault();if(!$('refresh').hidden) $('refresh').click();return}
      if(key==='o'||key==='s') {e.preventDefault();$(key==='o'?'open':'snapshot').click()}
      return
    }
    if(e.target.matches('select, input:not([type=range])')) return
    if(key==='escape' && view.dataset.state!=='loading')return
    if(key==='t' && viewer.bones?.length) {
      e.preventDefault()
      if(view.classList.contains('collapsed')) {panel(true);tree.tab(true)}
      else tree.tab(!tree.active)
      if(tree.active) tree.list.focus()
      return
    }
    const id=({g:'grid',m:'measure',b:'rig',h:'mannequin',r:'auto',p:'projection',f:'fit',home:'reset-camera',tab:'panel','?':'help',' ':'play',escape:'cancel'})[key]
    if(id){e.preventDefault();$(id).click()}
    if(/^[1-4]$/.test(key)) buttons.find(b=>b.dataset.mode===['','pbr','clay','wire','normal'][Number(key)]).click()
  })
  // Freeze the timeline and camera, preserving the user's play state. A Win32
  // window can lose activation without its embedded page becoming hidden.
  let focused=desktop?true:document.hasFocus()
  function activity() {
    const live=focused && !document.hidden
    const changed=live!==viewer.active
    viewer.setActive(live)
    view.dataset.activity=live?'active':'sleep'
    if(live && changed) {
      status()
      if(help.open)desktop?.postMessage('associations')
    }
  }
  document.addEventListener('visibilitychange',activity)
  if(desktop) {
    $('caption').hidden=false
    view.classList.add('desktop')
    for(const id of ['minimize','maximize','close']) $(id).onclick=()=>desktop.postMessage('window-'+id)
    $('default-apps').hidden=false
    $('refresh').onclick=()=>desktop.postMessage('refresh')
    $('trim-cache').onclick=()=>{ $('trim-cache').disabled=true;desktop.postMessage('trim-cache') }
    $('choose-defaults').onclick=()=>desktop.postMessage('default-apps')
    window.formaSleepState=sleepState
    desktop.addEventListener('sharedbufferreceived',async e=>{
      const data=e.additionalData
      const shared=e.getBuffer()
      try {
        if(data?.kind!=='file'||(data.request && data.request!==selectionId)) return
        // The FBX parser only reads the source. Other loaders may mutate or
        // transfer their input, so give those importers a private buffer.
        try { data.bytes=data.ext==='fbx'?shared:shared.slice(0) } catch { /* use the model URL */ }
        await receive({data})
      } finally { desktop.releaseBuffer(shared) }
    })
    desktop.addEventListener('message',receive)
    let latestOpen=0,delivered=0
    function receive({data}) {
      if(data.request && data.request!==selectionId) return
      // WebView can deliver a shared buffer before an earlier progress
      // message. Never put a loading overlay back over an accepted model.
      if(data.openId) {
        if(data.openId<latestOpen || data.openId<=delivered) return
        latestOpen=data.openId
        if(data.kind==='file' || data.kind==='error') delivered=data.openId
      }
      if(data.kind==='drop-fallback' && pendingDrop) {
        const files=pendingDrop
        pendingDrop=null
        pick(files,data.request,false)
        return
      }
      if(['file','converting','error'].includes(data.kind)){
        if(!data.request)selectionId++
        pendingDrop=null
      }
      if(data.kind==='activity'){focused=data.active;activity()}
      if(data.kind==='caption'){
        $('maximize').replaceChildren(createElement(data.maximized?Copy:Square))
        $('maximize').title=data.maximized?'还原':'最大化'
        if(!data.nativeDrag) {
          document.querySelector('header').onmousedown=e=>{
            if(!e.button && !e.target.closest('button')) desktop.postMessage('window-drag')
          }
        }
      }
      if(data.kind==='notice') {help.close();notice(data.text)}
      if(data.kind==='associations') {
        text('default-count',data.total?'双击预览 · '+(data.total-data.pending.length)+' / '+data.total:'双击预览')
        $('default-pending').hidden=!data.pending.length
        text('default-pending','待设置　'+data.pending.join('　'))
        if(data.preserved?.length) text('default-excluded',data.preserved.join('、')+' 保留原有打开方式，仍可拖入预览。')
      }
      if(data.kind==='resume') openModel(data.model || {name:'MX-06.glb',ext:'glb',demo:true},data.saved)
      if(data.kind==='file') return openModel(data)
      if(data.kind==='preparing'){
        selectionId++
        pendingDrop=null
        loading?.abort()
        if(help.open) help.close()
        view.dataset.state='loading'
        wait('正在打开 '+data.name)
      }
      if(data.kind==='demo') demo()
      if(data.kind==='thumbnail' && view.dataset.state==='loading'){
        $('thumbnail').onerror=()=>{$('thumbnail').hidden=true}
        $('thumbnail').src=data.thumb
        $('thumbnail').hidden=false
      }
      if(data.kind==='cache-cleared'){
        text('cache-status','已清理 '+data.removed+' 项预览缓存')
        $('trim-cache').disabled=false
      }
      if(data.kind==='converting'){loading?.abort();view.dataset.state='loading';wait(data.converter+' 正在转换',data.name)}
      if(data.kind==='error') report(data.text)
    }
    desktop.postMessage('ready')
  } else {
    window.addEventListener('blur',()=>{focused=false;activity()})
    window.addEventListener('focus',()=>{focused=true;activity()})
    if(mac) {
      $('open').title='打开模型 (⌘O)'
      $('refresh').title='重新转换 (⌘R)'
      $('refresh').onclick=()=>mac.postMessage('refresh')
    }
    const session=new URLSearchParams(location.search).get('session')
    if(session) openSession(session)
    else demo()
  }
  activity()
  status()
}

window.formaMark?.('module')
try { viewer=new Viewer($('viewport')); window.formaMark?.('viewer'); setup() }
catch(err) { report(err) }
