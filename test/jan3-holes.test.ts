/// <reference types="node" />
// 1 月 3 日换届演练查出来的几处（2026-12-25）。页面是存档真页面改出来的假数据，不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchAll, STATE_SLUGS } from '../pipeline/officials/fetch.ts';
import { run } from '../pipeline/officials/run.ts';
import { listChanged } from '../pipeline/officials/changed.ts';
import { parseOfficials } from '../src/officials/index.ts';

const SRC = new URL('../scripts/officials/src', import.meta.url).pathname;
const PREV = new URL('./fixtures/officials-prev.json', import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), 'j3-'));
const temps: string[] = [];
const dir = () => { const d = tmp(); temps.push(d); return d; };
process.on('exit', () => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const copy = () => { const d = dir(); cpSync(SRC, d, { recursive: true }); return d; };
const edit = (d: string, f: string, fn: (s: string) => string) => writeFileSync(join(d, f), fn(readFileSync(join(d, f), 'utf8')));
const go = (src: string, at: string, prev = PREV) => run({ out: join(dir(), 'o'), src, prev, now: new Date(at), log: () => {}, photos: false, pins: [] });
const before = JSON.parse(readFileSync(PREV, 'utf8'));
const names = (d: any, st: string, role: 'senators' | 'representatives') => d.states.byState[st][role].map((p: any) => p.name);

/* ---- 1. 州页取不到 ---- */
/** 一个假的网：照存档页面回话；bad(url) 给出状态码、'hang' 或 null（正常） */
async function fetched(bad: (u: string) => number | 'hang' | null, timeoutMs = 60_000) {
  const real = globalThis.fetch, wait = globalThis.setTimeout, calls: string[] = [], d = dir();
  (globalThis as any).setTimeout = (f: () => void, ms?: number) => wait(f, ms === timeoutMs ? ms : 0);
  globalThis.fetch = (async (u: string, init?: { signal?: AbortSignal }) => {
    calls.push(u);
    const b = bad(u);
    if (b === 'hang') return new Promise((_, no) => { const s = init!.signal!; const keep = wait(() => {}, 5000); s.addEventListener('abort', () => { clearTimeout(keep); no(s.reason); }); });
    const slug = u.replace(/\/$/, '').split('/').pop()!;
    const file = u.includes('MemberData') ? 'MemberData.xml' : u.includes('senators_cfm') ? 'senators_cfm.xml' : u.includes('usa.gov/states') ? `usagov/${slug}.html` : null;
    let body = file ? readFileSync(join(SRC, file), 'utf8') : 'x';
    if (u.includes('nga.org')) {
      const row = readFileSync(join(SRC, 'nga_governors_party.tsv'), 'utf8').split('\n').find((l) => l.startsWith(`${slug}\t`))!.split('\t');
      body = `Back to current governors X Gov. ${row[2]} Terms 1 Party ${row[3]}`;
    }
    return new Response(body, { status: b ?? 200 });
  }) as unknown as typeof fetch;
  try { await fetchAll(d, () => {}, 0, timeoutMs); return { d, calls }; }
  finally { globalThis.fetch = real; globalThis.setTimeout = wait; }
}
const AT = '2026-12-28T14:00:00Z';

test('一个州的 usa.gov 页 500：名单照常出，只有这个州沿用上一版州长，要人看一条', async () => {
  const { d } = await fetched((u) => (u.endsWith('/states/wyoming') ? 500 : null));
  const r = await go(d, AT);
  assert.deepEqual(r.errors, []);
  assert.equal(r.data!.states.byState.WY.governor!.name, before.states.byState.WY.governor.name);
  assert.equal(r.attention!.length, 1, r.attention!.join('\n'));
  assert.match(r.attention![0], /^usa\.gov 州页取不到：WY/);
});

for (const [site, part, status] of [['usa.gov', 'usa.gov/states', 503], ['nga.org', 'nga.org', 403]] as const) {
  test(`${site} 整站 ${status}：议长、议员照常更新，50 个州长沿用上一版，只报一条`, async () => {
    const { d, calls } = await fetched((u) => (u.includes(part) ? status : null));
    const r = await go(d, AT);
    assert.deepEqual(r.errors, []);
    assert.ok(parseOfficials(r.data));
    for (const st of ['CA', 'WY', 'TX']) assert.equal(r.data!.states.byState[st].governor!.name, before.states.byState[st].governor.name, st);
    assert.equal(r.attention!.length, 1, r.attention!.join('\n').slice(0, 300));
    assert.ok(r.attention![0].startsWith(`${site} 州页取不到：`));
    // 403 / 429 = 站点不让抓：这一趟不再问它第二页；别的错连着 3 页就不问了
    assert.equal(calls.filter((u) => u.includes(part)).length, status === 403 ? 1 : 3);
  });
}

test('零星几页取不到（不连着）：不放弃这个站点，只有那几个州读不出', async () => {
  const { d, calls } = await fetched((u) => (/states\/(alabama|colorado|ohio|wyoming)$/.test(u) ? 500 : null));
  assert.equal(calls.filter((u) => u.includes('usa.gov/states')).length, 50);
  assert.deepEqual(JSON.parse(readFileSync(join(d, 'unread.json'), 'utf8')).map((x: any) => x.slug), ['alabama', 'colorado', 'ohio', 'wyoming']);
});

test('clerk、senate 取不到照旧整次停', async () => {
  for (const part of ['MemberData', 'senators_cfm']) await assert.rejects(fetched((u) => (u.includes(part) ? 503 : null)), /503/, part);
});

test('usa.gov 整站取不到、日历上的州长已就任、nga 写了新人：照换；nga 也没写的单独报那个州', async () => {
  const { d } = await fetched((u) => (u.includes('usa.gov/states') ? 503 : null));
  edit(d, 'nga/michigan.html', (s) => s.replace(/Gov\. .* Terms/, 'Gov. Jocelyn Benson Terms'));
  const r = await go(d, '2027-01-02T14:00:00Z');
  assert.equal(r.data!.states.byState.MI.governor!.name, 'Jocelyn Benson');
  assert.ok(!r.attention!.some((a) => a.startsWith('MI ')));
  assert.ok(r.attention!.some((a) => a.startsWith('NM 州长')), '应该就任的 NM 要单独报');
});

test('没有记成「取不到」的州页缺了，照旧整次失败', async () => {
  const d = copy(); rmSync(join(d, 'usagov', 'wyoming.html'));
  assert.match((await go(d, AT)).errors.join(), /少了州：WY/);
});

/* ---- 5. 单页超时 ---- */
test('一页一直不回话：到时限就放下，不拖住整趟', { timeout: 20_000 }, async () => {
  const { d, calls } = await fetched((u) => (u.endsWith('/states/ohio') ? 'hang' : null), 50);
  assert.equal(calls.filter((u) => u.endsWith('/states/ohio')).length, 2, '和断线一样再试一次');
  assert.ok(!existsSync(join(d, 'usagov', 'ohio.html')));
  assert.match(readFileSync(join(d, 'unread.json'), 'utf8'), /ohio/);
  await assert.rejects(fetched((u) => (u.includes('senators_cfm') ? 'hang' : null), 50), /aborted|timeout/i);
});

/* ---- 2. 参议员提早换 ---- */
const newSenators = (n: number) => { const d = copy(); let i = 0; edit(d, 'senators_cfm.xml', (x) => x.replace(/<last_name>[^<]*<\/last_name>/g, (m) => (++i % 7 === 0 && i / 7 <= n ? `<last_name>Newsenator${i}</last_name>` : m))); return d; };
const allSenators = (d: any) => Object.values(d.states.byState).flatMap((s: any) => s.senators.map((p: any) => p.name)).join();

test('开会前一次换 3 位参议员：整体用上一版，要人看', async () => {
  const r = await go(newSenators(3), '2027-01-02T14:00:00Z');
  assert.deepEqual(r.errors, []);
  assert.equal(allSenators(r.data), allSenators(before));
  assert.ok(r.attention!.some((a) => /^参议员：.*3 位/.test(a)), r.attention!.join('\n'));
});

test('开会前换 2 位（补任、辞职）照常；开会后换多少都照常', async () => {
  for (const [n, at] of [[2, '2027-01-02T14:00:00Z'], [10, '2027-01-03T22:00:00Z']] as const) {
    const r = await go(newSenators(n), at);
    assert.equal(allSenators(r.data).match(/Newsenator/g)?.length, n);
    assert.ok(!r.attention!.some((a) => a.startsWith('参议员：')));
  }
});

/* ---- 3. 新一届名单里还没填名字的席位 ---- */
/** 第 120 届名单，挑中的席位名字是空的（书记官处的空缺带「Vacancy …」脚注，没填的没有） */
const unfilled = (pick: (seat: string, i: number) => boolean) => {
  const d = copy(); let i = 0;
  edit(d, 'MemberData.xml', (x) => x.replace('<congress-num>119', '<congress-num>120').replace(/<member>[\s\S]*?<\/member>/g, (m) => {
    const seat = /<statedistrict>([^<]+)</.exec(m)?.[1] ?? '';
    return /<official-name>[^<]/.test(m) && pick(seat, ++i) ? m.replace(/<official-name>[^<]*<\/official-name>/, '<official-name></official-name>').replace(/<footnote>[^<]*<\/footnote>/g, '') : m;
  }));
  return d;
};
const realVacancies = Object.values(before.states.byState).reduce((n: number, s: any) => n + (s.vacancies?.length ?? 0), 0);
const vacancies = (d: any) => Object.values(d.states.byState).reduce((n: number, s: any) => n + (s.vacancies?.length ?? 0), 0);

const reps = (d: any, st: string) => d.states.byState[st].representatives.length;
const withheld = (d: any) => ((d.withheld ?? []) as { state: string; since: string; seats: string[] }[]);
/** 跑完把产物留下当下一趟的上一版 */
async function chain(src: string, at: string, prev = PREV) {
  const out = join(dir(), 'o');
  const r = await run({ out, src, prev, now: new Date(at), log: () => {}, photos: false, pins: [] });
  return { ...r, file: join(out, 'officials.json') };
}
const START = '2027-01-03T18:00:00Z';
const full120 = () => unfilled(() => false);

test('加州一席没填：加州众议员整个不给，别的州照常，列出是哪个州', async () => {
  const r = await go(unfilled((seat) => seat === 'CA12'), START);
  assert.deepEqual(r.errors, []);
  assert.ok(parseOfficials(r.data));
  assert.equal(reps(r.data, 'CA'), 0);
  assert.equal(reps(r.data, 'TX'), reps(before, 'TX'));
  assert.deepEqual((r.data as any).unfilled, ['CA-12']);
  assert.deepEqual(withheld(r.data).map((w) => [w.state, w.since]), [['CA', new Date(START).toISOString()]]);
  assert.ok(r.attention!.some((a) => a.startsWith('现在不给众议员的州：CA') && a.includes('https://clerk.house.gov/')), r.attention!.join('\n'));
});

test('正式空缺不算没填：照旧写空缺，那个州的议员照给；不给的州里空缺也照写', async () => {
  const vac = Object.entries(before.states.byState).find(([, s]: any) => s.vacancies?.length)![0] as string;
  const plain = await go(full120(), START);
  assert.deepEqual(withheld(plain.data), []);
  assert.ok(reps(plain.data, vac) > 0);
  const r = await go(unfilled((seat) => seat === `${vac}01`), START);
  assert.equal(reps(r.data, vac), 0);
  assert.deepEqual(r.data!.states.byState[vac].vacancies, before.states.byState[vac].vacancies);
});

test('填齐了自动恢复；还没填齐时「从哪天起」不变', async () => {
  const one = await chain(unfilled((seat) => seat === 'CA12' || seat === 'CA13'), START);
  const two = await chain(unfilled((seat) => seat === 'CA12'), '2027-01-04T14:00:00Z', one.file);
  assert.deepEqual(two.errors, []);
  assert.equal(withheld(two.data)[0].since, new Date(START).toISOString());
  assert.equal(listChanged(one.data, two.data), true, '少了一个没填的也要重新发布');
  const three = await chain(full120(), '2027-01-05T14:00:00Z', two.file);
  assert.deepEqual(three.errors, [], '整州回来是几十席一起变，不该被「变太多」拦下');
  assert.equal(reps(three.data, 'CA'), reps(before, 'CA'));
  assert.deepEqual(withheld(three.data), []);
  assert.deepEqual((three.data as any).unfilled, []);
});

test('开会以后某天又冒出一席没名字：那个州先不给，不整份停', async () => {
  const one = await chain(full120(), START);
  const two = await chain(unfilled((seat) => seat === 'CA12'), '2027-03-01T14:00:00Z', one.file);
  assert.deepEqual(two.errors, []);
  assert.equal(reps(two.data, 'CA'), 0);
});

test('议长所在的州缺一席：议长照样认得出', async () => {
  const d = unfilled((seat) => seat === 'NY01');
  edit(d, 'MemberData.xml', (x) => x.replace('<majority>R</majority>', '<majority>D</majority>'));
  mkdirSync(join(d, 'speaker'));
  writeFileSync(join(d, 'speaker', 'clerk.html'), '<a aria-label="Rep. Hakeem Jeffries, Speaker of the House website">x</a>');
  writeFileSync(join(d, 'speaker', 'house.html'), '<h2>Speaker of the House</h2><h3>Rep. Hakeem Jeffries</h3>');
  const r = await go(d, START);
  assert.equal(reps(r.data, 'NY'), 0);
  assert.match(r.data!.national.answers['2025-30']?.[0] ?? '（空）', /Jeffries/);
});

test('整州只有一席、那一席没填：名单照常出', async () => {
  const r = await go(unfilled((seat) => seat === 'WY00'), '2027-01-03T18:00:00Z');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(names(r.data, 'WY', 'representatives'), []);
  assert.deepEqual((r.data as any).unfilled, ['WY-AL']);
  assert.deepEqual(withheld(r.data).map((w) => w.state), ['WY']);
});

test('整州只有一席、那一席是真空缺：名单照常出', async () => {
  const d = copy();
  edit(d, 'MemberData.xml', (x) => x.replace(/<member>[\s\S]*?<\/member>/g, (m) => (m.includes('<statedistrict>WY00<') ? `<member><statedistrict>WY00</statedistrict><member-info><footnote>Vacancy due to the death of A Person, December 1, 2026.</footnote></member-info></member>` : m)));
  const r = await go(d, AT);
  assert.deepEqual(r.errors, []);
  assert.equal(r.data!.states.byState.WY.vacancies!.length, 1);
});

test('一大半没填：像来源坏了，整次停下', async () => {
  const r = await go(unfilled((_, i) => i % 2 === 0), '2027-01-03T18:00:00Z');
  assert.match(r.errors.join(), /没填名字/);
});

test('开会前名单提早换成 120 届又没填全：整个用上一版，不记没填', async () => {
  const r = await go(unfilled((_, i) => i % 4 === 0), '2027-01-02T14:00:00Z');
  assert.deepEqual(r.errors, []);
  assert.equal(r.data!.congress, 119);
  assert.deepEqual((r.data as any).unfilled ?? [], []);
  assert.equal(names(r.data, 'CA', 'representatives').length, names(before, 'CA', 'representatives').length);
});
