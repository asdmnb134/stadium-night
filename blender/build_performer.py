"""Stage 1: realistic performer body (MPFB), game-engine rig, dark minimalist stage outfit, mic.
Saves blender/performer_base.blend. Run: blender -b -P build_performer.py"""
import bpy, bmesh, os, sys, math
from mathutils import Vector, Matrix, Quaternion
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

clear_scene()

# ~1.73 m adult man, athletic-heavy build
human = make_human(gender=1.0, age=0.68, muscle=0.62, weight=0.64, height=0.47, proportions=0.6,
                   race={'african': 0.92, 'caucasian': 0.05, 'asian': 0.03})
arm = add_rig(human, 'game_engine')
bake_shapekeys(human)
human.name = 'Performer_Body'
arm.name = 'Performer_Rig'
arm.data.name = 'Performer_Rig'
for pb in arm.pose.bones:
    pb.rotation_mode = 'QUATERNION'

me = human.data
B = {b.name: b for b in arm.data.bones}

# keep body + eyeballs, drop every other helper; eyes ride the head bone only
keep = set(group_verts(human, 'body'))
eye_idx = set(group_verts(human, 'helper-l-eye')) | set(group_verts(human, 'helper-r-eye'))
head_g = human.vertex_groups['head']
for i in eye_idx:
    for g in list(me.vertices[i].groups):
        if human.vertex_groups[g.group].name in B:
            human.vertex_groups[g.group].remove([i])
    head_g.add([i], 1.0, 'REPLACE')
delete_verts(human, [v.index for v in me.vertices if v.index not in keep | eye_idx])
bone_names = set(B)
for g in list(human.vertex_groups):
    if g.name not in bone_names and g.name not in ('lips', 'helper-l-eye', 'helper-r-eye', 'ears'):
        human.vertex_groups.remove(g)

V = me.vertices
eyeL = centroid(human, group_verts(human, 'helper-l-eye'))
eyeR = centroid(human, group_verts(human, 'helper-r-eye'))
lips = centroid(human, group_verts(human, 'lips'))
ear_vs = group_verts(human, 'ears')
ear_y = sum(V[i].co.y for i in ear_vs) / len(ear_vs)
ear_z = sum(V[i].co.z for i in ear_vs) / len(ear_vs)
print('LANDMARKS eyeL', eyeL, 'lips', lips, 'ear y/z', ear_y, ear_z)

dom = dominant_bone(human, arm)
normals = [v.normal.copy() for v in V]
thigh_z = B['thigh_l'].head_local.z
ankle_z = B['foot_l'].head_local.z
neck = B['neck_01'].head_local
ARM_L = {'upperarm_l', 'lowerarm_l', 'hand_l'} | {b for b in B if b.endswith('_l') and b.split('_')[0] in ('index', 'middle', 'ring', 'pinky', 'thumb')}
ARM_R = {b.replace('_l', '_r') for b in ARM_L}
TORSO = {'spine_01', 'spine_02', 'spine_03', 'clavicle_l', 'clavicle_r', 'neck_01', 'pelvis'}
LEGS = {'pelvis', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'spine_01'}
FEET = {'foot_l', 'foot_r', 'ball_l', 'ball_r', 'calf_l', 'calf_r'}


def wrist_plane(side):
    h = B['hand_' + side].head_local
    d = (B['hand_' + side].head_local - B['lowerarm_' + side].head_local).normalized()
    return h - d * 0.012, d


# cut planes: (point, normal) -> geometry on the +normal side is removed
NECK_P = (Vector((0, neck.y - 0.02, neck.z - 0.035)), Vector((0, -0.42, 0.91)).normalized())
HEM_P = (Vector((0, 0, thigh_z - 0.13)), Vector((0, 0, -1)))
WAIST_P = (Vector((0, 0, thigh_z + 0.12)), Vector((0, 0, 1)))
PHEM_P = (Vector((0, 0, ankle_z + 0.045)), Vector((0, 0, -1)))
SHAFT_P = (Vector((0, 0, ankle_z + 0.115)), Vector((0, 0, 1)))
WL, WR = wrist_plane('l'), wrist_plane('r')


def side(p, plane, margin=0.0):
    return (p - plane[0]).dot(plane[1]) + margin  # > 0 -> cut away


from mathutils.kdtree import KDTree
_neck_pts = [V[i].co.copy() for i in range(len(V)) if dom[i] == 'neck_01']
NECK_KD = KDTree(len(_neck_pts))
for k, q in enumerate(_neck_pts):
    NECK_KD.insert(q, k)
NECK_KD.balance()
TOP_TORSO = TORSO - {'neck_01'}
SRC = human.copy(); SRC.data = human.data.copy(); SRC.name = 'weight_src'
bpy.context.collection.objects.link(SRC); SRC.modifiers.clear()


def covered(i):
    """True if skin vertex i is hidden under clothing (with a margin so no gaps show)."""
    p = V[i].co; d = dom[i]; m = 0.018
    if i in eye_idx:
        return False
    if d in ARM_L:
        return side(p, WL, m) < 0
    if d in ARM_R:
        return side(p, WR, m) < 0
    if d in TOP_TORSO and NECK_KD.find(p)[2] > 0.022 and p.z > thigh_z - 0.06:
        return True
    if d in LEGS and side(p, WAIST_P, m) < 0 and side(p, PHEM_P, m) < 0:
        return True
    if d in FEET and side(p, SHAFT_P, m) < 0:
        return True
    return False


def make_shell(name, src, offset_fn, mat, cuts):
    o = human.copy(); o.data = human.data.copy(); o.name = name
    bpy.context.collection.objects.link(o)
    o.modifiers.clear()
    dm = o.data
    for v in dm.vertices:
        v.co = v.co + normals[v.index] * offset_fn(v.index, v.co)
    bm = bmesh.new(); bm.from_mesh(dm)
    bm.verts.ensure_lookup_table()
    keepv = {i for i in range(len(bm.verts)) if dom[i] in src and i not in eye_idx}
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not all(v.index in keepv for v in f.verts)], context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    # clean plane cuts. each cut: (plane, bone-set restricting which geometry it applies to or None)
    deform = bm.verts.layers.deform.active
    gi = {g.index: g.name for g in o.vertex_groups}

    def vdom(v):
        best, bw = None, 0
        for k, w in v[deform].items():
            if w > bw and gi.get(k) in bone_names:
                best, bw = gi[k], w
        return best
    for plane, restrict in cuts:
        geom = [v for v in bm.verts if restrict is None or vdom(v) in restrict]
        gs = set(geom)
        edges = [e for e in bm.edges if e.verts[0] in gs and e.verts[1] in gs]
        faces = [f for f in bm.faces if all(v in gs for v in f.verts)]
        bmesh.ops.bisect_plane(bm, geom=geom + edges + faces, plane_co=plane[0], plane_no=plane[1],
                               clear_outer=True, dist=0.0005)
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    # relax ragged edges along every opening
    for _ in range(6):
        bnd = [v for v in bm.verts if any(e.is_boundary for e in v.link_edges)]
        bmesh.ops.smooth_vert(bm, verts=bnd, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.to_mesh(dm); bm.free()
    dm.materials.clear(); dm.materials.append(mat)
    shade_smooth(o)
    # soften anatomy under the fabric (boundary rings stay pinned)
    bm = bmesh.new(); bm.from_mesh(dm)
    ring = {v for v in bm.verts if any(e.is_boundary for e in v.link_edges)}
    for _ in range(2):
        ring |= {n for v in list(ring) for e in v.link_edges for n in e.verts}
    inner = [v.index for v in bm.verts if v not in ring]
    bm.free()
    vg = o.vertex_groups.new(name='inner'); vg.add(inner, 1.0, 'REPLACE')
    sm0 = o.modifiers.new('relax', 'SMOOTH'); sm0.factor = 0.7; sm0.iterations = 10; sm0.vertex_group = 'inner'
    apply_modifier(o, 'relax')
    tex = bpy.data.textures.new(name + '_folds', 'CLOUDS'); tex.noise_scale = 0.07
    d = o.modifiers.new('folds', 'DISPLACE'); d.texture = tex; d.strength = 0.007; d.mid_level = 0.5
    apply_modifier(o, 'folds')
    s = o.modifiers.new('thick', 'SOLIDIFY'); s.thickness = 0.006; s.offset = -1.0
    apply_modifier(o, 'thick')
    sm = o.modifiers.new('smooth', 'SUBSURF'); sm.levels = 1
    apply_modifier(o, 'smooth')
    for g in list(o.vertex_groups):
        if g.name not in bone_names:
            o.vertex_groups.remove(g)
    o.parent = arm
    am = o.modifiers.new('Armature', 'ARMATURE'); am.object = arm
    return o


def color_mat(name, rough, sheen=None):
    m = material(name, (1, 1, 1), rough=rough)
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    ca = nt.nodes.new('ShaderNodeVertexColor'); ca.layer_name = 'Col'
    nt.links.new(ca.outputs['Color'], bsdf.inputs['Base Color'])
    return m


M_SKIN = color_mat('skin', 0.5)
M_EYE = color_mat('eyes', 0.06)
M_TOP = material('fabric_top', srgb(15, 15, 17), rough=0.93)
M_PANTS = material('fabric_pants', srgb(21, 20, 19), rough=0.9)
M_BOOT = material('boot_leather', srgb(11, 11, 11), rough=0.38)
M_SOLE = material('boot_sole', srgb(28, 28, 28), rough=0.85)
M_MIC_GRILLE = material('mic_grille', srgb(170, 170, 175), rough=0.28, metal=1.0)
M_MIC_BODY = material('mic_body', srgb(14, 14, 15), rough=0.35, metal=0.6)


def top_off(i, co):
    t = max(0.0, min(1.0, (neck.z - 0.1 - co.z) / 0.5))
    if dom[i] in ARM_L or dom[i] in ARM_R:
        return 0.022
    return 0.026 + 0.024 * t      # boxy, hangs away from the belly


def pants_off(i, co):
    t = max(0.0, min(1.0, (thigh_z - co.z) / max(0.01, thigh_z - ankle_z)))
    return 0.024 + 0.03 * t ** 1.2  # baggy cargo cut, wider toward the ankle


def boot_off(i, co):
    return 0.017


top = make_shell('Performer_Top', TOP_TORSO | ARM_L | ARM_R, top_off, M_TOP,
                 [(HEM_P, TOP_TORSO | {'thigh_l', 'thigh_r'}), (WL, ARM_L), (WR, ARM_R)])
pants = make_shell('Performer_Pants', LEGS, pants_off, M_PANTS, [(WAIST_P, None), (PHEM_P, None)])


def make_boot(sd):
    """chunky boot: convex hull of the inflated foot, voxel remeshed, weights transferred from the body"""
    feet = {'foot_' + sd, 'ball_' + sd, 'calf_' + sd}
    bm = bmesh.new()
    for i in range(len(V)):
        if dom[i] in feet and V[i].co.z < ankle_z + 0.14:
            q = V[i].co + normals[i] * 0.013
            q.z = max(q.z, -0.012)
            bm.verts.new(q)
    res = bmesh.ops.convex_hull(bm, input=list(bm.verts))
    bmesh.ops.delete(bm, geom=list({g for g in res['geom_interior'] + res['geom_unused'] if isinstance(g, bmesh.types.BMVert)}), context='VERTS')
    m = bpy.data.meshes.new('boot_' + sd); bm.to_mesh(m); bm.free()
    o = bpy.data.objects.new('Performer_Boot_' + sd.upper(), m)
    bpy.context.collection.objects.link(o)
    r = o.modifiers.new('remesh', 'REMESH'); r.mode = 'VOXEL'; r.voxel_size = 0.008
    apply_modifier(o, 'remesh')
    s_ = o.modifiers.new('smooth', 'SMOOTH'); s_.factor = 0.8; s_.iterations = 6
    apply_modifier(o, 'smooth')
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.bisect_plane(bm, geom=list(bm.verts) + list(bm.edges) + list(bm.faces), plane_co=SHAFT_P[0],
                           plane_no=SHAFT_P[1], clear_outer=True)
    bm.to_mesh(o.data); bm.free()
    o.data.materials.append(M_BOOT); o.data.materials.append(M_SOLE)
    for p in o.data.polygons:
        p.use_smooth = True
        if p.center.z < 0.006:
            p.material_index = 1
    dt = o.modifiers.new('dt', 'DATA_TRANSFER'); dt.object = SRC
    dt.use_vert_data = True; dt.data_types_verts = {'VGROUP_WEIGHTS'}; dt.vert_mapping = 'POLYINTERP_NEAREST'
    activate(o); bpy.ops.object.datalayout_transfer(modifier='dt')
    apply_modifier(o, 'dt')
    for g in list(o.vertex_groups):
        if g.name not in bone_names:
            o.vertex_groups.remove(g)
    o.parent = arm
    am = o.modifiers.new('Armature', 'ARMATURE'); am.object = arm
    return o


boots = make_boot('l'); boot_r = make_boot('r')

# ---------- skin: remove covered faces, smooth, colour masks ----------
cov = [covered(v.index) for v in V]
delete_faces(human, [p.index for p in me.polygons if all(cov[i] for i in p.vertices)])
bm = bmesh.new(); bm.from_mesh(me)
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
bm.to_mesh(me); bm.free()
shade_smooth(human)
sm = human.modifiers.new('smooth', 'SUBSURF'); sm.levels = 1
apply_modifier(human, 'smooth')
me = human.data; V = me.vertices

me.materials.clear(); me.materials.append(M_SKIN); me.materials.append(M_EYE)
eye_set = set(group_verts(human, 'helper-l-eye')) | set(group_verts(human, 'helper-r-eye'))
lips_w = {}
lg = human.vertex_groups['lips'].index
for v in V:
    for g in v.groups:
        if g.group == lg:
            lips_w[v.index] = g.weight
for p in me.polygons:
    p.material_index = 1 if all(i in eye_set for i in p.vertices) else 0


def sstep(e0, e1, x):
    t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return tuple(a[k] + (b[k] - a[k]) * t for k in range(3))


SKIN = srgb(84, 54, 39); SKIN_D = srgb(66, 41, 30); HAIR = srgb(13, 11, 10)
LIP = srgb(72, 42, 36); SCLERA = srgb(222, 212, 198); IRIS = srgb(52, 30, 16); PUPIL = (0.003, 0.003, 0.003)
head_z = B['head'].head_local.z
col = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
fwd = Vector((0, -1, 0))
for v in V:
    p = v.co
    if v.index in eye_set:
        ec = eyeL if (p - eyeL).length < (p - eyeR).length else eyeR
        a = math.degrees((p - ec).normalized().angle(fwd)) if (p - ec).length > 0 else 0
        c = mix(PUPIL, IRIS, sstep(9, 12, a))
        c = mix(c, SCLERA, sstep(24, 29, a))
        col.data[v.index].color = (*c, 1)
        continue
    c = SKIN
    if p.z > head_z - 0.03:
        # subtle darker tone around eyes / temples
        de = min((p - eyeL).length, (p - eyeR).length)
        c = mix(SKIN_D, c, sstep(0.012, 0.03, de))
        # lips
        c = mix(c, LIP, min(1.0, lips_w.get(v.index, 0.0) * 1.4))
        # hair: buzz cut above the hairline, wraps behind the ears
        hairline = eyeL.z + 0.056 - 0.02 * sstep(0.03, 0.075, abs(p.x))  # recedes at temples
        h = sstep(hairline - 0.004, hairline + 0.006, p.z)
        h = max(h, sstep(ear_y - 0.03, ear_y - 0.005, p.y) * sstep(ear_z - 0.05, ear_z - 0.02, p.z))
        # beard: lower face in front of the ears, mustache, chin strap down to the jaw line
        below_mouth = sstep(lips.z + 0.02, lips.z + 0.005, p.z)
        front = sstep(ear_y + 0.0, ear_y - 0.025, p.y)
        jaw = sstep(lips.z - 0.088, lips.z - 0.07, p.z)
        beard = below_mouth * front * jaw
        mus = sstep(0.034, 0.024, abs(p.x)) * sstep(lips.z + 0.004, lips.z + 0.009, p.z) * \
              sstep(lips.z + 0.024, lips.z + 0.017, p.z) * sstep(lips.y + 0.02, lips.y + 0.005, p.y)
        beard = max(beard, mus) * (1 - min(1.0, lips_w.get(v.index, 0.0) * 2.5))
        # sideburns connecting beard to hair
        sb = sstep(ear_y - 0.035, ear_y - 0.02, p.y) * sstep(0.05, 0.06, abs(p.x)) * sstep(eyeL.z - 0.005, eyeL.z - 0.015, p.z) * front
        beard = max(beard, sb)
        brow = 0.0
        for e in (eyeL, eyeR):
            bz = e.z + 0.02 + 0.004 * (1 - abs(p.x - e.x) / 0.025)
            brow = max(brow, sstep(0.026, 0.018, abs(p.x - e.x)) * sstep(0.006, 0.002, abs(p.z - bz)) *
                       (1.0 if p.y < e.y + 0.01 else 0.0))
        c = mix(c, HAIR, max(h * 0.9, beard * 0.86, brow * 0.92))
    col.data[v.index].color = (*c, 1)
me.color_attributes.active_color = col
for g in list(human.vertex_groups):
    if g.name not in bone_names:
        human.vertex_groups.remove(g)

# ---------- microphone in the right fist ----------
hand = B['hand_r']; idx1 = B['index_01_r']; pin1 = B['pinky_01_r']; mid1 = B['middle_01_r']
across = (idx1.head_local - pin1.head_local).normalized()
fdir = (mid1.head_local - hand.head_local).normalized()
palm_n = fdir.cross(across).normalized()
if palm_n.x < 0:
    palm_n = -palm_n
grip = hand.head_local + fdir * 0.065 + palm_n * 0.03
bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=0.017, depth=0.19)
mic = bpy.context.object; mic.name = 'Mic'
for v in mic.data.vertices:
    t = (v.co.z + 0.095) / 0.19
    s = 0.72 + 0.28 * t
    v.co.x *= s; v.co.y *= s
mic.data.materials.append(M_MIC_BODY)
bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=14, radius=0.027)
grille = bpy.context.object; grille.location = (0, 0, 0.118); grille.data.materials.append(M_MIC_GRILLE)
bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.026, depth=0.02)
ring = bpy.context.object; ring.location = (0, 0, 0.098); ring.data.materials.append(M_MIC_GRILLE)
activate(mic); grille.select_set(True); ring.select_set(True)
bpy.ops.object.join()
shade_smooth(mic)
axis = (across * 0.9 + fdir * 0.25).normalized()
mic.matrix_world = Matrix.Translation(grip) @ Vector((0, 0, 1)).rotation_difference(axis).to_matrix().to_4x4()
mw = mic.matrix_world.copy()
mic.parent = arm; mic.parent_type = 'BONE'; mic.parent_bone = 'hand_r'
mic.matrix_world = mw

arm['landmarks'] = {'lips': list(lips), 'eyeL': list(eyeL), 'eyeR': list(eyeR)}
bpy.data.objects.remove(SRC, do_unlink=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'performer_base.blend'))
print('SAVED performer_base.blend', len(human.data.vertices), len(top.data.vertices), len(pants.data.vertices), len(boots.data.vertices))
