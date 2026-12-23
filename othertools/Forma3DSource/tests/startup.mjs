// Compare isolated processes, then a real second process forwarding to the
// live test window. Each run needs the same WebView2 version and GPU policy.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve,extname} from 'node:path'
import assert from 'node:assert/strict'

const file=resolve(process.argv[2]||'artifacts/samples/embedded/embedded.fbx')
const exe=resolve(process.env.FORMA_EXE||'out/package/App/Forma3D.exe')
const old=process.env.FORMA_BEFORE
const samples=Number(process.argv[3]||5)
assert.ok(Number.isInteger(samples)&&samples>0&&samples<=50)
const dir=resolve('artifacts','startup-'+Date.now())
await mkdir(dir,{recursive:true})
const read=async name=>JSON.parse(await readFile(name,'utf8'))
let reference
const topology={}
async function measure(name,program,first,second) {
  const target=resolve(dir,name+'.json')
  const args=['--measure',target,first]
  if(second) args.push(second)
  const p=spawn(program,args,{windowsHide:true,timeout:100000})
  const [code]=await once(p,'exit')
  assert.equal(code,0,name+' failed')
  const result=await read(target+(second?'.warm':''))
  const {page,stages}=result
  const {vertices,faces,renderVertices,triangles,skinned,materials,bones,clips,width,height}=page
  // 1.4 and earlier only reported expanded vertices. Compare them separately.
  const group=name.split('-')[0]
  const counts={vertices,faces,renderVertices}
  topology[group]??=counts
  assert.deepEqual(counts,topology[group])
  if(group==='reused') assert.deepEqual(counts,topology.after)
  const identity={triangles,skinned,materials,bones,clips,width,height,dimensions:page.dimensions}
  reference??=identity
  assert.deepEqual(identity,reference)
  assert.ok(page.dimensions.every(Number.isFinite))
  const ms=stages.frame
  const parse=page.times.load-page.times.parse
  console.log(name,Math.round(ms)+' ms','parse',Math.round(parse)+' ms')
  return {frame:ms,parse,shown:stages.shown}
}
function summarize(list) {
  const values=list.filter(Number.isFinite).sort((a,b)=>a-b)
  const n=values.length
  if(!n) return null
  const mean=values.reduce((x,y)=>x+y,0)/n
  const std=Math.sqrt(values.reduce((s,x)=>s+(x-mean)**2,0)/Math.max(1,n-1))
  const median=(values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2
  return {n,median,mean,std,min:values[0],max:values.at(-1)}
}
const cases={
  ...(old?{before:[resolve(old),file]}:{}),
  after:[exe,file],
  reused:[exe,resolve('artifacts/samples/block.stl'),file]
}
const runs=Object.keys(cases), groups=Object.fromEntries(runs.map(k=>[k,[]]))
// One explicit warm-up per path, rotate order, no outlier filtering.
for(let i=0;i<=samples;i++) {
  for(const key of runs) {
    const item=await measure(key+'-'+i,...cases[key])
    if(i>0) groups[key].push(item)
  }
  runs.push(runs.shift())
}
const results={}
for(const [name,group] of Object.entries(groups)) {
  results[name]=Object.fromEntries(['frame','parse','shown'].map(k=>[k,summarize(group.map(d=>d[k]))]))
}
const report={unit:'ms',warmupsPerCase:1,extension:extname(file),model:reference,topology,results}
await writeFile(resolve(dir,'summary.json'),JSON.stringify(report,null,2))
console.table(Object.fromEntries(Object.entries(results).map(([k,v])=>[k,v.frame])))
console.log(dir)
