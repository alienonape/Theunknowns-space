"""Assemble 3D Unknown floor hoverers (4 poses each) from the collection Glb_parts library."""
import sys, json
from pathlib import Path
sys.path.insert(0, '/workspace/alienonape/unknown_odk_2026-10-29/tools')
import assemble_token_glb as A
P = Path('/workspace/alienonape/unknown_odk_2026-10-29/Glb_parts')
OUT = Path('/workspace/unknowns_walkin/public/characters/unknowns3d'); OUT.mkdir(parents=True, exist_ok=True)
POSES = ['both_arms_up', 'wave_left', 'arms_down', 'wave_right']
# slug: (body, body_matter, hands, feet, eyes, mouth, shine)
V = {
 'unknown_1':        ('forest', '', 'magenta', 'match_body', 'magenta_glow', 'black_smile', 'pale_highlight'),  # token #1 traits
 'unk_var_1_cyan':   ('cyan', '', 'magenta', 'yellow_accents', 'magenta_glow', 'black_smile', 'pale_highlight'),
 'unk_var_2_gold':   ('yellow', 'gold', 'cyan', 'magenta_accents', 'cyan_lenses', 'black_smile', 'white_spark'),
 'unk_var_3_pink':   ('magenta', '', 'yellow', 'yellow_accents', 'white_hollow', 'black_smile', 'pale_highlight'),
 'unk_var_4_teal':   ('teal', '', 'yellow', 'match_body', 'white_hollow', 'magenta_smile', 'pale_highlight'),
 'unk_var_5_blue':   ('navy', '', 'yellow', 'cyan_accents', 'yellow_lenses', 'black_smile', 'pale_highlight'),
 'unk_var_6_silver': ('black_plate', 'silver', 'magenta', 'cyan_accents', 'cmy_split', 'black_smile', 'white_spark'),
 'unk_var_7_spring': ('process_green', '', 'cyan', 'yellow_accents', 'cyan_lenses', 'yellow_grin', 'white_spark'),
}
def f(n):
  p = P / f'{n}.glb'
  assert p.exists(), p
  return p
man = {}
for slug, (body, mat, hands, feet, eyes, mouth, shine) in V.items():
  man[slug] = []
  for pose in POSES:
    mt = f'__{mat}' if mat else ''
    hn = f'hands_match_body__body_{body}__{pose}' if hands == 'match_body' else f'hands_{hands}__{pose}'
    fn = f'feet_match_body__body_{body}__{pose}' if feet == 'match_body' else f'feet_{feet}__{pose}'
    parts = [f(f'body_{body}__{pose}{mt}'), f(hn), f(fn), f(f'eyes_{eyes}'), f(f'mouth_{mouth}'), f(f'shine_{shine}')]
    glb, _ = A.merge(parts)
    o = OUT / f'{slug}__{pose}.glb'; o.write_bytes(glb); man[slug].append(o.name)
    print(o.name, len(glb))
(OUT / 'manifest.json').write_text(json.dumps({'poses': POSES, 'unknowns': man}, indent=1))
