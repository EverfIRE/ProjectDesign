import * as T from 'three'

const aliases={hips:'pelvis',hip:'pelvis',chest:'spine6',upperchest:'spine7',abdomen:'spine1',
  shoulder:'clavicle',shldr:'upperarm',arm:'upperarm',forearm:'lowerarm',elbow:'lowerarm',wrist:'hand',
  upleg:'thigh',upperleg:'thigh',leg:'calf',lowerleg:'calf',shin:'calf',knee:'calf',ankle:'foot',
  toe:'ball',toebase:'ball',toes:'ball',pinkie:'pinky'}
export function anatomy(name) {
  let raw=name.toLowerCase().split(':').at(-1).replace(/^(mixamorig\d*|bip\d*|def[_.-]|j_bip_)/,'').trim()
  let side=''
  if(/left|[_. -]l$|^l[_. -]|^l(arm|forearm|hand|thigh|calf|foot|shin|shldr|upleg|leg|shoulder)/.test(raw)) side='l'
  if(/right|[_. -]r$|^r[_. -]|^r(arm|forearm|hand|thigh|calf|foot|shin|shldr|upleg|leg|shoulder)/.test(raw)) side='r'
  if(side) {
    if(/left|right/.test(raw)) raw=raw.replace(/left|right/g,'')
    else if(/[_. -][lr]$/.test(raw)) raw=raw.slice(0,-2)
    else raw=raw.slice(1)
  }
  const key=raw.replace(/[^a-z0-9]/g,'').replace(/0+(\d+)/g,'$1')
  return (aliases[key]||key)+(side?'_'+side:'')
}

// Called only when the source skeleton file is absent. Prefer actual parent
// links from a Skeleton, BVH or FBX over any inferred naming convention.
export function inferParent(name,names) {
  const [part,s]=name.split('_')
  const first=(...keys)=>keys.find(k=>k!==name && names.has(k))
  const top=prefix=>[...names].filter(n=>n.startsWith(prefix)&&/^\d*$/.test(n.slice(prefix.length))).sort((a,b)=>Number(b.slice(prefix.length))-Number(a.slice(prefix.length)))
  const spine=top('spine'),neck=top('neck')
  if(!s) {
    if(part==='root') return
    if(part==='pelvis') return first('root')
    if(spine.includes(part)) return first(...spine.slice(spine.indexOf(part)+1),'pelvis','root')
    if(neck.includes(part)) return first(...neck.slice(neck.indexOf(part)+1),...spine,'pelvis')
    if(part==='head') return first(...neck,...spine,'pelvis')
    if(part==='ikhandgun') return first('ikhandroot','root')
    return first('root','pelvis')
  }
  const side=k=>k+'_'+s
  if(part==='clavicle') return first(...spine,'pelvis')
  if(part==='upperarm') return first(side('clavicle'),...spine,'pelvis')
  if(part==='thigh') return first('pelvis','root')
  if(part==='ikhand'||part==='ikfoot') return first(part+'gun',part+'root','root')
  const parent={lowerarm:'upperarm',hand:'lowerarm',calf:'thigh',foot:'calf',ball:'foot',weapon:'hand'}[part]
  if(parent) return first(side(parent),'pelvis')
  const twist=part.match(/^(upperarm|lowerarm|thigh|calf)twist/)
  if(twist) return first(side(twist[1]))
  const digit=part.match(/^(index|middle|ring|pinky|thumb)(\d+)/)
  if(digit) return first(side(digit[1]+(Number(digit[2])-1)),side(digit[1]+'metacarpal'),side('hand'))
  return first(side('hand'),'pelvis','root')
}

export function readMotion(data,target=null) {
  const {tracks,duration,frames}=data
  const group=new T.Group(), curves=[], byName=new Map(), byType=new Map()
  const binding=new Map()
  target?.traverse(o=>{if(o.isBone) binding.set(o.name,o.uuid)})
  group.userData.inferred=!!data.inferred
  const times=Float32Array.from({length:frames+1},(_,i)=>frames?duration*i/frames:0)
  for(const {name,keys} of tracks) {
    if(keys.length!==times.length*10 || !keys.every(Number.isFinite)) throw Error('骨骼轨道数据不完整')
    const bone=new T.Bone()
    bone.name=name
    byName.set(name,bone)
    byType.set(anatomy(name),bone)
    bone.position.fromArray(keys)
    bone.quaternion.fromArray(keys,3).normalize()
    bone.scale.fromArray(keys,7)
    if(!frames) continue
    for(const [attribute,offset,size] of [['position',0,3],['quaternion',3,4],['scale',7,3]]) {
      const values=new Float32Array(times.length*size)
      for(let i=0;i<times.length;i++) for(let k=0;k<size;k++) values[i*size+k]=keys[i*10+offset+k]
      const Type=size===4?T.QuaternionKeyframeTrack:T.VectorKeyframeTrack
      const id=target?binding.get(name):bone.uuid
      if(id) curves.push(new Type(id+'.'+attribute,times,values))
    }
  }
  const types=new Set(byType.keys())
  for(const {name,parent} of tracks) {
    const bone=byName.get(name)
    let p=data.inferred ? byType.get(inferParent(anatomy(name),types)) : byName.get(parent)
    for(let o=p;o;o=o.parent) if(o===bone) {p=null;break}
    ;(p||group).add(bone)
  }
  if(curves.length) group.animations=[new T.AnimationClip(data.name,duration,curves)]
  return group
}

export function prepareSkeleton(object,animations) {
  let surface=false,bones=0
  object.traverse(o=>{
    if(o.isMesh||o.isPoints) surface=true
    if(o.isBone) bones++
  })
  if(surface) return false
  // Animation-only glTF often encodes joints as plain transform nodes.
  if(!bones && animations.length) {
    for(const clip of animations) for(const track of clip.tracks) {
      const parsed=T.PropertyBinding.parseTrackName(track.name)
      if(!['position','quaternion','scale'].includes(parsed.propertyName)) continue
      const joint=T.PropertyBinding.findNode(object,parsed.nodeName)
      for(let p=joint;p && p!==object;p=p.parent) if(!p.isBone) {p.isBone=true;bones++}
    }
  }
  return bones>0
}

export function boneBox(bones) {
  const box=new T.Box3(), p=new T.Vector3()
  for(const bone of bones) box.expandByPoint(p.setFromMatrixPosition(bone.matrixWorld))
  return box
}
