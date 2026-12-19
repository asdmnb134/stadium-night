"""Shared helpers for the Blender build scripts (run headless with blender -b -P <script> -- <args>)."""
import bpy, bmesh, importlib, math, os, sys
from mathutils import Vector, Quaternion, Matrix

MPFB = 'bl_ext.user_default.mpfb'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, 'public', 'models')


def mpfb(mod):
    return importlib.import_module(MPFB + '.services.' + mod)


def args():
    a = sys.argv
    return a[a.index('--') + 1:] if '--' in a else []


def clear_scene():
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.armatures, bpy.data.actions,
                 bpy.data.cameras, bpy.data.lights, bpy.data.curves, bpy.data.images):
        for d in list(coll):
            coll.remove(d)


def make_human(**macro):
    HS = mpfb('humanservice').HumanService
    TS = mpfb('targetservice').TargetService
    d = TS.get_default_macro_info_dict()
    race = macro.pop('race', None)
    d.update(macro)
    if race:
        d['race'] = race
    return HS.create_human(mask_helpers=False, detailed_helpers=True, extra_vertex_groups=True,
                           feet_on_ground=True, macro_detail_dict=d)


def add_rig(human, name='game_engine'):
    HS = mpfb('humanservice').HumanService
    return HS.add_builtin_rig(human, name)


def activate(obj):
    bpy.context.view_layer.update()
    for o in bpy.data.objects:
        try:
            o.select_set(False)
        except RuntimeError:
            pass
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)


def bake_shapekeys(obj):
    activate(obj)
    if obj.data.shape_keys:
        bpy.ops.object.shape_key_remove(all=True, apply_mix=True)


def apply_modifier(obj, name):
    activate(obj)
    idx = obj.modifiers.find(name)
    if idx > 0:
        bpy.ops.object.modifier_move_to_index(modifier=name, index=0)
    bpy.ops.object.modifier_apply(modifier=name)


def material(name, color, rough=0.5, metal=0.0, emit=None, emit_strength=1.0, alpha=None):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*color, 1.0)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if emit is not None:
        bsdf.inputs['Emission Color'].default_value = (*emit, 1.0)
        bsdf.inputs['Emission Strength'].default_value = emit_strength
    if alpha is not None:
        bsdf.inputs['Alpha'].default_value = alpha
    return m


def srgb(r, g, b):
    """sRGB 0-255 -> linear tuple"""
    def c(v):
        v = v / 255.0
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return (c(r), c(g), c(b))


def group_verts(obj, name):
    gi = obj.vertex_groups[name].index
    out = []
    for v in obj.data.vertices:
        for g in v.groups:
            if g.group == gi and g.weight > 0.0:
                out.append(v.index)
                break
    return out


def centroid(obj, idxs):
    s = Vector()
    for i in idxs:
        s += obj.data.vertices[i].co
    return s / max(1, len(idxs))


def dominant_bone(obj, arm):
    """vertex index -> dominant deform bone name"""
    bones = set(b.name for b in arm.data.bones)
    names = {g.index: g.name for g in obj.vertex_groups}
    out = {}
    for v in obj.data.vertices:
        best, bw = None, 0.0
        for g in v.groups:
            n = names.get(g.group)
            if n in bones and g.weight > bw:
                best, bw = n, g.weight
        out[v.index] = best
    return out


def delete_verts(obj, idxs):
    idxs = set(idxs)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in idxs], context='VERTS')
    bm.to_mesh(obj.data)
    bm.free()


def delete_faces(obj, face_idxs):
    face_idxs = set(face_idxs)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in face_idxs], context='FACES')
    bm.to_mesh(obj.data)
    bm.free()


def shade_smooth(obj):
    for p in obj.data.polygons:
        p.use_smooth = True


def export_glb(path, objects=None, animations=False, draco=False, **extra):
    if objects is not None:
        vl = bpy.context.view_layer; vl.update()
        for o in bpy.data.objects:
            if vl.objects.get(o.name) is not None:
                o.select_set(o in objects)
        print("SELECTED", sum(1 for o in objects if o.select_get()), "of", len(objects))
    kw = dict(filepath=path, export_format='GLB', use_selection=objects is not None,
              export_apply=True, export_yup=True, export_cameras=False, export_lights=False,
              export_extras=True)
    if animations:
        kw.update(export_animations=True, export_animation_mode='ACTIONS', export_force_sampling=True,
                  export_def_bones=True)
    else:
        kw.update(export_animations=False)
    if draco:
        kw.update(export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
                  export_draco_position_quantization=14, export_draco_normal_quantization=10,
                  export_draco_texcoord_quantization=12)
    kw.update(extra)
    bpy.ops.export_scene.gltf(**kw)
    print('EXPORTED', path, os.path.getsize(path))
