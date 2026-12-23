import {looksLikeCutout} from './base-color-alpha.js'

self.onmessage=({data:bitmap})=>{
  try {
    const {width,height}=bitmap
    const canvas=new OffscreenCanvas(width,height)
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    ctx.drawImage(bitmap,0,0)
    self.postMessage(looksLikeCutout(ctx.getImageData(0,0,width,height).data))
  } catch {
    self.postMessage(false)
  } finally {bitmap.close()}
}
