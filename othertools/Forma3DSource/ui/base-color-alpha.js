// Only infer cutouts from clearly separated transparent and opaque texels.
// A smooth or nearly constant alpha channel may carry unrelated material data.
export function looksLikeCutout(data) {
  let clear=0, opaque=0
  for(let i=3;i<data.length;i+=4) {
    if(data[i]<=24) clear++
    else if(data[i]>=231) opaque++
  }
  const pixels=data.length/4
  return pixels>0 && clear>=pixels*.02 && opaque>=pixels*.02 && clear+opaque>=pixels*.85
}

const limit=96

export function dataCutout(texture) {
  const {data,width,height}=texture.image
  if(!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length!==width*height*4) return false
  const x=Math.min(width,limit),y=Math.min(height,limit),sample=new Uint8Array(x*y*4)
  for(let row=0;row<y;row++) {
    const offset=Math.floor((row+.5)*height/y)*width
    for(let col=0;col<x;col++) sample[(row*x+col)*4+3]=data[(offset+Math.floor((col+.5)*width/x))*4+3]
  }
  return looksLikeCutout(sample)
}

export class AlphaInspection {
  constructor(changed) {
    this.changed=changed
    this.results=new WeakMap()
    this.pending=new Map()
  }

  update(textures) {
    this.pending.clear()
    for(const texture of textures) {
      const image=texture.image
      if(!this.results.has(image) && image!==this.current?.image) this.pending.set(image,texture)
    }
    this.schedule()
  }

  setActive(active) {
    this.active=active
    if(active) this.schedule()
    else {
      if(this.current) this.pending.set(this.current.image,this.current)
      this.stop()
    }
  }

  stop() {
    if(this.idle) cancelIdleCallback(this.idle)
    this.worker?.terminate()
    this.worker=this.current=null
    this.idle=0
  }

  schedule() {
    if(!this.active || this.idle || this.current || !this.pending.size) return
    this.idle=requestIdleCallback(()=>{
      this.idle=0
      const next=this.pending.values().next().value
      if(next) this.inspect(next)
    },{timeout:500})
  }

  async inspect(texture) {
    const image=texture.image
    this.pending.delete(image)
    this.current=texture
    const finish=hit=>{
      this.results.set(image,hit)
      this.current=null
      if(hit) this.changed()
      if(!this.pending.size) this.stop()
      this.schedule()
    }
    if(texture.isDataTexture) {finish(dataCutout(texture));return}
    if(texture.isCompressedTexture) {finish(false);return}
    const version=this.version=(this.version||0)+1
    try {
      const bitmap=await createImageBitmap(image,{resizeWidth:Math.min(image.width,limit),
        resizeHeight:Math.min(image.height,limit),resizeQuality:'pixelated'})
      if(this.current!==texture || version!==this.version) {bitmap.close();return}
      try {
        const worker=this.worker??=new Worker('/base-color-alpha-worker.js',{type:'module'})
        worker.onmessage=({data})=>{if(this.worker===worker)finish(data===true)}
        worker.onerror=()=>{if(this.worker===worker){this.stop();finish(false)}}
        worker.postMessage(bitmap,[bitmap])
      } catch(error) {bitmap.close();throw error}
    } catch {
      if(this.current===texture && version===this.version) finish(false)
    }
  }

  dispose() {
    this.active=false
    this.stop()
    this.pending.clear()
  }
}
