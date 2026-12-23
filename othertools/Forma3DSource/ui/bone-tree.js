import {Vector3} from 'three'
import {createElement,Bone,ChevronRight,Diamond} from 'lucide'
import {metricFor} from './ruler.js'

const $=id=>document.getElementById(id)
const rowHeight=30

// Use traversal indices, never names, as identity. Preserve joints separated
// by helper transforms and allow multiple armatures in a single scene.
export function hierarchy(bones) {
  const nodes=bones.map((bone,id)=>{
    // Animation bindings use sanitized names. Preserve the source spelling
    // (including namespaces and Blender's .L / .R) for display and copying.
    const name=[bone.userData?.originalName,bone.userData?.name,bone.name].find(s=>typeof s==='string' && s)
    return {bone,id,name:name||'未命名 '+(id+1),children:[],parent:null,level:0}
  })
  const byBone=new Map(nodes.map(n=>[n.bone,n]))
  for(const node of nodes){
    let p=node.bone.parent
    while(p && !byBone.has(p)) p=p.parent
    if(!p) continue
    node.parent=byBone.get(p)
    node.parent.children.push(node)
    node.level=node.parent.level+1
  }
  return nodes
}
export function filterTree(nodes,closed,term) {
  const query=term.trim().toLowerCase()
  const matches=new Set(), included=new Set()
  if(query) for(const node of nodes){
    if(!node.name.toLowerCase().includes(query)) continue
    matches.add(node)
    for(let p=node;p && !included.has(p);p=p.parent) included.add(p)
  }
  const rows=[],open=new Set()
  for(const n of nodes){
    if(query ? !included.has(n) : n.parent && !open.has(n.parent)) continue
    if(query || !closed.has(n.id)) open.add(n)
    rows.push(n)
  }
  return {rows,matches,query}
}

export class BoneTree {
  constructor(viewer,notify){
    this.v=viewer
    this.active=false
    this.list=$('bone-list')
    this.input=$('bone-search')
    this.pin=$('bone-pin')
    this.point=new Vector3()
    this.list.onscroll=()=>this.render()
    this.list.onkeydown=e=>this.key(e)
    this.list.onclick=e=>{
      const row=e.target.closest('[data-joint]')
      if(!row) return
      const node=this.nodes[+row.dataset.joint]
      if(e.target.closest('.branch') && node.children.length && !this.query) this.fold(node)
      else {
        this.select(node)
        if(this.clickNode===node && e.timeStamp-this.clickTime<450) this.focus()
        this.clickNode=node
        this.clickTime=e.timeStamp
      }
    }
    new ResizeObserver(()=>this.render(true)).observe(this.list)
    $('info-tab').onclick=()=>this.tab(false)
    $('bones-tab').onclick=()=>this.tab(true)
    $('inspector-tabs').onkeydown=e=>{
      if(!['ArrowRight','ArrowLeft'].includes(e.key)) return
      e.preventDefault()
      this.tab(!this.active)
      $(this.active?'bones-tab':'info-tab').focus()
    }
    this.input.oninput=()=>this.filter(true)
    this.input.onkeydown=e=>{
      if(e.key==='Escape'){e.stopPropagation();this.resetQuery()}
      if(e.key==='Enter'||e.key==='ArrowDown'){
        e.preventDefault()
        this.select(this.matches.values().next().value || this.rows[0])
        this.list.focus()
      }
    }
    $('bone-clear').onclick=()=>{this.resetQuery();this.input.focus()}
    $('expand-all').onclick=()=>{this.closed.clear();this.resetQuery();this.reveal(this.selected)}
    $('collapse-all').onclick=()=>{
      this.closed=new Set(this.nodes.filter(n=>n.children.length).map(n=>n.id))
      this.resetQuery()
      let root=this.selected
      while(root?.parent) root=root.parent
      if(root) this.select(root)
    }
    $('bone-parent').onclick=()=>this.reveal(this.selected?.parent)
    $('focus-bone').onclick=()=>this.focus()
    $('deselect-bone').onclick=()=>this.select(null)
    $('copy-name').onclick=async()=>{
      if(!this.selected) return
      try {await navigator.clipboard.writeText(this.selected.name);notify('已复制骨骼名称')}
      catch {const selection=window.getSelection();selection.selectAllChildren($('bone-name'));notify('已选中骨骼名称，可按 Ctrl+C 复制')}
    }
    $('tree-rig').onclick=()=>$('rig').click()
    $('tree-body').onclick=()=>$('mannequin').click()
    const canvas=viewer.renderer.domElement
    let down
    canvas.addEventListener('pointerdown',e=>{down=e.button===0?[e.clientX,e.clientY]:null})
    canvas.addEventListener('pointerup',e=>{
      if(!down||!this.visible||!viewer.rig||Math.hypot(e.clientX-down[0],e.clientY-down[1])>4) return
      down=null
      const rect=canvas.getBoundingClientRect()
      let nearest,dist=12,depth=Infinity
      for(const n of this.nodes) {
        const p=this.point.setFromMatrixPosition(n.bone.matrixWorld).project(viewer.camera)
        if(Math.abs(p.z)>1) continue
        const d=Math.hypot(rect.left+rect.width*(1+p.x)/2-e.clientX,rect.top+rect.height*(1-p.y)/2-e.clientY)
        if(d<dist-.01 || (Math.abs(d-dist)<.01 && p.z<depth)) {nearest=n;dist=d;depth=p.z}
      }
      if(nearest) this.reveal(nearest)
    })
  }
  get visible(){return this.active && !document.body.classList.contains('collapsed')}
  load(bones,saved){
    this.nodes=hierarchy(bones)
    this.clickNode=null
    this.selected=null
    this.closed=new Set(saved?.closed || [])
    this.input.value=saved?.query||''
    this.list.scrollTop=0
    $('inspector-tabs').hidden=!bones.length
    $('bone-total').textContent=bones.length
    $('tree-type').textContent=this.v.asset.object.userData.inferred?'推测层级':this.v.asset.skeletonOnly?'纯骨架':'模型骨架'
    this.filter(true)
    this.select(null)
    this.tab(!!bones.length && (saved?.active ?? this.active))
    if(saved) {
      this.select(this.nodes[saved.id],false)
      this.list.scrollTop=saved.scroll
    }
  }
  state(){
    return {active:this.active,id:this.selected?.id,closed:[...this.closed],query:this.input.value,scroll:this.list.scrollTop}
  }
  tab(value){
    this.active=value
    $('bones-page').hidden=!value
    $('info-page').hidden=value
    $('bones-tab').setAttribute('aria-selected',String(value))
    $('info-tab').setAttribute('aria-selected',String(!value))
    this.render(true)
    this.v.invalidate()
  }
  resetQuery(){this.input.value='';this.filter(true)}
  filter(reset=false){
    Object.assign(this,filterTree(this.nodes,this.closed,this.input.value))
    $('tree-status').textContent=this.query?'匹配 '+this.matches.size+' / '+this.nodes.length:
      this.nodes.filter(n=>!n.parent).length+' 个根节点 · '+this.rows.length+' 项可见'
    $('bone-empty').hidden=!!this.rows.length
    $('bone-clear').hidden=!this.input.value
    $('bone-rows').style.height=this.rows.length*rowHeight+'px'
    if(reset) this.list.scrollTop=0
    this.render(true)
  }
  fold(node){
    if(this.closed.has(node.id)) this.closed.delete(node.id)
    else {
      this.closed.add(node.id)
      for(let p=this.selected?.parent;p;p=p.parent) if(p===node) this.select(node,false)
    }
    this.filter()
  }
  render(force=false){
    if(!this.visible||!this.rows) return
    const start=Math.max(0,Math.floor(this.list.scrollTop/rowHeight)-5)
    if(!force && start===this.start) return
    this.start=start
    const end=Math.min(this.rows.length,start+Math.ceil(this.list.clientHeight/rowHeight)+11)
    const fragment=document.createDocumentFragment()
    for(let i=start;i<end;i++){
      const n=this.rows[i], el=document.createElement('div')
      const branch=n.children.length>0
      el.dataset.joint=n.id
      el.id='joint-'+n.id
      el.setAttribute('role','treeitem')
      el.setAttribute('aria-level',n.level+1)
      el.setAttribute('aria-selected',String(this.selected===n))
      if(branch) el.setAttribute('aria-expanded',String(!!this.query||!this.closed.has(n.id)))
      el.style.top=i*rowHeight+'px'
      el.style.setProperty('--level',Math.min(10,n.level))
      el.className='joint'+(this.query&&!this.matches.has(n)?' context':'')
      const arrow=document.createElement('span')
      arrow.className='branch'
      if(branch&&!this.query) arrow.append(createElement(ChevronRight))
      const name=document.createElement('span')
      name.className='joint-text'
      name.textContent=n.name
      if(this.matches.has(n)) {
        const k=n.name.toLowerCase().indexOf(this.query)
        const mark=document.createElement('mark')
        mark.textContent=n.name.slice(k,k+this.query.length)
        name.replaceChildren(n.name.slice(0,k),mark,n.name.slice(k+this.query.length))
      }
      el.append(arrow,createElement(n.parent?Bone:Diamond),name)
      if(branch){
        const count=document.createElement('small')
        count.textContent=n.children.length
        el.append(count)
      }
      const path=[]
      for(let p=n;p;p=p.parent) path.unshift(p.name)
      el.title=path.join('  /  ')
      fragment.append(el)
    }
    $('bone-rows').replaceChildren(fragment)
    if(this.selected && $('joint-'+this.selected.id)) this.list.setAttribute('aria-activedescendant','joint-'+this.selected.id)
    else this.list.removeAttribute('aria-activedescendant')
  }
  select(n,scroll=true){
    this.selected=n||null
    this.lastTime=0
    this.pin.hidden=true
    $('bone-guide').hidden=!!n
    $('bone-details').hidden=!n
    if(n){
      $('bone-name').textContent=$('bone-name').title=this.pin.firstChild.textContent=n.name
      $('bone-parent').textContent=$('bone-parent').title=n.parent?.name||'根节点'
      $('bone-parent').disabled=!n.parent
      $('bone-children').textContent=n.children.length+' 个子级'
      const top=this.rows.indexOf(n)*rowHeight
      if(scroll && top>=0){
        if(top<this.list.scrollTop) this.list.scrollTop=top
        if(top+rowHeight>this.list.scrollTop+this.list.clientHeight) this.list.scrollTop=top+rowHeight-this.list.clientHeight
      }
    }
    this.render(true)
    this.v.invalidate()
  }
  reveal(n){
    if(!n) return
    if(!this.rows.includes(n)){
      for(let p=n.parent;p;p=p.parent) this.closed.delete(p.id)
      this.resetQuery()
    }
    this.select(n)
  }
  key(e){
    const n=this.selected,i=this.rows.indexOf(n)
    if(!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft','Home','End','Enter','Escape'].includes(e.key))return
    e.preventDefault();e.stopPropagation()
    if(e.key==='Escape') {this.select(null);return}
    if(!this.rows.length) return
    if(i<0 || e.key==='Home') return this.select(this.rows[0])
    if(e.key==='End') return this.select(this.rows.at(-1))
    if(e.key==='Enter') return this.focus()
    if(e.key==='ArrowDown') return this.select(this.rows[Math.min(this.rows.length-1,i+1)])
    if(e.key==='ArrowUp') return this.select(this.rows[Math.max(0,i-1)])
    if(e.key==='ArrowLeft'){
      if(!this.query && n.children.length && !this.closed.has(n.id)) this.fold(n)
      else if(n.parent) this.select(n.parent)
    } else if(n.children.length){
      if(!this.query && this.closed.has(n.id)) this.fold(n)
      else if(this.rows[i+1]?.parent===n) this.select(this.rows[i+1])
    }
  }
  focus(){
    if(!this.selected) return
    const {camera,controls,orthographic}=this.v
    const target=this.selected.bone.getWorldPosition(this.point)
    const delta=camera.position.clone().sub(controls.target)
    if(orthographic) {camera.zoom=Math.max(camera.zoom,camera.top/.84);camera.updateProjectionMatrix()}
    else delta.setLength(Math.min(delta.length(),3))
    controls.target.copy(target)
    camera.position.copy(target).add(delta)
    controls.update()
    this.v.invalidate()
  }
  paint(){
    if(!this.visible||!this.selected){this.pin.hidden=true;return}
    const {camera,center,host,dimensions,playing}=this.v
    const p=this.point.setFromMatrixPosition(this.selected.bone.matrixWorld)
    const now=performance.now()
    if(!this.lastTime||!playing||now-this.lastTime>95){
      this.lastTime=now
      const [k,unit]=metricFor(dimensions.toArray())
      $('bone-unit').textContent=unit
      const xyz=p.clone().sub(center.position).multiplyScalar(k/center.scale.x).toArray()
      document.querySelectorAll('#bone-coords span').forEach((el,i)=>{
        el.textContent=Number(xyz[i].toFixed(4)).toString()
        el.title=xyz[i]+' '+unit
      })
    }
    p.project(camera)
    this.pin.hidden=Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z))>1
    this.pin.style.transform='translate('+((1+p.x)*host.clientWidth/2)+'px,'+((1-p.y)*host.clientHeight/2)+'px)'
    this.pin.classList.toggle('flip',p.x>.53)
  }
}
