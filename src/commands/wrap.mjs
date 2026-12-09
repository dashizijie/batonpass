/**
 * ctxkit wrap — 收尾自检。
 *
 * 存在理由：开场（start）是一行命令所以被遵守；收尾全是「必须做」的自觉条款，
 * 执行率最低。这里把能机械判定的部分挑出来，最后一次告诉你会话能不能交付。
 */
import fs from 'node:fs';
import path from 'node:path';
import { run as runLint } from './lint.mjs';
import { run as runAnchor } from './anchor.mjs';
import { sections, field, readDoc } from '../docs.mjs';
import { ICON } from '../ui.mjs';

const EMPTY_NEXT = /^(|待定|待补充|待确认|无|—|-|todo|tbd|继续推进|继续跟进|看情况)$/i;

const pad2 = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

/** 账本登记在哪张表 */
function indexSectionOf(root, file) {
  const p = path.join(root, 'docs/tasks/INDEX.md');
  if (!fs.existsSync(p)) return null;
  let sec = null;
  for (const line of readDoc(p).split('\n')) {
    if (/^##\s/.test(line)) { sec = line.replace(/^##\s+/, '').trim(); continue; }
    if (sec && line.startsWith('| `') && line.includes('`' + file + '`')) return sec;
  }
  return null;
}

/** 静默跑一个命令，捕获退出码（stdout 由调用方决定是否展示） */
function capture(fn) {
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  let code = 0;
  try { code = fn() || 0; } finally { console.log = log; }
  return { code, out: out.join('\n') };
}

export function run(cfg, argv = {}) {
  const file = argv._[0];
  const blockers = [];
  const notes = [];

  console.log('== 收尾自检（wrap）==');

  const lint = capture(() => runLint(cfg, { quiet: false }));
  const anchor = capture(() => runAnchor(cfg, { quiet: false }));
  for (const [name, r] of [['lint', lint], ['anchor', anchor]]) {
    const mErr = r.out.match(/error (\d+) 项/);
    const mWarn = r.out.match(/warn (\d+) 项/);
    const tag = r.code === 0 ? ICON.ok : ICON.bad;
    console.log(`${tag} ${name.padEnd(8)} error ${mErr ? mErr[1] : (r.code === 0 ? 0 : '?')} / warn ${mWarn ? mWarn[1] : '-'}`);
    if (r.code !== 0) {
      blockers.push(`${name} 未通过`);
      for (const l of r.out.split('\n').filter((x) => /^\s+\[E\d+\]|必须修|行号越界|符号不存在|JSON 路径不存在/.test(x)).slice(0, 8)) {
        console.log(`     ${l.trim()}`);
      }
    }
  }

  if (!file) {
    console.log('\n（未指定账本 → 跳过续接区检查。用法：ctxkit wrap <账本文件名>）');
  } else if (!fs.existsSync(path.join(cfg.root, 'docs/tasks', file))) {
    blockers.push(`账本不存在：docs/tasks/${file}`);
  } else {
    console.log(`\n账本 ${file}：`);
    const text = readDoc(path.join(cfg.root, 'docs/tasks', file));
    const where = indexSectionOf(cfg.root, file);

    if (!where) blockers.push('未在 docs/tasks/INDEX.md 任何表中登记 → start 看不到它');
    else console.log(`  ${ICON.ok} 已登记 INDEX（${where}）`);

    const handoff = sections(text).find((s) => s.title.includes('续接区'));
    if (!handoff) blockers.push('缺「## 续接区」');
    else {
      const updated = field(handoff.body, '上次更新');
      if (!updated) blockers.push('续接区缺「上次更新」');
      else if (!updated.startsWith(today())) {
        blockers.push(`续接区「上次更新」= ${updated}，不是今天（${today()}）→ 本次会话没更新续接区`);
      } else console.log(`  ${ICON.ok} 续接区已更新（${updated}）`);

      const next = field(handoff.body, '下一步第一个动作');
      if (!next || EMPTY_NEXT.test(next.replace(/`/g, '').replace(/\*\*/g, '').trim())) {
        blockers.push('「下一步第一个动作」为空或空话 → 要具体到 文件+动作');
      } else console.log(`  ${ICON.ok} 下一步第一个动作已填`);

      const stage = (field(handoff.body, '当前阶段') || '').match(/D[0-7]/);
      if (stage && stage[0] === 'D7' && where === '活跃任务') {
        notes.push('状态已 D7 但仍挂在「活跃任务」→ 若无需跟进请移到「已完成」');
      }
    }

    const card = field(text.split('\n'), '关联模块卡');
    const cm = (card || '').match(/(?:docs\/cards\/)?([^\s`/]+\.md)/);
    if (cm) {
      const cp = path.join(cfg.root, 'docs/cards', cm[1]);
      if (!fs.existsSync(cp)) blockers.push(`关联模块卡不存在：docs/cards/${cm[1]}`);
      else console.log(`  ${ICON.ok} 关联模块卡存在（${cm[1]}）`);
    }
  }

  console.log('');
  if (notes.length) {
    console.log(`${ICON.info} ${notes.length} 条提示：`);
    for (const n of notes) console.log(`   - ${n}`);
  }
  if (blockers.length) {
    console.log(`${ICON.bad} 还有 ${blockers.length} 项未完成，现在不能交付：`);
    for (const b of blockers) console.log(`   - ${b}`);
    return 1;
  }
  console.log(`${ICON.ok} 收尾检查通过，可以交付。`);
  return 0;
}
