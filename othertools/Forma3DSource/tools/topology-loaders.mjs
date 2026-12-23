import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

// Read polygon counts from the existing parse, before OBJ groups split and
// before PLY converts quads or expands face UVs into separate render vertices.
export const topologyLoaders={name:'source-topology',setup(builder){
  builder.onLoad({filter:/[/\\](OBJ|PLY)Loader\.js$/},async ({path})=>{
    let contents=(await readFile(path,'utf8')).replaceAll('\r\n','\n')
    contents='import {sourceTopology} from '+JSON.stringify(resolve('ui/topology.js'))+';\n'+contents
    function replace(key,value,n=1) {
      if(contents.split(key).length!==n+1) throw Error('Review mesh loader after upgrading Three.js: '+key)
      contents=contents.replaceAll(key,value)
    }
    if(path.endsWith('OBJLoader.js')) {
      replace('const state = new ParserState();','const state = new ParserState(); let faces=0;')
      replace('const v1 = faceVertices[ 0 ];','if(faceVertices.length>=3) faces++; const v1 = faceVertices[ 0 ];')
      replace('return container;', 'container[sourceTopology]={vertices:state.vertices.length/3,faces}; return container;')
    } else {
      replace('return postProcess( buffer );','return postProcess( buffer, header );',2)
      replace('function postProcess( buffer ) {','function postProcess( buffer, header ) {')
      replace('geometry.computeBoundingSphere();',[
        'const vertices=header.elements.find(e=>e.name==="vertex")?.count;',
        'const faces=header.elements.find(e=>e.name==="face")?.count??0;',
        'if(vertices>0 && faces>=0) geometry[sourceTopology]={vertices,faces};',
        'geometry.computeBoundingSphere();'
      ].join('\n'))
    }
    return {contents,loader:'js'}
  })
}}
