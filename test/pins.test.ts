/// <reference types="node" />
// 州长手动 pin（pipeline/officials/overrides.json）：usa.gov 比 nga.org 慢的那几天，人核实后写一条，带出处和过期日。
// 场景：2026-12-07 阿拉斯加新州长就职，nga.org 已更新、usa.gov 还写老州长。四种情况各一条，外加坏文件、默认文件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../pipeline/officials/run.ts';

const SRC = new URL('../scripts/officials/src', import.meta.url).pathname;
const BUNDLED = new URL('./fixtures/officials-prev.json', import.meta.url).pathname;
const quiet = () => {};
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const NOW = new Date('2026-12-09T14:00:00Z');
const PIN = { state: 'AK', office: 'governor' as const, name: 'Jonathan Kreiss-Tomkins', party: 'D' as const,
  sources: ['https://gov.alaska.gov/', 'https://www.nga.org/governors/alaska/'], verifiedAt: '2026-12-09', expires: '2027-01-31' };

/** 快照里 AK 的 nga 一行换成给定的人和党派（usa.gov 那页不动 = 还写 Mike Dunleavy） */
function scenario(ngaName: string, ngaParty: string, usaName?: string) {
  const d = tmp('src-'); cpSync(SRC, d, { recursive: true });
  const f = join(d, 'nga_governors_party.tsv');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^alaska\t200\t.*$/m, `alaska\t200\t${ngaName}\t${ngaParty}\tBack to current governors Alaska Gov. ${ngaName}`));
  if (usaName) {
    const u = join(d, 'usagov', 'alaska.html');
    writeFileSync(u, readFileSync(u, 'utf8').replace(/Mike Dunleavy/g, usaName).replace(/Dunleavy/g, usaName.split(' ').pop()!));
  }
  return d;
}
const go = (src: string, extra: Partial<Parameters<typeof run>[0]> = {}) => {
  const out = join(tmp('out-'), 'o');
  return run({ out, src, prev: BUNDLED, now: NOW, log: quiet, photos: false, ...extra }).then((r) => ({ r, out }));
};

test('pin 1：usa.gov 写老州长、nga.org = pin、没过期 → 通过；名字和党派都从 pin 出；CHANGES.md 写明用了 pin', async () => {
  const { r, out } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'), { pins: [PIN] });
  assert.deepEqual(r.errors, []);
  assert.ok(r.ok);
  const g = r.data!.states.byState.AK.governor!;
  assert.equal(g.name, 'Jonathan Kreiss-Tomkins');
  assert.equal(g.party, 'D');
  assert.ok(g.accepted.includes('Kreiss-Tomkins'), g.accepted.join('|'));
  const md = readFileSync(join(out, 'CHANGES.md'), 'utf8');
  assert.match(md, /AK 州长用手动 pin：Jonathan Kreiss-Tomkins/);
  assert.match(md, /AK 州长：Mike Dunleavy \(R\) → Jonathan Kreiss-Tomkins \(D\)/);
});

test('pin 2：usa.gov 追上来（两源都写 pin 的人）→ 通过，提示这条 pin 可以删了', async () => {
  const { r, out } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic', 'Jonathan Kreiss-Tomkins'), { pins: [PIN] });
  assert.deepEqual(r.errors, []);
  assert.ok(r.ok);
  assert.equal(r.data!.states.byState.AK.governor!.name, 'Jonathan Kreiss-Tomkins');
  assert.match(readFileSync(join(out, 'CHANGES.md'), 'utf8'), /AK 州长手动 pin.*可以删了/);
});

test('pin 3：过了 expires、两源还不一致 → 失败，不出产物', async () => {
  const { r, out } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'), { pins: [PIN], now: new Date('2027-02-01T14:00:00Z') });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /AK 州长手动 pin 已过期（到期 2027-01-31/.test(e)), r.errors.join('\n'));
  assert.equal(existsSync(out), false);
});

test('pin 3b：到期当天还能用（expires 含当天）', async () => {
  const { r } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'), { pins: [PIN], now: new Date('2027-01-31T23:00:00Z') });
  assert.deepEqual(r.errors, []);
  assert.ok(r.ok);
});

test('pin 4：nga.org 写的不是 pin 的人 → 照旧失败（原来的来源对不上 + pin 对不上），不采用 pin', async () => {
  const { r, out } = await go(scenario('Someone Else', 'Democratic'), { pins: [PIN] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /来源对不上：AK 州长 usa.gov 写 Mike Dunleavy，nga.org 写 Someone Else/.test(e)), r.errors.join('\n'));
  assert.ok(r.errors.some((e) => /AK 州长手动 pin 写 Jonathan Kreiss-Tomkins，nga.org 写的是 Someone Else，pin 对不上/.test(e)));
  assert.equal(existsSync(out), false);
});

test('pin 5：名字对得上、党派对不上（nga.org 写 Republican，pin 写 D）→ 失败，不采用 pin', async () => {
  const { r, out } = await go(scenario('Jonathan Kreiss-Tomkins', 'Republican'), { pins: [PIN] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /AK 州长手动 pin 党派写 D，nga.org 写 R，对不上/.test(e)), r.errors.join('\n'));
  assert.equal(existsSync(out), false);
});

test('pin 6：只对写了 pin 的那个州有效——别的州（TX）两源冲突照旧失败', async () => {
  const d = scenario('Jonathan Kreiss-Tomkins', 'Democratic');
  const f = join(d, 'nga_governors_party.tsv');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^texas\t200\t.*$/m, 'texas\t200\tSomeone Else\tDemocratic\tx'));
  const { r } = await go(d, { pins: [PIN] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /来源对不上：TX 州长/.test(e)), r.errors.join('\n'));
  assert.ok(!r.errors.some((e) => /AK/.test(e)), r.errors.join('\n'));
});

test('pin 7：文件里有别的州的 pin（排在前面）也不影响 AK 用自己那条', async () => {
  const other = { ...PIN, state: 'TX', name: 'Someone Else' };
  const { r } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'), { pins: [other, PIN] });
  assert.deepEqual(r.errors, []);
  assert.equal(r.data!.states.byState.AK.governor!.name, 'Jonathan Kreiss-Tomkins');
});

test('没有 pin：两源冲突照旧失败', async () => {
  const { r } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'), { pins: [] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /来源对不上：AK 州长 usa.gov 写 Mike Dunleavy，nga.org 写 Jonathan Kreiss-Tomkins/.test(e)));
});

test('overrides 文件坏了（缺字段、日期格式、过期日早于核实日、州重复、不是数组）→ 整次失败，不出产物', async () => {
  const bad: [string, unknown][] = [
    ['缺 sources', [{ ...PIN, sources: [] }]],
    ['http 出处', [{ ...PIN, sources: ['http://gov.alaska.gov/'] }]],
    ['党派不是 D/R/I', [{ ...PIN, party: 'Democratic' }]],
    ['日期格式', [{ ...PIN, expires: '2027/01/31' }]],
    ['过期日早于核实日', [{ ...PIN, expires: '2026-12-01' }]],
    ['同一州两条', [PIN, PIN]],
    ['office 不是 governor', [{ ...PIN, office: 'senator' }]],
    ['不是数组', { AK: PIN }],
    ['verifiedAt 格式', [{ ...PIN, verifiedAt: '12/09/2026' }]],
    ['state 小写', [{ ...PIN, state: 'ak' }]],
    ['name 空', [{ ...PIN, name: '  ' }]],
  ];
  for (const [why, content] of bad) {
    const file = join(tmp('ov-'), 'overrides.json');
    writeFileSync(file, JSON.stringify(content));
    const { r, out } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'), { overridesFile: file });
    assert.equal(r.ok, false, why);
    assert.ok(r.errors.some((e) => /overrides\.json 读不了：overrides\.json /.test(e)), `${why}：${r.errors.join('\n')}`);
    assert.equal(existsSync(out), false, why);
  }
});

test('默认读仓库里的 pipeline/officials/overrides.json：AK 那条有出处、核实日、过期日 2027-01-31，而且真的把 AK 换成新州长', async () => {
  const list = JSON.parse(readFileSync(new URL('../pipeline/officials/overrides.json', import.meta.url), 'utf8'));
  assert.equal(list.length, 1);
  assert.deepEqual({ state: list[0].state, office: list[0].office, name: list[0].name, party: list[0].party, expires: list[0].expires },
    { state: 'AK', office: 'governor', name: 'Jonathan Kreiss-Tomkins', party: 'D', expires: '2027-01-31' });
  assert.ok(list[0].sources.some((u: string) => u.startsWith('https://gov.alaska.gov')) && list[0].sources.some((u: string) => u.includes('nga.org/governors/alaska')));
  const { r } = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'));
  assert.deepEqual(r.errors, []);
  assert.equal(r.data!.states.byState.AK.governor!.name, 'Jonathan Kreiss-Tomkins');
});

test('产物 manifest.json 里记 pins：在用 = in-use，两源一致 = removable，没有 pin = 空', async () => {
  const man = (out: string) => JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  let x = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic'), { pins: [PIN] });
  assert.deepEqual(man(x.out).pins, [{ state: 'AK', status: 'in-use' }]);
  x = await go(scenario('Jonathan Kreiss-Tomkins', 'Democratic', 'Jonathan Kreiss-Tomkins'), { pins: [PIN] });
  assert.deepEqual(man(x.out).pins, [{ state: 'AK', status: 'removable' }]);
  x = await go(scenario('Mike Dunleavy', 'Republican'), { pins: [PIN] });
  assert.deepEqual(man(x.out).pins, [{ state: 'AK', status: 'removable' }], '两源一致（哪怕写的不是 pin 的人）pin 都用不上了');
  x = await go(scenario('Mike Dunleavy', 'Republican'), { pins: [] });
  assert.deepEqual(man(x.out).pins, []);
});

test('运行记录那一行写 pin 的状态：· pin AK 在用 / · pin AK 可删，放在结果和 USCIS 之间；没有 pin 的日子那一行不变', () => {
  const ROOT = new URL('..', import.meta.url).pathname;
  const work = tmp('runlog-pin-');
  const prev = join(work, 'prev'), next = join(work, 'next'), runs = join(work, 'runs');
  mkdirSync(prev); mkdirSync(next);
  for (const d of [prev, next]) { cpSync(join(ROOT, 'public', 'officials.json'), join(d, 'officials.json')); writeFileSync(join(d, 'photos-manifest.json'), JSON.stringify({ version: 1, generatedAt: 'x', entries: [], missing: [] })); }
  const cli = (pins: unknown, also?: string) => {
    if (pins === undefined) rmSync(join(next, 'manifest.json'), { force: true }); else writeFileSync(join(next, 'manifest.json'), JSON.stringify({ dataVersion: 1, pins }));
    return spawnSync(process.execPath, [join(ROOT, 'pipeline', 'officials', 'runlog.ts'), 'ok', '--prev', prev, '--next', next, '--dir', runs, '--run-url', 'https://github.com/x/y/actions/runs/1', '--now', '2026-12-10T14:03:00Z', ...(also ? ['--also', also] : [])], { encoding: 'utf8' });
  };
  assert.equal(cli([{ state: 'AK', status: 'in-use' }]).stdout.trim(), '没变化 · pin AK 在用');
  assert.equal(cli([{ state: 'AK', status: 'removable' }]).stdout.trim(), '没变化 · pin AK 可删');
  assert.equal(cli([{ state: 'AK', status: 'removable' }, { state: 'TX', status: 'in-use' }], 'USCIS 没变').stdout.trim(), '没变化 · pin AK 可删 · pin TX 在用 · USCIS 没变');
  assert.equal(cli([]).stdout.trim(), '没变化');
  assert.equal(cli(undefined).stdout.trim(), '没变化', '没有 manifest.json（老产物）也照常');
});
