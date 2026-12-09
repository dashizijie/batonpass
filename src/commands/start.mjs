/**
 * baton start — 会话开场一条命令。
 *
 * 输出刻意压在 ~30 行内：它要在每个会话开头跑一次，长了就没人看。
 * 顺序按「接手需要知道的优先级」排：基线状态 → 活跃账本 → 模块路由 → 失效判定。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createStore } from '../baseline.mjs';
import { createParser, sections, indexRows } from '../docs.mjs';
import { heading, ICON, paint, grade, table } from '../ui.mjs';

/**
 * 「多久没复核」的提示阈值由 baton.json 的 staleDays 决定，默认 14 天。
 * 固定值没道理：日更的项目 7 天就该重看，季更的项目 30 天也正常。
 * 设太短会让大量文档挂上 ⏳，最后被当成背景噪音忽略。
 */
const staleDaysOf = (cfg) => Number(cfg.staleDays) || 14;

function snapshotAge(cfg, id) {
  if (cfg.baselineMode === 'git') return null;
  try {
    const p = path.join(cfg.baselineDirAbs, `${id}.tsv`);
    const head = fs.readFileSync(p, 'utf8').split('\n').slice(0, 8).join('\n');
    const m = head.match(/#\s*created\s+(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (!m) return null;
    const t = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00`).getTime();
    return Number.isFinite(t) ? Math.floor((Date.now() - t) / 86400000) : null;
  } catch { return null; }
}

function readIndex(cfg, which) {
  const p = path.join(cfg.root, 'docs', which, 'INDEX.md');
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
}

function activeAndPaused(cfg) {
  const text = readIndex(cfg, 'tasks');
  if (!text) return { active: [], paused: [] };
  const secs = sections(text);
  const pick = (kw) => indexRows(secs.find((s) => s.title.includes(kw)));
  return { active: pick('活跃'), paused: pick('挂起') };
}

function cardRoutes(cfg) {
  const text = readIndex(cfg, 'cards');
  if (!text) return [];
  const sec = sections(text).find((s) => s.title.includes('模块卡'));
  if (!sec) return [];
  const rows = [];
  for (const line of sec.body.filter((l) => l.startsWith('|'))) {
    const c = line.split('|').map((x) => x.trim());
    const card = (c[2] || '').replace(/`/g, '');
    if (!/\.md$/.test(card) || /INDEX|TEMPLATE/.test(card)) continue;
    rows.push({ name: c[1], card, keys: c[4] || '' });
  }
  return rows;
}

function codeVersion(cfg) {
  if (!cfg.versionFile) return '';
  try {
    const t = fs.readFileSync(path.join(cfg.root, cfg.versionFile), 'utf8');
    if (cfg.versionPattern) {
      const m = t.match(new RegExp(cfg.versionPattern));
      return m ? m.slice(1).filter(Boolean).join(' / ') : '（正则未命中）';
    }
    return t.trim().split('\n')[0].slice(0, 60);
  } catch { return `${cfg.versionFile} 未找到`; }
}

export function run(cfg, argv = {}) {
  const full = !!argv.full;
  const quiet = !!argv.quiet;
  const store = createStore(cfg);
  const { loadDocs } = createParser(cfg);
  const docs = loadDocs();

  const cur = store.describe();
  const dirty = cur ? store.diffSince(cur.id).filter((d) => !cfg.metaRe.test(d.path)) : [];

  const checks = docs.map((d) => {
    if (!d.refs.length) return { doc: d.rel, state: 'noref', refs: 0, hits: [] };
    const base = d.baseline;
    if (!base) return { doc: d.rel, state: 'unknown', refs: d.refs.length, hits: [] };
    if (!store.exists(base)) return { doc: d.rel, state: 'badref', base, refs: d.refs.length, hits: [] };
    const hits = store.diffSince(base).filter((x) => {
      const hitFn = (R) => (R.includes('/')
        ? x.path === R || x.path.endsWith('/' + R) || x.path.endsWith(R)
        : path.posix.basename(x.path) === R);
      return d.refs.some(hitFn);
    });
    const g = grade(hits, d.refs.length);
    return { doc: d.rel, base, refs: d.refs.length, hits, state: g.tier, real: g.real, added: g.added, ratio: g.ratio, age: snapshotAge(cfg, base) };
  });

  const { active, paused } = activeAndPaused(cfg);
  const cards = cardRoutes(cfg);
  const staleCount = checks.filter((x) => x.state === 'stale').length;

  if (!quiet) {
    console.log(heading(`${cfg.name} 开场检查`));
    if (!cur) {
      console.log(cfg.baselineMode === 'git'
        ? '基线：git 仓库还没有 commit → 先提交一次'
        : '基线：还没有快照 → 先跑 baton snapshot --new');
    } else {
      console.log(`基线 ${paint.bold(cur.id)}（${cur.extra || store.label}）   工作区：${dirty.length ? paint.yellow(`${dirty.length} 个未记录的代码变更`) : '干净'}`);
    }
    const ver = codeVersion(cfg);
    if (ver) console.log(`版本：${ver}`);

    console.log(`\n账本（活跃 ${active.length}${paused.length ? ` / 挂起 ${paused.length}` : ''}）：`);
    for (const t of active) console.log(`  ${t.file}  —  ${t.status}`);
    for (const t of paused) console.log(`  ⏸ ${t.file}  —  ${t.status}`);
    if (!active.length && !paused.length) console.log('  （空）');

    console.log('\n模块路由：');
    for (const c2 of cards) {
      const ks = c2.keys.split(' / ');
      console.log(`  ${c2.card.padEnd(22)} ←  ${ks.length > 6 ? `${ks.slice(0, 6).join(' / ')} …(+${ks.length - 6})` : c2.keys}`);
    }
    if (!cards.length) console.log('  （空）');
  }

  console.log('\n失效检查（codeBaseline → 现在；只算实质改动，新增文件不算）：');
  if (!checks.length) console.log('  无账本与卡片');
  const staleDays = staleDaysOf(cfg);
  const aged = checks.filter((x) => x.age != null && x.age >= staleDays)
    .sort((a, b) => b.age - a.age);
  const names = (x) => {
    const r = (x.real || []).slice(0, 3).map((h) => `${h.status} ${h.path}`).join('、');
    return (x.real || []).length > 3 ? `${r} 等 ${x.real.length} 个` : r;
  };
  const bucket = { ok: 0, minor: 0, quiet: 0 };
  for (const x of checks) {
    const label = x.doc;
    if (x.state === 'ok' || x.state === 'added') {
      bucket.ok++;
      if (full) console.log(`  ${ICON.ok} ${label}  基线 ${x.base}，${x.state === 'added' ? `仅 ${x.added} 个新增文件` : '实质改动 0'} → 可引用`);
    } else if (x.state === 'minor') {
      bucket.minor++;
      console.log(`  ${ICON.minor} ${label}  基线 ${x.base}，实质改动 ${x.real.length}/${x.refs}（${Math.round(x.ratio * 100)}%）：${names(x)} → 可先引用，动手前核对`);
    } else if (x.state === 'stale') {
      console.log(`  ${ICON.stale} ${label}  基线 ${x.base}，实质改动 ${x.real.length}/${x.refs}（${Math.round(x.ratio * 100)}%）：${names(x)} → 引用前必须复核`);
    } else if (x.state === 'badref') {
      console.log(`  ${ICON.unknown} ${label}  基线 ${x.base} 不存在 → 先建基线并回填`);
    } else if (x.state === 'unknown') {
      console.log(`  ${ICON.stale} ${label}  未记录 codeBaseline，但引用了 ${x.refs} 个文件 → 按过期处理`);
    } else {
      bucket.quiet++;
      if (full) console.log(`  ${ICON.skip} ${label}  未引用代码，无需判定`);
    }
  }
  if (!full) {
    const tail = [
      bucket.ok ? `${ICON.ok} ${bucket.ok} 份未受影响` : '',
      bucket.minor ? `${ICON.minor} ${bucket.minor} 份轻微改动` : '',
      bucket.quiet ? `${bucket.quiet} 份无需判定` : '',
    ].filter(Boolean).join('，');
    if (tail) console.log(`  ${tail}  （--full 逐份显示）`);
  }

  // 汇总成一行，而不是每份文档都挂一个 ⏳ —— 满屏图标会被当成背景噪音
  if (aged.length) {
    const worst = aged[0];
    console.log(`\n${ICON.aging} ${aged.length} 份基线超过 ${staleDays} 天未复核`
      + `（最久 ${worst.age} 天：${worst.doc}）`);
    console.log(paint.dim(`   内容未必错，但别当成刚验过。阈值改 baton.json 的 staleDays。`));
    if (full) for (const a of aged.slice(0, 8)) console.log(`   · ${a.doc}  ${a.age} 天`);
  }

  if (dirty.length) {
    console.log(`\n${ICON.info} 自 ${cur.id} 以来有 ${dirty.length} 个未记录的代码/资源变更：`);
    for (const f of dirty.slice(0, 6)) console.log(`   ${f.status} ${f.path}`);
    if (dirty.length > 6) console.log(`   … 另 ${dirty.length - 6} 个`);
    console.log(cfg.baselineMode === 'git'
      ? '   → 复核完文档后把 codeBaseline 改成新的 commit sha'
      : '   → 复核完文档后跑 baton snapshot --new');
  }

  console.log('\n下一步：命中模块读该卡「30 秒接手」；继续任务读账本「续接区」。'
    + `\n   ${ICON.stale} 必须先复核；${ICON.minor} 可先引用但动手前核对；${ICON.aging} 表示基线久未复核（内容未必错，但别当刚验过）。`);

  return staleCount || dirty.length ? 2 : 0;
}
