/// <reference types="node" />
// 任务 CS：官员名单定时抓取，一条命令跑完。
//
//   source scripts/env.sh
//   node pipeline/officials/run.ts --out pipeline/officials/out                 # 抓取 → 生成 → 校验 → 写产物
//   node pipeline/officials/run.ts --out … --prev <上一版 officials.json>      # 默认和 public/officials.json（上次发布的）比
//   node pipeline/officials/run.ts --out … --src <已经抓好的目录>              # 不联网，用现成的原始页面（测试、复跑用）
//   node pipeline/officials/run.ts --out … --allow-big-change                  # 换届那天手动放行「变动太多」
//
// 产物（--out 目录，校验全过才写；任何一步失败退出码 1，不留产物）：
//   officials.json  app 用的格式 + dataVersion、generatedAt、fetched（每个来源的 URL、抓取时间、状态、大小、sha256）
//   manifest.json   产物文件的 sha256 和大小
//   CHANGES.md      和上一版比：谁上谁下、空缺变化（人话），加一节「照片：新增几张、还缺谁」
//   photos-manifest.json + photos/<id>.jpg   照片（pipeline/officials/photos.ts：新面孔才去 Commons 找，已有的沿用；--no-photos 跳过）
//   上一版照片默认取 app 里打包的 assets/officials/（--prev-photos 可改；每日 workflow 用 --prev-photos public = 上次发布的远程照片）
//   任务 PH：app 已经打包了照片的人（pipeline/officials/bundled-photo-ids.json，--bundled-ids 可改；id 和名字都对得上才算）跳过，只给其余的人找照片
// ZIP 表（Census ZCTA × 国会选区）不进每日流程，手动跑 scripts/officials/build-zcta.ts（换届时一起换）。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOfficials, parsePins, STATE_CODE } from '../../scripts/officials/build.ts';
import type { GovernorPin } from '../../scripts/officials/build.ts';
import { parseOfficials } from '../../src/officials/index.ts';
import { STATE_SLUGS, fetchAll, ngaTsv } from './fetch.ts';
import type { Fetched, Unread } from './fetch.ts';
import { changesMarkdown, validateOfficials } from './validate.ts';
import { photoStep, photosMarkdown } from './photos.ts';
import { BUNDLED_IDS_FILE, loadBundledIds } from './bundled-ids.ts';
import type { PipelineOfficials, Withheld } from './validate.ts';
import { congressOf, keepHouse, majorityOf, parseCalendar, pickSpeaker, readSpeakers, EARLY_SENATORS, SPEAKER_QUESTIONS } from './transition.ts';
import type { TransitionCalendar } from './transition.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

/** 内容指纹：不算 asOf / generatedAt / fetched 这些每天都变的字段，人和党派没变就是同一版 */
export function contentHash(d: { national: unknown; states: { byState: unknown }; unfilled?: string[] }): string {
  // 没填的席位也算内容：整州不给时填上一席，名单里的人不变，也要重新发布
  return sha(JSON.stringify({ national: d.national, byState: d.states.byState, ...(d.unfilled?.length ? { unfilled: d.unfilled } : {}) }));
}

/** 换届日历：谁哪天就任，带出处 */
export const CALENDAR_FILE = join(ROOT, 'pipeline', 'officials', 'calendar.json');

export interface RunOptions {
  /** 测试用；不给就读 calendar.json */
  calendar?: TransitionCalendar;
  out: string; src?: string; prev?: string; allowBigChange?: boolean; now?: Date; log?: (s: string) => void;
  /** 照片：photos=false 跳过；prevPhotos 默认 assets/officials；photosFetch / wait429Ms 给测试换成假的 */
  photos?: boolean; prevPhotos?: string; photosFetch?: typeof fetch; wait429Ms?: number;
  /** 任务 PH：app 已打包照片的人（id → 名字），id 和名字都对得上的照片这一步跳过（命令行默认读 bundled-photo-ids.json） */
  bundledPhotos?: ReadonlyMap<string, string>;
  /** 州长手动 pin：直接给（测试用），或者给文件路径；都不给就读 pipeline/officials/overrides.json（不存在 = 没有 pin；写坏了 = 整次失败） */
  pins?: GovernorPin[]; overridesFile?: string;
}

export const OVERRIDES_FILE = join(ROOT, 'pipeline', 'officials', 'overrides.json');

export async function run(o: RunOptions): Promise<{ ok: boolean; errors: string[]; data?: PipelineOfficials; notices?: string[]; attention?: string[] }> {
  const log = o.log ?? console.log;
  // 0. 手动 pin（先读，写坏了就不用抓了）
  let pins: GovernorPin[], calendar: TransitionCalendar;
  try { calendar = o.calendar ?? parseCalendar(JSON.parse(readFileSync(CALENDAR_FILE, 'utf8'))); }
  catch (err) { const msg = `calendar.json 读不了：${err instanceof Error ? err.message : err}`; log(msg); return { ok: false, errors: [msg] }; }
  try {
    const file = o.overridesFile ?? OVERRIDES_FILE;
    pins = o.pins ?? (existsSync(file) ? parsePins(JSON.parse(readFileSync(file, 'utf8'))) : []);
  } catch (err) {
    const msg = `overrides.json 读不了：${err instanceof Error ? err.message : err}`;
    log(msg);
    return { ok: false, errors: [msg] };
  }
  // 1. 抓取（或用现成目录）
  let src = o.src, fetched: Fetched[];
  if (!src) {
    src = mkdtempSync(join(tmpdir(), 'officials-src-'));
    log(`抓取到 ${src}`);
    fetched = await fetchAll(src, log);
  } else {
    const idx = join(src, '_index.tsv');
    fetched = existsSync(idx) ? readFileSync(idx, 'utf8').trim().split('\n').filter((l) => l && !l.startsWith('#')).map((l) => {
      const [fetchedAt, status, url, file, bytes, h] = l.split('\t');
      return { fetchedAt, status: Number(status), url, file, bytes: Number(bytes), sha256: h };
    }) : [];
  }
  // 2. 生成：nga 页面 → 州长党派表，再走 build.ts 同一套解析
  const ngaDir = join(src, 'nga');
  const unreadFile = join(src, 'unread.json');
  const unread: Unread[] = existsSync(unreadFile) ? JSON.parse(readFileSync(unreadFile, 'utf8')) : [];
  if (existsSync(ngaDir) || unread.some((u) => u.site === 'nga.org')) {
    writeFileSync(join(src, 'nga_governors_party.tsv'), ngaTsv(STATE_SLUGS.filter((slug) => !unread.some((u) => u.site === 'nga.org' && u.slug === slug)).map((slug) => ({ slug, html: readFileSync(join(ngaDir, `${slug}.html`), 'utf8') }))));
  }
  const bank = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'bank.json'), 'utf8'));
  const fetchedDate = (fetched.map((f) => f.fetchedAt).sort().pop() ?? (o.now ?? new Date()).toISOString()).slice(0, 10);
  const prevPath = o.prev ?? join(ROOT, 'public', 'officials.json');
  const prevRaw = existsSync(prevPath) ? JSON.parse(readFileSync(prevPath, 'utf8')) : null;
  const prev = prevRaw && parseOfficials(prevRaw) ? prevRaw : null;
  const prevVersion: number = prev?.dataVersion ?? 0;
  const now = o.now ?? new Date();
  const { data, problems, notices, attention, pinStatus, unfilled: nameless } = buildOfficials(src, bank, fetchedDate, { pins, today: now.toISOString().slice(0, 10), now, prev, calendar });
  // 2b. 新一届众议院：没开始不提前换；开始了名单还没更新，开 issue
  const xml = readFileSync(join(src, 'MemberData.xml'), 'utf8'), started = now.getTime() >= Date.parse(calendar.congress.starts);
  const prevCongress: number = prev?.congress ?? calendar.congress.number - 1;
  let congress = congressOf(xml) ?? prevCongress;
  const members = Object.values(data.states.byState).flatMap((s) => s.representatives);
  if (!started && congress >= calendar.congress.number && prev) {
    keepHouse(data.states.byState, prev); congress = prevCongress;
    notices.push(`书记官处已经是第 ${calendar.congress.number} 届名单，${calendar.congress.starts} 才开始，先用上一版`);
  } else if (started && congress < calendar.congress.number) attention.push({ state: null, text: `第 ${calendar.congress.number} 届国会已经开始，书记官处的众议员名单还是第 ${congress} 届` });
  // 开会前提早换成新名单时，没填的席位随上一版一起算
  const heldOver = !started && congress === prevCongress && congressOf(xml) !== prevCongress;
  const unfilled: string[] = heldOver ? prev?.unfilled ?? [] : nameless;
  // 2b2. 新参议员：开会前一次换 3 位以上是名单提早换了，整个用上一版；零星的补任照常
  if (!started && prev) {
    const came = Object.entries(data.states.byState).flatMap(([st, s]) => s.senators.filter((p) => !(prev.states.byState[st]?.senators ?? []).some((q: { name: string }) => q.name === p.name)));
    if (came.length >= EARLY_SENATORS) {
      for (const [st, s] of Object.entries(data.states.byState)) s.senators = prev.states.byState[st]?.senators ?? s.senators;
      attention.push({ state: null, text: `参议员：senate.gov 在新国会开始（${calendar.congress.starts}）前一次换了 ${came.length} 位，先用上一版，要人看（${came.map((p) => p.name).join('、')}）` });
    }
  }
  // 州页取不到：每个站点一条
  for (const site of ['usa.gov', 'nga.org'] as const) {
    const codes = unread.filter((u) => u.site === site);
    if (codes.length) attention.push({ state: null, text: `${site} 州页取不到：${codes.map((u) => STATE_CODE[u.slug]).join('、')}（${codes.length} 个州，${codes[0].why}）。这些州的州长沿用上一版` });
  }
  // 2c. 议长
  const [first, second] = SPEAKER_QUESTIONS;
  const speaker = pickSpeaker({ said: readSpeakers(src), before: prev ? prev.national.answers[first] ?? null : null, bank: data.national.answers[first], prevCongress, congress, majority: majorityOf(xml), members, cal: calendar, now });
  if (speaker.note) notices.push(speaker.note);
  if (speaker.attention) attention.push({ state: null, text: speaker.attention });
  for (const id of [first, second]) { if (speaker.answers) data.national.answers[id] = speaker.answers; else delete data.national.answers[id]; }
  // 全国类的日期只往前走：app 不收日期变旧的名单。议长变了，日期写今天
  const changed = prev && JSON.stringify(prev.national.answers[first] ?? null) !== JSON.stringify(speaker.answers);
  data.national.asOf = [data.national.asOf, prev?.national.asOf ?? '', ...(changed ? [now.toISOString().slice(0, 10)] : [])].sort().pop()!;
  // 2d. 有一席没填名字的州，众议员整个先不给：只写一部分的话，跨两个选区的 ZIP 会把另一席的人当成答案。填齐了下一趟自动回来。
  //     放在认议长之后：议长那个州也可能在里面。正式空缺（脚注写了 vacancy）不算没填，照写
  const since = new Map((prev?.withheld ?? []).map((w: Withheld) => [w.state, w.since]));
  const withheld: Withheld[] = heldOver ? prev?.withheld ?? [] : [...new Set(unfilled.map((u) => u.split('-')[0]))].sort().map((state) => {
    const s = data.states.byState[state], seats = s.representatives.map((r) => r.district);
    s.representatives = [];
    return { state, since: since.get(state) ?? now.toISOString(), seats };
  });
  if (withheld.length) attention.push({ state: null, text: `现在不给众议员的州：${withheld.map((w) => w.state).join('、')}。书记官处这些席位还没填名字：${unfilled.join('、')}。填齐了自动恢复；官方名单 https://clerk.house.gov/Members` });
  for (const n of notices) log(`注意：${n}`);
  for (const a of attention) log(`要人看：${a.text}`);
  // 3. 版本：和上一版比内容变了才 +1
  const same = prev && contentHash(prev) === contentHash(data);
  // generatedAt 取生成这一刻（抓取之后），不是程序启动的时间
  const next: PipelineOfficials = { ...data, dataVersion: same ? Math.max(prevVersion, 1) : prevVersion + 1, generatedAt: (o.now ?? new Date()).toISOString(), congress, unfilled, withheld, fetched };
  // 4. 校验（选区表 = 打包的 ZIP 表里的 435 个选区）
  const zips = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'zctaDistricts.json'), 'utf8'));
  const { errors, changes } = validateOfficials(next, prev, problems, { expectedDistricts: new Set(Object.keys(zips.districts)), allowBigChange: o.allowBigChange, calendar, now, attention });
  if (parseOfficials(next) === null) errors.push('app 端的 parseOfficials 不认这份数据');
  if (errors.length) {
    log(`校验没过，${errors.length} 条，不出产物：\n  ${errors.join('\n  ')}`);
    return { ok: false, errors };
  }
  // 5. 写产物：先写临时目录，全写好再整个换过去（不会留下半份）
  const outDir = resolve(o.out);
  const tmp = `${outDir}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const offJson = JSON.stringify(next, null, 1) + '\n';
  const changesMd = changesMarkdown(changes, prev ? `${prevPath.replace(ROOT + '/', '')}（dataVersion ${prevVersion || '无'}，按州数据截至 ${prev.states.asOf}）` : '（没有上一版）', next, notices);
  let photoMd = '';
  const outFiles = ['officials.json', 'CHANGES.md'];
  if (o.photos !== false) {
    // 照片：找不到的留空、下次再找；被拦（403）就整次失败，不留产物
    try {
      const prevPhotos = o.prevPhotos ?? join(ROOT, 'assets', 'officials');
      const r = await photoStep({ data: next, prevDir: existsSync(prevPhotos) ? prevPhotos : null, outDir: tmp, fetch: o.photosFetch, now: o.now, wait429Ms: o.wait429Ms, log, bundled: o.bundledPhotos });
      photoMd = photosMarkdown(r);
      outFiles.push('photos-manifest.json', ...r.manifest.entries.map((e) => e.file));
    } catch (err) {
      // 换届那天新面孔上百，照片站拦一下就把名单也拖住不行：照片用上一版的，名单照常出，开 issue，明天再找
      const msg = `照片这一步失败，先用上一版的照片：${err instanceof Error ? err.message : err}`;
      log(`要人看：${msg}`);
      attention.push({ state: null, text: msg });
      rmSync(join(tmp, 'photos'), { recursive: true, force: true });
      const r = await photoStep({ data: next, prevDir: existsSync(o.prevPhotos ?? '') ? o.prevPhotos! : null, outDir: tmp, now: o.now, log, bundled: o.bundledPhotos, search: false });
      photoMd = photosMarkdown(r);
      outFiles.push('photos-manifest.json', ...r.manifest.entries.map((e) => e.file));
    }
  }
  writeFileSync(join(tmp, 'officials.json'), offJson);
  writeFileSync(join(tmp, 'CHANGES.md'), changesMd + photoMd);
  writeFileSync(join(tmp, 'attention.json'), JSON.stringify(attention.map((a) => a.text), null, 1) + '\n');
  const files = outFiles.map((f) => { const b = readFileSync(join(tmp, f)); return { path: f, sha256: sha(b), bytes: b.length }; });
  writeFileSync(join(tmp, 'manifest.json'), JSON.stringify({ dataVersion: next.dataVersion, generatedAt: next.generatedAt, contentHash: contentHash(next), files, pins: pinStatus, attention: attention.length }, null, 1) + '\n');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(dirname(outDir), { recursive: true });
  renameSync(tmp, outDir);
  log(`通过：dataVersion ${next.dataVersion}，${changes.length} 处变动，${attention.length} 件要人看；产物在 ${outDir}（${readdirSync(outDir).join('、')}）`);
  return { ok: true, errors: [], data: next, notices, attention: attention.map((a) => a.text) };
}

async function main() {
  const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const out = arg('out');
  if (!out) { console.error('用法：node pipeline/officials/run.ts --out <产物目录> [--prev <上一版 officials.json>] [--src <原始页面目录>] [--allow-big-change] [--no-photos] [--prev-photos <目录>] [--bundled-ids <bundled-photo-ids.json>]'); process.exit(2); }
  const photos = !process.argv.includes('--no-photos');
  // 照片要跑就必须读得到打包名单：读不到直接失败（不然会把 app 里已有的几百张全找一遍）
  const bundledPhotos = photos ? loadBundledIds(arg('bundled-ids') ?? BUNDLED_IDS_FILE) : undefined;
  const r = await run({ out, src: arg('src'), prev: arg('prev'), allowBigChange: process.argv.includes('--allow-big-change'),
    photos, prevPhotos: arg('prev-photos'), bundledPhotos });
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(`失败：${e instanceof Error ? e.message : e}`); process.exit(1); });
