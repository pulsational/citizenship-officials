/// <reference types="node" />
// 要人看的事 → GitHub issue。标题固定用「要人看：」加冒号、逗号前那半句，同一件事开着就不再开；这次没再出现的，自动关掉。
//   node pipeline/officials/attention.ts out/attention.json <run 链接>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PREFIX = '要人看：';
export const titleOf = (text: string) => PREFIX + text.split(/[：，；]/)[0].trim();
/** 开着的 issue 和这次的事比：开哪些、关哪些 */
export function plan(texts: string[], open: { number: number; title: string }[]): { create: { title: string; body: string }[]; close: number[] } {
  const now = new Map(texts.map((t) => [titleOf(t), t])), have = new Set(open.map((i) => i.title));
  return { create: [...now].filter(([t]) => !have.has(t)).map(([title, body]) => ({ title, body })), close: open.filter((i) => i.title.startsWith(PREFIX) && !now.has(i.title)).map((i) => i.number) };
}
function main() {
  const [file, runUrl] = process.argv.slice(2), gh = (...a: string[]) => execFileSync('gh', a, { encoding: 'utf8' });
  const p = plan(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(gh('issue', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title')));
  for (const c of p.create) gh('issue', 'create', '--title', c.title, '--body', `${c.body}\n\n名单照常发布了，只有这一处没更新。运行：${runUrl}`);
  for (const n of p.close) gh('issue', 'close', String(n), '--comment', `这次运行没再出现：${runUrl}`);
  console.log(`开 ${p.create.length} 个，关 ${p.close.length} 个`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
