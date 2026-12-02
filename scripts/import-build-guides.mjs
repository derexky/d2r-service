/**
 * import-build-guides.mjs
 * Usage: node scripts/import-build-guides.mjs [--dry-run]
 *
 * 把 crawl-build-guides.mjs 抓到 data/build-guides/*.json 的攻略內容寫進 builds：
 *   - gear / skills / stats 沿用既有格式（gear 另附 loadout、base、stats 等完整欄位）
 *   - merc：傭兵裝備與靈氣；guide：文章各段落、技能說明與進階面板
 * 以 guide_url 對應 source='build-journal' 的流派。fetch-build-journal.mjs 會重建這批 builds，
 * 重跑它之後要再跑一次本腳本。
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SITE = 'https://d2r-build-journal.pages.dev';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'data/build-guides');
const DRY_RUN = process.argv.includes('--dry-run');
const J = JSON.stringify;
// 圖片存到 d2r-fe 自己服務，不再外連：網站改版時曾一次移除大量裝備圖
const FE_PUBLIC = path.resolve(ROOT, '../d2r-fe/public');
const LOCAL_IMG = '/assets/img/build-journal';
const toFetch = new Map();
const db = new Database(path.join(ROOT, 'd2r.sqlite'));
const byItem = db.prepare('SELECT image_path FROM items WHERE name_zh = ?').pluck();
const bySet = db.prepare(`SELECT b.image_path FROM set_members s JOIN base_items b ON b.id = s.baseItemId
  WHERE s.item_name_zh = ?`).pluck();
const byBase = db.prepare('SELECT image_path FROM base_items WHERE name_zh = ?').pluck();
// 戒指、護身符、咒符、珠寶不在 base_items，借用前端既有的通用圖
const MISC = {
  戒指: '/assets/img/ring1[1].gif', 護身符: '/assets/img/amu1[1].gif', 珠寶: '/assets/img/jewel01[1].gif',
  小型咒符: '/assets/img/smallcharm02[1].gif', 中型咒符: '/assets/img/largecharm01[1].gif',
  大型咒符: '/assets/img/charm_large_lblu.jpg', 特大咒符: '/assets/img/charm_large_lblu.jpg',
};
const PREFIX = /^(無形|特等的?|稀有|魔法|手工|升級|獨特|一般|野蠻人|施法者)/;

function img(g) {
  if (g.image?.startsWith('/')) { // blob: 是瀏覽器端產生的，抓不回來
    const local = LOCAL_IMG + g.image.replace(/^\/images/, '');
    toFetch.set(g.image, local);
    return local;
  }
  // 網站沒給圖：暗金照名稱、套裝照底材、其餘照底材名稱（去掉品質前綴）對到 DB 既有的圖
  let base = (g.base || g.name).split(' · ')[0];
  while (PREFIX.test(base)) base = base.replace(PREFIX, '');
  // items 有些 image_path 外連到同一站且已失效，只取本地圖
  return [byItem.get(g.name), bySet.get(g.name), byBase.get(base),
    MISC[Object.keys(MISC).find((k) => base.includes(k) || g.name.includes(k))]]
    .find((p) => p?.startsWith('/')) ?? null;
}

function toItem(g) {
  return {
    slot: g.slot,
    item_name_zh: g.name,
    socket: g.meta.find((m) => m.startsWith('鑲孔')) ?? '－',
    props: g.stats.map((s) => s.text).join(' ') || '－',
    loadout: g.loadout,
    weapon_set: g.weaponSet,
    base: g.base,
    quality: g.quality,
    image: img(g),
    meta: g.meta,
    stats: g.stats,
  };
}

function toRow(d) {
  const t = d.telemetry;
  return {
    url: d.url.replace(/\/?$/, '/'),
    gear: d.gear.map(toItem),
    skills: d.skills.map((tree) => `${tree.tree}：${tree.skills.map((s) => s.label).join('／')}`),
    stats: { ...t.attributes, ...t.rates, ...Object.fromEntries(Object.entries(t.resistances).map(([k, v]) => [`${k}抗`, v])) },
    merc: { gear: d.merc.gear.map(toItem), support: d.merc.support },
    guide: {
      hero: d.hero, bar: d.bar, logic: d.logic, field: d.field,
      sections: d.sections.map(({ key, text }) => ({ key, text })),
      skills: d.skills, character: d.character, crawled_at: d.crawledAt,
    },
  };
}

const rows = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'))
  .map((f) => toRow(JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))));

const allItems = rows.flatMap((r) => [...r.gear, ...r.merc.gear]);
const noImg = [...new Set(allItems.filter((g) => !g.image).map((g) => `${g.quality} ${g.item_name_zh}（${g.base}）`))];
console.log(`裝備圖 ${allItems.length - allItems.filter((g) => !g.image).length}/${allItems.length}，仍缺 ${noImg.length} 種${noImg.map((s) => `\n  ${s}`).join('')}`);

const find = db.prepare("SELECT id FROM builds WHERE source = 'build-journal' AND guide_url = ?");
const unmatched = rows.filter((r) => !find.get(r.url));
console.log(`攻略 ${rows.length} 篇，對不到 build 的 ${unmatched.length} 篇${unmatched.map((r) => `\n  ${r.url}`).join('')}`);
if (DRY_RUN) {
  console.log('--dry-run：未寫入 DB');
  process.exit(0);
}

for (const [src, local] of toFetch) {
  const file = path.join(FE_PUBLIC, local);
  if (fs.existsSync(file)) continue;
  const res = await fetch(SITE + src);
  if (!res.ok) { console.log(`下載失敗 ${res.status} ${src}`); continue; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}
console.log(`圖片 ${toFetch.size} 張已存於 ${path.join(FE_PUBLIC, LOCAL_IMG)}`);

const have = new Set(db.prepare('PRAGMA table_info(builds)').all().map((c) => c.name));
for (const c of ['merc', 'guide']) if (!have.has(c)) db.exec(`ALTER TABLE builds ADD COLUMN ${c} text`);

const upd = db.prepare(`UPDATE builds SET gear=?, skills=?, stats=?, merc=?, guide=?
  WHERE source = 'build-journal' AND guide_url = ?`);
const n = db.transaction(() => rows.reduce((sum, r) =>
  sum + upd.run(J(r.gear), J(r.skills), J(r.stats), J(r.merc), J(r.guide), r.url).changes, 0))();
console.log(`更新 ${n} 筆 builds`);
