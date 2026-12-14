"""
Repair item_stats rows where an attribute was mistaken for a same-named paladin aura
(力量 = Might, 活力 = Vigor), which put "+20 力量" / "+15 精力" under 個人技能等級 with a
skill_id. Real skill rows (d2data property
'skill') are left alone. Safe to re-run.

Usage: python3 scripts/fix_attribute_skill_links.py [--dry-run]
"""
import json
import sqlite3
import sys

DB_PATH = 'd2r.sqlite'
D2DATA = 'data/d2data/'
# aura name_en -> (attribute stat_def label_zh, game property code)
COLLISIONS = {'Might': ('力量', 'str'), 'Vigor': ('精力', 'enr')}


def fmt(v):
    return str(int(v)) if v == int(v) else str(v)


def main():
    dry = '--dry-run' in sys.argv
    eng = json.load(open(D2DATA + 'localestrings-eng.json'))
    uniques = {eng.get(x['index'], x['index']).lower(): x
               for x in json.load(open(D2DATA + 'uniqueitems.json')).values() if x.get('index')}

    db = sqlite3.connect(DB_PATH)
    defs = {label: i for i, label in db.execute(
        "SELECT id, label_zh FROM stat_defs WHERE value_type = 'flat' AND label_zh IN (?, ?)",
        [v[0] for v in COLLISIONS.values()])}
    rows = db.execute(
        "SELECT s.id, i.id, i.name_en, k.name_en, k.name_zh, s.value_min, s.value_max"
        " FROM item_stats s JOIN items i ON i.id = s.itemId JOIN skills k ON k.id = s.skill_id"
        " JOIN stat_defs d ON d.id = s.statDefId"
        " WHERE d.label_zh = '個人技能等級' AND k.name_en IN (%s)" % ','.join('?' * len(COLLISIONS)),
        list(COLLISIONS)).fetchall()

    fixes, problems = [], []
    for stat_id, item_id, item, aura, aura_zh, lo, hi in rows:
        label, code = COLLISIONS[aura]
        x = uniques.get((item or '').lower())
        codes = {x[f'prop{i}'] for i in range(1, 13)
                 if x and x.get(f'prop{i}') and {x.get(f'min{i}'), x.get(f'max{i}')} == {lo, hi}}
        if 'skill' in codes and code not in codes:
            continue  # a genuine "+N to <aura>" skill bonus
        if code not in codes:
            problems.append(f'{item}: d2data has no {code} {fmt(lo)} (codes {sorted(codes)}); fixed per original text')
        fixes.append((defs[label], stat_id))

    print(f'{len(fixes)} item_stats rows to fix')
    for p in problems:
        print('  !', p)
    if dry:
        return
    with db:
        db.executemany('UPDATE item_stats SET statDefId = ?, skill_id = NULL WHERE id = ?', fixes)


if __name__ == '__main__':
    main()
