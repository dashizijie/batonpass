/**
 * baton lint — 文档规范体检。
 *
 * 存在的理由：靠自觉维护的规则一定会失效。所以把能机械判断的部分全部脚本化。
 *
 * 判定口径的两条教训（本项目血泪）：
 *   1. 长度必须按「字符数」而不是「行数」—— 行数会被「一行写完不换行」直接绕过。
 *   2. 存量文档不能一键打红 —— 规则上线时全红，等于没红。用 handoffLegacy 给到期豁免。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createStore } from '../baseline.mjs';
import { sections, field, handoffFields, plainLen, readDoc, baselineOf, indexRows } from '../docs.mjs';
import { ICON } from '../ui.mjs';

export const LIMITS = {
  activeRows: 12,          // 软上限：超了报 warn 并给归档候选
  oneLiner: 60,            // INDEX 一句话字数
  cardLines: 300,          // 模块卡行数
  handoffLines: 15,        // 续接区行数
  fieldChars: 400,         // 续接区单字段（warn）
  fieldCharsHard: 1200,    // 续接区单字段（error）
  handoffChars: 2000,      // 续接区合计（warn）
  handoffCharsHard: 4000,  // 续接区合计（error）
};

/**
 * 字段级阈值。用统一的 1200 字上限是有问题的：「下一步第一个动作」写 1200 字
 * 已经是一篇短文，而「已定结论」写 1200 字完全正常。按字段性质分开定。
 */
const FIELD_LIMITS = [
  { re: /下一步|下一个动作/, warn: 80, error: 200 },
  { re: /上次更新|最后更新/, warn: 40, error: 120 },
  { re: /当前阶段/, warn: 80, error: 200 },
  { re: /已作废/, warn: Infinity, error: Infinity },      // 历史归档，越长越有价值
  { re: /当前有效状态|一句话现状/, warn: 400, error: 1000 },
  { re: /已定结论/, warn: 600, error: 1500 },
  { re: /待用户决策|待决策/, warn: 300, error: 800 },
];
const FIELD_DEFAULT = { warn: 400, error: 1200 };

const fieldLimit = (name) => {
  for (const f of FIELD_LIMITS) if (f.re.test(name)) return f;
  return FIELD_DEFAULT;
};

const EMPTY_NEXT = /^(|待定|待补充|待确认|无|—|-|todo|tbd|继续推进|继续跟进|看情况|继续)$/i;
const ALLOWED_BASE = /^(不适用|待定|na|n\/a)$/i;

export function run(cfg, argv = {}) {
  const quiet = !!argv.quiet;
  const store = createStore(cfg);
  const errors = [];
  const warns = [];
  const err = (code, msg) => errors.push({ code, msg });
  const warn = (code, msg) => warns.push({ code, msg });

  const tasksDir = path.join(cfg.root, 'docs/tasks');
  const cardsDir = path.join(cfg.root, 'docs/cards');
  const exists = (p) => fs.existsSync(p);

  /** 存量账本豁免：期内降级为 warn，到期自动回 error */
  const legacyUntil = (file) => {
    const d = (cfg.handoffLegacy || {})[file];
    if (!d || typeof d !== 'string') return null;
    const t = new Date(`${d}T23:59:59`).getTime();
    return Number.isFinite(t) && Date.now() <= t ? d : null;
  };

  function checkBase(codeMissing, label, base) {
    if (!base) { err(codeMissing, `${label} 缺 codeBaseline（失效判定无从下手）`); return; }
    if (ALLOWED_BASE.test(base)) {
      if (/^待定$/i.test(base)) warn('W2', `${label} codeBaseline = 待定，复核后应立刻回填`);
      return;
    }
    if (!store.isValidId(base)) {
      err(codeMissing, `${label} codeBaseline 非法：「${base}」→ ${store.mode === 'git' ? 'commit sha' : 'B00x'} / 不适用 / 待定`);
      return;
    }
    if (!store.exists(base)) {
      err('E10', `${label} codeBaseline ${base} 不存在 → ${store.mode === 'git' ? '确认该 commit 存在' : '先跑 baton snapshot --new 并回填'}`);
    }
  }

  // ---------------------------------------------------------- 1. tasks/INDEX
  const registered = new Set();
  const registeredOther = new Set();
  const idxPath = path.join(tasksDir, 'INDEX.md');
  if (!exists(idxPath)) {
    warn('W6', 'docs/tasks/INDEX.md 不存在 → 建一个，否则 start 看不到活跃任务');
  } else {
    const text = readDoc(idxPath);
    const secs = sections(text);
    const seen = new Map();
    const tables = [['活跃', true], ['挂起', false], ['已完成', false], ['完成', false]];
    const used = new Set();
    for (const [kw, isActive] of tables) {
      const sec = secs.find((s) => s.title.includes(kw) && !used.has(s.title));
      if (!sec) continue;
      used.add(sec.title);
      const rows = indexRows(sec);
      if (isActive && rows.length > LIMITS.activeRows) {
        const cand = rows.filter((r) => /D7/.test(r.status)).slice(0, 3).map((r) => r.file);
        warn('W5', `INDEX 活跃表 ${rows.length} 行 > ${LIMITS.activeRows}：该归档了`
          + (cand.length ? `；候选（D7）：${cand.join(' / ')}` : '；无 D7 候选，考虑把 D0 未启动的移入挂起'));
      }
      for (const r of rows) {
        if (!r.file) continue;
        if (seen.has(r.file)) err('E5', `账本重复登记：${r.file}（${seen.get(r.file)} 与 ${sec.title}）`);
        seen.set(r.file, sec.title);
        (isActive ? registered : registeredOther).add(r.file);
        if (!exists(path.join(tasksDir, r.file))) err('E3', `INDEX 登记但文件不存在：docs/tasks/${r.file}`);
        if (!/D[0-7]/.test(r.status)) err('E4', `INDEX 行状态无 D0~D7：${r.file} → "${r.status}"`);
        if (isActive && plainLen(r.oneLiner) > LIMITS.oneLiner) {
          err('E2', `INDEX「一句话」${plainLen(r.oneLiner)} 字 > ${LIMITS.oneLiner}：${r.file} → 正文留在账本续接区`);
        }
        if (isActive && EMPTY_NEXT.test(r.oneLiner.replace(/`/g, '').trim())) {
          err('E8', `INDEX 行「一句话」为空或空话：${r.file}`);
        }
      }
    }
  }

  // ---------------------------------------------------------- 2. 账本
  if (exists(tasksDir)) {
    for (const f of fs.readdirSync(tasksDir).filter((x) => x.endsWith('.md')).sort()) {
      if (['INDEX.md', 'TEMPLATE.md', 'sync-log.md'].includes(f)) continue;
      const label = `docs/tasks/${f}`;
      const text = readDoc(path.join(tasksDir, f));

      const handoff = sections(text).find((s) => s.title.includes('续接区'));
      if (!handoff) {
        err('E6', `${label} 缺「## 续接区」（新会话只读这一段，缺了等于每次重头查）`);
      } else {
        const stage = field(handoff.body, '当前阶段');
        if (!stage) err('E7', `${label} 续接区缺「当前阶段」`);
        else if (!/D[0-7]/.test(stage)) err('E4', `${label} 当前阶段无 D0~D7：「${stage}」`);

        const next = field(handoff.body, '下一步第一个动作');
        if (next === null) err('E7', `${label} 续接区缺「下一步第一个动作」`);
        else if (EMPTY_NEXT.test(next.replace(/`/g, '').replace(/\*\*/g, '').trim())) {
          err('E8', `${label}「下一步第一个动作」为空或空话：「${next}」→ 要具体到 文件+动作`);
        }

        const nonEmpty = handoff.body.filter((l) => l.trim()).length;
        if (nonEmpty > LIMITS.handoffLines) {
          warn('W1', `${label} 续接区 ${nonEmpty} 行 > ${LIMITS.handoffLines}：该拆任务或把细节下移`);
        }

        const legacy = legacyUntil(f);
        let total = 0;
        for (const fd of handoffFields(handoff.body)) {
          const n = plainLen(fd.text);
          total += n;
          const lim = fieldLimit(fd.name);
          if (n > lim.error) {
            const msg = `${label} 续接区字段「${fd.name}」${n} 字 > ${lim.error}：`
              + '把时间线/排查过程移进「迭代日志」，本字段只留现行状态';
            if (legacy) warn('W4', `${msg}〔存量豁免至 ${legacy}〕`); else err('E15', msg);
          } else if (n > lim.warn) {
            warn('W4', `${label} 续接区字段「${fd.name}」${n} 字 > ${lim.warn}：建议压缩（过程进迭代日志）`);
          }
        }
        if (total > LIMITS.handoffCharsHard) {
          const msg = `${label} 续接区合计 ${total} 字 > ${LIMITS.handoffCharsHard}：`
            + '新会话读不完这一块就等于没有续接区，必须把历史移进「迭代日志」';
          if (legacy) warn('W4', `${msg}〔存量豁免至 ${legacy}〕`); else err('E15', msg);
        } else if (total > LIMITS.handoffChars) {
          warn('W4', `${label} 续接区合计 ${total} 字 > ${LIMITS.handoffChars}：建议压到 ${LIMITS.handoffChars} 字内`);
        }
      }

      checkBase('E9', label, baselineOf(text));
      if (!registered.has(f) && !registeredOther.has(f)) warn('W3', `${label} 未在任何 INDEX 表登记 → start 看不到它`);
    }
  }

  // ---------------------------------------------------------- 3. 模块卡
  const cardRegistered = new Set();
  const cardIdx = path.join(cardsDir, 'INDEX.md');
  if (exists(cardIdx)) {
    const sec = sections(readDoc(cardIdx)).find((s) => s.title.includes('模块卡'));
    if (sec) {
      for (const line of sec.body.filter((l) => l.startsWith('|'))) {
        const c = line.split('|').map((x) => x.trim());
        const cell = (c[2] || '').replace(/`/g, '');
        if (!/\.md$/.test(cell)) continue;
        const name = path.basename(cell);
        if (['TEMPLATE.md', 'INDEX.md'].includes(name)) continue;
        cardRegistered.add(name);
        if (!exists(path.join(cardsDir, name))) err('E14', `cards/INDEX 登记但卡不存在：docs/cards/${name}`);
      }
    }
  }

  if (exists(cardsDir)) {
    for (const f of fs.readdirSync(cardsDir).filter((x) => x.endsWith('.md')).sort()) {
      if (['INDEX.md', 'TEMPLATE.md'].includes(f)) continue;
      const label = `docs/cards/${f}`;
      const text = readDoc(path.join(cardsDir, f));
      if (!sections(text).some((s) => s.title.includes('30 秒接手'))) {
        err('E11', `${label} 缺「## 0. 30 秒接手」（开场只读这一段）`);
      }
      checkBase('E12', label, baselineOf(text));
      const lines = text.split('\n').length;
      if (lines > LIMITS.cardLines) err('E13', `${label} ${lines} 行 > ${LIMITS.cardLines}：卡是速查表，长内容下移到账本`);
      if (!cardRegistered.has(f)) warn('W3', `${label} 未在 cards/INDEX.md 登记 → 路由不到，等于不存在`);
    }
  }

  // ---------------------------------------------------------- 输出
  if (!errors.length) console.log(`${ICON.ok} error 0 项`);
  else {
    console.log(`\n${ICON.bad} error ${errors.length} 项（阻塞交付）：`);
    for (const e of errors) console.log(`  [${e.code}] ${e.msg}`);
  }
  if (warns.length && !quiet) {
    console.log(`\n${ICON.stale} warn ${warns.length} 项（不阻塞，但建议处理）：`);
    for (const w of warns) console.log(`  [${w.code}] ${w.msg}`);
  } else if (!warns.length) {
    console.log(`${ICON.ok} warn 0 项`);
  }
  if (!quiet) {
    console.log(`\n上限：活跃表 ${LIMITS.activeRows} 行(软) / 一句话 ${LIMITS.oneLiner} 字 / 卡 ${LIMITS.cardLines} 行`
      + `\n      续接区 ${LIMITS.handoffLines} 行 · 合计 warn ${LIMITS.handoffChars} / error ${LIMITS.handoffCharsHard} 字`
      + ' · 单字段按性质分级（下一步 80/200，当前状态 400/1000，已定结论 600/1500，已作废不限）');
  }
  return errors.length ? 1 : 0;
}
