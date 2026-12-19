"""Crowd people: 4 MPFB body types x 3 LODs, arms-down rest pose, clothing bulk, hair, phone.
Per-vertex data for the GPU animation (COLOR_0): R = upper-arm weight, G = forearm weight, B = region/8.
Regions: 0 skin, 1 top, 2 pants, 3 shoes, 4 hair, 5 phone.
Run: blender -b -P build_crowd.py   -> public/models/crowd.glb + crowd_meta.json"""
import bpy, bmesh, os, sys, math, json
from mathutils import Vector, Matrix, Quaternion, Euler
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

clear_scene()

VARIANTS = [
    dict(gender=1.0, age=0.42, muscle=0.5, weight=0.5, height=0.52, race={'african': 0.4, 'caucasian': 0.4, 'asian': 0.2}, hair='short'),
    dict(gender=1.0, age=0.5, muscle=0.45, weight=0.78, height=0.58, race={'african': 0.3, 'caucasian': 0.5, 'asian': 0.2}, hair='short'),
    dict(gender=0.0, age=0.38, muscle=0.45, weight=0.42, height=0.45, race={'african': 0.3, 'caucasian': 0.4, 'asian': 0.3}, hair='long'),
    dict(gender=0.0, age=0.45, muscle=0.4, weight=0.62, height=0.5, race={'african': 0.5, 'caucasian': 0.3, 'asian': 0.2}, hair='bun'),
]
LOD_TRIS = [1300, 380, 130]

ARM_BONES = ('upperarm', 'lowerarm', 'hand', 'index', 'middle', 'ring', 'pinky', 'thumb')
FORE_BONES = ('lowerarm', 'hand', 'index', 'middle', 'ring', 'pinky', 'thumb')
TOP = ('spine', 'clavicle', 'upperarm', 'lowerarm', 'neck')
PANTS = ('pelvis', 'thigh', 'calf')
SHOES = ('foot', 'ball')


def bone_kind(name, kinds):
    return name is not None and name.split('_')[0] in kinds


meta = {'variants': []}
out_objs = []
for vi, V in enumerate(VARIANTS):
    hair = V.pop('hair')
    h = make_human(**V)
    rig = add_rig(h, 'game_engine')
    bake_shapekeys(h)
    for pb in rig.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    RQ = {b.name: b.matrix_local.to_quaternion() for b in rig.data.bones}
    # arms relaxed at the sides
    for sd, sg in (('l', 1), ('r', -1)):
        q = Euler((0, math.radians(36 * sg), 0)).to_quaternion()
        rig.pose.bones['upperarm_' + sd].rotation_quaternion = RQ['upperarm_' + sd].inverted() @ q @ RQ['upperarm_' + sd]
        q = Euler((math.radians(-14), 0, 0)).to_quaternion()
        rig.pose.bones['lowerarm_' + sd].rotation_quaternion = RQ['lowerarm_' + sd].inverted() @ q @ RQ['lowerarm_' + sd]
    bpy.context.view_layer.update()
    joints = {k: rig.pose.bones[k].head.copy() for k in ('upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'hand_r', 'head')}
    joints['hand_r_tail'] = rig.pose.bones['hand_r'].tail.copy()

    me = h.data
    body = set(group_verts(h, 'body'))
    scalp = set(group_verts(h, 'scalp'))
    ears = group_verts(h, 'ears')
    ear_z = sum(me.vertices[i].co.z for i in ears) / len(ears)
    delete_verts(h, [v.index for v in me.vertices if v.index not in body])
    bones = set(b.name for b in rig.data.bones)
    names = {g.index: g.name for g in h.vertex_groups}
    # rebuild scalp set after deletion
    scalp = set(group_verts(h, 'scalp'))

    # per-vertex data on the rest mesh (before posing so weights are exact)
    dom = dominant_bone(h, rig)
    armw, forew = [], []
    for v in me.vertices:
        a = f = 0.0
        for g in v.groups:
            n = names.get(g.group)
            if n and n.split('_')[0] in ARM_BONES:
                a += g.weight
            if n and n.split('_')[0] == 'clavicle':
                a += g.weight * 0.35
            if n and n.split('_')[0] in FORE_BONES:
                f += g.weight
        armw.append(min(1.0, a)); forew.append(min(1.0, f))
    normals = [v.normal.copy() for v in me.vertices]
    head_z = rig.data.bones['head'].head_local.z
    regs = []
    for v in me.vertices:
        d = dom[v.index]
        if bone_kind(d, SHOES):
            r = 3
        elif bone_kind(d, PANTS) and not (d == 'pelvis' and v.co.z > rig.data.bones['thigh_l'].head_local.z + 0.08):
            r = 2
        elif bone_kind(d, TOP) and not (d == 'neck_01' and v.co.z > head_z - 0.05):
            r = 1
            if bone_kind(d, ('lowerarm',)) and vi % 2 == 1:
                r = 0  # short sleeves on some body types
        else:
            r = 0
        if v.index in scalp and v.co.z > ear_z + 0.01:
            r = 4
        regs.append(r)
    # clothing bulk
    for v in me.vertices:
        off = {1: 0.016, 2: 0.012, 3: 0.014}.get(regs[v.index], 0.0)
        v.co += normals[v.index] * off
    for name, vals in (('armw', armw), ('forew', forew)):
        g = h.vertex_groups.new(name=name)
        for i, w in enumerate(vals):
            if w > 0:
                g.add([i], w, 'REPLACE')
    for r in range(6):
        g = h.vertex_groups.new(name=f'reg{r}')
        g.add([i for i, rr in enumerate(regs) if rr == r], 1.0, 'REPLACE')

    # pose: apply the relaxed arm pose into the mesh
    apply_modifier(h, h.modifiers[0].name if h.modifiers else 'Armature')

    parts = [h]
    # hair volume for long / bun styles
    if hair != 'short':
        bm = bmesh.new()
        hv = [v for v in me.vertices if v.co.z > ear_z - 0.035]
        cz = sum(v.co.z for v in hv) / len(hv)
        for v in hv:
            q = v.co + v.normal * 0.018
            if q.y < -0.06 and q.z < ear_z + 0.03:   # keep the face clear
                continue
            bm.verts.new(q)
        top = max(v.co.z for v in hv)
        hc = Vector((0, sum(v.co.y for v in hv) / len(hv), 0))
        if hair == 'long':
            for k in range(14):
                a = math.pi * (0.15 + 0.7 * k / 13)
                for zz in (ear_z - 0.08, ear_z - 0.2):
                    bm.verts.new(Vector((math.cos(a) * 0.085, hc.y + 0.02 + math.sin(a) * 0.075, zz)))
        else:
            for k in range(12):
                a = 2 * math.pi * k / 12
                bm.verts.new(Vector((math.cos(a) * 0.045, hc.y + 0.07 + math.sin(a) * 0.04, top - 0.03 + 0.02 * math.sin(a))))
        bmesh.ops.convex_hull(bm, input=list(bm.verts))
        bm.verts.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
        hm = bpy.data.meshes.new('hair'); bm.to_mesh(hm); bm.free()
        ho = bpy.data.objects.new('hair', hm); bpy.context.scene.collection.objects.link(ho)
        ho.vertex_groups.new(name='reg4').add(list(range(len(hm.vertices))), 1.0, 'REPLACE')
        parts.append(ho)
    # phone in the right hand, along the hand
    hr = joints['hand_r']; ht = joints['hand_r_tail']
    d = (ht - hr).normalized()
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * 0.075, v.co.y * 0.009, v.co.z * 0.15))
    pm = bpy.data.meshes.new('phone'); bm.to_mesh(pm); bm.free()
    po = bpy.data.objects.new('phone', pm); bpy.context.scene.collection.objects.link(po)
    po.matrix_world = Matrix.Translation(hr + d * 0.07 + Vector((0.02, -0.03, 0))) @ Vector((0, 0, 1)).rotation_difference(d).to_matrix().to_4x4()
    activate(po); bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for nm, w in (('armw', 1.0), ('forew', 1.0), ('reg5', 1.0)):
        po.vertex_groups.new(name=nm).add(list(range(len(pm.vertices))), w, 'REPLACE')
    parts.append(po)
    activate(h)
    for p in parts[1:]:
        p.select_set(True)
    bpy.ops.object.join()
    h.parent = None
    bpy.data.objects.remove(rig, do_unlink=True)
    for g in list(h.vertex_groups):
        if g.name not in ('armw', 'forew') and not g.name.startswith('reg'):
            h.vertex_groups.remove(g)
    for p in me.polygons:
        p.use_smooth = True

    for li, tris in enumerate(LOD_TRIS):
        o = h.copy(); o.data = h.data.copy(); o.name = f'crowd_v{vi}_lod{li}'
        bpy.context.scene.collection.objects.link(o)
        cur = sum(len(p.vertices) - 2 for p in o.data.polygons)
        dm = o.modifiers.new('dec', 'DECIMATE'); dm.ratio = min(1.0, tris / cur); dm.use_collapse_triangulate = True
        apply_modifier(o, 'dec')
        m = o.data
        gi = {g.name: g.index for g in o.vertex_groups}
        col = m.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
        for v in m.vertices:
            w = {o.vertex_groups[g.group].name: g.weight for g in v.groups}
            reg = max(range(6), key=lambda r: w.get(f'reg{r}', 0.0))
            col.data[v.index].color = (w.get('armw', 0.0), w.get('forew', 0.0), reg / 8.0, 1.0)
        m.color_attributes.active_color = col
        mat = bpy.data.materials.get('crowd') or material('crowd', (0.5, 0.5, 0.5), rough=0.8)
        nt = mat.node_tree
        if not any(n.type == 'VERTEX_COLOR' for n in nt.nodes):
            ca = nt.nodes.new('ShaderNodeVertexColor'); ca.layer_name = 'Col'
            nt.links.new(ca.outputs['Color'], next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'])
        m.materials.clear(); m.materials.append(mat)
        for g in list(o.vertex_groups):
            o.vertex_groups.remove(g)
        o.location = (vi * 1.2, li * 1.2, 0)  # spread out (positions reset in three.js)
        out_objs.append(o)
        print('LOD', o.name, sum(len(p.vertices) - 2 for p in m.polygons))
    bpy.data.objects.remove(h, do_unlink=True)

    def t3(v):
        return [round(v.x, 4), round(v.z, 4), round(-v.y, 4)]
    meta['variants'].append({
        'shoulderL': t3(joints['upperarm_l']), 'shoulderR': t3(joints['upperarm_r']),
        'elbowL': t3(joints['lowerarm_l']), 'elbowR': t3(joints['lowerarm_r']),
        'head': t3(joints['head']), 'hand': t3(joints['hand_r']),
    })

for o in out_objs:
    o.location = (0, 0, 0)
export_glb(os.path.join(MODELS, 'crowd.glb'), out_objs, draco=True, export_vertex_color='ACTIVE')
# glTF needs the vertex colours exported even though the material is simple
with open(os.path.join(MODELS, 'crowd_meta.json'), 'w') as fh:
    json.dump(meta, fh)
print('META', meta)
