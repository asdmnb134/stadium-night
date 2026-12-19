"""Stage 2: performance animation library for the performer.
Legs/arms are posed with IK (planted feet, mic-to-mouth aim), baked per frame to plain FK keys, and exported
as one glTF animation per action. Run: blender -b performer_base.blend -P animate_performer.py"""
import bpy, os, sys, math
from mathutils import Vector, Quaternion, Matrix, Euler
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

FPS = 30
BEAT = 20            # 90 BPM at 30 fps -> every clip is a whole number of beats, so the show stays on the beat
sc = bpy.context.scene
sc.render.fps = FPS
arm = bpy.data.objects['Performer_Rig']
mic = bpy.data.objects['Mic']
P = arm.pose.bones
REST = {b.name: b.matrix_local.copy() for b in arm.data.bones}
RQ = {k: m.to_quaternion() for k, m in REST.items()}
LM = {k: Vector(v) for k, v in arm['landmarks'].items()}
LIPS = LM['lips']


def rh(n):
    return REST[n].to_translation()


def rt(n):
    return arm.data.bones[n].tail_local.copy()


def Q(x=0.0, y=0.0, z=0.0):
    return Euler((math.radians(x), math.radians(y), math.radians(z)), 'XYZ').to_quaternion()


def ss(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def update():
    bpy.context.view_layer.update()


def new_empty(name):
    e = bpy.data.objects.new(name, None)
    sc.collection.objects.link(e)
    return e


# ---------------- IK rig ----------------
T = {k: new_empty('T_' + k) for k in ('foot_l', 'foot_r', 'hand_l', 'hand_r')}
PO = {k: new_empty('P_' + k) for k in ('foot_l', 'foot_r', 'hand_l', 'hand_r')}
for sd in 'lr':
    c = P['calf_' + sd].constraints.new('IK'); c.name = 'IK'
    c.target = T['foot_' + sd]; c.pole_target = PO['foot_' + sd]; c.chain_count = 2
    cr = P['foot_' + sd].constraints.new('COPY_ROTATION'); cr.name = 'ROT'; cr.target = T['foot_' + sd]
    c = P['lowerarm_' + sd].constraints.new('IK'); c.name = 'IK'
    c.target = T['hand_' + sd]; c.pole_target = PO['hand_' + sd]; c.chain_count = 2


def calibrate(ik_bone, parent_bone, tkey, pole_pos):
    T[tkey].matrix_world = Matrix.Translation(rt(ik_bone)) @ RQ[tkey.replace('hand', 'hand').replace('foot', 'foot')].to_matrix().to_4x4() if tkey.startswith('foot') else Matrix.Translation(rt(ik_bone))
    PO[tkey].location = pole_pos
    c = P[ik_bone].constraints['IK']

    def err(a):
        c.pole_angle = math.radians(a); update()
        return sum(P[b].matrix.to_quaternion().rotation_difference(RQ[b]).angle for b in (ik_bone, parent_bone))
    best = min(range(-180, 180, 4), key=err)
    best = min([best + d * 0.25 for d in range(-16, 17)], key=err)
    c.pole_angle = math.radians(best)
    print('POLE', ik_bone, best, err(best))


for sd in 'lr':
    for pb in P:
        pb.rotation_quaternion = (1, 0, 0, 0); pb.location = (0, 0, 0)
    calibrate('calf_' + sd, 'thigh_' + sd, 'foot_' + sd, rh('calf_' + sd) + Vector((0, -0.8, 0)))
    calibrate('lowerarm_' + sd, 'upperarm_' + sd, 'hand_' + sd, rh('lowerarm_' + sd) + Vector((0, 0.6, 0)))

# ---------------- hand / finger helpers ----------------
FING = ('index', 'middle', 'ring', 'pinky')
PALM = {}
for sd in 'lr':
    across = (rh('index_01_' + sd) - rh('pinky_01_' + sd)).normalized()
    f = (rh('middle_01_' + sd) - rh('hand_' + sd)).normalized()
    n = f.cross(across).normalized()
    if (sd == 'l' and n.x > 0) or (sd == 'r' and n.x < 0):
        n = -n
    PALM[sd] = n
CURL_AX = {}
for sd in 'lr':
    n = PALM[sd]
    for fg in FING + ('thumb',):
        fd = (rt(fg + '_01_' + sd) - rh(fg + '_01_' + sd)).normalized()
        nn = (n - fd * n.dot(fd)).normalized()
        CURL_AX[fg + sd] = fd.cross(nn).normalized()


def set_rot(name, q):
    pb = P[name]
    pb.rotation_quaternion = RQ[name].inverted() @ q @ RQ[name]


def set_loc(name, v):
    P[name].location = REST[name].to_3x3().inverted() @ v


def fingers(sd, curls, thumb=0.0, spread=0.0):
    """curls: one value 0..1 or a tuple per finger (index, middle, ring, pinky). 1 = tight fist"""
    if not isinstance(curls, (tuple, list)):
        curls = (curls,) * 4
    for k, fg in enumerate(FING):
        c = curls[k]
        ax = CURL_AX[fg + sd]
        for j, amt in ((1, 62), (2, 85), (3, 55)):
            set_rot(f'{fg}_0{j}_{sd}', Quaternion(ax, math.radians(amt * c + (6 if j == 1 else 4))))
    ax = CURL_AX['thumb' + sd]
    for j, amt in ((1, 18), (2, 30), (3, 40)):
        set_rot(f'thumb_0{j}_{sd}', Quaternion(ax, math.radians(amt * thumb)))


# ---------------- foot placement ----------------
FOOT_Q = {sd: RQ['foot_' + sd] for sd in 'lr'}


def foot(sd, dx=0.0, dy=0.0, lift=0.0, pitch=0.0, yaw=0.0):
    """Place a foot: ground offset (dx, dy), lift (m), pitch (+ = heel up, pivots on the ball;
    - = toes up, pivots on the heel), yaw (deg, + = toes turn to the character's left)."""
    ankle = rh('foot_' + sd)
    ball = rh('ball_' + sd).copy()
    heel = Vector((ankle.x, ankle.y + 0.055, 0.0))
    ball.z = 0.0
    R = Quaternion((0, 0, 1), math.radians(yaw)) @ Quaternion((1, 0, 0), math.radians(pitch))
    piv = ball if pitch > 0 else heel
    off = Vector((dx, dy, lift))
    a = piv + off + R @ (ankle - piv)
    T['foot_' + sd].matrix_world = Matrix.Translation(a) @ (R @ FOOT_Q[sd]).to_matrix().to_4x4()
    PO['foot_' + sd].location = Vector((a.x + (0.04 if sd == 'l' else -0.04), a.y - 0.9, 0.55)) + R @ Vector((0, -0.2, 0))
    # toes stay flat when rolling over the ball
    set_rot('ball_' + sd, Quaternion((1, 0, 0), math.radians(-pitch * 0.85)) if pitch > 0 else Quaternion())


# ---------------- arm targets in rest-body coordinates, carried by the chest ----------------
SH = {sd: rh('upperarm_' + sd) for sd in 'lr'}
SIGN = {'l': 1.0, 'r': -1.0}
mic_rel = None


def chest_delta():
    pb = P['spine_03']
    return pb.matrix @ REST['spine_03'].inverted()


def mic_state():
    mw = mic.matrix_world
    return mw @ Vector((0, 0, 0.118)), (mw.to_3x3() @ Vector((0, 0, 1))).normalized()


def arm_targets(D, hl, hr, pl=None, pr=None):
    """hl/hr: wrist positions in rest-body space; pl/pr: elbow pole positions (defaults: down/back/out)."""
    for sd, h, pole in (('l', hl, pl), ('r', hr, pr)):
        if h is None:
            continue
        if pole is None:
            pole = SH[sd] + Vector((0.35 * SIGN[sd], 0.45, -0.3))
        T['hand_' + sd].location = D @ h
        PO['hand_' + sd].location = D @ pole


def aim_mic(D, grille_rest, axis_rest, pole=None, iters=4, wrist=None):
    """Solve right arm so the mic grille sits at `grille_rest` with its axis along `axis_rest` (rest-body space)."""
    G = D @ grille_rest
    d = (D.to_3x3() @ axis_rest).normalized()
    w = wrist if wrist is not None else grille_rest - axis_rest.normalized() * 0.16 + Vector((0.0, 0.0, -0.03))
    for _ in range(iters):
        arm_targets(D, None, w, None, pole)
        P['hand_r'].rotation_quaternion = (1, 0, 0, 0)
        update()
        Mh = P['hand_r'].matrix.copy()
        g, a = mic_state()
        q = a.rotation_difference(d)
        # keep the wrist believable
        if q.angle > math.radians(75):
            q = Quaternion(q.axis, math.radians(75))
        P['hand_r'].matrix = Matrix.Translation(Mh.translation) @ (q @ Mh.to_quaternion()).to_matrix().to_4x4()
        update()
        g, a = mic_state()
        if wrist is None:
            w = w + (D.inverted().to_3x3() @ (G - g))


FWD = Vector((0, -1, 0))
MOUTH_GRILLE = LIPS + Vector((-0.012, -0.045, -0.012))
MOUTH_AXIS = Vector((0.16, -0.55, 0.82))       # handle down/forward/right, grille pointing at the mouth


def reset():
    for pb in P:
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.location = (0, 0, 0)


def body(pel=(0, 0, 0), pel_r=(0, 0, 0), spine=(0, 0, 0), chest=(0, 0, 0), neck=(0, 0, 0), head=(0, 0, 0),
         clav_l=(0, 0, 0), clav_r=(0, 0, 0)):
    set_loc('pelvis', Vector(pel))
    set_rot('pelvis', Q(*pel_r))
    set_rot('spine_01', Q(*[v * 0.4 for v in spine]))
    set_rot('spine_02', Q(*[v * 0.6 for v in spine]))
    set_rot('spine_03', Q(*chest))
    set_rot('neck_01', Q(*neck))
    set_rot('head', Q(*head))
    set_rot('clavicle_l', Q(*clav_l))
    set_rot('clavicle_r', Q(*clav_r))


def wave(f, period, phase=0.0):
    return math.sin(2 * math.pi * (f / period + phase))


def bounce(f, sharp=2.2):
    """0..1 dip that peaks on every beat"""
    c = 0.5 + 0.5 * math.cos(2 * math.pi * f / BEAT)
    return c ** sharp


# ---------------- clips ----------------
def mic_mouth(D, wob=0.0, pole=None):
    aim_mic(D, MOUTH_GRILLE + Vector((0, 0, wob)), MOUTH_AXIS,
            pole or SH['r'] + Vector((-0.45, 0.15, -0.35)))


def idle(f, N):
    b = bounce(f)
    sway = wave(f, N)
    body(pel=(-0.025 + 0.01 * sway, 0, -0.018 - 0.022 * b), pel_r=(0, 2 * sway, -4 + 3 * sway),
         spine=(3 + 2 * b, -1.5 * sway, 4 * sway), chest=(1, 0, 2 * sway), neck=(2 + 3 * b, 0, 0),
         head=(2 + 5 * b, 1.5 * wave(f, N, 0.25), 3 * sway), clav_l=(0, 0, 0), clav_r=(0, -2, 0))
    foot('l', dx=0.04, dy=-0.04, yaw=10)
    foot('r', dx=-0.04, dy=0.05, yaw=-12)
    fingers('r', 0.92, 0.9)
    fingers('l', (0.25, 0.3, 0.38, 0.45), 0.25)
    update()
    D = chest_delta()
    lg = SH['l'] + Vector((0.16 + 0.03 * sway, -0.2 - 0.06 * b, -0.42 + 0.06 * wave(f, BEAT * 2)))
    arm_targets(D, lg, None, SH['l'] + Vector((0.4, 0.4, -0.3)))
    mic_mouth(D, -0.004 * b)
    set_rot('hand_l', Q(-10 * b, 0, 10))


def walk(f, N):
    p = f / N
    H = 0.33
    for sd, ph in (('l', p), ('r', (p + 0.5) % 1.0)):
        if ph < 0.62:
            s = ph / 0.62
            y = -H + 2 * H * s
            pitch = -14 * (1 - ss(s / 0.16)) if s < 0.16 else 28 * ss((s - 0.72) / 0.28)
            foot(sd, dx=0.02 * SIGN[sd], dy=y, pitch=pitch, yaw=7 * SIGN[sd])
        else:
            s = (ph - 0.62) / 0.38
            e = ss(s)
            y = H - 2 * H * e
            lift = 0.075 * math.sin(math.pi * min(1.0, s * 1.15)) ** 1.2
            pitch = lerp(30, -14, ss(s * 1.4)) if s < 0.72 else -14
            foot(sd, dx=0.02 * SIGN[sd], dy=y, lift=lift, pitch=pitch, yaw=7 * SIGN[sd])
    up = math.cos(4 * math.pi * (p - 0.31))
    body(pel=(0.022 * math.cos(2 * math.pi * (p - 0.31)), -0.01, -0.035 + 0.017 * up),
         pel_r=(2, 3 * math.cos(2 * math.pi * (p - 0.31)), -6 * math.cos(2 * math.pi * p)),
         spine=(5, -1.5 * math.cos(2 * math.pi * (p - 0.31)), 7 * math.cos(2 * math.pi * p)),
         chest=(0, 0, 2 * math.cos(2 * math.pi * p)), neck=(0, 0, 0),
         head=(3 + 3 * math.sin(4 * math.pi * p) ** 2, 0, -2 * math.cos(2 * math.pi * p)),
         clav_l=(0, 0, -3 * math.cos(2 * math.pi * p)), clav_r=(0, 0, 0))
    fingers('r', 0.92, 0.9)
    fingers('l', (0.3, 0.38, 0.45, 0.55), 0.3)
    update()
    D = chest_delta()
    a = math.radians(-24 * math.cos(2 * math.pi * p))   # left arm swings against the left leg
    lg = SH['l'] + Vector((0.1, -0.52 * math.sin(a) - 0.04, -0.52 * math.cos(a) + 0.06))
    arm_targets(D, lg, None, SH['l'] + Vector((0.3, 0.6, -0.3)))
    mic_mouth(D, 0.006 * math.sin(4 * math.pi * p))
    set_rot('hand_l', Q(-8 + 10 * math.cos(2 * math.pi * p), 0, 8))


def step_turn(f, N):
    p = f / N
    for sd, ph in (('l', p), ('r', (p + 0.5) % 1.0)):
        lift = 0.05 * max(0.0, math.sin(2 * math.pi * ph)) ** 1.5
        foot(sd, dx=0.03 * SIGN[sd], dy=0.0, lift=lift, pitch=-6 * lift / 0.05, yaw=6 * SIGN[sd])
    b = bounce(f)
    body(pel=(0.02 * math.cos(2 * math.pi * (p - 0.25)), 0, -0.03 - 0.012 * b), pel_r=(0, 0, 0),
         spine=(4, 0, 0), chest=(0, 0, 0), head=(3 + 3 * b, 0, 0))
    fingers('r', 0.92, 0.9); fingers('l', 0.4, 0.3)
    update()
    D = chest_delta()
    arm_targets(D, SH['l'] + Vector((0.14, -0.12, -0.48)), None)
    mic_mouth(D)


def raise_arms(f, N):
    b = bounce(f)
    sway = wave(f, N)
    body(pel=(0.02 * sway, 0, -0.02 - 0.03 * b), pel_r=(0, 2 * sway, 0), spine=(-5, 3 * sway, 0),
         chest=(-6, 0, 0), neck=(-6, 0, 0), head=(-10 + 4 * b, 0, 0), clav_l=(0, -10, 0), clav_r=(0, 10, 0))
    foot('l', dx=0.06, yaw=12); foot('r', dx=-0.06, yaw=-12)
    fingers('r', 0.92, 0.9); fingers('l', 0.12, 0.1, 0.2)
    update()
    D = chest_delta()
    pump = 0.04 * b
    hl = SH['l'] + Vector((0.36 + 0.04 * sway, -0.12, 0.56 - pump))
    hr = SH['r'] + Vector((-0.36 + 0.04 * sway, -0.12, 0.56 - pump))
    arm_targets(D, hl, hr, SH['l'] + Vector((0.8, 0.3, 0.1)), SH['r'] + Vector((-0.8, 0.3, 0.1)))
    set_rot('hand_l', Q(0, 0, 0))


def raise_one(f, N):
    b = bounce(f)
    body(pel=(-0.02, 0, -0.025 - 0.03 * b), pel_r=(0, 0, -6), spine=(2, 2, -4), chest=(-3, 0, 0),
         neck=(-2, 0, 0), head=(-3 + 6 * b, 0, 6), clav_l=(0, -8, 0))
    foot('l', dx=0.05, dy=-0.05, yaw=12); foot('r', dx=-0.05, dy=0.04, yaw=-10)
    fingers('r', 0.92, 0.9); fingers('l', 1.0, 1.0)
    update()
    D = chest_delta()
    hl = SH['l'] + Vector((0.14, -0.16, 0.58 - 0.09 * b))
    arm_targets(D, hl, None, SH['l'] + Vector((0.7, 0.2, 0.0)))
    set_rot('hand_l', Q(-10 * b, 0, 0))
    mic_mouth(D, -0.004 * b)


def point(f, N):
    b = bounce(f)
    body(pel=(-0.02, 0, -0.02 - 0.025 * b), pel_r=(0, 0, 10), spine=(4 + 2 * b, 0, 8), chest=(0, 0, 4),
         neck=(0, 0, 4), head=(3 + 4 * b, 0, 8), clav_l=(0, -4, 6))
    foot('l', dx=0.06, dy=-0.1, yaw=22); foot('r', dx=-0.03, dy=0.06, yaw=-2)
    fingers('r', 0.92, 0.9)
    fingers('l', (0.0, 1.0, 1.0, 1.0), 0.75)
    update()
    D = chest_delta()
    hl = SH['l'] + Vector((0.26, -0.56 - 0.03 * b, 0.1 - 0.06 * b))
    arm_targets(D, hl, None, SH['l'] + Vector((0.6, 0.3, -0.4)))
    set_rot('hand_l', Q(-6, 0, -8))
    mic_mouth(D)


def gesture(f, N):
    b = bounce(f)
    k = f / N
    body(pel=(0.01 * wave(f, N), 0, -0.02 - 0.02 * b), pel_r=(0, 0, 6 * wave(f, N)), spine=(7, 0, 5 * wave(f, N)),
         chest=(2, 0, 3 * wave(f, N, 0.2)), neck=(2, 0, 0), head=(4 + 6 * b, 2 * wave(f, N, 0.3), -4 * wave(f, N)))
    foot('l', dx=0.04, dy=-0.06, yaw=10); foot('r', dx=-0.04, dy=0.05, yaw=-12)
    fingers('r', 0.92, 0.9)
    fingers('l', (0.12 + 0.1 * b, 0.18, 0.25, 0.3), 0.15)
    update()
    D = chest_delta()
    # emphatic chops: down on the beat, sweeping across the body over the bar
    sweep = wave(f, N * 0.5)
    hl = SH['l'] + Vector((0.06 + 0.16 * sweep, -0.4, -0.14 - 0.14 * b))
    arm_targets(D, hl, None, SH['l'] + Vector((0.5, 0.35, -0.4)))
    set_rot('hand_l', Q(-25 * b + 10, 0, 30 * sweep))
    mic_mouth(D)


def dance(f, N):
    """four-beat two-step bounce: L out, in, R out, in"""
    beat = f / BEAT
    i = int(beat) % 4
    s = beat - int(beat)
    b = bounce(f, 1.6)
    out = 0.13
    for sd, active in (('l', 0), ('r', 2)):
        if i == active:
            e = ss(s * 1.6); lift = 0.05 * math.sin(math.pi * min(1, s * 1.6))
            foot(sd, dx=SIGN[sd] * out * e, dy=-0.03, lift=lift, yaw=10 * SIGN[sd])
        elif i == active + 1:
            e = 1 - ss(s * 1.6); lift = 0.05 * math.sin(math.pi * min(1, s * 1.6))
            foot(sd, dx=SIGN[sd] * out * e, dy=-0.03, lift=lift, yaw=10 * SIGN[sd])
        else:
            foot(sd, dx=0, dy=0.02, yaw=10 * SIGN[sd])
    shift = 0.045 * math.sin(math.pi * f / (2 * BEAT))
    body(pel=(shift, 0, -0.05 - 0.05 * b), pel_r=(4 * b, -5 * math.sin(math.pi * f / (2 * BEAT)), 8 * math.sin(math.pi * f / (2 * BEAT))),
         spine=(8 * b, 4 * math.sin(math.pi * f / (2 * BEAT)), -6 * math.sin(math.pi * f / (2 * BEAT))),
         chest=(2, 0, 4 * math.sin(math.pi * f / BEAT)), neck=(4 * b, 0, 0), head=(10 * b - 2, 0, 3 * math.sin(math.pi * f / BEAT)),
         clav_l=(0, 0, -6 * b * (1 if i % 2 == 0 else 0.3)), clav_r=(0, 0, 6 * b * (1 if i % 2 == 1 else 0.3)))
    fingers('r', 0.92, 0.9); fingers('l', 0.45, 0.4)
    update()
    D = chest_delta()
    hl = SH['l'] + Vector((0.2 + 0.05 * math.sin(math.pi * f / BEAT), -0.3, -0.36 + 0.12 * b))
    hr = SH['r'] + Vector((-0.08, -0.36, -0.22 + 0.08 * b))
    arm_targets(D, hl, None, SH['l'] + Vector((0.6, 0.3, -0.2)))
    aim_mic(D, LIPS + Vector((-0.06, -0.2, -0.16 + 0.03 * b)), Vector((0.2, -0.5, 0.7)), SH['r'] + Vector((-0.5, 0.2, -0.3)))
    set_rot('hand_l', Q(-20 * b, 0, 15))


def dramatic(f, N):
    br = wave(f, N / 2)  # two slow breaths
    body(pel=(0, 0.01, -0.012), pel_r=(0, 0, 0), spine=(8 + 1.5 * br, 0, 0), chest=(4 - 2 * br, 0, 0),
         neck=(14, 0, 0), head=(16, 0, 2), clav_l=(0, 3, 0), clav_r=(0, -3, 0))
    foot('l', dx=0.07, yaw=12); foot('r', dx=-0.07, yaw=-12)
    fingers('r', 0.92, 0.9); fingers('l', (0.2, 0.28, 0.35, 0.42), 0.2)
    update()
    D = chest_delta()
    hl = SH['l'] + Vector((0.11, -0.05, -0.55))
    hr = SH['r'] + Vector((-0.11, -0.08, -0.53))
    arm_targets(D, hl, hr, SH['l'] + Vector((0.3, 0.6, -0.3)), SH['r'] + Vector((-0.3, 0.6, -0.3)))


def interact(f, N):
    b = bounce(f)
    body(pel=(0, -0.02, -0.04 - 0.02 * b), pel_r=(6, 0, -4), spine=(10, 0, -4), chest=(4, 0, -2), neck=(-4, 0, 0),
         head=(-2 + 3 * b, -8, -6), clav_r=(0, 0, -8))
    foot('l', dx=0.06, dy=0.05, yaw=12); foot('r', dx=-0.05, dy=-0.12, yaw=-6)
    fingers('r', 0.92, 0.9); fingers('l', 0.35, 0.3)
    update()
    D = chest_delta()
    ear = Vector((SH['l'].x - 0.06, LIPS.y + 0.1, LIPS.z + 0.02))
    arm_targets(D, ear + Vector((0.05, -0.02, -0.06)), None, SH['l'] + Vector((0.6, 0.1, -0.15)))
    set_rot('hand_l', Q(0, 0, -40))
    aim_mic(D, SH['r'], Vector((-0.1, -1.0, 0.25)), SH['r'] + Vector((-0.6, 0.1, -0.35)), iters=2,
            wrist=SH['r'] + Vector((-0.1, -0.5, -0.02 + 0.03 * b)))


def crouch(f, N):
    b = bounce(f)
    body(pel=(0, 0.06, -0.3 - 0.03 * b), pel_r=(14, 0, 0), spine=(18 + 3 * b, 0, 0), chest=(6, 0, 0), neck=(-10, 0, 0),
         head=(-12 + 5 * b, 0, 4))
    foot('l', dx=0.1, dy=0.02, yaw=18); foot('r', dx=-0.1, dy=0.1, pitch=12, yaw=-14)
    fingers('r', 0.92, 0.9); fingers('l', 0.15, 0.1, 0.3)
    update()
    D = chest_delta()
    hl = SH['l'] + Vector((0.16, -0.62, -0.25 + 0.05 * wave(f, N)))
    arm_targets(D, hl, None, SH['l'] + Vector((0.6, 0.2, -0.3)))
    set_rot('hand_l', Q(-30, 0, 0))
    mic_mouth(D)


def hype(f, N):
    """jump on every beat"""
    s = (f % BEAT) / BEAT
    # take-off at s~0.15, peak at 0.45, land at 0.75, absorb till 1
    air = max(0.0, math.sin(math.pi * (s - 0.15) / 0.6)) if 0.15 < s < 0.75 else 0.0
    h = 0.22 * air
    crouch = 0.07 * (1 - ss(s / 0.15)) if s < 0.15 else (0.07 * ss((s - 0.75) / 0.12) * (1 - ss((s - 0.87) / 0.13)) if s > 0.75 else 0.0)
    body(pel=(0, 0, -0.03 - crouch + h), pel_r=(6 * crouch / 0.07, 0, 0), spine=(4 + 8 * crouch / 0.07, 0, 0),
         chest=(-3 * air, 0, 0), head=(-6 * air + 4, 0, 0), clav_l=(0, -10, 0))
    lift = max(0.0, h - 0.02)
    tuck = 8 * air
    foot('l', dx=0.05, lift=lift, pitch=tuck, yaw=8); foot('r', dx=-0.05, lift=lift, pitch=tuck, yaw=-8)
    fingers('r', 0.92, 0.9); fingers('l', 1.0, 1.0)
    update()
    D = chest_delta()
    hl = SH['l'] + Vector((0.16, -0.14, 0.55 - 0.08 * (1 - air)))
    arm_targets(D, hl, None, SH['l'] + Vector((0.7, 0.2, 0.0)))
    mic_mouth(D)


CLIPS = [
    ('idle', idle, 4 * BEAT), ('walk', walk, 2 * BEAT), ('turn_step', step_turn, 2 * BEAT),
    ('raise_arms', raise_arms, 4 * BEAT), ('raise_one', raise_one, 4 * BEAT), ('point', point, 4 * BEAT),
    ('gesture', gesture, 4 * BEAT), ('dance', dance, 4 * BEAT), ('dramatic', dramatic, 8 * BEAT),
    ('interact', interact, 4 * BEAT), ('crouch', crouch, 4 * BEAT), ('hype', hype, 2 * BEAT),
]
only = args()
if only:
    CLIPS = [c for c in CLIPS if c[0] in only]

# ---------------- bake ----------------
baked = {}
for name, fn, N in CLIPS:
    frames = []
    for f in range(N + 1):
        reset()
        fn(f % N, N)
        update()
        fr = {}
        for pb in P:
            m = arm.convert_space(pose_bone=pb, matrix=pb.matrix, from_space='POSE', to_space='LOCAL')
            fr[pb.name] = (m.to_translation(), m.to_quaternion())
        frames.append(fr)
    baked[name] = frames
    print('BAKED', name, N)

for pb in P:
    for c in list(pb.constraints):
        pb.constraints.remove(c)
for e in list(T.values()) + list(PO.values()):
    bpy.data.objects.remove(e, do_unlink=True)

arm.animation_data_create()
for name, frames in baked.items():
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    arm.animation_data.action = act
    prev = {}
    for f, fr in enumerate(frames):
        for pb in P:
            loc, q = fr[pb.name]
            # keep quaternion hemispheres continuous so interpolation never flips
            if pb.name in prev and prev[pb.name].dot(q) < 0:
                q = -q
            prev[pb.name] = q
            pb.rotation_quaternion = q
            pb.keyframe_insert('rotation_quaternion', frame=f)
            if pb.name == 'pelvis':
                pb.location = loc
                pb.keyframe_insert('location', frame=f)
    track = arm.animation_data.nla_tracks.new()
    track.name = name
    track.strips.new(name, 0, act)
    track.mute = True
    arm.animation_data.action = None
reset()

here = os.path.dirname(os.path.abspath(__file__))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(here, 'performer_anim.blend'))
if not only:
    objs = [o for o in bpy.data.objects if o.name.startswith('Performer') or o.name == 'Mic']
    for o in bpy.context.view_layer.objects:
        o.select_set(o in objs)
    bpy.ops.export_scene.gltf(filepath=os.path.join(MODELS, 'performer.glb'), export_format='GLB', use_selection=True,
                              export_apply=False, export_yup=True, export_animations=True,
                              export_animation_mode='ACTIONS', export_force_sampling=True, export_def_bones=False,
                              export_vertex_color='ACTIVE', export_cameras=False, export_lights=False,
                              export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7)
    print('EXPORTED performer.glb', os.path.getsize(os.path.join(MODELS, 'performer.glb')))
