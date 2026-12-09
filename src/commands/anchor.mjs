/**
 * ctxkit anchor — 文档锚点体检。
 *
 * 解决的问题：代码一改，文档里的行号就漂了；而人工不可能逐个点开核对。
 *
 * 判定分级（宁可漏报也不要误报，误报会让人彻底不看这个命令）：
 *   error  行号越界 / 符号不存在 / JSON 路径不存在 / 文件不可读 / 基线不存在
 *   warn   引用歧义 / 符号行号偏移 > 40 行 / 路径在索引里找不到
 *   skip   引擎或第三方路径（project.config.json 的 externalPrefixes）
 */
import fs from 'node:fs';
import path from 'node:path';
import { createStore } from '../baseline.mjs';
import { createParser } from '../docs.mjs';
import { listCodeFiles, readText } from '../files.mjs';
import { ICON } from '../ui.mjs';

const TOL = 1;           // 行数口径差：加末尾换行后 split 比 wc -l 多 1
const SHIFT_WARN = 40;   // 符号行号偏移多少行才提示

/** 文档自述「此处已失效」时不报错（典型：故意保留旧行号的历史事实卡） */
const DEAD_HINT = /不存在|失效|漂移|作废|已改|已删|仅\s*\d+\s*行|已无|找不到|当前[^。；|]{0,12}?\d+\s*行/;

/** 裸 basename 找不到时，靠行内线索判断是不是在说引擎/第三方 */
const ENGINE_LINE_RE = /cocos|engine|引擎|vendor|node_modules|第三方|官方源码/i;

/**
 * JSON 的 `#a.b.c` 必须按层级解析：按「整串字符串是否出现」永远匹配不到。
 * 数组视作「任一元素命中」—— 文档表达的是「这里有这个配置」，不是精确下标。
 */
function jsonHasPath(v, segs) {
  if (!segs.length) return true;
  if (Array.isArray(v)) return v.some((x) => jsonHasPath(x, segs));
  if (v === null || typeof v !== 'object') return false;
  const [head, ...rest] = segs;
  if (!Object.prototype.hasOwnProperty.call(v, head)) return false;
  return jsonHasPath(v[head], rest);
}

/**
 * 找符号所在行（1-based，找不到 -1）。
 * 点分路径（`GUILIN.spans`、`Enum.Item`) 是对象字面量属性，整串不会出现在源码里，
 * 必须退回末段标识符再查一次。
 */
function findSymbol(lines, bare) {
  const test = (s) => {
    const esc = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^A-Za-z0-9_])${esc}([^A-Za-z0-9_]|$)`);
    return lines.findIndex((l) => re.test(l));
  };
  let i = test(bare);
  if (i < 0 && bare.includes('.')) {
    const leaf = bare.split('.').pop();
    if (leaf && leaf !== bare) i = test(leaf);
  }
  return i;
}

export function run(cfg, argv = {}) {
  const quiet = !!argv.quiet;
  const debug = !!argv.debug;
  const store = createStore(cfg);
  const { loadDocs } = createParser(cfg);
  const files = listCodeFiles(cfg);
  const byBase = new Map();
  for (const f of files) {
    const b = path.posix.basename(f);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(f);
  }

  const extRe = new RegExp(
    `(^|/)(${(cfg.externalPrefixes || []).map((s) => s.replace(/\/$/, '')).filter(Boolean)
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})/`,
    'i',
  );
  const isExternal = (raw) => extRe.test(raw);

  const errors = [];
  const warns = [];
  const skips = [];
  const dead = [];
  let totalAnchors = 0;
  const seen = new Set();
  const lineCache = new Map();
  const srcCache = new Map();

  const linesOf = (rel) => {
    if (!lineCache.has(rel)) {
      const t = readText(cfg, rel);
      lineCache.set(rel, t == null ? null : t.split('\n'));
    }
    return lineCache.get(rel);
  };

  const resolveFile = (raw) => {
    if (files.includes(raw)) return { rel: raw };
    if (fs.existsSync(path.join(cfg.root, raw))) return { rel: raw };
    const base = path.posix.basename(raw);
    const cands = byBase.get(base) || [];
    if (cands.length === 1) return { rel: cands[0] };
    if (cands.length === 0) return { rel: null, why: '索引中无同名文件' };
    const suffix = raw.replace(/^\.\//, '');
    const exact = cands.find((c) => c === suffix || c.endsWith('/' + suffix));
    if (exact) return { rel: exact };
    const tail = cands.filter((c) => c.endsWith(suffix));
    if (tail.length === 1) return { rel: tail[0] };
    return { rel: null, why: `文件重名（${cands.length} 个候选）：${cands.slice(0, 4).join(' / ')}` };
  };

  for (const doc of loadDocs()) {
    const { FILE_RE, ANCHOR_RE } = createParser(cfg);
    // 锚点 = 路径 + 可选行号/符号。只写文件名的引用不算锚点（由 start 的 refs 管）。
    // 关键：扩展名必须按长度降序排列。否则 `js` 会抢先吃掉 `settings.json` 的前两个字符，
    // 把锚点截成 `settings.js` + 残余 `on#xxx`，后者识别不出符号，整个锚点被静默忽略。
    const extAlt = cfg.refExts
      .map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .sort((a, b) => b.length - a.length)
      .join('|');
    const ANCH = new RegExp(
      `([A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:${extAlt}))`
      + `(?:[:：](\\d+)(?:[-–](\\d+))?)?(?:#([A-Za-z0-9_.$:]+(?:\\(\\))?))?`,
      'g',
    );
    void FILE_RE; void ANCHOR_RE;

    doc.text.split('\n').forEach((line, i) => {
      if (/^\s*```/.test(line)) return;   // 代码块内不校验
      ANCH.lastIndex = 0;
      let m;
      while ((m = ANCH.exec(line))) {
        const [whole, rawPath, lineStart, lineEnd, symbol] = m;
        if (!lineStart && !symbol) continue;
        // markdown 链接的显示文本不校验（真正指向的是链接目标）
        const before = line.slice(0, m.index);
        if (before.endsWith('[') && line.slice(m.index + whole.length).startsWith('](')) continue;

        totalAnchors++;
        if (debug) console.error(`[anchor] ${doc.rel}:${i + 1}  whole=${whole}  path=${rawPath}  line=${lineStart}  sym=${symbol}`);
        const key = `${doc.rel}|${whole}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const r = resolveFile(rawPath);
        if (!r.rel) {
          if (r.why.startsWith('文件重名')) {
            warns.push({ kind: '引用歧义', doc: doc.rel, line: i + 1, anchor: whole, detail: r.why });
          } else if (isExternal(rawPath) || (!rawPath.includes('/') && ENGINE_LINE_RE.test(line))) {
            skips.push({ kind: '引擎/第三方', doc: doc.rel, line: i + 1, anchor: whole, detail: r.why });
          } else {
            warns.push({
              kind: '路径未索引', doc: doc.rel, line: i + 1, anchor: whole,
              detail: `${r.why}；确属引擎/第三方请把目录段加进 context-kit.json 的 externalPrefixes`,
            });
          }
          continue;
        }

        const lines = linesOf(r.rel);
        if (lines == null) {
          errors.push({ kind: '文件不可读', doc: doc.rel, line: i + 1, anchor: whole, detail: r.rel });
          continue;
        }
        const maxLine = lines.length;

        let n = lineStart ? Number(lineStart) : 0;
        let sym = symbol;
        if (sym) {
          const lm = sym.match(/^L(\d+)\)*$/);
          if (lm) { n = n || Number(lm[1]); sym = null; }
        }
        // `#init:203` 写法：符号 + 期望行号（别把 203 当符号名）
        if (sym) {
          const sm = sym.match(/^(.+?):(\d+)\)*$/);
          if (sm) { n = n || Number(sm[2]); sym = sm[1]; }
        }
        if (!n && !sym) continue;

        if ((n && n > maxLine + TOL) || (lineEnd && Number(lineEnd) > maxLine + TOL)) {
          const detail = `${r.rel} 只有 ${maxLine} 行`;
          if (DEAD_HINT.test(line)) dead.push({ kind: '已知失效', doc: doc.rel, line: i + 1, anchor: whole, detail });
          else errors.push({ kind: '行号越界', doc: doc.rel, line: i + 1, anchor: whole, detail });
          continue;
        }

        if (sym) {
          const bare = sym.replace(/\(\)?$/, '');
          const name = bare.includes(':') ? bare.split(':').pop() : bare;

          if (/\.json$/i.test(r.rel) && name.includes('.')) {
            const src = readText(cfg, r.rel) || '';
            let ok = false;
            try { ok = jsonHasPath(JSON.parse(src), name.split('.')); } catch { ok = false; }
            if (!ok) {
              const leaf = name.split('.').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              ok = new RegExp(`"${leaf}"\\s*:`).test(src);
            }
            if (!ok) {
              const detail = `${r.rel} 中找不到 ${name}`;
              if (DEAD_HINT.test(line)) dead.push({ kind: '已知失效', doc: doc.rel, line: i + 1, anchor: whole, detail });
              else errors.push({ kind: 'JSON 路径不存在', doc: doc.rel, line: i + 1, anchor: whole, detail });
            }
            continue;
          }

          const idx = findSymbol(lines, name);
          if (idx < 0) {
            const detail = `${r.rel} 中找不到 ${name}`;
            if (DEAD_HINT.test(line)) dead.push({ kind: '已知失效', doc: doc.rel, line: i + 1, anchor: whole, detail });
            else errors.push({ kind: '符号不存在', doc: doc.rel, line: i + 1, anchor: whole, detail });
            continue;
          }
          if (n && Math.abs(idx + 1 - n) > SHIFT_WARN) {
            warns.push({ kind: '符号行号偏移', doc: doc.rel, line: i + 1, anchor: whole, detail: `文档 ${n} vs 实际 ${idx + 1}` });
          }
        }
      }
    });
  }

  // codeBaseline 指向的基线必须存在
  const ids = new Set(loadDocs().map((d) => d.baseline).filter(Boolean).filter((b) => store.isValidId(b)));
  for (const id of ids) {
    if (!store.exists(id)) {
      errors.push({ kind: '基线不存在', doc: '(codeBaseline)', line: 0, anchor: id, detail: store.mode === 'git' ? '无此 commit' : '无此快照文件' });
    }
  }

  const fmt = (e) => `  ${e.kind.padEnd(12)} ${e.doc}${e.line ? ':' + e.line : ''}  ${e.anchor}  — ${e.detail}`;
  if (quiet) {
    console.log(`anchor: anchors=${totalAnchors} errors=${errors.length} warns=${warns.length} skips=${skips.length}`);
  } else {
    console.log(`== anchor ==  锚点 ${totalAnchors} 处，codeBaseline ${ids.size} 个（${store.label}）`);
    if (errors.length) { console.log(`\n${ICON.bad} 必须修（${errors.length}）`); errors.forEach((e) => console.log(fmt(e))); }
    if (warns.length) { console.log(`\n${ICON.stale} 建议复核（${warns.length}）`); warns.forEach((e) => console.log(fmt(e))); }
    if (dead.length) { console.log(`\n${ICON.info} 文档自述已失效，跳过（${dead.length}）`); dead.forEach((e) => console.log(fmt(e))); }
    if (skips.length) { console.log(`\n${ICON.info} 引擎/第三方，跳过（${skips.length}）`); skips.forEach((e) => console.log(fmt(e))); }
    if (!errors.length && !warns.length) console.log(`\n${ICON.ok} 全部锚点可解析`);
  }
  return errors.length ? 1 : 0;
}
