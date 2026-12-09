#!/usr/bin/env node
/**
 * 看这个项目到底有没有人用。
 *
 * 用法：
 *   node scripts/stats.mjs
 *   GH_TOKEN=... node scripts/stats.mjs     # 加上才能看访问量/克隆量
 *
 * 三个渠道的信噪比差别很大，按可信度从高到低：
 *   Issue / PR   —— 真用了才会提，最硬的信号
 *   Star         —— 有兴趣，但可能只是收藏夹
 *   npm 下载     —— 包含 CI、镜像同步、爬虫，绝对值没意义，看趋势
 *   Clone 数     —— 噪音最大（CI、机器人、自己的测试）
 *
 * ⚠️ GitHub 的 views / clones 只保留 14 天，过期查不到。
 *    要看长期趋势只能自己定期跑这个脚本记录下来。
 */
import { execFileSync } from 'node:child_process';

const OWNER = 'dashizijie';
const REPO = 'batonpass';
const PKG = '@keang/batonpass';
const TOKEN = process.env.GH_TOKEN || '';

/** 走 curl 而不是 fetch：Node 的 fetch 不读 http_proxy，这台机器必须走代理 */
function curl(url, withAuth = false) {
  const args = ['-s', '-m', '20', '-H', 'User-Agent: baton-stats'];
  if (withAuth && TOKEN) args.push('-H', `Authorization: Bearer ${TOKEN}`);
  args.push(url);
  try {
    return JSON.parse(execFileSync('curl', args, { encoding: 'utf8' }));
  } catch {
    return null;
  }
}

const line = (s = '') => console.log(s);
const pad = (s, n) => String(s).padEnd(n);

async function main() {
  line(`\n${OWNER}/${REPO}   npm: ${PKG}`);
  line('─'.repeat(58));

  // ---- GitHub 基础数据（公开，不需要 token）
  const repo = curl(`https://api.github.com/repos/${OWNER}/${REPO}`);
  if (!repo || repo.message) {
    line(`GitHub 读取失败：${repo?.message || '网络不可达'}`);
  } else {
    line('\n【GitHub】');
    line(`  Star      ${repo.stargazers_count}`);
    line(`  Fork      ${repo.forks_count}`);
    line(`  Watch     ${repo.subscribers_count}`);
    line(`  Issue     ${repo.open_issues_count}`);
    line(`  创建      ${repo.created_at.slice(0, 10)}`);
    line(`  最后推送  ${repo.pushed_at.slice(0, 10)}`);
  }

  // ---- npm 下载量
  line('\n【npm 下载量】');
  const names = { 'last-day': '昨日', 'last-week': '近 7 天', 'last-month': '近 30 天' };
  for (const [p, label] of Object.entries(names)) {
    const d = curl(`https://api.npmjs.org/downloads/point/${p}/${encodeURIComponent(PKG)}`);
    const v = d?.downloads;
    line(`  ${pad(label, 8)} ${v == null ? '暂无数据' : v}`);
  }
  line('  注：新包通常 T+1 才有数据；这个数包含 CI 与镜像同步，不等于「人」。');

  // ---- 访问 / 克隆（需要 token，且只有 14 天）
  line('\n【访问与克隆】只保留 14 天');
  if (!TOKEN) {
    line('  需要 GH_TOKEN 才能读（fine-grained token 勾 Administration: read-only）。');
  } else {
    for (const [path, label, unit] of [
      ['views', '浏览', '次'], ['clones', '克隆', '次'],
    ]) {
      const d = curl(`https://api.github.com/repos/${OWNER}/${REPO}/traffic/${path}`, true);
      if (!d || d.message) { line(`  ${label}  读取失败：${d?.message || '-'}`); continue; }
      line(`  ${pad(label, 4)} ${d.count} ${unit} / 独立 ${d.uniques}`);
      const days = (d[path] || []).filter((x) => x.count > 0);
      if (days.length) {
        for (const x of days) line(`       ${x.timestamp.slice(0, 10)}  ${x.count} ${unit} / ${x.uniques}`);
      } else {
        line('       14 天内没有任何访问记录');
      }
    }
  }

  line('\n' + '─'.repeat(58));
  line('判断有没有人真用：看 Issue 和 Star。下载量只用来观察趋势。\n');
}

main();
