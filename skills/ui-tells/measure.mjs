#!/usr/bin/env node
// Node 22+ and an installed Chromium. See verification.md for scope and limitations.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Browser } from './browser.mjs';
import * as probes from './probes.mjs';

const commands = ['recon','shot','census','contrast','overflow','fonts','motion','tokens','chart','icon'];
const usage = 'node measure.mjs <' + commands.join('|') + '> <url...> ' +
  '[--viewport 390x844,1440x900 | --w 390,1440] [--theme light,dark] [--expect selector] [--out dir] [--wait ms] [--full] [--json]';

function integer(raw, min, max) {
  if (!/^\d+$/.test(raw) || +raw < min || +raw > max) throw new Error('범위를 벗어난 값 ' + raw);
  return +raw;
}

export function parseArgs([cmd, ...args]) {
  if (!commands.includes(cmd)) throw new Error(usage);
  const urls = [], flags = new Map();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      const u = new URL(arg);
      if (!['http:', 'https:', 'file:'].includes(u.protocol) || u.username || u.password)
        throw new Error('인증정보 없는 http, https 또는 file URL만 지원합니다.');
      urls.push(u.href);
      continue;
    }
    if (flags.has(arg)) throw new Error('중복 옵션 ' + arg);
    if (['--json','--full'].includes(arg)) flags.set(arg, true);
    else if (['--w','--viewport','--theme','--expect','--out','--wait'].includes(arg) &&
             args[i+1]?.trim() && !args[i+1].startsWith('--')) flags.set(arg, args[++i]);
    else throw new Error('잘못된 옵션 또는 누락된 값 ' + arg);
  }
  if (!urls.length || (flags.has('--viewport') && flags.has('--w'))) throw new Error(usage);
  const themes = (flags.get('--theme') || 'light').split(',');
  if (!themes.every(t => ['light','dark'].includes(t))) throw new Error('테마는 light, dark만 지원합니다.');
  const viewports = (flags.get('--viewport') || flags.get('--w') || '1440').split(',').map(pair => {
    const m = /^(\d+)(?:[xX×](\d+))?$/.exec(pair);
    if (!m || (flags.has('--viewport') && !m[2])) throw new Error('화면 크기를 확인하세요. ' + pair);
    const width = integer(m[1], 1, 8192);
    const height = m[2] ? integer(m[2], 1, 8192) :
      width <= 600 ? Math.round(width * 844 / 390) : width <= 900 ? Math.round(width * 4 / 3) : Math.round(width * .7);
    return { width, height };
  });
  return { cmd, urls, themes, viewports: cmd === 'icon' ? [{ width:760, height:320 }] : viewports,
    wait: integer(flags.get('--wait') || '1500', 0, 120000), out: flags.get('--out') || './.design/measure',
    expect: flags.get('--expect'), full: flags.has('--full'), json: flags.has('--json') };
}

// Compute status before selecting a renderer. Partial coverage must retain any known findings.
export function assess(row) {
  const problems = [], gaps = [], review = [];
  const { cmd } = row;
  if (row.error) return { status: 'error', exit: 3, problems: [row.error], gaps, review };
  if (row.http >= 400 || row.http === 204) gaps.push('HTTP ' + row.http);
  if (row.href !== row.url) gaps.push('요청과 다른 URL');
  if (!row.hasContent && !['shot','icon'].includes(cmd)) gaps.push('표시된 콘텐츠 미확인');
  if (row.expected === false) gaps.push('예상한 요소가 보이지 않음');
  if (row.actual.width !== row.width || row.actual.height !== row.height) gaps.push('실제 뷰포트 불일치');
  if (row.scheme !== row.theme || (['dark','light'].includes(row.themeHint) && row.themeHint !== row.theme))
    gaps.push('테마 불일치');
  if (cmd === 'contrast') {
    if (!row.total) gaps.push('측정 가능한 텍스트 없음');
    if (row.unknown) gaps.push('복합 배경 등 미확인 ' + row.unknown);
    if (row.fail.length) problems.push('대비 미달 ' + row.fail.length);
  }
  if (cmd === 'overflow' && row.overflowPx > 0) problems.push('가로 넘침 ' + row.overflowPx + 'px');
  if (cmd === 'fonts') {
    if (!row.requested.length) gaps.push('텍스트 표본 없음');
    if (row.loading) gaps.push('서체 로딩 중');
    if (row.failed.length) problems.push('웹 폰트 로드 실패 ' + row.failed.length);
  }
  if (cmd === 'tokens') {
    const samples = [...row.librarySample,...row.nativeSample];
    if (!samples.length) gaps.push('대상 구성요소 없음');
    if (row.unreadableSheets) gaps.push('스타일시트 접근 불가');
    if (!row.declaredTokens) gaps.push('비교할 CSS 변수 없음');
    if (samples.some(x => x.unmatched.length)) review.push('변수 값과 다른 속성 확인');
    if (samples.some(x => x.inlineConstants.length)) review.push('인라인 상수 확인');
  }
  if (cmd === 'chart') {
    if (!row.charts.length) gaps.push('대상 SVG 없음');
    if (row.charts.some(c => c.fillShare !== null && c.fillShare < 15)) review.push('막대 비율과 축 범위 확인');
    if (row.charts.some(c => c.rainbow)) review.push('계열 색 구분 확인');
  }
  if (cmd === 'census' && (!row.census.length || row.unsupported)) gaps.push('색상 표본 부족 또는 미지원 표기');
  if (cmd === 'icon' && !row.loaded) problems.push('아이콘 로드 실패');
  const exit = gaps.length ? 4 : problems.length || review.length ? 1 : 0;
  const status = gaps.length ? 'incomplete' : problems.length ? 'failed' : review.length ? 'review' : 'measured';
  return { status, exit, problems, gaps, review };
}

function outputName(url, size, theme) {
  const token = createHash('sha256').update(url).digest('hex').slice(0,12);
  return size.width + 'x' + size.height + '-' + theme + '-' + token;
}

async function captureIcon(page, row, out, name) {
  mkdirSync(out, { recursive: true });
  const html = join(out, 'icon-' + name + '.html');
  const src = row.url.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const items = [16,32,180].map(size =>
    '<div>' + size + 'px<br><img src="' + src + '" width="' + size + '" height="' + size + '"></div>').join('');
  writeFileSync(html, '<!doctype html><meta charset="utf-8"><style>body{display:flex;gap:48px;background:#888}</style>' + items);
  await page.goto(pathToFileURL(resolve(html)).href, 0);
  row.loaded = await page.eval('return document.images.length === 3 && [...document.images].every(i=>i.complete && i.naturalWidth>0)');
  row.path = join(out, 'icon-' + name + '.png');
  await page.shot(row.path);
}

async function inspect(page, opts, size, theme, url) {
  const { cmd, wait, out, expect, full } = opts;
  const row = { cmd, url, ...size, theme };
  const probe = fn => page.eval(probes.expression(fn));
  try {
    await page.emulate(row);
    row.http = await page.goto(url, wait) ?? null;
    Object.assign(row, await probe(probes.documentState));
    if (expect) {
      row.selector = expect;
      row.expected = await page.eval(probes.expression(probes.hasTarget, expect));
    }
    const name = outputName(url, size, theme);
    if (cmd === 'icon') await captureIcon(page, row, out, name);
    else if (cmd === 'shot' || cmd === 'recon') {
      row.path = join(out, name + '.png');
      await page.shot(row.path, full);
      if (cmd === 'recon') Object.assign(row, await probe(probes.recon), await probe(probes.census));
    } else if (cmd === 'chart') row.charts = await probe(probes.chart);
    else Object.assign(row, await probe(probes[cmd]));
    return { ...row, ...assess(row) };
  } catch (e) {
    row.error = e.message;
    return { ...row, ...assess(row) };
  }
}

export async function collect(page, opts) {
  const rows = [];
  for (const size of opts.viewports) for (const theme of opts.themes) for (const url of opts.urls) {
    rows.push(await inspect(page, opts, size, theme, url));
  }
  return rows;
}

export function printResults(rows, json, log = console.log) {
  if (json) log(JSON.stringify(rows, null, 2));
  else for (const r of rows) {
    const actual = r.actual ? r.actual.width + 'x' + r.actual.height : '미확인';
    log('[' + r.status + '] ' + [r.cmd, r.width + 'x' + r.height, r.theme, r.url, '실측', actual].join(' '));
    for (const s of [...r.problems, ...r.gaps, ...r.review]) log('  ' + s);
    if (r.href && r.url !== r.href) log('  최종 URL ' + r.href);
    if (r.path) log('  ' + r.path);
    if (r.error) continue;
    if (r.cmd === 'contrast') {
      log('  측정 ' + r.total + '쌍 / 미달 ' + r.fail.length + ' / 미확인 ' + r.unknown);
      for (const f of r.fail.slice(0,12)) log('  ' + f.ratio + ' (필요 ' + f.need + ') ' + f.text + ' ' + f.color + ' on ' + f.bg);
      if (r.unknown) log('  ' + r.unknownSample.join(' · '));
    } else if (!['shot','icon'].includes(r.cmd)) {
      const { url, cmd, gaps, problems, review, status, exit, ...details } = r;
      log(JSON.stringify(details, null, 2));
    }
  }
  return [3,4,1].find(exit => rows.some(r => r.exit === exit)) || 0;
}

async function main() {
  let browser, page, opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    browser = await Browser.launch();
    page = await browser.page();
    process.exitCode = printResults(await collect(page, opts), opts.json);
  } catch (e) {
    process.exitCode = opts ? 3 : 2;
    if (process.argv.includes('--json'))
      console.log(JSON.stringify([{ status:'error', error:e.message, exit:process.exitCode }]));
    else console.error(e.message);
  } finally {
    page?.close();
    await browser?.close();
  }
}

if (process.argv[1] && existsSync(process.argv[1]) &&
    pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) await main();
