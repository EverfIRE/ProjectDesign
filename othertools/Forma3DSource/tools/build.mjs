import {mkdir,cp,writeFile,readFile,readdir,rm} from 'node:fs/promises'
import {build} from 'esbuild'
import {fbxLoader} from './fbx-loader.mjs'
import {topologyLoaders} from './topology-loaders.mjs'
import {formats} from '../ui/formats.js'

// The native resvg binding is only needed to refresh the Windows icon. Some
// macOS Node distributions enforce library signing and cannot load a native
// module installed under a different Team ID. Keep the checked-in icon when
// that optional step is unavailable so the browser build remains portable.
let Resvg
try { ({Resvg}=await import('@resvg/resvg-js')) }
catch { console.warn('Skipping optional icon refresh because @resvg/resvg-js is unavailable.') }
const dir='app/wwwroot'
await mkdir(dir,{recursive:true})
for(const name of await readdir(dir)) {
  if(/^chunk-[\w-]+\.js$/.test(name)) await rm(dir+'/'+name)
}
for (const file of ['index.html','style.css','mark.svg','convert-worker.js']) await cp('ui/'+file,dir+'/'+file)
for (const file of ['draco','basis']) await cp('node_modules/three/examples/jsm/libs/'+file,dir+'/libs/'+file,{recursive:true})
for(const pkg of ['assimpjs','occt-import-js']) {
  const source='node_modules/'+pkg+'/dist'
  for(const file of await readdir(source)) await cp(source+'/'+file,dir+'/vendor/'+file)
}
for(const file of ['rhino3dm.js','rhino3dm.wasm']) await cp('node_modules/rhino3dm/'+file,dir+'/vendor/'+file)
// Keep Embind's generated JS out of the main page's Content Security Policy.
const loader=await readFile('node_modules/three/examples/jsm/loaders/3DMLoader.js','utf8')
const start=loader.indexOf('function Rhino3dmWorker()')
const end=loader.lastIndexOf('export { Rhino3dmLoader }')
if(start<0 || end<=start) throw Error('Review Three Rhino worker structure after upgrading')
await writeFile(dir+'/rhino-worker.js',"importScripts('/vendor/rhino3dm.js');\n("+loader.slice(start,end).trim()+")();\n")
for(const file of ['web-ifc-api-iife.js','web-ifc.wasm']) await cp('node_modules/web-ifc/'+file,dir+'/vendor/'+file)
for(const pkg of ['three','fflate','lucide','rhino3dm','web-ifc']) {
  const root='node_modules/'+pkg
  const license=(await readdir(root)).find(n=>/^license(\.\w+)?$/i.test(n))
  if(license) await cp(root+'/'+license,dir+'/vendor/license.'+pkg+'.txt')
}
await writeFile(dir+'/formats.txt',formats.map(f=>'*.'+f).join(';'))
const svg=await readFile('ui/mark.svg','utf8')
if (Resvg) {
  const png=new Resvg(svg,{fitTo:{mode:'width',value:256}}).render().asPng()
  const ico=Buffer.from([0,0,1,0,1,0,0,0,0,0,1,0,32,0,0,0,0,0,22,0,0,0])
  ico.writeUInt32LE(png.length,14)
  await writeFile('app/Forma3D.ico',Buffer.concat([ico,png]))
}
await import('./robot.mjs')
await build({entryPoints:['ui/main.js','ui/base-color-alpha-worker.js'],outdir:dir,entryNames:'[name]',chunkNames:'chunk-[hash]',
  plugins:[fbxLoader,topologyLoaders],
  bundle:true,splitting:true,format:'esm',minify:true,target:'chrome120',legalComments:'eof',logLevel:'info'})
console.log('Packaged '+formats.length+' extensions, including optional Blender adapters.')
