# FBX (Meshy) -> small web GLB: fewer triangles, 1k textures, walk clip renamed.
# Run: blender -b --factory-startup -P tools/fbx-to-glb.py -- <in.fbx> <web/public/office/characters/kind.glb> <max triangles, e.g. 12000>
import bpy, sys, os
args = sys.argv[sys.argv.index("--") + 1:]
src, out, tris = args[0], args[1], int(args[2])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
for o in bpy.data.objects:
    if o.type != "MESH":
        continue
    m = o.data
    m.calc_loop_triangles()
    n = len(m.loop_triangles)
    if n > tris:
        bpy.context.view_layer.objects.active = o
        d = o.modifiers.new("dec", "DECIMATE")
        d.ratio = tris / n
        d.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier="dec")
    m.calc_loop_triangles()
    print("MESH", o.name, n, "->", len(m.loop_triangles))
# Textures: base color and normal 1024, metal/rough 512.
for img in bpy.data.images:
    if img.size[0] == 0:
        continue
    small = 512 if ("metal" in img.name.lower() or "rough" in img.name.lower()) else 1024
    if img.size[0] > small:
        img.scale(small, small)
    print("IMG", img.name, tuple(img.size))
for a in bpy.data.actions:
    if "walk" in a.name.lower():
        a.name = "walk"
    print("ACTION", a.name)
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format="GLB",
    export_image_format="JPEG",
    export_jpeg_quality=82,
    export_draco_mesh_compression_enable=False,
    export_animations=True,
    export_apply=True,
    export_yup=True,
)
print("WROTE", out, os.path.getsize(out))
