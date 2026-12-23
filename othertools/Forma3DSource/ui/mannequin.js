import * as T from 'three'
import {anatomy} from './motion.js'

const vec=()=>new T.Vector3()
const white=0xe6ebf2, joint=0x617481
function profile(points) {
  return new T.LatheGeometry(points.map(([y,r])=>new T.Vector2(r,y)),24)
}

// Fit the display body to the animated joint positions, in normalized world
// space. One instanced draw per profile, independent of the source's axes,
// units and bind orientations. No changes to skin weights or animation data.
export class Mannequin {
  constructor(scene,bones) {
    this.bones=bones
    this.parts=new Map()
    this.root=new T.Group()
    scene.add(this.root)
    const mat=this.material=new T.MeshStandardMaterial({color:0xffffff,roughness:.47,metalness:.035})
    const layer=(geo,n)=>{
      const mesh=new T.InstancedMesh(geo,mat,Math.max(1,n))
      mesh.frustumCulled=false
      mesh.castShadow=true
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
      this.root.add(mesh)
      return mesh
    }
    this.sphere=layer(new T.SphereGeometry(1,22,14),bones.length+35)
    this.limbs=layer(profile([[0,0],[.025,.59],[.09,.9],[.23,1],[.46,.93],[.81,.72],[.955,.64],[1,0]]),bones.length+28)
    this.chest=layer(profile([[0,0],[.012,.53],[.12,.64],[.32,.69],[.65,.96],[.82,1],[.91,.88],[.985,.45],[1,0]]),1)
    this.head=layer(profile([[0,0],[.02,.38],[.13,.73],[.34,.92],[.62,1],[.78,.91],[.915,.68],[.99,.25],[1,0]]),1)
    this.points=new Map()
    for(const b of bones) {
      this.points.set(b,vec())
      this.parts.set(anatomy(b.name),this.points.get(b))
    }
    this.mat=new T.Matrix4()
    this.q=new T.Quaternion()
    this.y=new T.Vector3(0,1,0)
    this.col=new T.Color()
    this.update()
    for(const m of this.root.children) if(m.instanceColor) m.instanceColor.needsUpdate=true
  }
  part(mesh,a,b,r,depth=r,color=white,across=null) {
    const center=vec().lerpVectors(a,b,.5)
    const axis=vec().subVectors(b,a), len=axis.length()
    if(len<1e-6) return
    axis.normalize()
    if(across) {
      const forward=vec().crossVectors(across,axis).normalize()
      this.q.setFromRotationMatrix(this.mat.makeBasis(vec().crossVectors(axis,forward),axis,forward))
    } else this.q.setFromUnitVectors(this.y,axis)
    this.mat.compose(mesh===this.sphere?center:a,this.q,new T.Vector3(r,mesh===this.sphere?len*.5:len,depth))
    mesh.setMatrixAt(mesh.count,this.mat)
    mesh.setColorAt(mesh.count++,this.col.setHex(color))
  }
  ball(p,r,color=joint) {
    this.part(this.sphere,p.clone().addScaledVector(this.y,-r),p.clone().addScaledVector(this.y,r),r,r,color)
  }
  update() {
    for(const m of this.root.children) m.count=0
    for(const [bone,p] of this.points) p.setFromMatrixPosition(bone.matrixWorld)
    const P=key=>this.parts.get(key)
    const hip=P('pelvis'), head=P('head'), l=P('upperarm_l'), r=P('upperarm_r')
    if(hip && head && l && r) {
      const shoulder=vec().lerpVectors(l,r,.5)
      const across=vec().subVectors(r,l).normalize()
      const neck=P('neck1')||P('neck')||vec().lerpVectors(shoulder,head,.35)
      const up=vec().subVectors(head,neck).normalize()
      const unit=Math.max(.01,hip.distanceTo(shoulder))
      const breadth=Math.max(unit*.24, Math.min(unit*.42,l.distanceTo(r)*.45))
      const low=vec().lerpVectors(hip,shoulder,.08)
      const high=vec().lerpVectors(hip,shoulder,1.085)
      this.part(this.chest,low,high,breadth,unit*.221,white,across)
      this.part(this.sphere,vec().lerpVectors(hip,shoulder,-.18),vec().lerpVectors(hip,shoulder,.22),
        breadth*.84,unit*.195,white,across)
      this.part(this.limbs,shoulder,head,unit*.102,unit*.102,joint)
      this.part(this.head,head.clone().addScaledVector(up,-unit*.113),head.clone().addScaledVector(up,unit*.351),
        unit*.157,unit*.19,white,across)
      for(const s of ['_l','_r']) {
        const bone=k=>P(k+s)
        const arm=bone('upperarm'), elbow=bone('lowerarm'), wrist=bone('hand')
        const thigh=bone('thigh'), knee=bone('calf'), foot=bone('foot'), toe=bone('ball')
        for(const [a,b,w] of [[arm,elbow,.105],[elbow,wrist,.086],[thigh,knee,.146],[knee,foot,.109]]) {
          if(a && b) {
            this.part(this.limbs,a,b,unit*w)
            this.ball(a,unit*w*.77)
            this.ball(b,unit*w*.57)
          }
        }
        if(wrist && elbow) {
          const fingers=bone('middle1')||bone('handmiddle1')||bone('index1')
          const d=vec().subVectors(fingers||wrist,fingers?wrist:elbow).normalize()
          this.part(this.sphere,wrist.clone().addScaledVector(d,-.026*unit),wrist.clone().addScaledVector(d,.29*unit),unit*.071,unit*.086)
        }
        if(foot && knee) {
          const d=toe?vec().subVectors(toe,foot):vec().crossVectors(across,up)
          const tip=foot.clone().addScaledVector(d.normalize(),unit*.33)
          const heel=foot.clone().addScaledVector(d,-unit*.095).addScaledVector(vec().subVectors(foot,knee).normalize(),unit*.042)
          this.part(this.sphere,heel,tip,unit*.09,unit*.098)
        }
      }
    } else {
      // Non-humanoid or sparse skeletons still get solid articulated links.
      for(const [bone,b] of this.points) {
        const a=this.points.get(bone.parent)
        if(!a) continue
        const radius=Math.min(.14,a.distanceTo(b)*.16)
        if(radius<.0001) continue
        this.part(this.limbs,a,b,radius)
        this.ball(a,radius*.74)
      }
      if(!this.limbs.count) for(const p of this.points.values()) this.ball(p,.05,white)
    }
    for(const mesh of this.root.children) {
      mesh.instanceMatrix.needsUpdate=true
      if(mesh.instanceColor) mesh.instanceColor.needsUpdate=true
    }
  }
  dispose() {
    this.root.removeFromParent()
    this.material.dispose()
    for(const m of this.root.children) {m.geometry.dispose();m.dispose()}
  }
}
