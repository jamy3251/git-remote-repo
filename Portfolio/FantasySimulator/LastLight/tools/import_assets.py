"""언리얼 에디터 안에서 실행된다(tools/setup.py 가 부른다). 음성·효과음을 들여오고 재질과 빈 맵을 만든다."""
import json, os, unreal
ROOT = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir())
EAL, AT, ML = unreal.EditorAssetLibrary, unreal.AssetToolsHelpers.get_asset_tools(), unreal.MaterialEditingLibrary
res = {'ok': False}

def audio():
    for kind in ('Voice', 'Sfx'):
        src = os.path.join(ROOT, 'AudioSrc', kind); names = {f[:-4] for f in os.listdir(src) if f.endswith('.wav')}
        for a in EAL.list_assets(f'/Game/{kind}', False):
            if a.split('.')[-1] not in names: EAL.delete_asset(a)
        tasks = []
        for n in sorted(names):
            if kind == 'Voice' and EAL.does_asset_exist(f'/Game/{kind}/{n}'): continue
            t = unreal.AssetImportTask()
            for k, v in dict(filename=os.path.join(src, n + '.wav'), destination_path=f'/Game/{kind}', destination_name=n, automated=True, replace_existing=True, save=True).items(): t.set_editor_property(k, v)
            tasks.append(t)
        if tasks: AT.import_asset_tasks(tasks)
        res[kind] = [len(names), sum(EAL.does_asset_exist(f'/Game/{kind}/{n}') for n in names)]
    for n in ('wind', 'fire', 'bugs', 'creak', 'water'):
        w = EAL.load_asset(f'/Game/Sfx/{n}'); w.set_editor_property('looping', True); EAL.save_loaded_asset(w)

def mat(name, **props):
    p = f'/Game/Mat/{name}'
    # 지우고 새로 만들면 열려 있는 참조 때문에 실패할 때가 있어, 있으면 속을 비우고 다시 채운다
    if EAL.does_asset_exist(p): m = EAL.load_asset(p); ML.delete_all_material_expressions(m)
    else: m = AT.create_asset(name, '/Game/Mat', unreal.Material, unreal.MaterialFactoryNew())
    for k, v in props.items(): m.set_editor_property(k, v)
    return m
def node(m, cls, x, y, **props):
    e = ML.create_material_expression(m, cls, x, y)
    for k, v in props.items(): e.set_editor_property(k, v)
    return e
def done(m): ML.recompile_material(m); EAL.save_loaded_asset(m)

def materials():
    P = unreal.MaterialProperty
    m = mat('M_Flat', used_with_skeletal_mesh=True, used_with_instanced_static_meshes=True)
    c = node(m, unreal.MaterialExpressionVectorParameter, -700, 0, parameter_name='Color', default_value=unreal.LinearColor(.2, .2, .2, 1))
    pos = node(m, unreal.MaterialExpressionWorldPosition, -1300, 250)
    n = node(m, unreal.MaterialExpressionNoise, -1000, 250, scale=0.02, levels=3, output_min=0.82, output_max=1.12)
    ML.connect_material_expressions(pos, '', n, 'Position')
    mul = node(m, unreal.MaterialExpressionMultiply, -400, 60)
    ML.connect_material_expressions(c, '', mul, 'A'); ML.connect_material_expressions(n, '', mul, 'B')
    ML.connect_material_property(mul, '', P.MP_BASE_COLOR)
    r = node(m, unreal.MaterialExpressionScalarParameter, -700, 420, parameter_name='Rough', default_value=.8)
    ML.connect_material_property(r, '', P.MP_ROUGHNESS); done(m)
    for name, fog in (('M_Glow', True), ('M_Sky', False)):
        m = mat(name, shading_model=unreal.MaterialShadingModel.MSM_UNLIT, use_emissive_for_dynamic_area_lighting=False)
        if not fog:
            m.set_editor_property('blend_mode', unreal.BlendMode.BLEND_TRANSLUCENT); m.set_editor_property('use_translucency_vertex_fog', False)
            o = node(m, unreal.MaterialExpressionConstant, -400, 200, r=1.0); ML.connect_material_property(o, '', P.MP_OPACITY)
        c = node(m, unreal.MaterialExpressionVectorParameter, -400, 0, parameter_name='Color', default_value=unreal.LinearColor(1, 1, 1, 1))
        ML.connect_material_property(c, '', P.MP_EMISSIVE_COLOR); done(m)
    m = mat('M_Corona', shading_model=unreal.MaterialShadingModel.MSM_UNLIT, blend_mode=unreal.BlendMode.BLEND_TRANSLUCENT, two_sided=True, use_translucency_vertex_fog=False)
    uv = node(m, unreal.MaterialExpressionTextureCoordinate, -900, 0)
    cu = node(m, unreal.MaterialExpressionCustom, -600, 0, output_type=unreal.CustomMaterialOutputType.CMOT_FLOAT4, description='Corona', code='''
float2 p = UV * 2 - 1; float r = length(p); float a = atan2(p.y, p.x);
float ray = 0.75 + 0.25 * sin(a * 7 + sin(a * 3) * 2) * sin(a * 13 + 1.3);
float disc = smoothstep(0.300, 0.292, r);
float rim = exp(-abs(r - 0.305) * 95) * 1.5;
float glow = exp(-max(r - 0.30, 0) * 7.5) * 0.17 * ray * step(0.298, r);
float edge = saturate((1 - r) * 4);
float3 c = float3(0.62, 0.80, 1.0) * (rim + glow) * edge + float3(0.0015, 0.002, 0.003) * disc;
return float4(c, saturate(disc + rim + glow * 2.5) * edge);''')
    ci = unreal.CustomInput(); ci.set_editor_property('input_name', 'UV'); cu.set_editor_property('inputs', [ci])
    ML.connect_material_expressions(uv, '', cu, 'UV')
    rgb = node(m, unreal.MaterialExpressionComponentMask, -300, 0, r=True, g=True, b=True, a=False); al = node(m, unreal.MaterialExpressionComponentMask, -300, 150, r=False, g=False, b=False, a=True)
    ML.connect_material_expressions(cu, '', rgb, ''); ML.connect_material_expressions(cu, '', al, '')
    ML.connect_material_property(rgb, '', P.MP_EMISSIVE_COLOR); ML.connect_material_property(al, '', P.MP_OPACITY); done(m)
    res['mats'] = [EAL.does_asset_exist(f'/Game/Mat/{n}') for n in ('M_Flat', 'M_Glow', 'M_Sky', 'M_Corona')]

try:
    audio(); materials()
    if not EAL.does_asset_exist('/Game/Maps/L_Road'):
        s = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem); s.new_level('/Game/Maps/L_Road'); s.save_current_level()
    res['map'] = EAL.does_asset_exist('/Game/Maps/L_Road')
    res['ok'] = all(res['mats']) and res['map'] and res['Voice'][0] == res['Voice'][1] and res['Sfx'][0] == res['Sfx'][1]
except Exception as e:
    import traceback; res['error'] = traceback.format_exc()
os.makedirs(os.path.join(ROOT, 'Saved'), exist_ok=True)
open(os.path.join(ROOT, 'Saved', 'import_result.json'), 'w', encoding='utf-8').write(json.dumps(res, ensure_ascii=False))
