/**
 * 配置与根目录解析。
 *
 * 设计原则：一切可配置项集中在 <root>/baton.json，代码里不写死技术栈。
 * 找不到配置时用默认值照跑（不给新人「先配了才能用」的门槛）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const CONFIG_FILE = 'baton.json';
/** 兼容旧名，便于仓库从早期版本迁移时不用手改文件名 */
const LEGACY_CONFIG_FILES = ['context-kit.json', 'context-kit.config.json', 'project.config.json'];

export const DEFAULTS = {
  name: null,
  /** 文档目录（账本 + 模块卡） */
  docDirs: ['docs/tasks', 'docs/cards'],
  /** 出现哪些扩展名才算「文档引用了代码」 */
  refExts: [
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'rb',
    'php', 'cs', 'c', 'h', 'cpp', 'hpp', 'swift', 'vue', 'svelte', 'dart',
    'lua', 'luau',
    'json', 'yaml', 'yml', 'toml', 'sql',
  ],
  /** 这些路径前缀属于「文档/规则/配置」，不参与「代码变了→文档失效」判定 */
  metaPrefixes: [
    'docs/', '.baton/', 'AGENTS.md', 'CLAUDE.md', '.cursor/',
    'README.md', 'CONTRIBUTING.md', 'baton.json', 'context-kit.json', '.github/',
  ],
  ignoreDirs: [
    'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'target',
    'coverage', 'vendor', '.venv', 'venv', '__pycache__', '.next', '.nuxt',
    '.svelte-kit', '.cache', '.idea', '.vscode', '.DS_Store', 'tmp', 'temp',
  ],
  /** 基线存放目录 */
  baselineDir: '.baton/baseline',
  /** git | snapshot | auto */
  baselineMode: 'auto',
  /** 可选的版本号来源，用于 start 输出 */
  versionFile: null,
  versionPattern: null,
  /** 引擎/第三方目录段：锚点落在这里时 anchor 检查直接跳过 */
  externalPrefixes: ['vendor/', 'third_party/', 'node_modules/'],
  /** 存量账本续接区字数的到期豁免 { "file.md": "YYYY-MM-DD" } */
  handoffLegacy: {},
  /**
   * 基线多久没复核就提示「该复核了」（天）。
   * 这个数没有普适值：日更的项目 7 天就太旧，季更的项目 30 天也正常。
   * 所以按项目节奏自己调，默认 14（两周）——比一周宽松，避免满屏 ⏳ 变成噪音。
   */
  staleDays: 14,
};

/** 向上查找配置所在目录；找不到返回 null */
export function findRoot(startDir = process.cwd()) {
  let dir = path.resolve(startDir);
  for (;;) {
    for (const f of [CONFIG_FILE, ...LEGACY_CONFIG_FILES]) {
      if (fs.existsSync(path.join(dir, f))) return dir;
    }
    // 退化：有 .git 也算项目根
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** 解析项目根：显式 --cwd > 向上查找 > 当前目录 */
export function resolveRoot(explicit) {
  if (explicit) return path.resolve(explicit);
  return findRoot() || process.cwd();
}

function readConfigFile(root) {
  for (const f of [CONFIG_FILE, ...LEGACY_CONFIG_FILES]) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    try {
      return { file: f, raw: JSON.parse(fs.readFileSync(p, 'utf8')) };
    } catch (e) {
      console.error(`[baton] ${f} 解析失败，改用默认配置：${e.message}`);
      return { file: f, raw: {} };
    }
  }
  return { file: null, raw: {} };
}

/** 构造配置对象（含解析后的绝对路径） */
export function loadConfig({ root, mode } = {}) {
  const resolvedRoot = root || resolveRoot();
  const { file, raw } = readConfigFile(resolvedRoot);
  const cfg = { ...DEFAULTS, ...raw };
  cfg.name = cfg.name || path.basename(resolvedRoot);
  cfg.root = resolvedRoot;
  cfg.configFile = file;

  // baselineMode: auto → 有 .git 就用 git
  if (mode) cfg.baselineMode = mode;
  if (cfg.baselineMode === 'auto') {
    const isGit = fs.existsSync(path.join(resolvedRoot, '.git'));
    cfg.baselineMode = isGit && hasGit(resolvedRoot) ? 'git' : 'snapshot';
  }

  cfg.docDirsAbs = cfg.docDirs.map((d) => path.join(resolvedRoot, d));
  cfg.baselineDirAbs = path.join(resolvedRoot, cfg.baselineDir);

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  cfg.metaRe = new RegExp(`^(${cfg.metaPrefixes.map(esc).join('|')})`);
  cfg.extSet = new Set(cfg.refExts.map((e) => e.toLowerCase()));
  cfg.ignoreSet = new Set(cfg.ignoreDirs.map((e) => e.toLowerCase()));
  return cfg;
}

function hasGit(root) {
  try {
    const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
    return r.status === 0;
  } catch { return false; }
}

/** 文档路径是否属于 meta（改动它不算代码变更） */
export const isMeta = (cfg, p) => cfg.metaRe.test(p.split(path.sep).join('/'));
