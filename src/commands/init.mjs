/**
 * baton init — 在现有仓库里铺上上下文续接骨架。
 *
 * 设计原则：只加文件，不动你的代码；已存在的文件默认跳过（不覆盖）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, CONFIG_FILE } from '../config.mjs';
import { ICON, paint } from '../ui.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = path.join(HERE, '../../templates');

/**
 * 判断「这看起来像个项目根目录」。
 *
 * 存在的理由：`npx` 只把包下载到缓存，不会改变你的工作目录。
 * 用户如果没先 cd 进项目，就在 ~ 或桌面里跑，init 会往那儿写一批文件，
 * 而他自己完全不知道 —— 之后 start 也找不到东西。
 */
const PROJECT_MARKERS = [
  '.git', '.svn', '.hg',
  'package.json', 'tsconfig.json', 'go.mod', 'Cargo.toml',
  'pyproject.toml', 'setup.py', 'requirements.txt',
  'pom.xml', 'build.gradle', 'build.gradle.kts',
  'composer.json', 'Gemfile', 'mix.exs',
  'CMakeLists.txt', 'Makefile',
  'ProjectSettings', 'Assets',   // Unity / Cocos
];

/**
 * 目录里有多少个「像代码」的文件（EXT_DENY 之外、非隐藏）。
 * 用于识别那些既没有 .git 也没有 package.json 的纯源码目录
 * （典型：只放 lua 脚本的游戏工程子目录）。
 */
function countCodeFiles(root, ignoreSet, limit = 3) {
  let n = 0;
  const walk = (dir, depth) => {
    if (n >= limit || depth > 4) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (n >= limit) return;
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) {
        if (!ignoreSet.has(e.name.toLowerCase())) walk(path.join(dir, e.name), depth + 1);
        continue;
      }
      const ext = path.extname(e.name).slice(1).toLowerCase();
      if (ext && !EXT_DENY.has(ext)) n++;
    }
  };
  walk(root, 0);
  return n;
}

/** 返回拒跑原因；null 表示可以继续 */
function rejectReason(root, ignoreSet) {
  const home = path.resolve(os.homedir());
  if (path.resolve(root) === home) {
    return `${root} 是你的用户主目录（~）`;
  }
  const has = PROJECT_MARKERS.some((m) => fs.existsSync(path.join(root, m)));
  if (has) return null;

  // 没有项目标志，但目录里有东西 —— 也可能是个还没初始化的项目
  let entries = [];
  try { entries = fs.readdirSync(root).filter((n) => !n.startsWith('.')); } catch { /* ignore */ }
  if (entries.length === 0) return null;   // 空目录，允许

  // 纯源码目录：没有 .git / package.json，但有一堆代码文件（如只放 .lua 的工程）
  if (countCodeFiles(root, ignoreSet) >= 3) return null;

  return `${root} 里没有 .git / package.json / go.mod 等任何项目标志，看起来不是项目根目录`;
}

/** 常见技术栈的扩展名预设（只是提示，真正的依据是扫描结果） */
const STACKS = {
  node: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json'],
  python: ['py', 'json', 'yaml', 'yml', 'toml', 'sql'],
  go: ['go', 'json', 'yaml', 'yml', 'sql'],
  rust: ['rs', 'toml', 'json'],
  java: ['java', 'kt', 'xml', 'json', 'yaml', 'yml'],
  unity: ['cs', 'json', 'asset', 'prefab', 'unity'],
  cocos: ['ts', 'js', 'json', 'prefab', 'scene', 'anim', 'plist'],
  web: ['ts', 'tsx', 'js', 'jsx', 'vue', 'svelte', 'css', 'scss', 'html'],
};

const readTpl = (rel) => fs.readFileSync(path.join(TEMPLATE_DIR, rel), 'utf8');

/** 从仓库现状猜技术栈 */
function detectStack(root) {
  const has = (p) => fs.existsSync(path.join(root, p));
  const hints = [];
  if (has('package.json')) hints.push('node');
  if (has('tsconfig.json')) hints.push('web');
  if (has('pyproject.toml') || has('requirements.txt')) hints.push('python');
  if (has('go.mod')) hints.push('go');
  if (has('Cargo.toml')) hints.push('rust');
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) hints.push('java');
  if (has('ProjectSettings') || has('Assets')) hints.push('unity');
  if (has('assets') && has('settings')) hints.push('cocos');
  return [...new Set(hints)];
}

function pickExts(hints) {
  const set = new Set();
  for (const h of hints) for (const e of STACKS[h] || []) set.add(e);
  if (!set.size) for (const e of DEFAULTS.refExts) set.add(e);
  return [...set];
}

/**
 * 这些扩展名不当作「可能被文档引用的代码」：文档自身、二进制资源、包锁文件。
 * 图片/音频即使被文档提到，引用的也是路径而非某个具体文件的内容，
 * 把它们算进 refExts 只会让失效判定被无关改动稀释。
 */
const EXT_DENY = new Set([
  'md', 'markdown', 'txt', 'rst', 'log', 'lock',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'psd',
  'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'mov', 'webm', 'avi',
  'ttf', 'otf', 'woff', 'woff2', 'eot',
  'zip', 'gz', 'tar', '7z', 'rar',
  'exe', 'dll', 'so', 'dylib', 'bin', 'wasm',
  'db', 'sqlite', 'db3',
]);

/**
 * 扫描仓库里**实际存在**的扩展名分布。
 *
 * 这是 refExts 的真正依据。硬编码一份"常见语言清单"永远会漏：
 * 二十多种语言都列了，还是会漏掉游戏工程的 lua、Godot 的 gd、着色器的 glsl。
 * 与其穷举，不如问仓库自己。
 */
function detectExts(root, ignoreSet, maxDepth = 8) {
  const counts = new Map();
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const name = e.name;
      if (name.startsWith('.')) continue;
      if (e.isDirectory()) {
        if (!ignoreSet.has(name.toLowerCase())) walk(path.join(dir, name), depth + 1);
        continue;
      }
      const ext = path.extname(name).slice(1).toLowerCase();
      if (!ext || EXT_DENY.has(ext)) continue;
      counts.set(ext, (counts.get(ext) || 0) + 1);
    }
  };
  walk(root, 0);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

export function run(cfg, argv = {}) {
  const root = cfg.root;
  const force = !!argv.force;
  const created = [];
  const skipped = [];

  // 先拦一道：在不像是项目的地方拒绝初始化，而不是默默往那儿写文件
  const reason = rejectReason(root, cfg.ignoreSet);
  if (reason && !argv.here) {
    console.error(`${ICON.stale}  ${reason}`);
    console.error('');
    console.error(`   npx 只把包下载到缓存目录，` + paint.bold('不会改变你当前所在的目录') + `。`);
    console.error('   所以必须先进到你的项目根目录再执行。');
    console.error('');
    console.error('   正确用法：');
    console.error('     cd /你的/项目目录        ' + paint.dim('# Git Bash / macOS / Linux'));
    console.error('     cd /d D:\\你的\\项目目录   ' + paint.dim('# Windows cmd'));
    console.error('     npx @keang/batonpass init');
    console.error('');
    console.error(`   你当前在：${paint.yellow(root)}`);
    console.error('');
    console.error('   确实要在这里初始化，加 --here 明确表态：');
    console.error('     npx @keang/batonpass init --here');
    return 2;
  }

  const writeFile = (rel, content) => {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs) && !force) { skipped.push(rel); return; }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    created.push(rel);
  };

  // ---- 1. 配置 ----
  const hints = detectStack(root);
  const isGit = fs.existsSync(path.join(root, '.git'));
  const mode = argv.git ? 'git' : argv.snapshot ? 'snapshot' : (isGit ? 'git' : 'snapshot');

  // refExts：优先用仓库里真实存在的扩展名；探测不到才退回技术栈预设 + 默认清单
  const detected = detectExts(root, cfg.ignoreSet);
  // 全收 + 限 20 个：哪怕项目里只有 1 个 .ts 也要认，
  // 否则「单文件的核心逻辑」会被排除在失效判定之外，比漏报更糟。
  const exts = detected.length
    ? detected.slice(0, 20).map(([e]) => e)
    : [...new Set(pickExts(hints))];
  const extBasis = detected.length
    ? `实际文件分布（${detected.slice(0, 3).map(([e, n]) => `${n} 个 .${e}`).join(' / ')}${detected.length > 3 ? ` 等 ${detected.length} 类` : ''}）`
    : (hints.length ? `技术栈推断：${hints.join(', ')}（目录里没扫到可识别文件）` : '默认清单');

  const config = {
    _comment: 'baton 配置。改完跑 baton snapshot --new（git 模式无需）',
    name: path.basename(root),
    docDirs: DEFAULTS.docDirs,
    refExts: exts,
    metaPrefixes: DEFAULTS.metaPrefixes,
    ignoreDirs: DEFAULTS.ignoreDirs,
    baselineDir: DEFAULTS.baselineDir,
    baselineMode: mode,
    externalPrefixes: DEFAULTS.externalPrefixes,
    handoffLegacy: {},
    versionFile: null,
    versionPattern: null,
  };
  writeFile(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`);

  // ---- 2. 文档骨架 ----
  const vars = {
    NAME: path.basename(root),
    DATE: new Date().toISOString().slice(0, 10),
    MODE: mode,
    BASELINE_CMD: mode === 'git' ? 'git rev-parse --short=7 HEAD' : 'baton snapshot --new',
  };
  const sub = (s) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);

  for (const [tpl, out] of [
    ['AGENTS.md', 'AGENTS.md'],
    ['tasks/INDEX.md', 'docs/tasks/INDEX.md'],
    ['tasks/TEMPLATE.md', 'docs/tasks/TEMPLATE.md'],
    ['cards/INDEX.md', 'docs/cards/INDEX.md'],
    ['cards/TEMPLATE.md', 'docs/cards/TEMPLATE.md'],
  ]) {
    let body;
    try { body = readTpl(tpl); } catch { continue; }
    writeFile(out, sub(body));
  }

  // ---- 3. T0 微任务的留痕位置（AGENTS.md 里承诺了 notes/<日期>.md）----
  const notesDir = path.join(root, 'notes');
  if (!fs.existsSync(notesDir)) {
    fs.mkdirSync(notesDir, { recursive: true });
    fs.writeFileSync(path.join(notesDir, '.gitkeep'), '');
    created.push('notes/（T0 微任务留痕）');
  }

  // ---- 4. .gitignore ----
  if (mode === 'snapshot') {
    const gi = path.join(root, '.gitignore');
    const line = '.baton/baseline/';
    const cur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
    if (!cur.includes(line)) {
      fs.writeFileSync(gi, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}\n# baton 基线快照（可提交也可忽略；提交则换机器不丢基线）\n${line}\n`, 'utf8');
      created.push('.gitignore (追加)');
    }
  }

  // ---- 5. 输出 ----
  console.log(`\n${ICON.ok} ${paint.bold('baton 已就绪')}  ${paint.dim(root)}`);
  console.log(`   基线模式：${paint.bold(mode)}${isGit ? '' : '（未检测到 git）'}`);
  console.log(`   引用扩展：${exts.join(' ')}`);
  console.log(`   ${paint.dim('依据：' + extBasis)}`);
  if (created.length) {
    console.log('\n新建：');
    for (const f of created) console.log(`  + ${f}`);
  }
  if (skipped.length) {
    console.log('\n已存在，跳过（--force 可覆盖）：');
    for (const f of skipped) console.log(`  = ${f}`);
  }
  console.log(`
下一步：
  1. 看看 ${paint.bold('AGENTS.md')}，把不合适的地方改成你项目的规则
  2. 填 ${paint.bold('docs/tasks/INDEX.md')}：第一个任务写一行
  3. ${mode === 'git' ? '提交一次，把 codeBaseline 填成 commit sha' : `跑 ${paint.bold('baton snapshot --new')} 建第一份基线`}
  4. 每个会话开始：${paint.bold('baton start')}
  5. 交付前：${paint.bold('baton wrap <账本文件名>')}
`);
  return 0;
}
