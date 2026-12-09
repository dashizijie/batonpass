/**
 * 输出与判定等级。
 *
 * 三个等级贯穿所有命令，含义固定：
 *   ok     可以直接用
 *   minor  可以先用，但动手前核对该条
 *   stale  必须复核后才能引用
 *
 * 颜色只在 TTY 且未设 NO_COLOR 时启用（管道输出保持纯文本，便于 grep / CI）。
 */

const TTY = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (TTY ? `\u001b[${code}m${s}\u001b[0m` : String(s));

export const paint = {
  dim: c('2'),
  red: c('31'),
  green: c('32'),
  yellow: c('33'),
  blue: c('36'),
  bold: c('1'),
};

export const ICON = { ok: '✅', minor: '🟡', stale: '⚠️', skip: '–', info: 'ℹ️', bad: '❌', unknown: '❓', aging: '⏳' };

/**
 * 分级阈值。
 *
 * 只改了 1 个文件 → 扫一眼就行；
 * 改了 2~3 个但覆盖面低（≤30%）→ 大体还准；
 * 其余（文件多、或比例高）→ 必须复核。
 *
 * 为什么不能只看比例：一张小卡只引用 2 个文件、全都被改，比例 100% 但工作量仍很小；
 * 反过来一份文档引用 55 个文件、改了 13 个，比例只有 24% 却真的需要重看。
 * 所以「绝对数量」和「比例」必须合起来判。
 */
export const LIGHT_HITS = 1;
export const LIGHT_HITS_MAX = 3;
export const LIGHT_RATIO = 0.3;

export function grade(hits, refCount) {
  const real = hits.filter((h) => h.status !== 'A');
  const added = hits.length - real.length;
  const ratio = refCount ? real.length / refCount : 0;
  if (!real.length) return { tier: added ? 'added' : 'ok', real, added, ratio };
  if (real.length <= LIGHT_HITS) return { tier: 'minor', real, added, ratio };
  if (real.length <= LIGHT_HITS_MAX && ratio <= LIGHT_RATIO) return { tier: 'minor', real, added, ratio };
  return { tier: 'stale', real, added, ratio };
}

export function heading(text) {
  return paint.bold(`== ${text} ==`);
}

/** 表格化输出（列宽按内容自适应，纯文本，便于重定向） */
export function table(rows, headers) {
  if (!rows.length) return '';
  const all = headers ? [headers, ...rows] : rows;
  const widths = all[0].map((_, i) => Math.max(...all.map((r) => String(r[i] ?? '').length)));
  return all.map((r) => r.map((cell, i) => String(cell ?? '').padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}
