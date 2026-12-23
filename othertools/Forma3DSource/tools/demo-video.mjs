import { chromium } from 'playwright-core'
import { spawn,execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { mkdir,writeFile } from 'node:fs/promises'
const url='http://127.0.0.1:48322'
const ffmpeg=process.env.FFMPEG || execFileSync('python',['-c','import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'],{encoding:'utf8',windowsHide:true}).trim()
if(await fetch(url+'/api/status').catch(()=>null)) throw Error('Test host port occupied')
const server=spawn(path.resolve('out/package/App/Forma3D.exe'),['--test-server'],{windowsHide:true})
let browser,encoder
try {
  await mkdir('artifacts',{recursive:true})
  for(let i=0;i<60 && !await fetch(url+'/api/status').catch(()=>null);i++) await delay(200)
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']})
  const page=await browser.newPage({viewport:{width:1360,height:900}})
  page.on('pageerror',err=>{throw err})
  await page.goto(url)
  await page.waitForSelector('body[data-state="loaded"][data-activity="active"]')
  const fps=30
  encoder=spawn(ffmpeg,['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate',String(fps),
    '-vcodec','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-c:v','libx264','-threads','4','-crf','16',
    '-movflags','+faststart','out/Forma3D-MX-06.mp4'],{windowsHide:true,stdio:['pipe','ignore','inherit']})
  const finish=once(encoder,'exit')
  for(let clip=0;clip<2;clip++){
    await page.selectOption('#clip',String(clip))
    if(clip===0) await page.click('#rig')
    const frames=Math.round(Number(await page.locator('#time').getAttribute('max'))*fps)
    for(let i=0;i<frames;i++) {
      await page.evaluate(t=>{
        const slider=document.querySelector('#time')
        slider.value=t
        slider.dispatchEvent(new Event('input'))
        return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))
      },i/fps)
      const jpg=await page.screenshot({type:'jpeg',quality:94})
      if(i%45===0) {
        console.log('clip',clip,'frame',i,'/',frames)
        await writeFile('artifacts/motion-'+clip+'-'+i+'.jpg',jpg)
      }
      if(!encoder.stdin.write(jpg)) await once(encoder.stdin,'drain')
    }
  }
  encoder.stdin.end()
  const [code]=await finish
  if(code!==0) throw Error('Video encoding error '+code)
} finally {
  if(encoder && !encoder.stdin.destroyed) encoder.stdin.end()
  await browser?.close()
  if(server.exitCode===null) server.kill()
}
