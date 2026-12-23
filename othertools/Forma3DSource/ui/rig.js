import * as T from 'three'

// The overlay lives in normalized world space outside the loaded hierarchy.
// It never participates in the measured bounding box or changes the bind pose.
export class RigOverlay {
  constructor(scene,bones) {
    this.scene=scene
    this.bones=bones
    this.links=bones.filter(b=>b.parent?.isBone)
    const shaft=new T.OctahedronGeometry(1)
    const attr=shaft.attributes.position
    const colors=[]
    for(let i=0;i<attr.count;i++) {
      const y=attr.getY(i)
      attr.setY(i,y===0?.22:y>0?1:0)
      const shade=[0x66ffdb,0x21c7ad,0x15a58f,0x9ffff3][Math.floor(i/3)%4]
      colors.push(...new T.Color(shade).toArray())
    }
    shaft.setAttribute('color',new T.Float32BufferAttribute(colors,3))
    const layer=(geometry,opts,count,order)=>{
      const material=new T.MeshBasicMaterial({depthTest:false,depthWrite:false,toneMapped:false,
        transparent:true,opacity:.98,...opts})
      const mesh=new T.InstancedMesh(geometry,material,count)
      mesh.frustumCulled=false
      mesh.renderOrder=order
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
      scene.add(mesh)
      return mesh
    }
    this.shafts=layer(shaft,{vertexColors:true},this.links.length,1000)
    this.rings=layer(new T.SphereGeometry(1,10,7),{color:0x073130},bones.length,1001)
    this.joints=layer(new T.SphereGeometry(1,10,7),{color:0x86ffde},bones.length,1002)
    this.drawables=[this.shafts,this.rings,this.joints]
    this.radius=bones.length>80?.016:.033
    this.position=new T.Vector3()
    this.direction=new T.Vector3()
    this.matrix=new T.Matrix4()
    this.axis=new T.Vector3(0,1,0)
    this.rotation=new T.Quaternion()
    this.scale=new T.Vector3()
  }
  update() {
    const {position,direction,matrix,axis,rotation,scale,radius}=this
    for(let i=0;i<this.links.length;i++) {
      const bone=this.links[i]
      position.setFromMatrixPosition(bone.parent.matrixWorld)
      direction.setFromMatrixPosition(bone.matrixWorld).sub(position)
      const length=direction.length()
      const width=Math.min(radius*1.17,length*.14)
      rotation.setFromUnitVectors(axis,direction.normalize())
      this.shafts.setMatrixAt(i,matrix.compose(position,rotation,scale.set(width,length,width)))
    }
    for(let i=0;i<this.bones.length;i++) {
      position.setFromMatrixPosition(this.bones[i].matrixWorld)
      this.rings.setMatrixAt(i,matrix.makeScale(radius,radius,radius).setPosition(position))
      this.joints.setMatrixAt(i,matrix.scale(scale.setScalar(.65)))
    }
    for(const mesh of this.drawables) mesh.instanceMatrix.needsUpdate=true
  }
  dispose() {
    for(const m of this.drawables) {
      this.scene.remove(m)
      m.geometry.dispose()
      m.material.dispose()
      m.dispose()
    }
  }
}
