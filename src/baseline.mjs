/**
 * 基线存储：两套实现，一套接口。
 *
 *   git      — 基线就是 git commit。diff 交给 git，天然精确、零存储开销。
 *   snapshot — 基线是一份「全文件 sha1 清单」TSV。给没有 git 命令行、
 *              或代码不在 git 里的场景（SVN / 内网 / 只读工作副本）。
 *
 * 调用方只跟 store 打交道，不关心底层是哪套。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { listCodeFiles, hashFile, invalidateCache } from './files.mjs';

const git = (root, args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** 解析 `git diff --name-status` 输出为 [{status, path}] */
function parseNameStatus(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const code = (parts[0] || '').trim();
    const p = (parts[1] || '').trim();
    if (!p) continue;
    // R100 old new → 记为 删除+新增
    if (code.startsWith('R') || code.startsWith('C')) {
      if (parts[2]) out.push({ status: 'D', path: parts[1] }, { status: 'A', path: parts[2].trim() });
      continue;
    }
    const status = code.startsWith('A') ? 'A' : code.startsWith('D') ? 'D' : 'M';
    out.push({ status, path: p });
  }
  return out;
}

// ------------------------------------------------------------------ git
function gitStore(cfg) {
  const root = cfg.root;
  const run = (args) => git(root, args);

  return {
    mode: 'git',
    label: 'git',

    head() {
      const r = run(['rev-parse', '--short=7', 'HEAD']);
      return r.status === 0 ? r.stdout.trim() : null;
    },

    /** 当前基线：HEAD 短 sha */
    describe() {
      const h = this.head();
      if (!h) return null;
      const r = run(['rev-list', '--count', 'HEAD']);
      return { id: h, extra: r.status === 0 ? `${r.stdout.trim()} commits` : '' };
    },

    isValidId(s) { return /^[0-9a-f]{7,40}$/i.test(String(s || '')); },

    exists(id) {
      if (!this.isValidId(id)) return false;
      return run(['cat-file', '-e', `${id}^{commit}`]).status === 0;
    },

    list() {
      const r = run(['log', '--format=%h', '-20']);
      return r.status === 0 ? r.stdout.trim().split('\n').filter(Boolean) : [];
    },

    /** id → 工作区（含未提交改动）的差异 */
    diffSince(id) {
      if (!id) return [];
      const r = run(['diff', '--name-status', id, '--']);
      if (r.status !== 0) return [];
      return parseNameStatus(r.stdout);
    },

    /** git 模式不需要生成快照：基线就是 commit */
    create() {
      return {
        id: this.head(),
        count: listCodeFiles(cfg).length,
        noop: true,
        hint: 'git 模式下基线就是 commit —— 提交后把文档的 codeBaseline 改成 `git rev-parse --short=7 HEAD` 的值即可。',
      };
    },

    prune() { return { dropped: [], kept: [] }; },
  };
}

// -------------------------------------------------------------- snapshot
function baselinePath(cfg, id) {
  return path.join(cfg.baselineDirAbs, `${id}.tsv`);
}

function snapshotStore(cfg) {
  const dir = cfg.baselineDirAbs;

  const list = () => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => /^B\d+\.tsv$/i.test(f))
      .map((f) => f.replace(/\.tsv$/i, '').toUpperCase())
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  };

  const load = (id) => {
    const p = baselinePath(cfg, id);
    if (!fs.existsSync(p)) return null;
    const m = new Map();
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [h, ...rest] = line.split('\t');
      const f = rest.join('\t').trim();
      if (h && f) m.set(f, h);
    }
    return m;
  };

  return {
    mode: 'snapshot',
    label: 'snapshot',

    describe() {
      const all = list();
      if (!all.length) return null;
      const latest = all[all.length - 1];
      return { id: latest, extra: `${all.length} 份快照` };
    },

    isValidId(s) { return /^B\d+$/i.test(String(s || '')); },

    exists(id) { return fs.existsSync(baselinePath(cfg, id)); },

    list,

    diffSince(id) {
      const base = load(id);
      if (!base) return [];
      const disk = listCodeFiles(cfg);
      const diskSet = new Set(disk);
      const out = [];
      for (const f of disk) {
        const b = base.get(f);
        const cur = hashFile(cfg, f);
        if (b === undefined) out.push({ status: 'A', path: f });
        else if (b !== cur) out.push({ status: 'M', path: f });
      }
      for (const f of base.keys()) if (!diskSet.has(f)) out.push({ status: 'D', path: f });
      return out;
    },

    create(note = '') {
      const files = listCodeFiles(cfg);
      const rows = files
        .map((f) => `${hashFile(cfg, f)}\t${f}`)
        .sort((a, b) => (a.slice(13) < b.slice(13) ? -1 : 1));
      const all = list();
      const next = `B${String(all.length ? Number(all[all.length - 1].slice(1)) + 1 : 1).padStart(3, '0')}`;
      const now = new Date();
      const p2 = (n) => String(n).padStart(2, '0');
      const ts = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`;
      const head = [
        `# id\t${next}`,
        `# created\t${ts}`,
        `# files\t${rows.length}`,
        ...(note ? [`# note\t${note}`] : []),
        '# 格式：<sha1前12位>\\t<相对路径>；不要手改，用 ctxkit snapshot --new 重新生成',
      ].join('\n');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(baselinePath(cfg, next), `${head}\n${rows.join('\n')}\n`, 'utf8');
      invalidateCache();
      return { id: next, count: rows.length };
    },

    prune(keep = 5) {
      const all = list();
      if (!all.length) return { dropped: [], kept: [] };
      const keepSet = new Set(all.slice(-keep));
      const dropped = [];
      for (const id of all) {
        if (keepSet.has(id)) continue;
        fs.unlinkSync(baselinePath(cfg, id));
        dropped.push(id);
      }
      return { dropped, kept: [...keepSet] };
    },
  };
}

export function createStore(cfg) {
  return cfg.baselineMode === 'git' ? gitStore(cfg) : snapshotStore(cfg);
}

/** 按引用清单过滤差异：只保留被文档提到的文件 */
export function filterByRefs(diff, refs) {
  if (!refs.length) return [];
  const hit = (F, R) => (R.includes('/')
    ? F === R || F.endsWith('/' + R) || F.endsWith(R)
    : path.posix.basename(F) === R);
  return diff.filter((d) => refs.some((R) => hit(d.path, R)));
}
