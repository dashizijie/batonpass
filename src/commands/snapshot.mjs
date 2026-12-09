/**
 * ctxkit snapshot / affected — 基线与影响面。
 *
 * git 模式与 snapshot 模式对外表现一致：
 *   ctxkit snapshot          看现状
 *   ctxkit snapshot --new    建基线（git 模式只提示当前 sha）
 *   ctxkit snapshot --list   列基线
 *   ctxkit snapshot --prune  清旧快照（git 模式无效）
 *   ctxkit affected          本次变更影响哪些文档
 */
import path from 'node:path';
import { createStore } from '../baseline.mjs';
import { createParser } from '../docs.mjs';
import { ICON } from '../ui.mjs';

const bump = (arr) => {
  const c = { A: 0, M: 0, D: 0 };
  for (const d of arr) c[d.status] = (c[d.status] || 0) + 1;
  return `+${c.A} 新增 / ~${c.M} 修改 / -${c.D} 删除`;
};

export function snapshot(cfg, argv = {}) {
  const store = createStore(cfg);
  const cur = store.describe();

  if (argv.list) {
    const ids = store.list();
    if (!ids.length) { console.log('（无基线）'); return 0; }
    const { loadDocs } = createParser(cfg);
    const used = new Set(loadDocs().map((d) => d.baseline).filter(Boolean));
    console.log('id\t是否被引用');
    for (const id of ids) console.log(`${id}\t${used.has(id) ? '是' : '-'}`);
    return 0;
  }

  if (argv.prune) {
    if (store.mode === 'git') { console.log('git 模式下无需清理：基线就是 commit 历史。'); return 0; }
    const { dropped, kept } = store.prune(Number(argv.keep) || 5);
    if (!dropped.length) console.log('无需清理：所有快照都在保留范围内。');
    else {
      for (const id of dropped) console.log(`已删除 ${id}`);
      console.log(`保留：${kept.join(', ')}`);
    }
    return 0;
  }

  if (argv.new) {
    const prev = cur?.id;
    if (prev) {
      const diff = store.diffSince(prev).filter((d) => !cfg.metaRe.test(d.path));
      if (!diff.length && !argv.force) {
        console.log(`${ICON.info} 与 ${prev} 相比没有代码/资源变更（只改了文档或配置），不新建基线。`);
        console.log('   确需新建请加 --force。');
        return 0;
      }
    }
    const r = store.create(argv.note || '');
    if (r.noop) {
      console.log(`${ICON.ok} 当前基线：${r.id}（${r.count} 个文件）`);
      console.log(`   ${r.hint}`);
      return 0;
    }
    console.log(`${ICON.ok} 已生成快照 ${r.id}：${r.count} 个文件`);
    console.log(`   路径：${cfg.baselineDir}/${r.id}.tsv`);
    console.log(`   下一步：把已复核的账本/卡片的 codeBaseline 改成 ${r.id}，随代码一起提交。`);
    const { dropped } = store.prune(Number(argv.keep) || 5);
    if (dropped.length) console.log(`   🧹 已自动清理 ${dropped.length} 份无人引用的旧快照`);
    return 0;
  }

  // 现状
  console.log(`== 基线（${store.label}）==`);
  if (!cur) {
    console.log(store.mode === 'git' ? '  仓库还没有 commit。' : '  还没有快照 → ctxkit snapshot --new');
    return 0;
  }
  console.log(`  当前 ${cur.id}${cur.extra ? `（${cur.extra}）` : ''}`);
  const diff = store.diffSince(cur.id);
  if (!diff.length) { console.log('  工作区与基线一致。'); return 0; }
  console.log(`  工作区相对 ${cur.id}：${bump(diff)}（共 ${diff.length}）`);
  for (const d of diff.slice(0, 8)) console.log(`    ${d.status} ${d.path}`);
  if (diff.length > 8) console.log(`    … 另 ${diff.length - 8} 个`);
  console.log('  想看影响哪些文档：ctxkit affected');
  return 0;
}

export function affected(cfg) {
  const store = createStore(cfg);
  const cur = store.describe();
  if (!cur) { console.log('还没有基线，无法计算影响面。'); return 1; }

  const diff = store.diffSince(cur.id).filter((d) => !cfg.metaRe.test(d.path));
  const { loadDocs } = createParser(cfg);
  const docs = loadDocs();

  if (!diff.length) { console.log(`${ICON.ok} 工作区与基线一致，没有文档受影响。`); return 0; }

  const changed = new Set(diff.map((d) => d.path));
  const basenames = new Set(diff.map((d) => path.posix.basename(d.path)));

  console.log(`== 影响面（相对 ${cur.id}，${diff.length} 个文件变更）==\n`);
  const rows = [];
  for (const d of docs) {
    const hitRefs = d.refs.filter((R) => (R.includes('/')
      ? [...changed].some((F) => F === R || F.endsWith('/' + R))
      : basenames.has(R)));
    if (hitRefs.length) rows.push({ doc: d.rel, refs: hitRefs, total: d.refs.length });
  }
  if (!rows.length) {
    console.log('没有文档引用了被改动的文件 → 无需复核。');
    return 0;
  }
  rows.sort((a, b) => b.refs.length - a.refs.length);
  for (const r of rows) {
    console.log(`${ICON.stale} ${r.doc}  命中 ${r.refs.length}/${r.total}`);
    for (const f of r.refs.slice(0, 6)) console.log(`     - ${f}`);
    if (r.refs.length > 6) console.log(`     … 另 ${r.refs.length - 6} 个`);
  }
  console.log(`\n共 ${rows.length} 份文档需要看一眼。`);
  return 0;
}
