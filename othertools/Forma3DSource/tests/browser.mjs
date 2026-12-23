import {spawn} from 'node:child_process'
import {mkdir,writeFile,access} from 'node:fs/promises'
import {setTimeout as pause} from 'node:timers/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import './fixtures.mjs'
const installed=process.argv.includes('--installed')
const address='http://127.0.0.1:'+(installed?'48321':'48322')
let child, browser
const log=[]
try {
  const status=async()=>fetch(address+'/api/status').then(r=>r.json()).catch(()=>null)
  if(!installed && !await status()) {
    child=spawn(process.env.FORMA_EXE||path.resolve('out/package/App/Forma3D.exe'),['--test-server'],{windowsHide:true})
    for(let t=0;t<70 && !await status();t++)await pause(200)
  }
  const info=await status()
  assert.equal(info?.name,'Forma3D','Failed to start local test host')
  assert.equal(info.version,2)
  assert.equal(info.service,installed)
  console.log(info)
  assert.equal((await fetch(address+'/api/status',{headers:{origin:'https://example.org'}})).status,403)
  assert.equal((await fetch(address+'/api/probe/obj',{method:'POST',headers:{'content-type':'application/octet-stream'},body:new Uint8Array(131073)})).status,413)
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']})
  const page=await browser.newPage({viewport:{width:1370,height:870},acceptDownloads:true})
  await page.addInitScript(()=>{
    window.draws=0
    const gl=WebGL2RenderingContext.prototype
    const draw=gl.drawElements
    gl.drawElements=function(...args){window.draws++;return draw.apply(this,args)}
  })
  page.on('pageerror',e=>{console.log('BROWSER ERROR',e.message);process.exitCode=1})
  let malformed=false
  page.on('console',m=>{if(!malformed&&m.type()==='error')console.log('ERR',m.text().slice(0,230))})
  page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(address+'/')) throw Error('Unexpected remote request')})
  const wait=()=>page.waitForFunction(()=>['error','loaded'].includes(document.body.dataset.state),null,{timeout:30000})
  const summary=()=>page.evaluate(()=>{
    const el=id=>document.getElementById(id)
    return {file:el('filename').textContent, state:document.body.dataset.state,vertices:el('vertices').textContent,
      faces:el('face-count')?.hidden?null:el('faces')?.textContent,label:el('vertex-label')?.textContent,
      triangles:el('triangles').textContent,axis:[el('up').value,el('front').value,el('hand').value,el('unit').value].join(' '),
      dims:[...document.querySelectorAll('#dimensions span')].map(n=>+n.textContent),
      unit:el('metric').textContent,texture:+el('textures').textContent,animation:!el('animation').hidden,notice:el('notice').hidden?'':el('notice').textContent}
  })
  await page.goto(address)
  await wait()
  const initial=await summary()
  console.log('Sample',initial)
  assert.equal(initial.state,'loaded')
  await page.screenshot({path:'artifacts/service.png'})
  const materialControls=await page.locator('#material-fields').count()
  if(materialControls) {
    const control=id=>page.inputValue('#'+id)
    assert.equal(await control('base-color'),'#808080')
    assert.equal(await control('roughness-value'),'0.50')
    assert.equal(await control('metalness-value'),'0.00')
    assert.match(await page.innerText('#engine'),/ACES Filmic/)
    await page.click('[data-style=original]')
    assert.ok(await page.isHidden('#material-fields'))
    await page.click('[data-style=solid]')
    await page.click('[data-mode=wire]')
    await page.fill('#color-hex','F27030')
    await page.press('#color-hex','Enter')
    assert.equal(await control('base-color'),'#f27030')
    assert.equal(await page.locator('#modes .active').getAttribute('data-mode'),'pbr')
    if(await page.locator('#wire').count()) {
      assert.equal(await page.getAttribute('#wire','aria-pressed'),'true')
      await page.click('#wire')
    }
    await page.fill('#roughness-value','0.21')
    await page.press('#roughness-value','Enter')
    await page.locator('#metalness').evaluate(el=>{el.value=.65;el.dispatchEvent(new Event('input'))})
    assert.equal(await control('roughness'),'0.21')
    assert.equal(await control('metalness-value'),'0.65')
    await page.screenshot({path:'artifacts/material-tuned.png'})
    await page.click('#reset-material')
    assert.equal(await control('base-color'),'#808080')
    assert.equal(await control('roughness'),'0.5')
    assert.equal(await control('metalness'),'0')
    assert.equal(await page.getAttribute('[data-style=auto]','aria-pressed'),'true')
    console.log('PASS ACES, material editing, original and reset')
  }
  assert.equal(await page.locator('#binding').innerText(),'10 / 8')
  assert.equal(await page.locator('#clip option').count(),2)
  await page.keyboard.press('b')
  assert.equal(await page.getAttribute('#rig','aria-pressed'),'true')
  await page.locator('#time').evaluate(el=>{el.value=1.5;el.dispatchEvent(new Event('input'))})
  await page.waitForTimeout(350)
  await page.screenshot({path:'artifacts/bones.png'})
  await page.selectOption('#clip','1')
  await page.keyboard.press('Space')
  assert.equal(await page.getAttribute('#play','aria-label'),'暂停')
  await page.click('#auto')
  await page.waitForFunction(()=>Number(document.querySelector('#time').value)>.01)
  const quiet=()=>page.evaluate(()=>[window.draws,document.querySelector('#time').value,document.querySelector('#gizmo').innerHTML])
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  const frozen=await quiet()
  await page.waitForTimeout(1250)
  assert.deepEqual(await quiet(),frozen)
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  // The first frame after focus intentionally resets the animation clock.
  await page.waitForFunction(([draws,t])=>window.draws>draws &&
    document.querySelector('#time').value!==t,frozen.slice(0,2))
  assert.notEqual((await quiet())[2],frozen[2])
  await page.click('#play')
  await page.click('#auto')
  await page.click('#rig')
  await page.selectOption('#clip','0')
  await page.click('#reset-camera')
  console.log('PASS skeletal demo, playback, orbit, blur and resume')
  await page.selectOption('#source','unreal')
  const ue=await summary()
  assert.equal(ue.axis,'+Z +X L 0.01')
  assert.equal(ue.unit,'mm')
  assert.ok(Math.abs(ue.dims[2]-initial.dims[0]*10)<.1)
  await page.click('#reset-axis')
  await page.click('#projection')
  await page.selectOption('#views','front')
  await page.click('[data-mode=wire]')
  await page.click('#grid')
  const extras=await page.locator('#measure').count()
  if(extras) {
    await page.keyboard.press('m')
    await page.waitForFunction(()=>document.querySelector('#ruler').width>300)
    assert.ok(await page.isVisible('#ruler'))
    assert.equal(await page.getAttribute('#wire','aria-pressed'),'true')
  }
  await page.waitForTimeout(350)
  await page.screenshot({path:'artifacts/wire.png'})
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#snapshot')])
  await download.saveAs('artifacts/export.png')
  if(extras){
    await page.click('#measure')
    await page.click('#wire')
    assert.ok(await page.isHidden('#ruler'))
  }
  await page.click('#projection')
  await page.click('#reset-camera')
  await page.click('[data-mode=pbr]')
  await page.click('#grid')
  const occt='node_modules/occt-import-js/test/testfiles/'
  const paths=['铝板.obj','simple.xyz','test.off','test.dae','test.3mf','test.amf','cloud.pcd','shape.wrl','test.vtk','test.bvh','test.3dm',
    'wall.ifc',occt+'simple-basic-cube/cube.stp',occt+'cube-10x10mm/Cube 10x10.igs',occt+'cax-if-brep/as1_pe_203.brep']
  try {await access('artifacts/samples/block.glb');paths.push(...['glb','draco.glb','gltf','fbx','usda','usdc','usdz','stl','ply'].map(ext=>'block.'+ext))} catch{}
  for(const name of paths) {
    const files=[name.includes('/')?name:'artifacts/samples/'+name]
    if(name==='铝板.obj') files.push('artifacts/samples/铝板.mtl','artifacts/samples/map.png')
    if(name==='block.gltf') files.push('artifacts/samples/block.bin')
    await page.setInputFiles('#picker',files)
    await wait()
    const s=await summary()
    try {
      assert.equal(s.state,'loaded')
      assert.equal(s.file,path.basename(name))
      if(initial.label) {
        if(name==='block.fbx') assert.deepEqual([s.label,s.vertices,s.faces,s.triangles],['顶点数','8','6','12'])
        if(name==='铝板.obj') assert.deepEqual([s.vertices,s.faces,s.triangles],['3','1','1'])
        if(name==='block.stl') assert.deepEqual([s.label,s.faces,s.triangles],['渲染顶点',null,'12'])
        if(name==='block.ply') assert.deepEqual([s.faces,s.triangles],['6','12'])
      }
      if(name==='铝板.obj') {
        await page.waitForFunction(()=>document.getElementById('textures').textContent==='1')
        s.texture=+(await page.innerText('#textures'))
        assert.equal(s.texture,1)
        assert.deepEqual(s.dims,[500,120,200])
        await page.waitForTimeout(750)
        const png=await page.locator('#render').screenshot({path:'artifacts/texture.png'})
        // Capture before any interaction to catch a missing texture-load repaint.
        const colored=await page.evaluate(async data=>{
          const bitmap=await createImageBitmap(await (await fetch(data)).blob())
          const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d')
          ctx.drawImage(bitmap,0,0)
          const pixels=ctx.getImageData(0,0,bitmap.width,bitmap.height).data
          let count=0
          for(let i=0;i<pixels.length;i+=4)
            if(pixels[i]>190 && pixels[i+1]>160 && pixels[i+2]<185) count++
          return count
        },'data:image/png;base64,'+png.toString('base64'))
        assert.ok(colored>5000,'First frame has no visible yellow texture')
        if(materialControls) {
          assert.equal(await page.inputValue('#base-color'),'#ffffff')
          await page.click('[data-style=solid]')
          assert.equal(await page.inputValue('#base-color'),'#808080')
          await page.click('[data-style=auto]')
          assert.equal(await page.inputValue('#base-color'),'#ffffff')
        }
      }
      if(name==='test.dae') assert.deepEqual(s.dims,[100,200,50])
      if(name==='test.bvh' && extras) {
        assert.equal(s.animation,true)
        assert.equal(await page.getAttribute('#rig','aria-pressed'),'true')
        assert.ok(await page.isHidden('#counts'))
        await page.click('#mannequin')
        assert.equal(await page.getAttribute('#rig','aria-pressed'),'false')
        assert.equal(await page.getAttribute('#mannequin','aria-pressed'),'true')
        await page.click('#follow')
        assert.equal(await page.getAttribute('#follow','aria-pressed'),'false')
        await page.click('#mannequin')
        assert.equal(await page.getAttribute('#rig','aria-pressed'),'true')
      }
      if(name==='test.3mf') assert.deepEqual(s.dims,[50,40,50])
      if(name==='test.3dm') assert.deepEqual(s.dims,[120,90,50])
      if(name==='wall.ifc') assert.deepEqual(s.dims,[4,3,.2])
      if(name==='block.glb') {
        assert.ok(s.animation)
        await page.click('#play')
        await page.waitForTimeout(450)
        await page.click('#play')
        assert.ok(await page.locator('#time').evaluate(el=>Number(el.value))>0)
      }
      if(['block.glb','block.gltf','block.fbx','block.usda','block.usdc','block.usdz'].includes(name)) assert.deepEqual(s.dims,[1,3,2])
      console.log('PASS',s.file,s.dims,s.unit,s.axis)
    } catch(e) {console.log('FAIL',name,s,e.message);process.exitCode=1}
    log.push({input:name,...s})
  }
  const previous=await summary()
  malformed=true
  await page.setInputFiles('#picker','artifacts/samples/broken.glb')
  await wait()
  assert.equal((await summary()).state,'error')
  assert.equal((await summary()).file,previous.file)
  console.log('Passed invalid input recovery')
  malformed=false
  await page.click('#help')
  await page.click('#load-demo')
  await wait()
  assert.equal((await summary()).file,initial.file)
  const cdp=await page.context().newCDPSession(page)
  async function drop(file,x=220) {
    const data={items:[],files:[path.resolve('artifacts/samples',file)],dragOperationsMask:1}
    for (const type of ['dragEnter','dragOver','drop']) {
      await cdp.send('Input.dispatchDragEvent',{type,x,y:200,data})
    }
  }
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  const baseline=(await quiet())[0]
  await drop('wall.ifc')
  await drop('test.3mf',1250)
  await page.waitForFunction(()=>document.body.dataset.state==='loaded' &&
    document.querySelector('#filename').textContent==='test.3mf')
  await page.waitForTimeout(500)
  assert.ok((await quiet())[0]>baseline,'No repaint after an inactive drop')
  const idle=await quiet()
  await page.waitForTimeout(850)
  assert.deepEqual(await quiet(),idle)
  assert.equal((await summary()).file,'test.3mf')
  assert.ok(await page.locator('#drop').isHidden())
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  console.log('PASS rapid, inactive viewport and sidebar drops, no continuing draw loop')
} finally {
  await mkdir('artifacts',{recursive:true})
  await writeFile('artifacts/verification.json',JSON.stringify(log,null,2))
  await browser?.close()
  if(child && child.exitCode===null) child.kill()
}
