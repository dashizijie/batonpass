/**
 * baton compact — 超长账本的机械治理。
 *
 * 问题：一份账本跑到后期，续接区里会堆几十轮迭代记录，单字段几千字。
 * 新会话读不完，等于没有续接区。
 *
 * 做法：只做机器能确定的那部分——把带明确轮次标记（vNN + 日期/用户原话）的段落
 * 判为「历史」，移到 `## 迭代日志`；含「现行 / 当前 / 仍按」的段落保留。
 * **默认只出提案，必须 --apply 才动手，动手前自动备份。**
 *
 * 不做的事：判断「这条结论现在还对不对」。那需要人读。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sections, handoffFields, plainLen, readDoc } from '../docs.mjs';
import { ICON, paint } from '../ui.mjs';
import { LIMITS } from './lint.mjs';

/** 「这段是现在的有效状态」信号词：出现就别移 */
const CURRENT_HINT = /现行|当前以|现已|最终定|仍按|现在用|保持为/;

/**
 * 加粗标题里带日期 = 一条改动记录。三种常见写法都认：
 *   `**v45（2026-12-08）…**`        —— 版本号 + 日期
 *   `**「恭喜获得」弹窗改挂 Canvas（2026-12-08 11:36，用户拍板）**` —— 中文标题 + 日期
 *   `**商城去掉灰色遮罩（2026-12-08 10:56）**`
 */
const DATED_TITLE = /\*\*[^*\n]{2,60}（20\d\d-\d\d-\d\d/;

/** 切分点：句读之后，遇到 `**vNN` 或「加粗标题含日期」就断开 */
const PIECE_SPLIT = /(?<=[；;。\s])(?=\*\*(?:v\d{2}\b|[^*\n]{2,60}（20\d\d-\d\d-\d\d))/;

/** 太短的碎片通常是上一段被切断的括号/半句，合并到下一段 */
const MIN_PIECE = 24;

/**
 * 安全阀：一个字段如果几乎全被判为历史，只能是规则失灵，不许自动改。
 * 例：把现状写成「v11 做了什么；v14 做了什么……」的字段，机械规则会想整段搬走，
 * 搬完续接区就空了。这种字段只能出清单让人重写。
 */
const KEEP_FLOOR = 100;      // 至少留这么多字
const KEEP_RATIO_MIN = 0.1;  // 或至少留 10%

const ts = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/**
 * 切段分两步，都是为了少误切：
 *  1. 先按「编号条目」切（`1. ` / `2. ` 开头）—— 那是独立的结论，不该被并进上一轮
 *  2. 每块内再按**加粗的**轮次标记 `**vNN` 切 —— 句中引用（`与 v50（…）叠加`）不带加粗，不切
 */
function splitByRounds(text) {
  const chunks = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if (/^\s*\d+\.\s/.test(line)) {
      if (cur.trim()) chunks.push(cur);
      cur = line;
    } else {
      cur += `\n${line}`;
    }
  }
  if (cur.trim()) chunks.push(cur);

  const out = [];
  let carry = '';
  for (const chunk of chunks) {
    for (const p of chunk.split(PIECE_SPLIT)) {
      const t = p.trim();
      if (!t) continue;
      if (carry) { out.push(carry + t); carry = ''; continue; }
      if (plainLen(t) < MIN_PIECE && !/[。；;：:）)]$/.test(t)) carry = t;
      else out.push(t);
    }
  }
  if (carry) {
    if (out.length) out[out.length - 1] += carry;
    else out.push(carry);
  }
  return out;
}

/** 判断一段是历史还是现行 */
function classify(piece) {
  // 加粗标题里带日期 —— 无论放在哪，都是在记录一次改动
  if (DATED_TITLE.test(piece) && !CURRENT_HINT.test(piece.slice(0, 120))) return 'history';
  // 编号条目（`1. ` `2. `）= 结论列表的一项，正文里提到 vNN 只是引用，不改性质
  if (/^\s*\d+\.\s/.test(piece)) return 'current';
  // 没有加粗轮次标记 = 原本的结论陈述（句中裸写 v50 是引用）
  if (!/\*\*v\d{2}/.test(piece)) return 'current';
  if (CURRENT_HINT.test(piece)) return 'current';   // 标了「现行」之类
  return 'history';
}

/** 把一段压成迭代日志的一行：取到第一个句号/分号，太长就截断 */
function toLogLine(piece) {
  const one = piece.replace(/\s*\n+\s*/g, ' ').replace(/^\*\*|\*\*$/g, '').trim();
  const cut = one.search(/[。；;]/);
  const body = cut > 0 ? one.slice(0, cut) : one;
  return body.length > 160 ? `${body.slice(0, 160)}…` : body;
}

export function run(cfg, argv = {}) {
  const file = argv._[0];
  const apply = !!argv.apply;
  if (!file) {
    console.error('用法：baton compact <账本文件名> [--apply]');
    console.error('  默认只打印提案，不动文件。加 --apply 才真正执行（会先备份）。');
    return 1;
  }

  const abs = path.join(cfg.root, 'docs/tasks', file);
  if (!fs.existsSync(abs)) { console.error(`账本不存在：docs/tasks/${file}`); return 1; }

  const text = readDoc(abs);
  const secs = sections(text);
  const hi = secs.findIndex((s) => s.title.includes('续接区'));
  if (hi < 0) { console.error('该账本没有「## 续接区」'); return 1; }
  const handoff = secs[hi];

  // 逐字段找超长的（「已作废」不处理：它本来就该长，且是历史归档）
  const targets = [];
  const refused = [];
  for (const fd of handoffFields(handoff.body)) {
    if (/已作废/.test(fd.name)) continue;
    const n = plainLen(fd.text);
    if (n <= LIMITS.fieldChars) continue;
    const pieces = splitByRounds(fd.text);
    const hist = [];
    const keep = [];
    for (const p of pieces) (classify(p) === 'history' ? hist : keep).push(p);

    // 「上次更新」语义上只有一行时间戳，超出的部分一律是变更历史——这条不用猜
    let normalized = false;
    if (/上次更新|最后更新/.test(fd.name)) {
      const m = fd.text.match(/^\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?:\s+\d{2}:\d{2})?)/);
      if (m) {
        const rest = fd.text.slice(m[0].length).replace(/^[\s／/、]+/, '');
        hist.length = 0;
        keep.length = 0;
        keep.push(m[1]);
        if (rest.trim()) hist.push(rest.trim());
        normalized = true;
      }
    }

    const keepLen = keep.reduce((a, p) => a + plainLen(p), 0);

    // 情况一：一个历史段都切不出来 → 说明这字段根本没用 `**vNN**` 标记轮次，
    // 规则无从下手。用宽松规则再切一遍，仅用于给出一份「历史清单」供人参考。
    if (!hist.length) {
      const loose = fd.text
        .split(/(?=(?:\*\*)?v\d{2}(?=[（(，,\s*：:]|\*\*))/)
        .map((s) => s.trim())
        .filter(Boolean);
      refused.push({ name: fd.name, n, hist: loose, keepLen: n, reason: 'no-rounds' });
      continue;
    }

    // 情况二：切出来了，但剩下的不够（安全阀）——规则会把这个字段掏空
    if (!normalized && (keepLen < KEEP_FLOOR || keepLen / n < KEEP_RATIO_MIN)) {
      refused.push({ name: fd.name, n, hist, keepLen, reason: 'too-little-keep' });
      continue;
    }
    targets.push({ name: fd.name, n, hist, keep });
  }

  if (!targets.length && !refused.length) {
    console.log(`${ICON.ok} 没有超长字段（上限 ${LIMITS.fieldChars} 字），无需治理。`);
    return 0;
  }

  // ---- 出提案 ----
  console.log(`== compact：${file} ==\n`);

  for (const r of refused) {
    console.log(`${paint.yellow(`「${r.name}」`)} ${r.n} 字 → ${ICON.stale} **拒绝自动处理**`);
    if (r.reason === 'no-rounds') {
      console.log(`   原因：这个字段里没有 \`**vNN**\` 形式的轮次标记，机器无从判断哪段是历史。`);
      console.log(`   这种字段通常是把现状写成了「v11 做了什么；v14 做了什么……」—— 只能人做一次重写：`);
      console.log(`   读完下面这些轮次，用 400 字写出「现在是什么」，其余迁进「## 迭代日志」。`);
    } else {
      console.log(`   原因：按轮次切分后只剩 ${r.keepLen} 字，说明这个字段是用「vNN 做了什么；vNN 做了什么……」`);
      console.log(`   的方式在描述现状，机械规则会把它整段搬走 —— 搬完续接区就空了。`);
      console.log(`   这种字段只能人重写：读一遍下面这些轮次，写出「现在是什么」，历史进迭代日志。`);
    }
    if (r.hist.length) {
      console.log(`   其中带轮次标记的 ${r.hist.length} 段：`);
      for (const p of r.hist.slice(0, 8)) console.log(`     - [${plainLen(p)}字] ${toLogLine(p).slice(0, 84)}`);
      if (r.hist.length > 8) console.log(`     … 另 ${r.hist.length - 8} 段`);
    }
    console.log('');
  }

  let totalMove = 0;
  let totalKeep = 0;
  for (const t of targets) {
    const mv = t.hist.reduce((a, p) => a + plainLen(p), 0);
    const kp = t.keep.reduce((a, p) => a + plainLen(p), 0);
    totalMove += mv;
    totalKeep += kp;
    console.log(`${paint.bold(`「${t.name}」`)} ${t.n} 字 → 保留 ${kp} / 移到迭代日志 ${mv}`);

    if (t.hist.length) {
      console.log(`  ${ICON.info} 拟移走 ${t.hist.length} 段：`);
      for (const p of t.hist) console.log(`     - [${plainLen(p)}字] ${toLogLine(p).slice(0, 90)}`);
    }
    if (t.keep.length) {
      console.log(`  ✅ 拟保留 ${t.keep.length} 段：`);
      for (const p of t.keep) console.log(`     - [${plainLen(p)}字] ${p.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
    console.log('');
  }

  const sum = totalKeep + totalMove;
  console.log(`合计：保留 ${totalKeep} 字，移走 ${totalMove} 字${sum ? `（占比 ${Math.round((totalMove / sum) * 100)}%）` : ''}`);
  console.log(`移走后续接区约 ${plainLen(handoff.body.join('\n')) - totalMove} 字。\n`);

  if (!apply) {
    console.log(`${ICON.info} 这是提案，没有改动文件。确认无误后加 --apply 执行。`);
    console.log('   注意：机器只判断「这段带轮次标记、没标现行」，不判断结论对不对。\n');
    return 0;
  }

  // ---- 执行 ----
  const backupDir = path.join(cfg.root, '.baton/backup');
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = path.join(backupDir, `${file}.${ts()}.md`);
  fs.writeFileSync(backup, text, 'utf8');

  // 重写续接区
  const lines = text.split('\n');
  const secStart = lines.findIndex((l) => /^##\s+.*续接区/.test(l));
  const nextSec = lines.findIndex((l, i) => i > secStart && /^##\s+/.test(l));
  const secEnd = nextSec < 0 ? lines.length : nextSec;

  const newBody = [];
  let inField = false;
  let skipField = null;
  const moved = [];

  for (const line of handoff.body) {
    const m = line.match(/^-\s*(.{1,30}?)\s*[:：]\s*(.*)$/);
    if (m) {
      const name = m[1].replace(/\*/g, '').trim();
      const t = targets.find((x) => x.name === name);
      inField = !!t;
      skipField = t || null;
      if (t) {
        // 只保留 keep 部分，用「；」扁平化，避免又变成超长单段
        const kept = t.keep.map((p) => p.replace(/\s*\n+\s*/g, ' ').trim());
        newBody.push(`- ${m[1]}：${kept.join(' ')}`);
      } else {
        newBody.push(line);
      }
      continue;
    }
    if (inField && skipField) {
      if (/^\s*$/.test(line)) inField = false;
      continue;   // 超长字段的续行一律丢弃（内容已进 moved）
    }
    newBody.push(line);
  }
  for (const t of targets) for (const p of t.hist) moved.push(toLogLine(p));

  // 把移走的内容写进「## 迭代日志」
  let out = [
    ...lines.slice(0, secStart + 1),
    '',
    ...newBody,
    ...lines.slice(secEnd),
  ].join('\n');

  const stamp = new Date();
  const day = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')}`;
  const logLines = moved.map((l) => `- ${l}`);
  if (/^##\s+迭代日志/m.test(out)) {
    out = out.replace(/^(##\s+迭代日志[^\n]*\n)/m, `$1\n${logLines.join('\n')}\n`);
  } else {
    out = `${out.trimEnd()}\n\n## 迭代日志\n\n> compact ${day} 从续接区机械迁出，按原顺序排列。\n\n${logLines.join('\n')}\n`;
  }

  fs.writeFileSync(abs, out, 'utf8');

  console.log(`${ICON.ok} 已写入 ${file}`);
  console.log(`   备份：${path.relative(cfg.root, backup)}`);
  console.log(`   移走 ${moved.length} 段 → 「## 迭代日志」`);
  console.log(`   续接区现在约 ${plainLen(handoff.body.join('\n')) - totalMove} 字`);
  console.log(`\n   ${paint.dim('下一步：baton lint 看是否还有别的超长字段；人扫一遍续接区，把机器误判的补回去（备份里有原文）。')}`);
  return 0;
}
