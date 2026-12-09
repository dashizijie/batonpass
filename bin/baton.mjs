#!/usr/bin/env node
/**
 * baton — 让 AI 会话之间能接上手的上下文账本。
 *
 * 一个会话里查清的东西，下一个会话不该重查；一个被推翻的方案，
 * 下一个会话不该当成事实重做一遍。
 */
import { loadConfig, resolveRoot, CONFIG_FILE } from '../src/config.mjs';

const HELP = `baton — 给 AI 编码会话用的上下文续接机制

用法：
  baton <命令> [选项]

命令：
  init              在当前仓库铺骨架（配置 / AGENTS.md / 账本与卡片模板）
  start             会话开场：基线状态 + 活跃任务 + 模块路由 + 三档失效判定
  lint              文档规范体检（口径错、缺字段、续接区过长）
  anchor            文档锚点体检（行号漂移、符号消失、JSON 路径）
  wrap <账本>       收尾自检（lint + anchor + 续接区是否真更新 / INDEX 是否登记）
  compact <账本>    超长账本治理：把带轮次标记的历史迁到迭代日志（默认只出提案）
  snapshot          基线现状；--new 建基线 / --list 列出 / --prune 清理
  affected          这次改动影响哪些文档
  doctor            环境自检（基线模式、配置、第一个该跑什么）

通用选项：
  -C, --cwd <dir>   指定项目根（默认向上查找 ${CONFIG_FILE}）
  --quiet           只报问题，不报进度
  --full            start 时逐份显示每个文档的判定
  -h, --help        帮助

退出码：0 正常 / 1 有阻塞项 / 2 有需复核的文档（便于挂到 CI 或提交钩子）
`;

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { out.flags.help = true; continue; }
    if (a === '-C' || a === '--cwd') { out.flags.cwd = argv[++i]; continue; }
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      out.flags[k] = v === undefined ? true : v;
      continue;
    }
    if (a === '-n') { out.flags.new = true; continue; }
    out._.push(a);
  }
  return out;
}

const SHORT = {
  s: 'start', w: 'wrap', a: 'anchor', l: 'lint', i: 'init', af: 'affected', snap: 'snapshot',
};

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  let cmd = parsed._.shift() || 'start';
  cmd = SHORT[cmd] || cmd;

  if (parsed.flags.help || cmd === 'help') { console.log(HELP); return 0; }

  const root = resolveRoot(parsed.flags.cwd);
  const cfg = loadConfig({ root });
  const argv = { ...parsed.flags, _: parsed._ };

  switch (cmd) {
    case 'init': {
      const { run } = await import('../src/commands/init.mjs');
      return run(cfg, argv);
    }
    case 'start': {
      const { run } = await import('../src/commands/start.mjs');
      return run(cfg, argv);
    }
    case 'lint': {
      const { run } = await import('../src/commands/lint.mjs');
      return run(cfg, argv);
    }
    case 'anchor': {
      const { run } = await import('../src/commands/anchor.mjs');
      return run(cfg, argv);
    }
    case 'wrap': {
      const { run } = await import('../src/commands/wrap.mjs');
      return run(cfg, argv);
    }
    case 'snapshot': {
      const m = await import('../src/commands/snapshot.mjs');
      return m.snapshot(cfg, argv);
    }
    case 'compact': {
      const { run } = await import('../src/commands/compact.mjs');
      return run(cfg, argv);
    }
    case 'affected': {
      const m = await import('../src/commands/snapshot.mjs');
      return m.affected(cfg, argv);
    }
    case 'doctor': {
      console.log('== baton doctor ==');
      console.log(`项目根   ${cfg.root}`);
      console.log(`配置文件 ${cfg.configFile || '（未找到，用默认值）'}`);
      console.log(`基线模式 ${cfg.baselineMode}`);
      console.log(`文档目录 ${cfg.docDirs.join(', ')}`);
      console.log(`引用扩展 ${cfg.refExts.length} 种：${cfg.refExts.join(' ')}`);
      const { createStore } = await import('../src/baseline.mjs');
      const cur = createStore(cfg).describe();
      console.log(`当前基线 ${cur ? cur.id : '（无）'}`);
      console.log(cur ? '\n下一步：baton start' : '\n下一步：baton snapshot --new');
      return 0;
    }
    default:
      console.error(`未知命令：${cmd}\n\n${HELP}`);
      return 1;
  }
}

main()
  .then((code) => process.exit(code || 0))
  .catch((e) => {
    console.error(`baton 出错：${e.message}`);
    if (process.env.BATON_DEBUG) console.error(e.stack);
    process.exit(1);
  });
