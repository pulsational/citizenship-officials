/// <reference types="node" />
// 换届演练：用存好的真页面改出「那几天各官方页会写什么」，照时间一趟一趟跑，每趟拿上一趟的产物当上一版。人名里的 New Member N 是编的。
//   node test/transition.test.ts --show   打印每一趟的名单
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchAll } from '../pipeline/officials/fetch.ts';
import { run } from '../pipeline/officials/run.ts';
import { inOffice, parseCalendar, pickGovernor, pickSpeaker, readSpeaker, samePerson, unexpectedChanges } from '../pipeline/officials/transition.ts';
import type { SpeakerSource } from '../pipeline/officials/transition.ts';
import { plan, titleOf } from '../pipeline/officials/attention.ts';
import { listChanges } from '../pipeline/officials/runlog.ts';
import { parseOfficials } from '../src/officials/index.ts';

const SRC = new URL('../scripts/officials/src', import.meta.url).pathname, FIRST = new URL('./fixtures/officials-prev.json', import.meta.url).pathname;
const CAL = parseCalendar(JSON.parse(readFileSync(new URL('../pipeline/officials/calendar.json', import.meta.url), 'utf8')));
const PAGES: Record<SpeakerSource, (n: string) => string> = {
  'clerk.house.gov': (n) => `<b>Rep. ${n}</b><br /><a href="https://www.speaker.gov/" title="Speaker of the House" aria-label="Rep. ${n}, Speaker of the House website">Speaker of the House</a>`,
  'house.gov': (n) => `<h2><a href="https://www.speaker.gov/">Speaker of the House</a></h2><img src="/x.jpg" alt="x"><h3>Rep. ${n}</h3><p>Elected by</p>`,
  'speaker.gov': (n) => `<title>Home - Speaker of the House ${n}</title>`,
  'uscis.gov': (n) => `<p><strong>47. What is the name of the Speaker of the House of Representatives now?</strong></p><ul><li>${n}</li><li>${n.split(' ').pop()}</li></ul>`,
};
const FILE: Record<SpeakerSource, string> = { 'clerk.house.gov': 'clerk', 'house.gov': 'house', 'speaker.gov': 'speaker', 'uscis.gov': 'uscis' };
interface Web { house120?: boolean; speaker: Partial<Record<SpeakerSource, string>>; usa?: Record<string, string>; nga?: Record<string, string> }
const SLUG: Record<string, string> = { CA: 'california', MI: 'michigan', NM: 'new-mexico', MN: 'minnesota', NV: 'nevada', WI: 'wisconsin', WY: 'wyoming', FL: 'florida', RI: 'rhode-island', TX: 'texas' };
const OLD: Record<string, string> = {};
for (const l of readFileSync(join(SRC, 'nga_governors_party.tsv'), 'utf8').split('\n')) { const [s, , n] = l.split('\t'); if (n) OLD[s] = n; }

/** 那一刻四个来源的样子 */
export function pages(w: Web): string {
  const d = mkdtempSync(join(tmpdir(), 'web-')); cpSync(SRC, d, { recursive: true }); mkdirSync(join(d, 'speaker'));
  if (w.house120) {
    let n = 0; const f = join(d, 'MemberData.xml');
    const xml = readFileSync(f, 'utf8').replace('<congress-num>119', '<congress-num>120').replace('<majority>R</majority>', '<majority>D</majority>')
      .replace(/<member>[\s\S]*?<\/member>/g, (m) => (/<official-name>[^<]/.test(m) && /<caucus>R/.test(m) && !/<bioguideID>(J000299)/.test(m) && ++n % 2 ? m.replace(/<official-name>[^<]*/, `<official-name>New Member ${n}`).replace(/<firstname>[^<]*/, '<firstname>New').replace(/<lastname>[^<]*/, `<lastname>Member ${n}`).replace(/<bioguideID>[^<]*/, `<bioguideID>N${String(n).padStart(6, '0')}`).replace(/<party>R/, '<party>D') : m));
    writeFileSync(f, xml);
  }
  for (const [s, n] of Object.entries(w.speaker)) writeFileSync(join(d, 'speaker', `${FILE[s as SpeakerSource]}.html`), PAGES[s as SpeakerSource](n));
  for (const [st, n] of Object.entries(w.nga ?? {})) { const f = join(d, 'nga_governors_party.tsv'), g = CAL.governors.find((x) => x.state === st); writeFileSync(f, readFileSync(f, 'utf8').replace(new RegExp(`^${SLUG[st]}\\t200\\t.*$`, 'm'), `${SLUG[st]}\t200\t${n}\t${g?.party === 'R' ? 'Republican' : 'Democratic'}\tx`)); }
  for (const [st, n] of Object.entries(w.usa ?? {})) { const f = join(d, 'usagov', `${SLUG[st]}.html`), t = readFileSync(f, 'utf8'); assert.ok(t.includes(OLD[SLUG[st]]), `${st} 页面里找不到 ${OLD[SLUG[st]]}`); writeFileSync(f, t.replaceAll(OLD[SLUG[st]], n)); }
  return d;
}
const J = 'Mike Johnson', H = 'Hakeem Jeffries', JAN1 = { MI: 'Jocelyn Benson', NM: 'Deb Haaland' }, JAN4 = { CA: 'Xavier Becerra', MN: 'Amy Klobuchar', NV: 'Aaron Ford', WI: 'David Crowley', WY: 'Eric Barlow' };
const old = { 'clerk.house.gov': J, 'house.gov': J, 'speaker.gov': J, 'uscis.gov': J }, two = { ...old, 'clerk.house.gov': H, 'house.gov': H };
/** 时间（UTC）、那一刻网上写着什么 */
export const STEPS: { at: string; what: string; web: Web }[] = [
  { at: '2026-12-31T14:00:00Z', what: '年底，nga.org 提早写了密歇根新州长', web: { speaker: old, nga: { MI: JAN1.MI } } },
  { at: '2027-01-01T22:00:00Z', what: '密歇根、新墨西哥就任；usa.gov 还没改', web: { speaker: old, nga: JAN1 } },
  { at: '2027-01-02T14:00:00Z', what: '前一天；众议院名单提早换成第 120 届，clerk 和 house.gov 也提早写了 Jeffries', web: { speaker: two, nga: JAN1, house120: true } },
  { at: '2027-01-03T14:00:00Z', what: '当天早上 9 点（美东），还没开会', web: { speaker: old, nga: JAN1 } },
  { at: '2027-01-03T18:00:00Z', what: '下午 1 点，已开会，官方页都还是旧的', web: { speaker: old, nga: JAN1 } },
  { at: '2027-01-03T20:00:00Z', what: '下午 3 点，众议院名单换了，只有一处写 Jeffries', web: { speaker: { ...old, 'clerk.house.gov': H }, nga: JAN1, house120: true } },
  { at: '2027-01-03T22:00:00Z', what: '下午 5 点，两处写 Jeffries', web: { speaker: two, nga: JAN1, house120: true } },
  { at: '2027-01-04T14:00:00Z', what: '加州等五州就职日早上，nga.org 提早写了', web: { speaker: two, nga: { ...JAN1, ...JAN4 }, house120: true } },
  { at: '2027-01-04T22:00:00Z', what: '下午，五州已就任；怀俄明两处都还没改', web: { speaker: two, nga: { ...JAN1, ...JAN4, WY: 'Mark Gordon' }, house120: true } },
  { at: '2027-01-05T14:00:00Z', what: '第二天，都追上来了；speaker.gov 和 USCIS 取不到', web: { speaker: { 'clerk.house.gov': H }, nga: { ...JAN1, ...JAN4 }, usa: JAN1, house120: true } },
];
export async function rehearse() {
  let prev = FIRST; const out: { at: string; what: string; errors: string[]; attention: string[]; notices: string[]; changes: string[]; data: any }[] = [];
  for (const s of STEPS) {
    const dir = join(mkdtempSync(join(tmpdir(), 'out-')), 'o'), before = JSON.parse(readFileSync(prev, 'utf8'));
    const r = await run({ out: dir, src: pages(s.web), prev, now: new Date(s.at), log: () => {}, photos: false, pins: [] });
    out.push({ ...s, errors: r.errors, attention: r.attention ?? [], notices: r.notices ?? [], changes: r.data ? listChanges(before, r.data) : [], data: r.data });
    if (r.ok) prev = join(dir, 'officials.json');
  }
  return out;
}
const show = process.argv.includes('--show');
if (show) for (const x of await rehearse()) {
  const s = x.data?.states.byState, reps = x.changes.filter((c) => c.includes('众议员'));
  console.log(`\n## ${x.at.slice(5, 16).replace('T', ' ')} UTC：${x.what}`);
  console.log(`议长：${x.data.national.answers['2025-30']?.[0] ?? '（拿掉，app 写「到 uscis.gov 看」）'} · 众议院第 ${x.data.congress} 届 · 州长 ${['MI', 'NM', 'CA', 'MN', 'NV', 'WI', 'WY'].map((k) => `${k} ${s[k].governor.name}`).join('、')}`);
  console.log(`变了：${[...x.changes.filter((c) => !c.includes('众议员')), ...(reps.length ? [`众议员 ${reps.length} 席`] : [])].join('；') || '没有'}`);
  for (const a of x.attention) console.log(`要人看：${a}`); for (const e of x.errors) console.log(`停下：${e}`);
}
else {
  const at = async (i: number) => (await done)[i], done = rehearse(), gov = (x: any, st: string) => x.data.states.byState[st].governor.name;
  test('演练：每一趟都出得来名单，app 认得，日期和版本从不倒退', async () => {
    let v = 0, d = ''; for (const x of await done) { assert.deepEqual(x.errors, [], x.what); assert.ok(parseOfficials(x.data)); assert.ok(x.data.dataVersion >= v && x.data.national.asOf >= d, x.what); v = x.data.dataVersion; d = x.data.national.asOf; }
  });
  test('演练：没就任不提前换——州长、众议院、议长都是', async () => {
    assert.equal(gov(await at(0), 'MI'), 'Gretchen Whitmer'); assert.deepEqual((await at(0)).attention, []);
    const x = await at(2); assert.equal(x.data.congress, 119); assert.equal(x.data.national.answers['2025-30'][0], J); assert.deepEqual(x.changes, []); assert.match(x.notices.join(), /先用上一版/);
    assert.equal(gov(await at(7), 'CA'), 'Gavin Newsom');
  });
  test('演练：就任以后一处官方页写了就换，usa.gov 慢也不拖别的州', async () => {
    assert.deepEqual([gov(await at(1), 'MI'), gov(await at(1), 'NM')], ['Jocelyn Benson', 'Deb Haaland']);
    const x = await at(8); assert.deepEqual(['CA', 'MN', 'NV', 'WI', 'WY'].map((s) => gov(x, s)), ['Xavier Becerra', 'Amy Klobuchar', 'Aaron Ford', 'David Crowley', 'Mark Gordon']); assert.match(x.attention.join('\n'), /WY 州长：Eric Barlow 应在 2027-01-04 就任/);
    assert.equal(gov(await at(9), 'WY'), 'Eric Barlow');
  });
  test('演练：开会以后到选出来之前不给旧议长；两处一致、名单换届、多数党才换', async () => {
    assert.equal((await at(3)).data.national.answers['2025-30'][0], J);
    for (const i of [4, 5]) { const x = await at(i); assert.ok(!('2025-30' in x.data.national.answers) && !('2008-47' in x.data.national.answers), x.what); assert.match(x.attention.join('\n'), /议长还没确认/); assert.ok(x.data.national.answers['2025-38']); }
    const y = await at(6); assert.deepEqual(y.data.national.answers['2008-47'], ['Hakeem S. Jeffries', 'Hakeem Jeffries', 'Jeffries']); assert.equal(y.data.national.asOf, '2027-01-03');
    assert.equal((await at(9)).data.national.answers['2025-30'][0], 'Hakeem S. Jeffries', '后来取不到两处，保留已经确认的'); assert.match((await at(9)).attention.join('\n'), /先保留 Hakeem S. Jeffries/);
  });
  test('演练：换届那天众议院一百多席一起变也放行；同样的变动放在平常日子照旧拦下', async () => {
    const x = await at(5); assert.ok(x.changes.filter((c) => c.includes('众议员')).length > 100);
    const r = await run({ out: join(mkdtempSync(join(tmpdir(), 'out-')), 'o'), src: pages({ speaker: old, house120: true }), prev: (() => { const f = join(mkdtempSync(join(tmpdir(), 'p-')), 'p.json'); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(FIRST, 'utf8')), congress: 120 })); return f; })(), now: new Date('2027-03-01T14:00:00Z'), log: () => {}, photos: false, pins: [] });
    assert.equal(r.ok, false); assert.match(r.errors.join(), /先拦下等人看/);
  });
  test('议长：旧的两处一致也不算（还不是多数党）；一处不算；名单里没有的不算；四页今天的写法都读得出', () => {
    const base = { bank: [J], before: [J], prevCongress: 119, congress: 120, majority: 'D', cal: CAL, now: new Date('2027-01-03T20:00:00Z'), members: [{ name: 'Mike Johnson', accepted: ['Mike Johnson', 'Johnson'], party: 'R', district: '4', bioguideId: 'J000299' }, { name: 'Hakeem S. Jeffries', accepted: ['Hakeem S. Jeffries', 'Jeffries'], party: 'D', district: '8', bioguideId: 'J000294' }] };
    const said = (o: Partial<Record<SpeakerSource, string>>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [v]]));
    assert.equal(pickSpeaker({ ...base, said: said(old) }).answers, null); assert.equal(pickSpeaker({ ...base, said: said({ 'clerk.house.gov': H }) }).answers, null); assert.equal(pickSpeaker({ ...base, said: said({ 'clerk.house.gov': 'Jane Roe', 'house.gov': 'Jane Roe' }) }).answers, null);
    assert.equal(pickSpeaker({ ...base, congress: 119, said: said(two) }).answers, null, '众议院名单还没换届'); assert.equal(pickSpeaker({ ...base, said: said(two) }).answers![0], 'Hakeem S. Jeffries'); assert.equal(pickSpeaker({ ...base, said: {} }).answers, null);
    assert.equal(pickSpeaker({ ...base, now: new Date('2027-01-03T16:59:00Z'), said: said(two) }).answers![0], J);
    for (const [s, make] of Object.entries(PAGES)) { assert.equal(readSpeaker(s as SpeakerSource, make(H))[0], H, s); assert.deepEqual(readSpeaker(s as SpeakerSource, '<p>vacant</p>'), [], s); }
  });
  test('州长：读不出一页只冻这一州；日历上的人不看党派页也能对上称呼和缩写', () => {
    const make = (name: string, party?: string) => ({ name, accepted: [name], party }), prev = make('Mike DeWine', 'R'), entry = { state: 'OH', name: 'Amy Acton', party: 'D' as const, takesOffice: '2027-01-11', sources: ['https://x.gov/'] }, o = { state: 'OH', prev, entry, make, now: new Date('2027-01-11T22:00:00Z') };
    assert.equal(pickGovernor({ ...o, usa: null, nga: { name: 'Dr. Amy Acton', party: 'D' } }).person!.name, 'Dr. Amy Acton'); assert.ok(pickGovernor({ ...o, usa: null, nga: null }).frozen); assert.equal(pickGovernor({ ...o, usa: null, nga: null }).person, prev);
    assert.ok(samePerson('Brian P. Kemp', 'Brian Kemp') && samePerson('Angus S. King, Jr.', 'Angus King') && !samePerson('Rob Sand', 'Rob Sanders') && !samePerson(null, null)); assert.ok(!inOffice(entry, new Date('2027-01-11T14:00:00Z')));
  });
  test('放宽只管该换的人：日历上写的是甲，官方页却是乙，照旧算意外', () => {
    const o = { cal: CAL, now: new Date('2027-01-05T14:00:00Z'), prevCongress: 120, congress: 120 }, c = (seat: string, after: string) => ({ kind: 'governor' as const, seat, before: 'x', after });
    assert.deepEqual(unexpectedChanges([c('CA 州长', 'Xavier Becerra (D)'), c('CA 州长', 'Someone Else (D)'), c('TX 州长', 'Gina Hinojosa (D)'), c('OR 州长', 'New (D)')], o).map((x) => x.after), ['Someone Else (D)', 'Gina Hinojosa (D)', 'New (D)']);
  });
  test('要人看的 issue：同一件事不重复开，好了的关掉，别的 issue 不碰；标题不随天变', () => {
    const wy = 'WY 州长：Eric Barlow 应在 2027-01-04 就任，两处官方页还写 Mark Gordon'; assert.equal(titleOf(wy), '要人看：WY 州长');
    assert.deepEqual(plan([wy, '新国会已经开始，议长还没确认'], [{ number: 7, title: '要人看：WY 州长' }, { number: 8, title: '要人看：TX 州长对不上' }, { number: 9, title: '官员名单每日抓取失败 2027-01-02' }]), { create: [{ title: '要人看：新国会已经开始', body: '新国会已经开始，议长还没确认' }], close: [8] });
  });
  test('照片站拦了（403）：名单照常出，照片沿用上一版，写进要人看', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'out-')), 'o'), r = await run({ out: dir, src: pages({ speaker: old }), prev: FIRST, prevPhotos: new URL('../public', import.meta.url).pathname, now: new Date('2026-12-28T14:00:00Z'), log: () => {}, pins: [], wait429Ms: 0, photosFetch: (async () => new Response('no', { status: 403 })) as typeof fetch });
    assert.deepEqual(r.errors, []); assert.equal(r.attention!.length, 1); assert.match(r.attention![0], /照片这一步失败.*403/); assert.ok(JSON.parse(readFileSync(join(dir, 'photos-manifest.json'), 'utf8')).missing.length > 0);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).files.map((f: { path: string }) => f.path).slice(0, 3), ['officials.json', 'CHANGES.md', 'photos-manifest.json']);
  });
  test('抓取：断线再试一次；议长那几页被拒绝不拖住名单、也不再试；名单页被拒绝照旧整次停', async () => {
    const real = globalThis.fetch, calls: string[] = []; const page = (deny: string) => (async (u: string) => { calls.push(u); if (u.includes('MemberData') && calls.filter((x) => x === u).length === 1) throw new TypeError('fetch failed'); return new Response('x', { status: u.includes(deny) ? 403 : 200 }); }) as unknown as typeof fetch;
    const wait = globalThis.setTimeout; (globalThis as any).setTimeout = (f: () => void) => wait(f, 0);
    try {
      globalThis.fetch = page('speaker.gov/'); const got = await fetchAll(mkdtempSync(join(tmpdir(), 'f-')), () => {}); assert.equal(got.length, 105); assert.equal(calls.filter((u) => u.includes('MemberData')).length, 2); assert.equal(calls.filter((u) => u === 'https://www.speaker.gov/').length, 1);
      calls.length = 0; globalThis.fetch = page('senators_cfm'); await assert.rejects(fetchAll(mkdtempSync(join(tmpdir(), 'f-')), () => {}), /403/); assert.equal(calls.length, 3);
    } finally { globalThis.fetch = real; globalThis.setTimeout = wait; }
  });
  test('参议员去当州长、席位空着：这个州照实写一位，要人看，名单照常出', async () => {
    const d = pages({ speaker: old }), f = join(d, 'senators_cfm.xml'); writeFileSync(f, readFileSync(f, 'utf8').replace(/<member>(?:(?!<\/member>)[\s\S])*<last_name>Klobuchar<[\s\S]*?<\/member>/, ''));
    const r = await run({ out: join(mkdtempSync(join(tmpdir(), 'out-')), 'o'), src: d, prev: FIRST, now: new Date('2026-12-28T14:00:00Z'), log: () => {}, photos: false, pins: [] });
    assert.deepEqual(r.errors, []); assert.deepEqual(r.data!.states.byState.MN.senators.map((p) => p.name), ['Tina Smith']); assert.match(r.attention!.join(), /MN 参议员现在只有 1 位/); assert.ok(parseOfficials(r.data));
  });
}
