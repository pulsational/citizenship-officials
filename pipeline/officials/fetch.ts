/// <reference types="node" />
// 任务 CS：抓官员名单的原始页面。全是公开的官方页面：
//   MemberData.xml       https://clerk.house.gov/xml/lists/MemberData.xml（众议院书记官处：众议员、党派、空缺）
//   senators_cfm.xml     https://www.senate.gov/general/contact_information/senators_cfm.xml（参议院：参议员、党派、bioguideId）
//   usagov/<州>.html     https://www.usa.gov/states/<州>（州长姓名、州长办公室城市）
//   nga/<州>.html        https://www.nga.org/governors/<州>/（州长党派，顺便和 usa.gov 对州长名字）
// 规矩：UA 固定 citizenship-officials/1.0；一次只发一个请求、间隔 1 秒；不换头、不换路径、不换站点重试。单页限 60 秒。
//   clerk、senate 取不到（非 200、断线、超时）= 整次停。
//   州页（usa.gov、nga.org 各 50 页）取不到只算那一州读不出：记进 unread.json，沿用上一版州长，别的照发。
//   403 / 429 = 站点不让抓，这一趟不再问它任何一页；别的错连着 3 页，这一趟也不再问它。
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseNgaGovernorPage } from '../../scripts/officials/build.ts';
import { SPEAKER_PAGES } from './transition.ts';

export const UA = 'citizenship-officials/1.0';
export const STATE_SLUGS = ['alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware', 'florida', 'georgia',
  'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan',
  'minnesota', 'mississippi', 'missouri', 'montana', 'nebraska', 'nevada', 'new-hampshire', 'new-jersey', 'new-mexico', 'new-york',
  'north-carolina', 'north-dakota', 'ohio', 'oklahoma', 'oregon', 'pennsylvania', 'rhode-island', 'south-carolina', 'south-dakota',
  'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington', 'west-virginia', 'wisconsin', 'wyoming'];

export interface Fetched { url: string; file: string; fetchedAt: string; status: number; bytes: number; sha256: string }

export class FetchBlocked extends Error {}

export const PAGE_TIMEOUT_MS = 60_000;
export type StateSite = 'usa.gov' | 'nga.org';
/** 这一趟没读到的州页 */
export interface Unread { site: StateSite; slug: string; why: string }
const GIVE_UP_AFTER = 3;

/** 抓全部来源到 dir（覆盖写），返回每个文件的抓取记录；clerk / senate 取不到就抛异常 */
export async function fetchAll(dir: string, log: (s: string) => void = console.log, retryMs = 5000, timeoutMs = PAGE_TIMEOUT_MS): Promise<Fetched[]> {
  // optional：议长那四页，取不到就当这一处没说话，不拖住名单
  const jobs: { url: string; file: string; optional?: true; state?: { site: StateSite; slug: string } }[] = [
    { url: 'https://clerk.house.gov/xml/lists/MemberData.xml', file: 'MemberData.xml' },
    { url: 'https://www.senate.gov/general/contact_information/senators_cfm.xml', file: 'senators_cfm.xml' },
    ...SPEAKER_PAGES.map((p) => ({ url: p.url, file: p.file, optional: true as const })),
    ...STATE_SLUGS.map((s) => ({ url: `https://www.usa.gov/states/${s}`, file: `usagov/${s}.html`, state: { site: 'usa.gov' as const, slug: s } })),
    ...STATE_SLUGS.map((s) => ({ url: `https://www.nga.org/governors/${s}/`, file: `nga/${s}.html`, state: { site: 'nga.org' as const, slug: s } })),
  ];
  const out: Fetched[] = [], unread: Unread[] = [];
  const failed = new Map<StateSite, number>(), gaveUp = new Map<StateSite, string>();
  const pause = (ms: number) => new Promise((res) => setTimeout(res, ms));
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    const given = j.state && gaveUp.get(j.state.site);
    if (j.state && given) { unread.push({ ...j.state, why: given }); continue; }
    // 断线、超时隔 5 秒再试一次；站点有回答就按回答办，被拒绝的不再试。正文也在时限里读完
    const get = async () => {
      const r = await fetch(j.url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
    };
    let got: { status: number; buf: Buffer } | null = null, why = '';
    try { got = await get().catch(async (err) => { log(`  ${j.url} 断线：${err?.cause?.code ?? err}，再试一次`); await pause(retryMs); return get(); }); }
    catch (err) {
      if (!j.optional && !j.state) throw err;
      why = String((err as any)?.cause?.code ?? (err as Error)?.name ?? err);
    }
    if (got && got.status !== 200) {
      why = `返回 ${got.status}`;
      if (!j.optional && !j.state) throw new FetchBlocked(`${j.url} ${why}，停手（不换头、不换站点重试）`);
    }
    if (!got || got.status !== 200) {
      if (j.state) {
        const { site } = j.state;
        unread.push({ ...j.state, why });
        failed.set(site, (failed.get(site) ?? 0) + 1);
        const refused = got?.status === 403 || got?.status === 429;
        if (refused || failed.get(site)! >= GIVE_UP_AFTER) {
          const reason = refused ? `${site} 返回 ${got!.status}，这一趟不再问它` : `${site} 连着 ${GIVE_UP_AFTER} 页取不到，这一趟不再问它`;
          gaveUp.set(site, reason);
          log(`  ${reason}`);
        }
      }
      log(`  ${j.url} 取不到（${why}），${j.state ? '这个州这次读不出' : '这一处不算'}`);
      await pause(1000);
      continue;
    }
    if (j.state) failed.set(j.state.site, 0);
    mkdirSync(dirname(join(dir, j.file)), { recursive: true });
    writeFileSync(join(dir, j.file), got.buf);
    out.push({ url: j.url, file: j.file, fetchedAt: new Date().toISOString(), status: got.status, bytes: got.buf.length, sha256: createHash('sha256').update(got.buf).digest('hex') });
    if ((i + 1) % 20 === 0) log(`  抓了 ${i + 1}/${jobs.length}`);
    await pause(1000);
  }
  writeFileSync(join(dir, 'unread.json'), JSON.stringify(unread, null, 1) + '\n');
  writeFileSync(join(dir, '_index.tsv'), out.map((f) => [f.fetchedAt, f.status, f.url, f.file, f.bytes, f.sha256].join('\t')).join('\n') + '\n');
  return out;
}

/** nga/<州>.html → build.ts 认的 nga_governors_party.tsv；哪一页认不出就不写那一行：那个州由 transition.ts 保留上一版并开 issue */
export function ngaTsv(pages: { slug: string; html: string }[]): string {
  const rows = pages.flatMap(({ slug, html }) => {
    const g = parseNgaGovernorPage(html);
    return g ? [[slug, 200, g.name, g.party, g.line].join('\t')] : [];
  });
  return `# 由 pipeline/officials 从 nga/<州>.html 生成\n${rows.join('\n')}\n`;
}
