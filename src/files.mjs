/**
 * 代码文件索引：遍历、哈希、读行数。
 *
 * 索引口径完全由配置决定（refExts / ignoreDirs），换技术栈只改配置。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const cache = new Map();

/** 遍历仓库，返回所有「文档可能引用」的文件相对路径（posix 分隔符） */
export function listCodeFiles(cfg) {
  const key = `${cfg.root}|${[...cfg.extSet].sort().join(',')}`;
  if (cache.has(key)) return cache.get(key);

  const out = [];
  const walk = (rel) => {
    const abs = path.join(cfg.root, rel || '.');
    let ents;
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!cfg.ignoreSet.has(e.name.toLowerCase())) walk(r);
        continue;
      }
      const ext = path.extname(e.name).slice(1).toLowerCase();
      if (cfg.extSet.has(ext)) out.push(r);
    }
  };
  walk('');
  out.sort();
  cache.set(key, out);
  return out;
}

const hashCache = new Map();

/** 文件 sha1 前 12 位（够用且短）；读不到返回 null */
export function hashFile(cfg, rel) {
  if (hashCache.has(rel)) return hashCache.get(rel);
  let h = null;
  try {
    h = crypto.createHash('sha1').update(fs.readFileSync(path.join(cfg.root, rel))).digest('hex').slice(0, 12);
  } catch { h = null; }
  hashCache.set(rel, h);
  return h;
}

/** 缓存失效（新快照后或长驻进程需要重扫时调用） */
export function invalidateCache() {
  cache.clear();
  hashCache.clear();
}

export function readText(cfg, rel) {
  try { return fs.readFileSync(path.join(cfg.root, rel), 'utf8'); } catch { return null; }
}

/** basename → 候选全路径，用于「文档只写了文件名」的反查 */
export function buildBasenameIndex(files) {
  const byBase = new Map();
  for (const f of files) {
    const b = path.posix.basename(f);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(f);
  }
  return byBase;
}
