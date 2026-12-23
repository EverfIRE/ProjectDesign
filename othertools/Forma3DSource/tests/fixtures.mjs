import {writeFile,mkdir} from 'node:fs/promises'
import {zipSync,strToU8} from 'fflate'
import {Resvg} from '@resvg/resvg-js'
import rhino from 'rhino3dm'
const dir='artifacts/samples/'
await mkdir(dir,{recursive:true})
const items={
  'wall.ifc':`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('wall.ifc','2026-01-01T12:00:00',('Forma'),('Forma'),'Forma','Forma','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#8=IFCUNITASSIGNMENT((#7));
#9=IFCPROJECT('1wPZ2YmEHB60Ha4ubk3hSr',$,'Sample',$,$,$,$,(#6),#8);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4000.,200.);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3000.);
#12=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCWALL('2wPZ2YmEHB60Ha4ubk3hSr',$,'Test wall',$,$,#5,#13,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`,
  'test.off':'OFF\n4 4 0\n0 0 0\n1 0 0\n0 1 0\n0 0 1\n3 0 1 2\n3 0 1 3\n3 0 2 3\n3 1 2 3\n',
  '铝板.obj':'# up_axis: Z\n# units: mm\nmtllib 铝板.mtl\nv 0 0 0\nv 500 0 0\nv 0 200 120\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl panel\nf 1/1 2/2 3/3\n',
  '铝板.mtl':'newmtl panel\nKd 1 1 1\nmap_Kd map.png\n',
  'map.png':new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#00c7ff"/><path fill="#f3cb00" d="m0 0 64 64H0Z"/></svg>').render().asPng(),
  'simple.xyz':'0 0 0 255 0 0\n1 2 3 255 100 200\n1 1 1 0 200 255\n',
  'cloud.pcd':'VERSION .7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 3\nHEIGHT 1\nPOINTS 3\nDATA ascii\n0 0 0\n2 1 0\n1 0 2\n',
  'shape.wrl':'#VRML V2.0 utf8\nShape { geometry Box { size 1 3 2 } }\n',
  'test.vtk':'# vtk DataFile Version 3.0\ntest\nASCII\nDATASET POLYDATA\nPOINTS 3 float\n0 0 0 1 0 0 0 2 3\nPOLYGONS 1 4\n3 0 1 2\n',
  'test.dae':'<?xml version="1.0" encoding="utf-8"?><COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="0.001"/><up_axis>Z_UP</up_axis></asset><library_geometries><geometry id="geo"><mesh><source id="a"><float_array id="b" count="9">0 0 0 100 0 0 0 50 200</float_array><technique_common><accessor source="#b" count="3" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="v"><input semantic="POSITION" source="#a"/></vertices><triangles count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles></mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s"><node id="model"><instance_geometry url="#geo"/></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>',
  'test.amf':'<?xml version="1.0" encoding="utf-8"?><amf unit="millimeter"><object id="0"><mesh><vertices><vertex><coordinates><x>0</x><y>0</y><z>0</z></coordinates></vertex><vertex><coordinates><x>12</x><y>0</y><z>0</z></coordinates></vertex><vertex><coordinates><x>0</x><y>3</y><z>15</z></coordinates></vertex></vertices><volume><triangle><v1>0</v1><v2>1</v2><v3>2</v3></triangle></volume></mesh></object></amf>',
  'test.3mf':zipSync({
    '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model':strToU8('<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="3" y="5" z="0"/><vertex x="5" y="1" z="4"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>')
  }),
  'test.bvh':'HIERARCHY\nROOT hip\n{\n OFFSET 0 0 0\n CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n JOINT knee\n {\n OFFSET 0 100 0\n CHANNELS 3 Zrotation Xrotation Yrotation\n End Site\n {\n OFFSET 50 0 0\n }\n }\n}\nMOTION\nFrames: 2\nFrame Time: 0.25\n0 0 0 0 0 0 0 0 0\n0 0 0 45 0 0 0 0 0\n',
  'broken.glb':'oops'
}
for (const [name,bytes] of Object.entries(items)) await writeFile(dir+name,bytes)
const r=await rhino()
const model=new r.File3dm(), mesh=new r.Mesh()
model.settings().modelUnitSystem=r.UnitSystem.Centimeters
for(const v of [[0,0,0],[12,0,0],[0,5,9]]) mesh.vertices().add(...v)
mesh.faces().addTriFace(0,1,2)
mesh.normals().computeNormals()
model.objects().addMesh(mesh,new r.ObjectAttributes())
await writeFile(dir+'test.3dm',model.toByteArray())
