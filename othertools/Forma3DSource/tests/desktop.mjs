import {spawn} from 'node:child_process'
import {readFile,mkdir} from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
const exe=process.env.FORMA_EXE || path.resolve('out/package/App/Forma3D.exe')
await mkdir('artifacts',{recursive:true})
async function run(...args) {
  return await new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{windowsHide:true,timeout:110000})
    child.on('exit',resolve).on('error',reject)
  })
}
assert.equal(await run('--test-probe'),0)
let errors=0
for (const name of process.argv.slice(2).length ? process.argv.slice(2):['demo','block.gltf','block.fbx','block.blend','block.abc']) {
  const target='artifacts/check-'+path.basename(name)+'.png'
  const input=name==='demo'?[]:[path.resolve(/[\\/]/.test(name)?name:'artifacts/samples/'+name)]
  const code=await run('--verify',path.resolve(target),...input)
  const txt=await readFile(target+'.txt','utf8').catch(()=>readFile(target+'.error','utf8').catch(()=>'')) 
  const lines=txt.replace(/\r/g,'').split('\n')
  const value=label=>lines.includes(label)?lines[lines.indexOf(label)+1]:''
  const count=label=>Number(value(label)?.replaceAll(',',''))
  const bones=value('骨骼 / 蒙皮网格')
  const motion=/^[1-9]\d* \/ 0$/.test(bones) && txt.includes('骨架范围') && /段动画|仅骨架姿态/.test(txt)
  let error=txt.includes('打开失败')||code!==0||!(count('顶点数')>0 || count('渲染顶点')>0 || motion)
  try {
    const file=path.basename(name)
    if(file==='body_head_grid_v2.fbx') {
      assert.deepEqual(['顶点数','建模面','三角面'].map(count),[16370,16831,32494])
      assert.equal(value('网格 / 材质'),'5 / 3')
      assert.equal(count('纹理贴图'),2)
    }
    if(['embedded.fbx','external.fbx','relocated.fbx','embedded.glb','missing.fbx'].includes(file)) {
      assert.equal(count('纹理贴图'),file==='missing.fbx'?0:1)
      assert.ok(lines.includes('材质参数'))
      assert.ok(txt.includes('ACES Filmic'))
    }
    if(/\.(max|mb|uasset)$/i.test(file)) assert.ok(count('三角面')>0 || motion,'missing geometry and animation')
    if(file==='Instances.max') assert.equal(count('三角面'),36)
    if(file==='Emissive.max') assert.equal(count('三角面'),3840)
    if(file==='demo') {
      assert.equal(bones,'10 / 8')
      assert.ok(lines.includes('2 段动画'))
    }
    if(file==='skin.mb') {
      assert.equal(bones,'3 / 1')
      assert.ok(lines.includes('1 段动画') && lines.includes('0.0 / 2.0 s'))
      assert.ok(lines.join(' ').includes('包围盒尺寸 m X 1 Y 3 Z 0.5'))
    }
    if(file==='Cube.uasset') assert.ok(lines.join(' ').includes('包围盒尺寸 m X 1 Y 1 Z 1'))
    if(file==='MM_Run_Fwd.uasset' || file==='BS_MM_WalkRun.uasset') {
      assert.ok(lines.includes('MM_Run_Fwd'))
      assert.ok(lines.some(t=>t.includes('段动画')))
      if(!motion) assert.match(bones,/^[1-9]\d+ \/ [1-9]\d*$/)
      if(txt.includes('已匹配 2 个材质槽')) assert.equal(count('纹理贴图'),6)
      if(file.startsWith('BS_')) assert.ok(lines.includes('3 段动画'))
      assert.ok(!txt.includes('部分资源未加载'))
    }
    if(['SKM_Manny_Simple.uasset','SKM_Face_Preview.uasset','Kellan_FaceMesh.uasset'].includes(file)) {
      assert.match(bones,/^[1-9]\d+ \/ [1-9]\d*$/)
      assert.ok(count('三角面')>1000)
    }
    if(/^Role001(?:_Skeleton|_PhysicsAsset)?\.uasset$/i.test(file)) {
      assert.equal(bones,'327 / 1')
      assert.equal(count('三角面'),140768)
      assert.equal(value('网格 / 材质'),'1 / 8')
      if(file.includes('_')) assert.ok(txt.includes('预览网格 Role001'))
    }
  } catch(e) { error=true; console.log(e.message) }
  const summary=txt.replace(/\r/g,'').split('\n').filter(t=>t.match(/失败|自动识别|Windows 服务|本地独立|^\d{1,6}(\.\d+)?$|^.*推定/)).slice(0,12)
  console.log(name,code,error?'FAIL':'OK',summary.join(' · '),bones?'bones / skins '+bones:'')
  if(error){errors++;console.log(txt.slice(0,420))}
}
process.exitCode=errors?1:0
