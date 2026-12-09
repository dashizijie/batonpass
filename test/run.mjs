/**
 * baton 端到端测试。零依赖，直接跑：node test/run.mjs
 *
 * 全部通过 = 退出码 0；有失败 = 1。
 * 每个用例都在 os.tmpdir() 里新建独立仓库，互不干扰，跑完即删。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, '..', 'bin', 'baton.mjs');

let pass = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
    pass++;
  } catch (e) {
    console.log(`  FAIL  ${name}`);
    console.log(`        ${e.message.split('\n').join('\n        ')}`);
    failures.push(name);
  }
}

const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const assertIn = (hay, needle, label) => {
  if (!hay.includes(needle)) throw new Error(`${label}：期望包含「${needle}」，实际输出：\n${hay}`);
};
const assertNot = (hay, needle, label) => {
  if (hay.includes(needle)) throw new Error(`${label}：不应包含「${needle}」，实际输出：\n${hay}`);
};

/** 建一个最小仓库 */
function mkrepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-'));
  const w = (rel, body) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, 'utf8');
  };
  w('package.json', '{"name":"demo","version":"0.1.0"}');
  w('src/a.ts', 'export const A = 1;\nexport function fa() { return A; }\n');
  w('src/b.ts', 'export const B = 2;\nexport function fb() { return B; }\n');
  w('settings.json', '{"port":8080}\n');
  return dir;
}

/** 跑 CLI，返回 {code, out} */
function ck(dir, ...args) {
  const r = spawnSync(process.execPath, [BIN, '-C', dir, ...args], { encoding: 'utf8' });
  return { code: r.status ?? 1, out: `${r.stdout || ''}${r.stderr || ''}` };
}

const w = (dir, rel, body) => {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, 'utf8');
};

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** 建一个已登记、已填好的账本 */
function writeLedger(dir, opts = {}) {
  const file = opts.file || '2026-01-08-demo.md';
  const selfRef = opts.selfRef || '`src/a.ts#fa()`';
  w(dir, `docs/tasks/${file}`, `# TASK demo

- 目标：演示
- 范围：
- 创建：2026-01-08
- 状态：D3
- codeBaseline：${opts.baseline || 'B001'}（复核于 2026-01-08；复核方式：抽查 1 处）
- 关联模块卡：

## 续接区

- 当前阶段：D3
- 当前有效状态：${opts.state || 'A 是常量，fa() 返回它。'}
- 已定结论（可直接用）：无
- 已作废结论（禁止复用）：无
- 待用户决策：
- 下一步第一个动作：${opts.next || '`src/a.ts#fa()` 加参数'}
- 上次更新：${opts.updated || '2026-01-08 10:00'}

## 事实卡

### F-01 甲

- 结论：A 是 1
- 证据：${selfRef}
- 等级：已证实
`);
  w(dir, 'docs/tasks/INDEX.md', `# 任务账本索引

## 活跃任务

| 账本 | 状态 | 一句话 | 下一步第一个动作 | 更新 |
|---|---|---|---|---|
| \`${file}\` | D3 | 演示用 | 加参数 | ${opts.updated ? opts.updated.slice(0, 10) : '2026-01-08'} |

## 挂起（等外部条件，不占活跃名额）

| 账本 | 状态 | 一句话 | 什么时候回来 |
|---|---|---|---|

## 已完成（需跟进才回来看）

| 账本 | 状态 | 一句话 | 遗留 |
|---|---|---|---|
`);
  return file;
}

/** 准备一个「init + 快照 + 账本」的完整仓库 */
function prepared(opts = {}) {
  const dir = mkrepo();
  ck(dir, 'init');
  const snap = ck(dir, 'snapshot', '--new');
  assertIn(snap.out, 'B001', '建基线');
  writeLedger(dir, opts);
  return dir;
}

// ------------------------------------------------------------------ 用例
console.log('\nbaton 测试\n');

test('init 生成完整骨架', () => {
  const dir = mkrepo();
  const r = ck(dir, 'init');
  assert(r.code === 0, `退出码 ${r.code}`);
  for (const f of ['baton.json', 'AGENTS.md', 'docs/tasks/INDEX.md', 'docs/tasks/TEMPLATE.md', 'docs/cards/INDEX.md', 'docs/cards/TEMPLATE.md']) {
    assert(fs.existsSync(path.join(dir, f)), `缺 ${f}`);
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'baton.json'), 'utf8'));
  assert(cfg.refExts.includes('ts'), 'refExts 应含 ts');
  assert(cfg.baselineMode === 'snapshot', `无 git 时应为 snapshot，实际 ${cfg.baselineMode}`);
});

test('init 不覆盖已有文件', () => {
  const dir = mkrepo();
  ck(dir, 'init');
  w(dir, 'AGENTS.md', 'MINE');
  const r = ck(dir, 'init');
  assertIn(r.out, '已存在，跳过', '第二次 init');
  assert(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8') === 'MINE', 'AGENTS.md 被覆盖了');
});

test('init 拒绝在不像项目的目录里初始化', () => {
  // 非空、无任何项目标志 —— 模拟用户在 ~ 或桌面里误跑
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notproj-'));
  fs.writeFileSync(path.join(dir, 'some-notes.txt'), 'hi');
  const r = ck(dir, 'init');
  assert(r.code === 2, `应拒绝并退出 2，实际 ${r.code}\n${r.out}`);
  assertIn(r.out, '不是项目根目录', 'init');
  assert(!fs.existsSync(path.join(dir, 'baton.json')), '不该创建任何文件');
  assert(!fs.existsSync(path.join(dir, 'docs')), '不该创建 docs 目录');
});

test('init --here 可以强制在非项目目录初始化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notproj2-'));
  fs.writeFileSync(path.join(dir, 'some-notes.txt'), 'hi');
  const r = ck(dir, 'init', '--here');
  assert(r.code === 0, `--here 应放行，实际 ${r.code}\n${r.out}`);
  assert(fs.existsSync(path.join(dir, 'baton.json')), '应创建配置');
});

test('init 允许在空目录初始化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emptyproj-'));
  const r = ck(dir, 'init');
  assert(r.code === 0, `空目录应放行，实际 ${r.code}\n${r.out}`);
  assert(fs.existsSync(path.join(dir, 'baton.json')), '应创建配置');
});

test('init 按实际文件分布探测 refExts（冷门语言不漏）', () => {
  // 模拟纯 Lua 工程：没有 .git / package.json，也不能漏掉 lua
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'luaproj-'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(dir, `scripts/m${i}.lua`), 'local x = 1\n');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{}\n');
  const r = ck(dir, 'init');
  assert(r.code === 0, `纯源码目录应放行，实际 ${r.code}\n${r.out}`);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'baton.json'), 'utf8'));
  assert(cfg.refExts.includes('lua'), `refExts 应含 lua，实际 ${cfg.refExts}`);
});

test('init 不因文件少而漏掉核心语言', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyproj-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"t"}\n');
  fs.writeFileSync(path.join(dir, 'core.ts'), 'export const a = 1;\n');
  ck(dir, 'init');
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'baton.json'), 'utf8'));
  assert(cfg.refExts.includes('ts'), `只有 1 个 .ts 也要收，实际 ${cfg.refExts}`);
});

test('lint 用字段级阈值：「下一步」200 字即超硬上限', () => {
  const dir = prepared();
  // 250 字的「下一步第一个动作」——总量远没到 2000，但按字段性质已经太长
  writeLedger(dir, { next: '把' + '内容'.repeat(125) });
  const r = ck(dir, 'lint');
  assert(r.code === 1, `应报 error\n${r.out}`);
  assertIn(r.out, 'E15', 'lint');
  assertIn(r.out, '下一步', 'lint');
});

test('lint 不限制「已作废结论」的长度（历史归档）', () => {
  const dir = prepared();
  const long = `~~旧方案~~（2026-01-01 / 原因 / 推翻者）`.repeat(60);   // 约 1800 字
  w(dir, 'docs/tasks/2026-01-08-demo.md', `# TASK demo

- codeBaseline：B001

## 续接区

- 当前阶段：D3
- 已作废结论（禁止复用）：${long}
- 下一步第一个动作：\`src/a.ts#fa()\`
- 上次更新：${today()} 10:00
`);
  const r = ck(dir, 'lint');
  assert(!r.out.includes('已作废结论（禁止复用）」'), `不该因已作废栏超长而报错\n${r.out}`);
});

test('snapshot --new 建基线且内容不变时不重复生成', () => {
  const dir = mkrepo();
  ck(dir, 'init');
  const a = ck(dir, 'snapshot', '--new');
  assertIn(a.out, 'B001', '首次');
  const b = ck(dir, 'snapshot', '--new');
  assertIn(b.out, '没有代码/资源变更', '去重');
  w(dir, 'src/c.ts', 'export const C = 3;\n');
  const c = ck(dir, 'snapshot', '--new');
  assertIn(c.out, 'B002', '有新文件才生成');
});

test('lint 干净项目无 error', () => {
  const dir = prepared();
  const r = ck(dir, 'lint');
  assert(r.code === 0, `退出码 ${r.code}\n${r.out}`);
  assertIn(r.out, 'error 0 项', 'lint');
});

test('lint 抓超长续接区（字符数口径，不是行数）', () => {
  const dir = prepared();
  const long = '有'.repeat(1500);            // 单字段 1500 字，挤在一行里
  writeLedger(dir, { state: long });
  const r = ck(dir, 'lint');
  assert(r.code === 1, '应阻塞');
  assertIn(r.out, 'E15', 'lint');
  assertIn(r.out, '1500 字', 'lot');
});

test('lint 抓「下一步第一个动作」为空话', () => {
  const dir = prepared();
  writeLedger(dir, { next: '继续跟进' });
  const r = ck(dir, 'lint');
  assertIn(r.out, 'E8', 'lint');
});

test('anchor 通过有效锚点', () => {
  const dir = prepared();
  const r = ck(dir, 'anchor');
  assert(r.code === 0, `退出码 ${r.code}\n${r.out}`);
  assertIn(r.out, '全部锚点可解析', 'anchor');
});

test('anchor 抓行号越界', () => {
  const dir = prepared();
  writeLedger(dir, { selfRef: '`src/a.ts:999`' });
  const r = ck(dir, 'anchor');
  assert(r.code === 1, '应报错');
  assertIn(r.out, '行号越界', 'anchor');
});

test('anchor 抓符号消失', () => {
  const dir = prepared();
  writeLedger(dir, { selfRef: '`src/a.ts#notExist()`' });
  const r = ck(dir, 'anchor');
  assert(r.code === 1, '应报错');
  assertIn(r.out, '符号不存在', 'anchor');
});

test('anchor 对 JSON 点分路径按层级解析', () => {
  const dir = prepared();
  writeLedger(dir, { selfRef: '`settings.json#port`' });
  const ok = ck(dir, 'anchor');
  assert(ok.code === 0, `存在的键应通过\n${ok.out}`);
  writeLedger(dir, { selfRef: '`settings.json#nope.deep`' });
  const bad = ck(dir, 'anchor');
  assert(bad.code === 1, '不存在的键应报错');
  assertIn(bad.out, 'JSON 路径不存在', 'anchor');
});

test('anchor 对文档自述失效的锚点跳过', () => {
  const dir = prepared();
  writeLedger(dir, { selfRef: '`src/a.ts:999`（该行已删，仅作历史对照）' });
  const r = ck(dir, 'anchor');
  assert(r.code === 0, `应跳过\n${r.out}`);
  assertIn(r.out, '自述已失效', 'anchor');
});

test('start 展示账本与模块路由', () => {
  const dir = prepared();
  const r = ck(dir, 'start');
  assertIn(r.out, '2026-01-08-demo.md', 'start');
  assertIn(r.out, '失效检查', 'start');
});

test('只改 1 个引用文件 → 轻微（可先引用）', () => {
  const dir = prepared();
  fs.appendFileSync(path.join(dir, 'src/a.ts'), '// tweak\n');
  const r = ck(dir, 'start');
  assertIn(r.out, '可先引用', 'start');
  assertNot(r.out, '引用前必须复核', 'start');
});

test('小卡引用 2 个文件且全改 → 必须复核（不能被比例 100% 骗过）', () => {
  const dir = prepared();
  fs.appendFileSync(path.join(dir, 'src/a.ts'), '// x\n');
  fs.appendFileSync(path.join(dir, 'src/b.ts'), '// y\n');
  // 让账本引用两个文件：a.ts 与 b.ts
  writeLedger(dir, { selfRef: '`src/a.ts#fa()` 与 `src/b.ts#fb()`' });
  const r = ck(dir, 'start');
  assertIn(r.out, '引用前必须复核', 'start');
});

test('新增文件不算失效依据', () => {
  const dir = prepared();
  w(dir, 'src/new.ts', 'export const N = 9;\n');
  const r = ck(dir, 'start', '--full');
  // 新增文件不在任何 refs 里 → 判定应为可引用，且绝不能升到「必须复核」
  assertIn(r.out, '可引用', 'start');
  assertNot(r.out, '引用前必须复核', 'start');
});

test('wrap 拒绝未更新续接区的账本', () => {
  const dir = prepared({ updated: '2026-01-08 10:00' });
  const r = ck(dir, 'wrap', '2026-01-08-demo.md');
  assert(r.code === 1, '应阻塞');
  assertIn(r.out, '不是今天', 'wrap');
});

test('wrap 通过的四个条件齐全时放行', () => {
  const dir = prepared({ updated: `${today()} 10:00` });
  const r = ck(dir, 'wrap', '2026-01-08-demo.md');
  assert(r.code === 0, `退出码 ${r.code}\n${r.out}`);
  assertIn(r.out, '可以交付', 'wrap');
});

test('wrap 发现账本没在 INDEX 登记', () => {
  const dir = prepared({ updated: `${today()} 10:00` });
  w(dir, 'docs/tasks/INDEX.md', '# 索引\n\n## 活跃任务\n\n| 账本 | 状态 | 一句话 | 下一步第一个动作 | 更新 |\n|---|---|---|---|---|\n');
  const r = ck(dir, 'wrap', '2026-01-08-demo.md');
  assert(r.code === 1, '应阻塞');
  assertIn(r.out, '未在 docs/tasks/INDEX.md', 'wrap');
});

test('affected 列出受影响的文档', () => {
  const dir = prepared();
  fs.appendFileSync(path.join(dir, 'src/a.ts'), '// tweak\n');
  const r = ck(dir, 'affected');
  assertIn(r.out, '2026-01-08-demo.md', 'affected');
});

test('doctor 报告环境', () => {
  const dir = prepared();
  const r = ck(dir, 'doctor');
  assertIn(r.out, 'snapshot', 'doctor');
  assertIn(r.out, 'B001', 'doctor');
});

// ------------------------------------------------------------------ compact
/** 造一份续接区超长的账本 */
function writeLongLedger(dir, { allRounds = false } = {}) {
  const filler = '甲'.repeat(430);
  const field = allRounds
    ? `v11 比例已定；v14 齿轮调到 70；v15 满值四段表现；v16 棋面换牡丹；${filler}`
    : `1. 能量表：3消 9 / 4连 22（${'乙'.repeat(400)}）
  **v45（2026-01-05 用户要求）**：改成丙方案，因为真机仍闪
  **v46（2026-01-06 用户要求）**：换回乙方案，不是那个问题`;
  w(dir, 'docs/tasks/2026-01-08-demo.md', `# TASK demo

- codeBaseline：B001
- 状态：D3

## 续接区

- 当前阶段：D3
- 已定结论（可直接用）：${field}
- 下一步第一个动作：\`src/a.ts#fa()\` 加参数
- 上次更新：${today()} 10:00
`);
}

test('compact 默认只出提案，不动文件', () => {
  const dir = prepared();
  writeLongLedger(dir);
  const before = fs.readFileSync(path.join(dir, 'docs/tasks/2026-01-08-demo.md'), 'utf8');
  const r = ck(dir, 'compact', '2026-01-08-demo.md');
  assert(r.code === 0, `退出码 ${r.code}\n${r.out}`);
  assertIn(r.out, '拟移走', 'compact');
  const after = fs.readFileSync(path.join(dir, 'docs/tasks/2026-01-08-demo.md'), 'utf8');
  assert(before === after, 'dry-run 不应改动文件');
});

test('compact --apply 把轮次历史迁到迭代日志并备份', () => {
  const dir = prepared();
  writeLongLedger(dir);
  const r = ck(dir, 'compact', '2026-01-08-demo.md', '--apply');
  assert(r.code === 0, `退出码 ${r.code}\n${r.out}`);
  assertIn(r.out, '备份', 'compact');
  const text = fs.readFileSync(path.join(dir, 'docs/tasks/2026-01-08-demo.md'), 'utf8');
  assertIn(text, '## 迭代日志', 'compact');
  assertIn(text, 'v45', '迭代日志里应有移走的轮次');
  const handoff = text.split('## 续接区')[1].split(/^## /m)[0];
  assert(!handoff.includes('v45'), '续接区里不该再有 v45');
  assert(handoff.includes('能量表'), '结论本身要留下');
  const backups = fs.readdirSync(path.join(dir, '.baton/backup'));
  assert(backups.length === 1, `应有 1 份备份，实际 ${backups.length}`);
});

test('compact 拒绝处理「用轮次描述现状」的字段（安全阀）', () => {
  const dir = prepared();
  writeLongLedger(dir, { allRounds: true });
  const r = ck(dir, 'compact', '2026-01-08-demo.md', '--apply');
  assertIn(r.out, '拒绝自动处理', 'compact');
  const text = fs.readFileSync(path.join(dir, 'docs/tasks/2026-01-08-demo.md'), 'utf8');
  const handoff = text.split('## 续接区')[1].split(/^## /m)[0];
  assert(handoff.includes('v11'), '安全阀触发时不该动这个字段');
});

test('compact 不动「已作废结论」字段', () => {
  const dir = prepared();
  const long = '~~旧方案~~（2026-01-01 / 原因 / 推翻者）'.repeat(30);
  w(dir, 'docs/tasks/2026-01-08-demo.md', `# TASK demo

- codeBaseline：B001

## 续接区

- 当前阶段：D3
- 已作废结论（禁止复用）：${long}
- 下一步第一个动作：\`src/a.ts#fa()\`
- 上次更新：${today()} 10:00
`);
  const r = ck(dir, 'compact', '2026-01-08-demo.md', '--apply');
  const text = fs.readFileSync(path.join(dir, 'docs/tasks/2026-01-08-demo.md'), 'utf8');
  assert(text.includes('~~旧方案~~'), '已作废栏必须原样保留');
});

test('未知命令返回非零', () => {
  const dir = mkrepo();
  const r = ck(dir, 'nonsense');
  assert(r.code === 1, '未知命令应失败');
});

// ------------------------------------------------------------------ 汇总
console.log('');
if (failures.length) {
  console.log(`❌ ${failures.length} 个失败 / ${pass + failures.length} 个用例`);
  for (const f of failures) console.log(`   - ${f}`);
  process.exit(1);
}
console.log(`✅ 全部 ${pass} 个用例通过`);
process.exit(0);
