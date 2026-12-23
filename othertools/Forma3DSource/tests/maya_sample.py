"""Generate an actual, animated, skinned Maya Binary regression fixture."""
import maya.standalone
import sys

maya.standalone.initialize(name="python")
try:
    from maya import cmds
    cmds.file(new=True,force=True)
    mesh=cmds.polyCube(width=100,height=300,depth=50,subdivisionsY=18,name="SkinTest")[0]
    cmds.select(clear=True)
    j1=cmds.joint(name="Base",position=(0,-150,0))
    j2=cmds.joint(name="Elbow",position=(0,0,0))
    j3=cmds.joint(name="End",position=(0,150,0))
    cmds.skinCluster(j1,j2,j3,mesh, toSelectedBones=True, maximumInfluences=2)
    for frame,value in [(1,0),(24,65),(48,0)]:
        cmds.setKeyframe(j2,attribute="rotateZ",time=frame,value=value)
    cmds.playbackOptions(minTime=1,maxTime=48,animationStartTime=1,animationEndTime=48)
    cmds.file(rename=sys.argv[1])
    cmds.file(save=True, type="mayaBinary",force=True)
    print("MAYA_FIXTURE_OK",sys.argv[1])
finally:
    maya.standalone.uninitialize()
