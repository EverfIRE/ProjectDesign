import {Vector3} from 'three'

export function metricFor(size) {
  const max=Math.max(...size)
  return max<.001?[1e6,'μm']:max<1?[1000,'mm']:max>=1000?[.001,'km']:[1,'m']
}

// Project the eight corners and place each dimension along the outermost
// parallel edge. Labels stay upright even when an axis is viewed end-on.
export function drawRulers(canvas,camera,box,dimensions,animated) {
  const w=canvas.clientWidth,h=canvas.clientHeight
  if(!w||!h) return
  const dpr=Math.min(2,window.devicePixelRatio)
  if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
    canvas.width=Math.round(w*dpr)
    canvas.height=Math.round(h*dpr)
  }
  const ctx=canvas.getContext('2d')
  ctx.setTransform(dpr,0,0,dpr,0,0)
  ctx.clearRect(0,0,w,h)
  const project=p=>{
    p.project(camera)
    return {x:w*(1+p.x)/2,y:h*(1-p.y)/2,z:p.z}
  }
  const c=project(box.getCenter(new Vector3()))
  const pts=Array.from({length:8},(_,i)=>project(new Vector3(...['x','y','z'].map((key,j)=>
    (i&(1<<j)?box.max:box.min)[key]))))
  const [k,unit]=metricFor(dimensions.toArray())
  const labels=[],bottom=h-(animated?147:90)
  const stroke=(x,y,u,v)=>{ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,v);ctx.stroke()}
  ctx.font='600 12px "Segoe UI", "Microsoft YaHei UI", sans-serif'
  ctx.textAlign='center';ctx.textBaseline='middle'
  for(const [i,name,color] of [[1,'高','#97e7a3'],[0,'宽','#ff978e'],[2,'长','#91c1ff']]) {
    const bit=1<<i
    let best
    for(let j=0;j<8;j++) {
      if(j&bit) continue
      const a=pts[j],b=pts[j|bit]
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)
      if(len<24 || a.z>1 || b.z>1 || a.z<-1 || b.z<-1) continue
      const x=(a.x+b.x)/2,y=(a.y+b.y)/2
      const offset=((x-c.x)*dy-(y-c.y)*dx)/len
      const sign=offset<0?-1:1, nx=sign*dy/len,ny=-sign*dx/len
      const score=Math.abs(offset)+len*.08+(i===1?nx:ny)*10
      if(!best||score>best.score) best={a,b,x,y,nx,ny,score}
    }
    const value=name+'  '+Number((dimensions.getComponent(i)*k).toPrecision(4))+' '+unit
    const r=Math.ceil(ctx.measureText(value).width/2)+10
    let cx=w-24-r,cy=122+33*i
    if(best) {
      const {a,b,x,y,nx,ny}=best
      const u=nx*20,v=ny*20
      ctx.strokeStyle=color;ctx.lineWidth=1.2
      ctx.globalAlpha=.84
      stroke(a.x+u,a.y+v,b.x+u,b.y+v)
      for(const p of [a,b]) {
        ctx.globalAlpha=.43
        stroke(p.x,p.y,p.x+u,p.y+v)
        ctx.globalAlpha=1
        stroke(p.x+u-nx*5,p.y+v-ny*5,p.x+u+nx*5,p.y+v+ny*5)
      }
      cx=x+u;cy=y+v
    }
    cx=Math.min(w-12-r,Math.max(77+r,cx))
    const minY=cx<235?82:cx>w-150?132:22
    cy=Math.max(minY,Math.min(bottom,cy))
    const clear=y=>y>=minY && y<=bottom &&
      !labels.some(p=>Math.abs(cx-p.cx)<r+p.r+6 && Math.abs(y-p.cy)<30)
    cy=[cy,cy-32,cy+32,cy-64,cy+64,cy-96,cy+96].find(clear) ?? cy
    labels.push({cx,cy,r,color,value})
  }
  for(const {cx,cy,r,color,value} of labels) {
    ctx.fillStyle='#11171ef5';ctx.strokeStyle=color+'85';ctx.lineWidth=1
    ctx.beginPath();ctx.roundRect(cx-r,cy-12,r*2,24,6);ctx.fill();ctx.stroke()
    ctx.fillStyle=color;ctx.fillText(value,cx,cy+.5)
  }
}
