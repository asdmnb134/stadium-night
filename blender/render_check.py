"""Quick look renders for a .blend: blender -b file.blend -P render_check.py -- outdir [action frame ...]
Renders a full-body 3/4 view and a face close-up with EEVEE."""
import bpy, os, sys, math
from mathutils import Vector
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import args

a = args()
out = a[0]
shots = a[1:]
os.makedirs(out, exist_ok=True)
sc = bpy.context.scene
try:
    sc.render.engine = 'BLENDER_EEVEE'
except TypeError:
    sc.render.engine = 'BLENDER_EEVEE_NEXT'
sc.render.resolution_x = 640 if not shots else 300
sc.render.resolution_y = 800 if not shots else 420
sc.render.film_transparent = False
world = bpy.data.worlds.get('World') or bpy.data.worlds.new('World')
sc.world = world
world.use_nodes = True
bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
bg.inputs['Color'].default_value = (0.35, 0.36, 0.4, 1)
bg.inputs['Strength'].default_value = 0.6
for name, loc, energy in (('key', (-2.0, -3.0, 3.2), 900), ('fill', (2.5, -2.0, 2.0), 300), ('rim', (0.5, 3, 3), 600)):
    L = bpy.data.lights.new(name, 'AREA'); L.energy = energy; L.size = 2.0
    o = bpy.data.objects.new(name, L); sc.collection.objects.link(o)
    o.location = loc
    d = Vector((0, 0, 1.2)) - o.location
    o.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
cam_d = bpy.data.cameras.new('cam'); cam = bpy.data.objects.new('cam', cam_d)
sc.collection.objects.link(cam); sc.camera = cam
rig = next((o for o in bpy.data.objects if o.type == 'ARMATURE'), None)


def aim(pos, target, lens):
    cam.location = pos
    cam_d.lens = lens
    cam.rotation_euler = (Vector(target) - Vector(pos)).to_track_quat('-Z', 'Y').to_euler()


def render(name):
    sc.render.filepath = os.path.join(out, name + '.png')
    bpy.ops.render.render(write_still=True)


views = {
    'body': ((-2.2, -4.4, 1.25), (0, 0, 0.92), 50),
    'side': ((-4.6, -0.6, 1.1), (0, 0, 0.92), 50),
    'face': ((-0.25, -0.75, 1.66), (0, -0.05, 1.62), 85),
    'back': ((2.0, 4.0, 1.3), (0, 0, 0.92), 50),
}
if not shots:
    for k, v in views.items():
        aim(*v); render(k)
else:
    for s in shots:
        act, fr, *vw = s.split(':')
        if rig and act != '-':
            rig.animation_data.action = bpy.data.actions[act]
            try:
                rig.animation_data.action_slot = rig.animation_data.action_suitable_slots[0]
            except Exception:
                pass
        sc.frame_set(int(fr))
        aim(*views[vw[0] if vw else 'body']); render(f'{act}_{fr}')

# ---- montage of all shots into sheet.png ----
if shots:
    import numpy as np
    imgs = []
    for s in shots:
        act, fr, *vw = s.split(':')
        im = bpy.data.images.load(os.path.join(out, f'{act}_{fr}.png'))
        w, h = im.size
        imgs.append(np.array(im.pixels[:], dtype=np.float32).reshape(h, w, 4))
    cols = min(4, len(imgs)); rows = (len(imgs) + cols - 1) // cols
    h, w = imgs[0].shape[:2]
    sheet = np.zeros((rows * h, cols * w, 4), np.float32)
    for k, a in enumerate(imgs):
        r, c = divmod(k, cols)
        sheet[(rows - 1 - r) * h:(rows - r) * h, c * w:(c + 1) * w] = a
    si = bpy.data.images.new('sheet', cols * w, rows * h)
    si.pixels = sheet.ravel()
    si.filepath_raw = os.path.join(out, 'sheet.png'); si.file_format = 'PNG'; si.save()
