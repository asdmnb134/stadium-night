"""Stadium, centre-field globe stage, production rig, crowd placement map and fixture props.
Run: blender -b -P build_stadium.py
Outputs public/models/stadium.glb, props.glb, crowd_spots.bin, rig.json"""
import bpy, bmesh, os, sys, math, json, random, struct
from mathutils import Vector, Matrix, Quaternion
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

random.seed(7)
clear_scene()

# ------------------------------------------------------------------ materials
MAT = {
    'concrete': material('concrete', srgb(92, 92, 96), rough=0.92),
    'concrete_dark': material('concrete_dark', srgb(52, 52, 56), rough=0.95),
    'seat': material('seat', srgb(24, 36, 72), rough=0.55),
    'tarp': material('tarp', srgb(10, 10, 11), rough=0.95),
    'turf': material('turf', srgb(30, 52, 28), rough=0.95),
    'floor': material('floor_cover', srgb(34, 34, 36), rough=0.8),
    'steel': material('steel', srgb(70, 72, 76), rough=0.45, metal=0.9),
    'truss': material('truss', srgb(190, 192, 196), rough=0.32, metal=1.0),
    'black': material('stage_black', srgb(8, 8, 9), rough=0.75),
    'deck': material('stage_deck', srgb(10, 10, 11), rough=0.28),
    'roof': material('roof', srgb(40, 42, 46), rough=0.6, metal=0.5),
    'facade': material('facade', srgb(120, 120, 124), rough=0.85),
    'speaker': material('speaker', srgb(14, 14, 15), rough=0.6),
    'grille': material('speaker_grille', srgb(30, 30, 32), rough=0.5, metal=0.4),
    'scrim': material('scrim', srgb(6, 6, 7), rough=0.98),
    'rail': material('rail', srgb(150, 150, 155), rough=0.35, metal=1.0),
    'exit': material('exit_sign', srgb(20, 180, 60), emit=srgb(30, 255, 90), emit_strength=6.0),
    'vom': material('vomitory', (0.003, 0.003, 0.003), rough=1.0),
    'flood': material('flood_lens', srgb(240, 240, 235), emit=srgb(255, 250, 240), emit_strength=2.0),
    'aisle_light': material('aisle_light', srgb(255, 200, 120), emit=srgb(255, 190, 110), emit_strength=4.0),
    'led_main': material('LED_Main', (0.01, 0.01, 0.01), rough=0.4),
    'led_side': material('LED_Side', (0.01, 0.01, 0.01), rough=0.4),
    'led_ribbon': material('LED_Ribbon', (0.01, 0.01, 0.01), rough=0.4),
    'led_floor': material('LED_Floor', (0.01, 0.01, 0.01), rough=0.4),
    'globe': material('Globe_LED', (0.01, 0.01, 0.012), rough=0.35),
    'band': material('facade_band', srgb(255, 236, 205), emit=srgb(255, 228, 190), emit_strength=3.0),
    'glass': material('booth_glass', srgb(20, 26, 30), rough=0.08, metal=0.2),
}


class Builder:
    """Accumulates geometry for one object with per-face materials."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new('UVMap')
        self.mats = []

    def mi(self, key):
        m = MAT[key]
        if m not in self.mats:
            self.mats.append(m)
        return self.mats.index(m)

    def face(self, pts, mat, uvs=None):
        vs = [self.bm.verts.new(p) for p in pts]
        f = self.bm.faces.new(vs)
        f.material_index = self.mi(mat)
        uvs = uvs or [(0, 0), (1, 0), (1, 1), (0, 1)][:len(pts)]
        for l, uv in zip(f.loops, uvs):
            l[self.uv].uv = uv
        return f

    def quad(self, a, b, c, d, mat, uvs=None, double=False):
        self.face([a, b, c, d], mat, uvs)
        if double:
            self.face([d, c, b, a], mat, list(reversed(uvs)) if uvs else None)

    def box(self, c, size, mat, rot=0.0, tilt=None):
        """axis-aligned box (optionally rotated about Z by `rot` rad), c = center"""
        sx, sy, sz = (s * 0.5 for s in size)
        R = Matrix.Rotation(rot, 3, 'Z')
        if tilt is not None:
            R = R @ tilt
        P = [Vector(c) + R @ Vector(v) for v in (
            (-sx, -sy, -sz), (sx, -sy, -sz), (sx, sy, -sz), (-sx, sy, -sz),
            (-sx, -sy, sz), (sx, -sy, sz), (sx, sy, sz), (-sx, sy, sz))]
        for ids in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
            self.face([P[i] for i in ids], mat)

    def beam(self, a, b, w, mat, up=Vector((0, 0, 1))):
        """square beam of width w from a to b"""
        a = Vector(a); b = Vector(b)
        d = (b - a)
        L = d.length
        if L < 1e-6:
            return
        z = d.normalized()
        x = z.cross(up)
        if x.length < 1e-4:
            x = z.cross(Vector((1, 0, 0)))
        x.normalize(); y = x.cross(z)
        h = w * 0.5
        corners = [x * h + y * h, -x * h + y * h, -x * h - y * h, x * h - y * h]
        A = [a + c for c in corners]; Bv = [b + c for c in corners]
        for i in range(4):
            j = (i + 1) % 4
            self.face([A[i], A[j], Bv[j], Bv[i]], mat)

    def cyl(self, c, r, h, mat, seg=12, axis='Z'):
        c = Vector(c)
        ring0, ring1 = [], []
        for k in range(seg):
            a = 2 * math.pi * k / seg
            if axis == 'Z':
                o = Vector((math.cos(a) * r, math.sin(a) * r, 0)); up = Vector((0, 0, h))
            elif axis == 'Y':
                o = Vector((math.sin(a) * r, 0, math.cos(a) * r)); up = Vector((0, h, 0))
            else:
                o = Vector((0, math.cos(a) * r, math.sin(a) * r)); up = Vector((h, 0, 0))
            ring0.append(c + o - up * 0.5); ring1.append(c + o + up * 0.5)
        for k in range(seg):
            j = (k + 1) % seg
            self.face([ring0[k], ring0[j], ring1[j], ring1[k]], mat)
        self.face(list(reversed(ring0)), mat)
        self.face(ring1, mat)

    def truss(self, a, b, w, mat='truss', seg=1.0, chord=0.05, brace=0.025):
        """box truss: 4 chords + zig-zag bracing on each side"""
        a = Vector(a); b = Vector(b)
        d = b - a; L = d.length
        z = d.normalized()
        up = Vector((0, 0, 1)) if abs(z.z) < 0.9 else Vector((1, 0, 0))
        x = z.cross(up).normalized(); y = x.cross(z)
        h = w * 0.5
        cs = [x * h + y * h, -x * h + y * h, -x * h - y * h, x * h - y * h]
        for c in cs:
            self.beam(a + c, b + c, chord, mat)
        n = max(1, int(L / seg))
        for i in range(n):
            t0 = i / n; t1 = (i + 1) / n
            for k in range(4):
                c0 = cs[k]; c1 = cs[(k + 1) % 4]
                p0 = a + d * t0 + (c0 if i % 2 == 0 else c1)
                p1 = a + d * t1 + (c1 if i % 2 == 0 else c0)
                self.beam(p0, p1, brace, mat)

    def build(self, smooth=False):
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me); self.bm.free()
        for m in self.mats:
            me.materials.append(m)
        o = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(o)
        if smooth:
            for p in me.polygons:
                p.use_smooth = True
        return o


# ------------------------------------------------------------------ bowl geometry
A, BH, RAD = 44.0, 64.0, 28.0          # inner boundary half extents (x, y) and corner radius


def base_curve():
    """closed rounded rectangle samples: list of (point, outward normal, arc length)"""
    pts = []
    sx, sy = A - RAD, BH - RAD
    # walk counter-clockwise starting at +x side bottom
    def straight(p0, p1, n, step=3.5):
        L = (p1 - p0).length
        k = max(1, int(L / step))
        return [(p0 + (p1 - p0) * (i / k), n) for i in range(k)]

    def corner(c, a0, a1, step_deg=5):
        k = max(1, int(abs(a1 - a0) / step_deg))
        out = []
        for i in range(k):
            a = math.radians(a0 + (a1 - a0) * i / k)
            n = Vector((math.cos(a), math.sin(a), 0))
            out.append((c + n * RAD, n))
        return out
    pts += straight(Vector((A, -sy, 0)), Vector((A, sy, 0)), Vector((1, 0, 0)))
    pts += corner(Vector((sx, sy, 0)), 0, 90)
    pts += straight(Vector((sx, BH, 0)), Vector((-sx, BH, 0)), Vector((0, 1, 0)))
    pts += corner(Vector((-sx, sy, 0)), 90, 180)
    pts += straight(Vector((-A, sy, 0)), Vector((-A, -sy, 0)), Vector((-1, 0, 0)))
    pts += corner(Vector((-sx, -sy, 0)), 180, 270)
    pts += straight(Vector((-sx, -BH, 0)), Vector((sx, -BH, 0)), Vector((0, -1, 0)))
    pts += corner(Vector((sx, -sy, 0)), 270, 360)
    out = []
    s = 0.0
    for i, (p, n) in enumerate(pts):
        if i:
            s += (p - pts[i - 1][0]).length
        out.append((p, n, s))
    return out, s + (pts[0][0] - pts[-1][0]).length


CURVE, PERIM = base_curve()
NS = len(CURVE)
print('curve samples', NS, 'perimeter', PERIM)

# tiers: (start offset d0, start height z0, rows, tread depth, riser)
TIERS = [
    dict(name='lower', d0=2.0, z0=1.6, rows=28, depth=0.86, rise=0.4),
    dict(name='mid', d0=30.0, z0=17.5, rows=17, depth=0.82, rise=0.52),
    dict(name='upper', d0=47.5, z0=30.0, rows=30, depth=0.8, rise=0.56),
]


def P(i, d, z):
    p, n, _ = CURVE[i % NS]
    return Vector((p.x + n.x * d, p.y + n.y * d, z))


def behind_stage(i, d):
    return False     # in the round: no masked sections


bowl = Builder('Bowl')
tiers_out = []
for T in TIERS:
    rows_out = []
    for r in range(T['rows']):
        d = T['d0'] + r * T['depth']
        z = T['z0'] + r * T['rise']
        d1 = d + T['depth']
        for i in range(NS):
            j = i + 1
            tarp = behind_stage(i, d)
            # tread
            bowl.quad(P(i, d, z), P(j, d, z), P(j, d1, z), P(i, d1, z), 'concrete' if not tarp else 'tarp')
            # riser up to the next row
            bowl.quad(P(i, d1, z), P(j, d1, z), P(j, d1, z + T['rise']), P(i, d1, z + T['rise']), 'concrete_dark' if not tarp else 'tarp')
            # seat backs (a continuous row of seats reads correctly from any distance)
            ds = d + T['depth'] * 0.78
            bowl.quad(P(i, ds, z), P(j, ds, z), P(j, ds, z + 0.48), P(i, ds, z + 0.48), 'seat' if not tarp else 'tarp', double=True)
            bowl.quad(P(i, ds - 0.42, z + 0.42), P(j, ds - 0.42, z + 0.42), P(j, ds, z + 0.42), P(i, ds, z + 0.42), 'seat' if not tarp else 'tarp')
        rows_out.append((d, z))
    tiers_out.append(rows_out)
    # fascia / front wall of the tier: LED ribbon board on mid & upper, padded wall on lower
    dz_top = T['z0']
    for i in range(NS):
        j = i + 1
        u0 = CURVE[i][2] / PERIM * 40; u1 = (CURVE[i][2] + (CURVE[j % NS][0] - CURVE[i][0]).length) / PERIM * 40
        if T['name'] == 'lower':
            bowl.quad(P(i, T['d0'], 0), P(j, T['d0'], 0), P(j, T['d0'], T['z0']), P(i, T['d0'], T['z0']), 'concrete_dark')
            bowl.quad(P(i, T['d0'], T['z0']), P(j, T['d0'], T['z0']), P(j, T['d0'], T['z0'] + 1.0), P(i, T['d0'], T['z0'] + 1.0), 'rail')
        else:
            zt = T['z0']
            bowl.quad(P(i, T['d0'], zt - 3.4), P(j, T['d0'], zt - 3.4), P(j, T['d0'], zt - 1.0), P(i, T['d0'], zt - 1.0), 'led_ribbon',
                      uvs=[(u0, 0), (u1, 0), (u1, 1), (u0, 1)])
            bowl.quad(P(i, T['d0'], zt - 1.0), P(j, T['d0'], zt - 1.0), P(j, T['d0'], zt + 0.9), P(i, T['d0'], zt + 0.9), 'concrete')
            bowl.quad(P(i, T['d0'], zt - 4.2), P(j, T['d0'], zt - 4.2), P(j, T['d0'], zt - 3.4), P(i, T['d0'], zt - 3.4), 'concrete')
            # soffit under the tier
            dend = T['d0'] + T['rows'] * T['depth']
            zend = T['z0'] + T['rows'] * T['rise']
            bowl.quad(P(j, T['d0'], zt - 4.2), P(i, T['d0'], zt - 4.2), P(i, dend, zend - 5.5), P(j, dend, zend - 5.5), 'concrete_dark')

# concourse floors / back walls between tiers
for (T0, T1) in ((TIERS[0], TIERS[1]), (TIERS[1], TIERS[2])):
    dend = T0['d0'] + T0['rows'] * T0['depth']; zend = T0['z0'] + T0['rows'] * T0['rise']
    for i in range(NS):
        j = i + 1
        bowl.quad(P(i, dend, zend), P(j, dend, zend), P(j, T1['d0'] + 0.01, zend), P(i, T1['d0'] + 0.01, zend), 'concrete')
        bowl.quad(P(i, T1['d0'] + 4, zend), P(j, T1['d0'] + 4, zend), P(j, T1['d0'] + 4, T1['z0'] - 4.2), P(i, T1['d0'] + 4, T1['z0'] - 4.2), 'concrete_dark')

# outer facade + roof
TU = TIERS[2]
D_OUT = TU['d0'] + TU['rows'] * TU['depth']
Z_TOP = TU['z0'] + TU['rows'] * TU['rise']
Z_ROOF = Z_TOP + 9.0
D_ROOF_IN = 22.0
for i in range(NS):
    j = i + 1
    bowl.quad(P(i, D_OUT, Z_TOP), P(j, D_OUT, Z_TOP), P(j, D_OUT, Z_ROOF), P(i, D_OUT, Z_ROOF), 'concrete_dark')
    bowl.quad(P(j, D_OUT + 2, 0), P(i, D_OUT + 2, 0), P(i, D_OUT + 2, Z_ROOF), P(j, D_OUT + 2, Z_ROOF), 'facade')
bowl_o = bowl.build()
bowl_o.data.flip_normals()   # all bowl quads were wound facing away from the field

roof = Builder('Roof')
ROOF_STEP = 4
for i in range(NS):
    j = i + 1
    # roof skin (slight rise toward the inner edge)
    roof.quad(P(i, D_ROOF_IN, Z_ROOF + 3), P(j, D_ROOF_IN, Z_ROOF + 3), P(j, D_OUT + 2, Z_ROOF), P(i, D_OUT + 2, Z_ROOF), 'roof', double=True)
    # inner edge fascia
    roof.quad(P(i, D_ROOF_IN, Z_ROOF + 1.0), P(j, D_ROOF_IN, Z_ROOF + 1.0), P(j, D_ROOF_IN, Z_ROOF + 3.4), P(i, D_ROOF_IN, Z_ROOF + 3.4), 'steel', double=True)
flood_pos = []
for i in range(0, NS, ROOF_STEP):
    # radial cantilever truss under the roof skin
    a = P(i, D_OUT + 1, Z_ROOF - 0.6); b = P(i, D_ROOF_IN + 0.5, Z_ROOF + 2.4)
    roof.truss(a, b, 1.4, 'steel', seg=3.0, chord=0.12, brace=0.06)
    roof.beam(P(i, D_OUT + 1, Z_ROOF - 0.6), P(i, D_OUT + 1, 0), 0.9, 'concrete')  # facade column
    # floodlight bank on the inner edge
    if i % (ROOF_STEP * 2) == 0 and not behind_stage(i, 0):
        c = P(i, D_ROOF_IN + 0.8, Z_ROOF + 0.6)
        n = CURVE[i % NS][1]
        rot = math.atan2(n.y, n.x) + math.pi / 2
        roof.box(c, (3.2, 0.5, 1.2), 'steel', rot=rot)
        for k in range(4):
            off = Vector((-n.y, n.x, 0)) * (-1.2 + k * 0.8)
            roof.box(c + off - n * 0.27 + Vector((0, 0, 0.1)), (0.6, 0.05, 0.6), 'flood', rot=rot)
        flood_pos.append((c, n))
# facade: vertical ribs on every sample + two glowing bands (concourse level and under the roof lip)
for i in range(NS):
    j = i + 1
    roof.beam(P(i, D_OUT + 2.35, 0.0), P(i, D_OUT + 2.35, Z_ROOF - 0.2), 0.55, 'steel')
    for zb, hb in ((Z_TOP - 3.0, 0.7), (Z_ROOF - 2.2, 0.45), (6.0, 0.35)):
        roof.quad(P(i, D_OUT + 2.08, zb), P(j, D_OUT + 2.08, zb), P(j, D_OUT + 2.08, zb + hb), P(i, D_OUT + 2.08, zb + hb), 'band', double=True)
    if i % 6 == 0:   # lit entrance portals at ground level
        roof.quad(P(i, D_OUT + 2.1, 0.0), P(j, D_OUT + 2.1, 0.0), P(j, D_OUT + 2.1, 4.2), P(i, D_OUT + 2.1, 4.2), 'aisle_light', double=True)
# ring catwalk along the inner edge
for i in range(NS):
    j = i + 1
    roof.truss(P(i, D_ROOF_IN + 1, Z_ROOF + 1.0), P(j, D_ROOF_IN + 1, Z_ROOF + 1.0), 1.0, 'steel', seg=2.5, chord=0.08, brace=0.04)
roof_o = roof.build()

# ------------------------------------------------------------------ field
# Ye Live 2026 layout: an in-the-round show. The LED globe sits in the middle of the pitch, the
# general-admission floor surrounds it on every side and every seat in the bowl is sold.
field = Builder('Field')
c0 = Vector((0, 0, 0))
for i in range(NS):
    j = (i + 1) % NS
    field.face([c0, P(i, 0, 0), P(j, 0, 0)], 'turf', uvs=[(0, 0), (1, 0), (1, 1)])


def in_floor(x, y, margin):
    """inside the rounded-rect field boundary, `margin` metres in from the lower-tier wall"""
    qx = abs(x) - (A - RAD); qy = abs(y) - (BH - RAD)
    d = math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - RAD
    return d < -margin


# GA floor protection tiles (raised slightly)
tile = 6.0
for yi in range(-10, 10):
    for xi in range(-7, 7):
        x0, y0 = xi * tile, yi * tile
        x1, y1 = x0 + tile, y0 + tile
        if not all(in_floor(px, py, 2.6) for px, py in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))):
            continue
        field.quad(Vector((x0 + 0.03, y0 + 0.03, 0.03)), Vector((x1 - 0.03, y0 + 0.03, 0.03)),
                   Vector((x1 - 0.03, y1 - 0.03, 0.03)), Vector((x0 + 0.03, y1 - 0.03, 0.03)), 'floor')


def barricade(a, b):
    a = Vector(a); b = Vector(b)
    d = b - a; L = d.length; n = max(1, int(L / 2.0))
    for k in range(n):
        p0 = a + d * (k / n); p1 = a + d * ((k + 1) / n)
        nrm = Vector((-(p1 - p0).y, (p1 - p0).x, 0)).normalized()
        field.quad(p0 + Vector((0, 0, 0.1)), p1 + Vector((0, 0, 0.1)), p1 + Vector((0, 0, 1.2)), p0 + Vector((0, 0, 1.2)), 'rail', double=True)
        field.beam(p0 + Vector((0, 0, 1.25)), p1 + Vector((0, 0, 1.25)), 0.08, 'rail')
        field.box(p0 + nrm * 0.4 + Vector((0, 0, 0.05)), (0.12, 0.9, 0.1), 'rail', rot=math.atan2(nrm.y, nrm.x) - math.pi / 2)


# circular pit barricade around the globe
MOAT_R = 23.0
BSEG = 72
for k in range(BSEG):
    a0 = 2 * math.pi * k / BSEG; a1 = 2 * math.pi * (k + 1) / BSEG
    barricade((math.cos(a0) * MOAT_R, math.sin(a0) * MOAT_R, 0), (math.cos(a1) * MOAT_R, math.sin(a1) * MOAT_R, 0))
field_o = field.build()

# ------------------------------------------------------------------ the globe stage
# A huge LED dome: half a globe sitting flat on the floor, ~34 m across and 14 m tall, its whole
# surface one video skin (the Earth, the Moon...). The performer stands right on the top, harnessed.
BASE_R = 17.0
G_H = 14.0
G_R = (BASE_R * BASE_R + G_H * G_H) / (2 * G_H)      # sphere radius of the cap
G_CZ = G_H - G_R                                      # sphere centre (below the floor)
PLAT_R = 1.8                                          # walkable area on top (just the crown of the dome)
TH1 = math.acos((0.0 - G_CZ) / G_R)                   # polar angle where the dome meets the floor
DECK_Z = G_H + 0.02
print('dome radius', round(G_R, 3), 'centre z', round(G_CZ, 3), 'top', DECK_Z)


def dome_z(r):
    return G_CZ + math.sqrt(max(0.0, G_R * G_R - r * r))


globe = Builder('Globe')
G_SEG, G_RING = 160, 64


def gp(th, ph):
    return Vector((G_R * math.sin(th) * math.cos(ph), G_R * math.sin(th) * math.sin(ph), G_CZ + G_R * math.cos(th)))


for r in range(G_RING):
    t0 = TH1 * r / G_RING; t1 = TH1 * (r + 1) / G_RING
    for s_ in range(G_SEG):
        p0 = 2 * math.pi * s_ / G_SEG; p1 = 2 * math.pi * (s_ + 1) / G_SEG
        u0, u1 = s_ / G_SEG, (s_ + 1) / G_SEG
        v0, v1 = 1 - t0 / math.pi, 1 - t1 / math.pi
        if r == 0:   # crown: triangles round the pole
            globe.face([gp(0, 0), gp(t1, p0), gp(t1, p1)], 'globe', uvs=[((u0 + u1) / 2, v0), (u0, v1), (u1, v1)])
        else:        # wound so the face normal points away from the centre
            globe.face([gp(t0, p0), gp(t1, p0), gp(t1, p1), gp(t0, p1)], 'globe',
                       uvs=[(u0, v0), (u0, v1), (u1, v1), (u1, v0)])
globe_o = globe.build(smooth=True)

stage = Builder('Stage')
# glossy black pit floor between the dome and the barricade, with a thin skirt at the dome's foot
PSEG = 128
for k in range(PSEG):
    a0 = 2 * math.pi * k / PSEG; a1 = 2 * math.pi * (k + 1) / PSEG
    q0 = Vector((math.cos(a0), math.sin(a0), 0)); q1 = Vector((math.cos(a1), math.sin(a1), 0))
    stage.quad(q0 * BASE_R + Vector((0, 0, 0.05)), q1 * BASE_R + Vector((0, 0, 0.05)), q1 * (MOAT_R - 0.6) + Vector((0, 0, 0.05)), q0 * (MOAT_R - 0.6) + Vector((0, 0, 0.05)), 'deck')
    stage.quad(q0 * (BASE_R + 0.25), q1 * (BASE_R + 0.25), q1 * (BASE_R + 0.25) + Vector((0, 0, 0.3)), q0 * (BASE_R + 0.25) + Vector((0, 0, 0.3)), 'black')
    stage.quad(q0 * (BASE_R + 0.25) + Vector((0, 0, 0.3)), q1 * (BASE_R + 0.25) + Vector((0, 0, 0.3)), q1 * (BASE_R - 0.1) + Vector((0, 0, 0.3)), q0 * (BASE_R - 0.1) + Vector((0, 0, 0.3)), 'black')

# lighting towers ring the floor (the tour hung no roof over the globe)
TOWER_H = 27.0
towers = []
for k in range(8):
    a = math.radians(22.5 + 45 * k)
    towers.append((34.0 * math.cos(a), 50.0 * math.sin(a)))
for (x, y) in towers:
    c = Vector((x, y, 0))
    out = Vector((x, y, 0)).normalized()               # away from the globe
    tan = Vector((-out.y, out.x, 0))
    rot = math.atan2(out.y, out.x) + math.pi / 2
    stage.box(c + Vector((0, 0, 0.4)), (3.2, 3.2, 0.8), 'black', rot=rot)      # ballast
    stage.truss(c + Vector((0, 0, 0.8)), c + Vector((0, 0, TOWER_H)), 1.4, 'truss', seg=1.4, chord=0.07, brace=0.035)
    stage.truss(c - tan * 3.0 + Vector((0, 0, 26.2)), c + tan * 3.0 + Vector((0, 0, 26.2)), 0.7, 'truss', seg=0.9, chord=0.05, brace=0.025)
    stage.box(c + Vector((0, 0, TOWER_H + 0.05)), (1.8, 1.8, 0.1), 'steel', rot=rot)
    # outward-facing PA hang (in the round every tower doubles as a delay)
    for k2 in range(10):
        tilt = Matrix.Rotation(math.radians(1.6 * k2 ** 1.2), 3, 'X')
        zc = 22.5 - k2 * 0.45 - 0.015 * k2 * k2
        pc = c + out * (1.15 + 0.01 * k2 * k2) + Vector((0, 0, zc))
        stage.box(pc, (1.3, 0.7, 0.4), 'speaker', rot=rot, tilt=tilt)
        stage.box(pc + out * 0.36, (1.2, 0.02, 0.34), 'grille', rot=rot, tilt=tilt)
stage_o = stage.build()

# ------------------------------------------------------------------ FOH
foh = Builder('FOH')
FOH_C = Vector((0, -36.0, 0))
fw, fd = 12.0, 8.0
for dx in (-fw / 2, 0, fw / 2):
    for dy in (-fd / 2, fd / 2):
        foh.beam(FOH_C + Vector((dx, dy, 0)), FOH_C + Vector((dx, dy, 7.0)), 0.12, 'steel')
foh.box(FOH_C + Vector((0, 0, 0.45)), (fw, fd, 0.9), 'black')
foh.box(FOH_C + Vector((0, 0, 3.5)), (fw, fd, 0.25), 'black')
foh.box(FOH_C + Vector((0, 0, 7.1)), (fw + 1, fd + 1, 0.2), 'black')
foh.box(FOH_C + Vector((0, 1.0, 1.4)), (8.0, 1.6, 1.0), 'speaker')
foh.quad(FOH_C + Vector((-fw / 2, fd / 2, 0.9)), FOH_C + Vector((fw / 2, fd / 2, 0.9)), FOH_C + Vector((fw / 2, fd / 2, 3.4)), FOH_C + Vector((-fw / 2, fd / 2, 3.4)), 'scrim', double=True)
foh_o = foh.build()

# vomitories with exit signs in the lower tier
vom = Builder('Vomitories')
T0 = TIERS[0]
VOM_ROWS = (9, 15)
vom_idx = []
for i in range(2, NS, 9):
    vom_idx.append(i)
    d0 = T0['d0'] + VOM_ROWS[0] * T0['depth']; d1 = T0['d0'] + VOM_ROWS[1] * T0['depth']
    z0 = T0['z0'] + VOM_ROWS[0] * T0['rise']
    vom.quad(P(i, d0, z0 + 0.2), P(i + 1, d0, z0 + 0.2), P(i + 1, d0, z0 - 2.8), P(i, d0, z0 - 2.8), 'vom')
    vom.quad(P(i, d0, z0 - 2.8), P(i, d1, z0 + 0.2), P(i, d1, z0 + 2.5), P(i, d0, z0 + 0.25), 'concrete_dark', double=True)
    vom.quad(P(i + 1, d0, z0 - 2.8), P(i + 1, d1, z0 + 0.2), P(i + 1, d1, z0 + 2.5), P(i + 1, d0, z0 + 0.25), 'concrete_dark', double=True)
    mid = (P(i, d0 - 0.05, z0 + 0.5) + P(i + 1, d0 - 0.05, z0 + 0.5)) * 0.5
    n = CURVE[i % NS][1]
    vom.box(mid, (0.9, 0.05, 0.3), 'exit', rot=math.atan2(n.y, n.x) + math.pi / 2)
vom_o = vom.build()

# ------------------------------------------------------------------ rig points (for the web app)
def to3(v):
    return [round(v.x, 3), round(v.z, 3), round(-v.y, 3)]


def yaw3(d):
    """three.js yaw (about +Y) that turns +Z toward Blender direction d"""
    return round(math.atan2(d.x, -d.y), 4)


def ring(r, n, z, phase=0.0):
    return [Vector((math.cos(phase + 2 * math.pi * k / n) * r, math.sin(phase + 2 * math.pi * k / n) * r, z)) for k in range(n)]


rig = {'movingHeads': [], 'floorBeams': [], 'sparks': [], 'sparksTop': [], 'flames': [], 'co2': [], 'fog': [], 'blinders': [],
       'waterfall': [], 'floods': [], 'followSpots': [], 'lasers': [], 'fireworks': []}
# roof catwalk ring: hanging heads all the way round
for i in range(0, NS, max(1, NS // 36)):
    rig['movingHeads'].append({'p': to3(P(i, D_ROOF_IN + 1, Z_ROOF + 0.05)), 'hang': True, 'row': 0})
# towers: three hanging on the cross-arm, two upright on the cap, two on the inner face
for (x, y) in towers:
    c = Vector((x, y, 0)); out = c.normalized(); tan = Vector((-out.y, out.x, 0))
    for s in (-2.2, 0.0, 2.2):
        rig['movingHeads'].append({'p': to3(c + tan * s + Vector((0, 0, 25.55))), 'hang': True, 'row': 1})
    for s in (-0.55, 0.55):
        rig['movingHeads'].append({'p': to3(c + tan * s + Vector((0, 0, TOWER_H + 0.12))), 'hang': False, 'row': 2})
    for zz in (11.0, 17.0):
        rig['movingHeads'].append({'p': to3(c - out * 0.95 + Vector((0, 0, zz))), 'hang': False, 'row': 3})
    rig['blinders'].append({'p': to3(c - out * 1.0 + Vector((0, 0, 21.5))), 'yaw': yaw3(-out)})
    rig['blinders'].append({'p': to3(c + out * 1.0 + Vector((0, 0, 19.0))), 'yaw': yaw3(out)})
    for s in (-2.6, 0.0, 2.6):
        rig['waterfall'].append({'p': to3(c + tan * s + Vector((0, 0, 25.8)))})
    rig['fireworks'].append({'p': to3(c + Vector((0, 0, TOWER_H + 0.3)))})
    rig['lasers'].append({'p': to3(c - out * 0.9 + Vector((0, 0, 24.6)))})
# floor beams on the pit floor, ringing the plinth
for v in ring(BASE_R + 1.3, 24, 0.35, math.pi / 24):
    rig['floorBeams'].append({'p': to3(v)})
for v in ring(BASE_R + 0.9, 20, 0.07):
    rig['sparks'].append({'p': to3(v)})
for v in ring(PLAT_R - 0.15, 6, 0, math.pi / 6):
    v.z = dome_z(PLAT_R - 0.15)
    rig['sparksTop'].append({'p': to3(v)})
for v in ring(MOAT_R - 1.6, 16, 0.07, math.pi / 16):
    rig['flames'].append({'p': to3(v)})
for v in ring(BASE_R + 3.0, 10, 0.07, math.pi / 10):
    rig['co2'].append({'p': to3(v)})
for v in ring(BASE_R + 0.6, 10, 0.07):
    rig['fog'].append({'p': to3(v)})
for v in ring(PLAT_R - 0.05, 8, 0, math.pi / 8):
    v.z = dome_z(PLAT_R - 0.05) + 0.04
    rig['lasers'].append({'p': to3(v)})
for i in range(0, NS, max(1, NS // 8)):
    rig['fireworks'].append({'p': to3(P(i, D_ROOF_IN + 2, Z_ROOF + 3.2))})
for c, n in flood_pos:
    rig['floods'].append({'p': to3(c), 'n': to3(-n)})
rig['followSpots'] = [{'p': to3(P(i, D_ROOF_IN + 1, Z_ROOF))} for i in (0, NS // 4, NS // 2, 3 * NS // 4)]
rig['globe'] = {'center': [0, round(G_CZ, 4), 0], 'radius': round(G_R, 4), 'deckY': round(DECK_Z, 3), 'platformR': PLAT_R, 'pitR': MOAT_R, 'baseR': BASE_R, 'height': G_H}
rig['towers'] = [to3(Vector((x, y, 0))) for (x, y) in towers]
rig['foh'] = to3(FOH_C)
rig['bowl'] = {'roofY': Z_ROOF, 'outer': D_OUT, 'A': A, 'B': BH, 'R': RAD}

# ------------------------------------------------------------------ crowd placement
spots = []   # x, y, z (three coords), yaw, zone


def add_spot(x, y, z, zone, tx=0.0, ty=0.0, jitter=0.35):
    dx, dz = tx - x, -ty - (-y)
    yaw = math.atan2(dx, dz) + random.uniform(-jitter, jitter)
    spots.append((x, z, -y, yaw, zone))


# GA floor: packed tight at the pit barricade, thinning toward the ends of the pitch
PITCH = 0.62
yy = -BH
while yy < BH:
    xx = -A
    while xx < A:
        x = xx + random.uniform(-0.2, 0.2) * PITCH; y = yy + random.uniform(-0.2, 0.2) * PITCH
        r = math.hypot(x, y)
        skip = r < MOAT_R + 0.75 or not in_floor(x, y, 3.2)
        if abs(x - FOH_C.x) < fw / 2 + 1.5 and abs(y - FOH_C.y) < fd / 2 + 1.5:
            skip = True
        for (tx, ty) in towers:
            if math.hypot(x - tx, y - ty) < 2.6:
                skip = True
        if abs(x) < 1.1 and FOH_C.y + fd / 2 < y < -MOAT_R:   # walkway from FOH to the pit
            skip = True
        keep = 1.0 - 0.5 * min(1.0, max(0.0, (r - 16.0) / 40.0))
        if random.random() > keep * 0.97:
            skip = True
        if not skip:
            add_spot(x, y, 0.03, 0, jitter=0.4)
        xx += PITCH
    yy += PITCH

# seats: every section is sold in the round
for ti, T in enumerate(TIERS):
    for r in range(T['rows']):
        d = T['d0'] + r * T['depth'] + T['depth'] * 0.4
        z = T['z0'] + r * T['rise']
        acc = 0.0
        seat_k = 0
        for i in range(NS):
            p0 = P(i, d, z); p1 = P(i + 1, d, z)
            L = (p1 - p0).length
            while acc < L:
                p = p0 + (p1 - p0) * (acc / L)
                seat_k += 1
                acc += 0.54
                if seat_k % 26 in (0, 1):  # aisle
                    continue
                if ti == 0 and any(abs(i - vi) <= 1 for vi in vom_idx) and VOM_ROWS[0] - 1 <= r <= VOM_ROWS[1]:
                    continue
                if random.random() > 0.93:
                    continue
                add_spot(p.x, p.y, p.z, ti + 1, jitter=0.18)
            acc -= L

print('CROWD SPOTS', len(spots))
with open(os.path.join(MODELS, 'crowd_spots.bin'), 'wb') as fh:
    fh.write(struct.pack('<I', len(spots)))
    for s in spots:
        fh.write(struct.pack('<5f', *s))
with open(os.path.join(MODELS, 'rig.json'), 'w') as fh:
    json.dump(rig, fh)

stadium_objs = [o for o in bpy.data.objects if o.type == 'MESH']
export_glb(os.path.join(MODELS, 'stadium.glb'), stadium_objs, draco=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'stadium.blend'))

# ------------------------------------------------------------------ fixture props (separate glb, instanced in three.js)
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
MAT['lens'] = material('lens', srgb(230, 235, 255), emit=srgb(255, 255, 255), emit_strength=1.0)
MAT['fixture'] = material('fixture', srgb(22, 22, 24), rough=0.45, metal=0.3)
MAT['nozzle'] = material('nozzle', srgb(120, 120, 125), rough=0.3, metal=1.0)

# moving head: lens faces -Y in Blender (=> +Z in three.js, the lookAt axis); pivots at origins
mb = Builder('MH_Base'); mb.box((0, 0, 0.12), (0.46, 0.36, 0.22), 'fixture'); mb.cyl((0, 0, 0.0), 0.05, 0.08, 'nozzle')
mb_o = mb.build()
my = Builder('MH_Yoke')
my.box((0, 0, -0.03), (0.5, 0.16, 0.06), 'fixture')
for sx in (-0.24, 0.24):
    my.box((sx, 0, -0.24), (0.05, 0.14, 0.42), 'fixture')
my_o = my.build()
mh = Builder('MH_Head')
mh.cyl((0, 0.02, 0), 0.19, 0.42, 'fixture', seg=20, axis='Y')
mh.cyl((0, -0.195, 0), 0.155, 0.01, 'lens', seg=20, axis='Y')
for sx in (-0.2, 0.2):
    mh.cyl((sx, 0, 0), 0.05, 0.04, 'nozzle', seg=10, axis='X')
mh_o = mh.build(smooth=True)
sp = Builder('SparkMachine'); sp.box((0, 0, 0.16), (0.42, 0.42, 0.32), 'fixture'); sp.cyl((0, 0, 0.36), 0.05, 0.08, 'nozzle')
sp_o = sp.build()
fl = Builder('FlameUnit'); fl.box((0, 0, 0.2), (0.6, 0.6, 0.4), 'fixture'); fl.cyl((0, 0, 0.55), 0.07, 0.3, 'nozzle')
fl_o = fl.build()
co = Builder('CO2Jet'); co.box((0, 0, 0.1), (0.4, 0.4, 0.2), 'fixture'); co.cyl((0, 0, 0.45), 0.06, 0.5, 'nozzle')
co_o = co.build()
bl = Builder('Blinder'); bl.box((0, 0, 0), (1.2, 0.25, 0.6), 'fixture')
for sx in (-0.4, -0.13, 0.13, 0.4):
    for sz in (-0.14, 0.14):
        bl.cyl((sx, -0.13, sz), 0.1, 0.01, 'lens', seg=14, axis='Y')
bl_o = bl.build()
export_glb(os.path.join(MODELS, 'props.glb'), [mb_o, my_o, mh_o, sp_o, fl_o, co_o, bl_o])
