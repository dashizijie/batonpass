/**
 * 文档解析：加载账本/卡片、切段、取字段、抽引用。
 *
 * 两种引用要分开：
 *   refs    —— 文档里出现过的代码文件（决定「代码变了这张卡还准不准」）
 *   anchors —— 带行号/符号的精确锚点（决定「还指不指得到东西」）
 */
import fs from 'node:fs';
import path from 'node:path';

/** 不当作账本/卡片处理的文件 */
const SKIP_DOCS = new Set(['TEMPLATE.md', 'INDEX.md']);

/** 去掉 markdown 装饰后按真实字符数计 */
export function plainLen(s) {
  return [...String(s).replace(/`/g, '').replace(/\*\*/g, '').replace(/<br\s*\/?>/gi, '')].length;
}

export const readDoc = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

/** 按二级标题切段 → [{title, line, body:[lines]}] */
export function sections(text) {
  const out = [];
  let cur = null;
  text.split('\n').forEach((line, i) => {
    const m = line.match(/^##\s+(.*)$/);
    if (m) { cur = { title: m[1].trim(), line: i + 1, body: [] }; out.push(cur); return; }
    if (cur) cur.body.push(line);
  });
  return out;
}

/** 取 `- 字段：值` 的值（支持 **加粗** 与中英文冒号） */
export function field(bodyLines, name) {
  const re = new RegExp(`^\\s*-\\s*\\*?\\*?${name}\\*?\\*?\\s*[:：]\\s*(.*)$`);
  for (const l of bodyLines) {
    const m = l.match(re);
    if (m) return m[1].trim();
  }
  return null;
}

/**
 * 拆续接区字段：顶格 `- 名称：值`，缩进续行归入上一字段。
 * 只认顶格 `-`，缩进的 `  - 子项` 不当字段。
 */
export function handoffFields(bodyLines) {
  const out = [];
  bodyLines.forEach((l) => {
    const m = l.match(/^-\s*(.{1,30}?)\s*[:：]\s*(.*)$/);
    if (m) { out.push({ name: m[1].replace(/\*/g, '').trim(), text: m[2] }); return; }
    const last = out[out.length - 1];
    if (last && /^\s+\S/.test(l)) last.text += '\n' + l.trim();
  });
  return out;
}

/** 取 codeBaseline 的值（快照 id 或 git sha） */
export function baselineOf(text) {
  const m = text.match(/codeBaseline\s*[:：]\s*([^\s（(，,]+)/);
  return m ? m[1].replace(/\*/g, '').trim() : null;
}

/** 解析 INDEX 表格行：`| \`file.md\` | D3 | 一句话 | 下一步 | 日期 |` */
export function indexRows(sec) {
  if (!sec) return [];
  return sec.body.filter((l) => l.startsWith('| `')).map((l) => {
    const c = l.split('|').map((x) => x.trim());
    return {
      file: (c[1] || '').replace(/`/g, ''),
      status: (c[2] || '').replace(/\*\*/g, ''),
      oneLiner: c[3] || '',
      next: c[4] || '',
      updated: c[5] || '',
      raw: l,
    };
  });
}

/**
 * 构造文档解析器（把 refExts 编成正则，只做一次）。
 */
export function createParser(cfg) {
  const alt = cfg.refExts
    .map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .sort((a, b) => b.length - a.length)   // 长的优先，避免 .js 抢先吃掉 .json
    .join('|');
  const FILE_RE = new RegExp(`(?:[A-Za-z0-9_\\-@]+\\/)*[A-Za-z0-9_\\-@]+\\.(?:${alt})\\b`, 'g');
  const ANCHOR_RE = new RegExp(`((?:[A-Za-z0-9_\\-@]+\\/)*[A-Za-z0-9_\\-@]+\\.(?:${alt}))[:：](\\d+)`, 'g');

  function extractRefs(text) {
    const refs = new Set();
    for (const m of text.matchAll(FILE_RE)) refs.add(m[0]);
    const anchors = [];
    for (const m of text.matchAll(ANCHOR_RE)) anchors.push({ file: m[1], line: Number(m[2]) });
    return { refs: [...refs], anchors };
  }

  /** 加载全部账本/卡片（扁平，不区分目录用途） */
  function loadDocs() {
    const docs = [];
    for (const dir of cfg.docDirs) {
      const abs = path.join(cfg.root, dir);
      if (!fs.existsSync(abs)) continue;
      for (const name of fs.readdirSync(abs)) {
        if (!name.endsWith('.md') || SKIP_DOCS.has(name)) continue;
        const rel = path.posix.join(dir, name);
        const text = readDoc(path.join(abs, name));
        docs.push({ rel, dir, name, text, baseline: baselineOf(text), ...extractRefs(text) });
      }
    }
    return docs;
  }

  return { extractRefs, loadDocs, FILE_RE, ANCHOR_RE };
}
