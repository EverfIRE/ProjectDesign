import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFile,mkdir} from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import './fixtures.mjs'
const exe=process.env.FORMA_EXE || path.resolve('out/package/App/Forma3D.exe')
await mkdir('artifacts',{recursive:true})
const out=path.resolve('artifacts/drop-'+Date.now()+'.json')
const single='铝板.obj'
const cases=[[single],[single],['broken.glb'],[single,'铝板.mtl','map.png'],['test.dae'],['test.3mf']]
for(const file of process.argv.slice(2)) cases.push([file])
const args=cases.map(group=>group.map(n=>path.resolve('artifacts/samples',n)).join('|'))
const child=spawn(exe,['--verify-drop',out,...args],{windowsHide:true,timeout:180000})
const [code]=await once(child,'exit')
if(code!==0) throw Error(await readFile(out+'.error','utf8').catch(()=>String(code)))
const records=JSON.parse(await readFile(out,'utf8'))
assert.equal(records.length,cases.length)
console.log('WebView2 file drops',out)
for (const [i,row] of records.entries()) {
  const name=path.basename(cases[i][0])
  const {result,caption,freshKey,staged}=row
  console.log(i+1,name,result.state,result.name,'textures',result.textures,caption)
  assert.equal(staged,false)
  assert.equal(result.overlay,false)
  assert.equal(result.count,i+1)
  if(name==='broken.glb') {
    assert.equal(result.state,'error')
    assert.equal(result.name,records[i-1].result.name)
    assert.equal(freshKey,false)
    assert.equal(caption,records[i-1].caption)
  } else {
    assert.equal(result.state,'loaded',result.notice)
    assert.equal(result.name,name)
    assert.ok(caption.startsWith(name))
    if(cases[i].length===1) assert.ok(freshKey,'Expected a new native selection')
    if(name===single) assert.equal(result.textures,'1')
    if(name==='body_head_grid_v2.fbx') {
      assert.deepEqual([result.vertices,result.faces,result.triangles],['16,370','16,831','32,494'])
      assert.equal(result.textures,'2')
    }
    if(name==='block.fbx') assert.deepEqual([result.vertices,result.faces,result.triangles],['8','6','12'])
    if(['embedded.fbx','external.fbx','embedded.glb','relocated.fbx'].includes(name)) assert.equal(result.textures,'1')
    if(name==='missing.fbx') assert.equal(result.textures,'0')
  }
}
