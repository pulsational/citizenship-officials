/// <reference types="node" />
// 换届（每逢新一届国会、各州州长就职）那几天的规矩。纯函数，测试直接喂假页面、假时间。三条原则：
//   1. 没有就任不提前换：官方页提早写了新人，先不动，等到就任时刻以后才换。
//   2. 一处对不上只冻那一处：保留上一版，写进 attention（workflow 开 issue），别的照常更新。
//   3. 议长要两处以上官方页写同一个人，而且他在新一届众议院名单里、是多数党，才算选出来；
//      新国会开始以后、还没确认之前，把议长两道题从名单里拿掉——app 会显示官方那句「到 uscis.gov/citizenship/testupdates 看」，不拿旧名字判对错。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OfficialsData, Person, Rep, StateOfficials, Vacancy } from '../../src/officials/index.ts';

export const SPEAKER_QUESTIONS = ['2025-30', '2008-47'] as const;
/** 新国会开始以后，这些天里参议员换人算换届 */
export const SENATE_WINDOW_DAYS = 14;
/** 新国会开始前，参议员一次换到这么多位 = 名单提早换了 */
export const EARLY_SENATORS = 3;
/** 日历以外的州，一次最多冻这么多；再多就是来源坏了，整次停下 */
export const MAX_UNEXPECTED_FROZEN = 5;
const DAY = 86_400_000;

export interface CalendarGovernor { state: string; name: string; party: 'D' | 'R' | 'I'; takesOffice: string; sources: string[]; note?: string }
export interface TransitionCalendar { congress: { number: number; starts: string }; governors: CalendarGovernor[] }

/** calendar.json → 检查过的日历；哪一项不对就抛异常（宁可整次停下，也不悄悄漏一个州） */
export function parseCalendar(raw: any): TransitionCalendar {
  const bad = (why: string): never => { throw new Error(`换届日历${why}`); };
  if (!raw || !Number.isInteger(raw.congress?.number) || Number.isNaN(Date.parse(raw.congress?.starts))) bad('：congress 要有 number 和 starts');
  if (!Array.isArray(raw.governors)) bad('：governors 不是数组');
  const seen = new Set<string>();
  for (const g of raw.governors) {
    if (!/^[A-Z]{2}$/.test(g?.state) || seen.has(g.state)) bad(`：州代码不对或重复 ${g?.state}`);
    seen.add(g.state);
    if (typeof g.name !== 'string' || !g.name.trim() || !['D', 'R', 'I'].includes(g.party)) bad(`：${g.state} 缺名字或党派`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(g.takesOffice)) bad(`：${g.state} 就职日要 YYYY-MM-DD`);
    if (!Array.isArray(g.sources) || !g.sources.length || !g.sources.every((u: unknown) => typeof u === 'string' && u.startsWith('https://'))) bad(`：${g.state} 至少一个 https 出处`);
  }
  return raw;
}

/** 就职日的美东下午 4 点起算就任：各州多在当地中午前后宣誓，早上那趟不算 */
export const inOffice = (g: Pick<CalendarGovernor, 'takesOffice'>, now: Date) => now.getTime() >= Date.parse(`${g.takesOffice}T21:00:00Z`);

const bare = (n: string) => n.normalize('NFD').replace(/\p{M}/gu, '').replace(/\b(?:Dr|Rep|Gov|Governor|Speaker)\.?\s+/g, '').replace(/,?\s+(?:Jr|Sr)\.?$|,?\s+(?:II|III|IV)$/, '').replace(/"[^"]*"/g, ' ').replace(/\b[A-Z]\.\s*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** 同一个人：去掉称呼、后缀、中间名缩写以后一样 */
export const samePerson = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && bare(a) === bare(b);

/* ---- 州长 ---- */
export type GovernorPick = { person: Person | null; note?: string; frozen?: string; pin?: 'in-use' | 'removable' };
/**
 * 一个州的州长写谁。usa / nga = 两处官方页写的名字（读不出 = null），prev = 上一版。
 * 两处一致就用；不一致时，日历上的人已经到了就任时刻、而且有一处官方页写了他，也用。其余保留上一版，说明写在 frozen。
 */
export function pickGovernor(o: { state: string; usa: string | null; nga: { name: string; party: string } | null; prev: Person | null; entry?: CalendarGovernor; now: Date; make: (name: string, party?: string) => Person }): GovernorPick {
  const { state, usa, nga, prev, entry, now, make } = o, agree = samePerson(usa, nga?.name), said = `usa.gov 写 ${usa ?? '（读不出）'}，nga.org 写 ${nga?.name ?? '（读不出）'}`;
  if (entry && !inOffice(entry, now)) {
    if ((samePerson(usa, entry.name) || samePerson(nga?.name, entry.name)) && prev && !samePerson(prev.name, entry.name))
      return { person: prev, note: `${state} 官方页已经写 ${entry.name}，${entry.takesOffice} 才就任，先不换` };
  } else if (entry && !agree && (samePerson(usa, entry.name) || samePerson(nga?.name, entry.name)))
    return { person: make(samePerson(nga?.name, entry.name) ? nga!.name : usa!, entry.party), note: `${state} 州长换成 ${entry.name}：${entry.takesOffice} 就任，一处官方页已更新（${said}）` };
  if (agree) {
    const late = entry && inOffice(entry, now) && !samePerson(usa, entry.name);
    const person = make(usa!, nga!.party);
    return late ? { person, frozen: `${state} 州长：${entry.name} 应在 ${entry.takesOffice} 就任，两处官方页还写 ${usa}` } : { person };
  }
  return { person: prev, frozen: `${state} 州长对不上：${said}；先保留上一版 ${prev?.name ?? '（没有）'}` };
}

/* ---- 众议院 ---- */
export const congressOf = (xml: string) => Number(/<congress-num>(\d+)<\/congress-num>/.exec(xml)?.[1]) || null;
export const majorityOf = (xml: string) => /<majority>([DRI])<\/majority>/.exec(xml)?.[1] ?? null;

/* ---- 议长 ---- */
export type SpeakerSource = 'clerk.house.gov' | 'house.gov' | 'speaker.gov' | 'uscis.gov';
export const SPEAKER_PAGES: { source: SpeakerSource; url: string; file: string }[] = [
  { source: 'clerk.house.gov', url: 'https://clerk.house.gov/', file: 'speaker/clerk.html' },
  { source: 'house.gov', url: 'https://www.house.gov/leadership', file: 'speaker/house.html' },
  { source: 'speaker.gov', url: 'https://www.speaker.gov/', file: 'speaker/speaker.html' },
  { source: 'uscis.gov', url: 'https://www.uscis.gov/citizenship/testupdates', file: 'speaker/uscis.html' },
];
const NAME = String.raw`([A-Z][\p{L}.'’-]*(?:\s+[A-Z][\p{L}.'’-]*){1,4})`;
/** 每一页写的议长；读不出（页面改版、写着空缺）= 空数组。uscis 那页给出全部可接受的说法 */
export function readSpeaker(source: SpeakerSource, html: string): string[] {
  const text = html.replace(/&#0?39;|&rsquo;|&apos;/g, "'").replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&');
  const one = (re: string) => { const m = new RegExp(re, 'u').exec(text); return m ? [m[1].replace(/\s+/g, ' ').trim()] : []; };
  if (source === 'clerk.house.gov') return one(`aria-label="Rep\\.\\s+${NAME},\\s+Speaker of the House`);
  if (source === 'house.gov') return one(`Speaker of the House(?:</a>)?</h2>(?:\\s*<img[^>]*>)?\\s*<h3>Rep\\.\\s+${NAME}</h3>`);
  if (source === 'speaker.gov') return one(`<title>[^<]*Speaker of the House ${NAME}\\s*(?:[-–|][^<]*)?</title>`);
  const list = /name of the Speaker of the House of Representatives now\?[\s\S]{0,60}?<ul>([\s\S]*?)<\/ul>/.exec(text)?.[1] ?? '';
  return [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
}
export function readSpeakers(src: string): Partial<Record<SpeakerSource, string[]>> {
  return Object.fromEntries(SPEAKER_PAGES.filter((p) => existsSync(join(src, p.file))).map((p) => [p.source, readSpeaker(p.source, readFileSync(join(src, p.file), 'utf8'))]));
}
export interface SpeakerPick { answers: string[] | null; note?: string; attention?: string }
/**
 * 议长这两道题写什么。before = 上一版写的（null = 上一版就是空着），prevCongress = 上一版是第几届，bank = 题库里记的。
 * answers null = 拿掉这两题。
 */
export function pickSpeaker(o: { said: Partial<Record<SpeakerSource, string[]>>; before: string[] | null; bank: string[]; prevCongress: number; congress: number | null; majority: string | null; members: Rep[]; cal: TransitionCalendar; now: Date }): SpeakerPick {
  const { said, before, bank, cal, now } = o, started = now.getTime() >= Date.parse(cal.congress.starts), settled = o.prevCongress >= cal.congress.number && !!before;
  const all = Object.entries(said) as [SpeakerSource, string[]][], what = all.map(([s, n]) => `${s} 写 ${n[0] ?? '（读不出）'}`).join('，') || '四处都没取到';
  const agreed = all.map(([, n]) => n[0]).find((n) => n && all.filter(([, x]) => samePerson(x[0], n)).length >= 2) ?? null;
  if (!started) {
    const now0 = before ?? bank;
    return agreed && !samePerson(agreed, now0[0]) ? { answers: now0, note: `官方页已经写 ${agreed}，新国会还没开始，先不换`, attention: `议长：官方页写 ${agreed}，名单还是 ${now0[0]}，要人看（${what}）` } : { answers: now0 };
  }
  const member = agreed ? o.members.filter((m) => samePerson(m.name, agreed) || m.accepted.some((a) => samePerson(a, agreed))) : [];
  const elected = agreed && (o.congress ?? 0) >= cal.congress.number && member.length === 1 && member[0].party === o.majority;
  if (elected) {
    const uscis = said['uscis.gov'] ?? [];
    // 显示用书记官处的全名（app 里预录的名字读音按这个写法找）；USCIS 列出的说法也都算对
    return { answers: [...new Set([member[0].name, agreed, ...member[0].accepted, ...(samePerson(uscis[0], agreed) ? uscis : [])])], ...(settled && samePerson(before![0], agreed) ? {} : { note: `议长：${agreed}（${what}）` }) };
  }
  if (settled) return { answers: before, attention: `议长没法再确认，先保留 ${before![0]}：${what}` };
  return { answers: null, attention: `新国会已经开始，议长还没确认，两道题先不给名字：${what}；众议院名单是第 ${o.congress ?? '?'} 届${agreed && !member.length ? `，里面没有 ${agreed}` : ''}` };
}

/* ---- 哪些变动是换届该有的 ---- */
export interface SeatChange { kind: 'representative' | 'senator' | 'governor'; seat: string; before: string | null; after: string | null }
/** 该有的不算进「一次变太多」；剩下的照旧超过 20 就拦 */
export function unexpectedChanges(changes: SeatChange[], o: { cal: TransitionCalendar; now: Date; prevCongress: number; congress: number }): SeatChange[] {
  const start = Date.parse(o.cal.congress.starts), t = o.now.getTime();
  return changes.filter((c) => {
    if (c.kind === 'representative') return !(o.congress > o.prevCongress && t >= start);
    if (c.kind === 'senator') return !(t >= start && t < start + SENATE_WINDOW_DAYS * DAY);
    const g = o.cal.governors.find((x) => c.seat.startsWith(`${x.state} `));
    return !(g && inOffice(g, o.now) && samePerson(c.after?.replace(/\s*\([DRI]\)$/, ''), g.name));
  });
}
/** 新国会的名单提早出现时，众议院整个用上一版的 */
export function keepHouse(states: Record<string, StateOfficials>, prev: OfficialsData): void {
  for (const [st, s] of Object.entries(states)) {
    const p = prev.states.byState[st]; if (!p) continue;
    s.representatives = p.representatives; if (p.vacancies) s.vacancies = p.vacancies as Vacancy[]; else delete s.vacancies;
  }
}
