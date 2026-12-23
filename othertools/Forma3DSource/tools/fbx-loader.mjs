import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

// Adapt the pinned Three.js FBX parser at bundle time. Keep the relative
// Windows path for our local resolver and retain PBR maps that Phong lacks.
export const fbxLoader={name:'fbx-loader',setup(builder){
  builder.onLoad({filter:/[/\\]FBXLoader\.js$/},async ({path})=>{
    let contents=(await readFile(path,'utf8')).replaceAll('\r\n','\n')
    contents='import {deferShape,finishShapes} from '+JSON.stringify(resolve('ui/fbx-morphs.js'))+';\n'+contents
    contents='import {emitFace} from '+JSON.stringify(resolve('ui/fbx-index.js'))+';\n'+contents
    contents='import {sourceTopology} from '+JSON.stringify(resolve('ui/topology.js'))+';\n'+contents
    function replace(key,value) {
      if(contents.split(key).length!==2) throw Error('Review FBXLoader after upgrading Three.js: '+key)
      contents=contents.replace(key,value)
    }
    replace("else images[ id ] = images[ id ].split( '\\\\' ).pop();","else images[ id ] = filename;")
    replace("case 'DiffuseColor':","case 'BaseColor': case 'Base Color': case 'DiffuseColor':")
    // Some exporters write the path directly on Texture without a Video node.
    // Unreal's FBX points at old artist workstation paths. Those placeholder
    // textures are replaced by extracted project maps immediately after parse.
    replace('const texture = this.loadTexture( textureNode, images );',
      'const texture = this.manager.unrealSlots ? new Texture() : this.loadTexture( textureNode, images );')
    replace("textureNode.FileName.split( '.' )","( textureNode.RelativeFilename || textureNode.FileName || '' ).split( '.' )")
    replace("if ( fileName === undefined ) {",
      "fileName = fileName || textureNode.RelativeFilename || textureNode.FileName; if ( ! fileName ) {")
    replace("case 'Maya|TEX_ao_map':","case 'AmbientOcclusion': case 'Maya|TEX_ao_map':")
    replace("case 'Bump':",[
      "case 'Roughness': case 'Maya|TEX_roughness_map':",
      "  parameters.roughnessMap = scope.getTexture( textureMap, child.ID ); break;",
      "case 'Metalness': case 'Metallic': case 'Maya|TEX_metallic_map':",
      "  parameters.metalnessMap = scope.getTexture( textureMap, child.ID ); break;",
      "case 'Bump':"
    ].join('\n'))
    replace('material.setValues( parameters );',[
      "for (const k of ['roughnessMap','metalnessMap']) {",
      "  if (parameters[k]) material[k] = parameters[k];",
      "  delete parameters[k];",
      "}",
      "material.setValues( parameters );"
    ].join('\n'))
    replace('weightsIndices: [],',
      'weightsIndices: [], indices: [], points: {head:new Uint32Array(geoInfo.vertexPositions.length/3),next:[]},')
    replace('return buffers;', 'buffers.faces=polygonIndex; return buffers;')
    // Replace only the expansion loop after the upstream n-gon triangulation.
    const start=contents.indexOf('for ( const [ i0, i1, i2 ] of triangles ) {')
    const end=contents.indexOf('\n\t}\n\n\taddMorphTargets( parentGeo,')
    if(start<0 || end<=start || !contents.slice(start,end).includes('buffers.uvs[ j ].push'))
      throw Error('Review FBX triangle emission after upgrading Three.js')
    replace(contents.slice(start,end),
      'emitFace(buffers,geoInfo,facePositionIndexes,materialIndex,faceNormals,faceColors,faceUVs,faceWeights,faceWeightIndices,triangles);')
    replace('this.addMorphTargets( geo, geoNode, morphTargets, preTransform );',[
      'geo[sourceTopology]={vertices:buffers.points.head.length,faces:buffers.faces};',
      'if(buffers.indices.length>positionAttribute.count) geo.setIndex(buffers.indices);',
      'this.addMorphTargets( geo, buffers.points, morphTargets, preTransform );'
    ].join('\n'))
    replace('scope.genMorphGeometry( parentGeo, parentGeoNode, morphGeoNode, morphPreTransform, rawTarget.name );',
      'deferShape( parentGeo, parentGeoNode, morphGeoNode, morphPreTransform, rawTarget.name );')
    replace('this.parseScene( deformers, geometryMap, materials );',
      'this.parseScene( deformers, geometryMap, materials ); finishShapes(sceneGraph);')
    // Avoid inflating hundreds of Shape arrays before the animation tracks
    // tell us whether any are needed. Mesh arrays still use the stock parser.
    replace('parseNode( reader, version ) {','parseNode( reader, version, shape=false ) {')
    replace('const subNode = this.parseNode( reader, version );',
      "const subNode = this.parseNode(reader, version, name==='Geometry' && attrType==='Shape');")
    replace('if ( endOffset === 0 ) return null;',[
      'if ( endOffset === 0 ) return null;',
      "if(shape && numProperties===1 && ['Vertices','Indexes','Normals'].includes(name)",
      '  && endOffset>reader.getOffset() && endOffset<=reader.size()){',
      '  const start=reader.getOffset(), parse=()=>{',
      '    const local=new BinaryReader(reader.dv.buffer); local.skip(start);',
      '    return this.parseProperty(local);',
      '  };',
      '  reader.skip(endOffset-start);',
      '  return {name, get a(){return parse()}};',
      '}'
    ].join('\n'))
    // Do not pin the parse tree (and deferred binary arrays) after import.
    replace('return new FBXTreeParser( textureLoader, this.manager, this.trimAnimationClips ).parse( fbxTree );',
      'try {return new FBXTreeParser( textureLoader, this.manager, this.trimAnimationClips ).parse( fbxTree );} finally {fbxTree=null; connections=null; sceneGraph=null;}')
    return {contents,loader:'js'}
  })
}}
