#!/usr/bin/env node
// Local, self-contained contact sheet. It compares captures, never fetches the pages.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Browser } from './browser.mjs';

const usage = 'node compare.mjs A.png B.jpg [C.png D.webp] --out <dir> [--html-only]';
function image(file) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw Error('16 MiB 이하의 로컬 캡처가 필요합니다.');
  const buf = readFileSync(file);
  let type;
  if (buf.toString('hex', 0, 8) === '89504e470d0a1a0a') type = 'png';
  if (buf.toString('hex', 0, 3) === 'ffd8ff') type = 'jpeg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') type = 'webp';
  if (!type) throw Error('PNG, JPEG, WebP 캡처만 지원합니다.');
  return 'data:image/' + type + ';base64,' + buf.toString('base64');
}

export function makeBoard(args) {
  const { values, positionals } = parseArgs({args, allowPositionals:true,
    options:{out:{type:'string'}, 'html-only':{type:'boolean'}}});
  if (positionals.length < 2 || positionals.length > 4 || !values.out?.trim()) throw Error(usage);
  const sources = positionals.map(image);
  const labels = sources.map((_,i) => 'ABCD'[i]);
  const review = [];
  sources.forEach((src,i) => {
    const first = sources.indexOf(src);
    if (first !== i) review.push(labels[first] + '와 ' + labels[i] + ' 캡처 파일 동일');
  });
  const controls = (name, options) => options.map((option,i) =>
    `<label><input name="${name}" type="radio" id="${name}${i}" ${i === 0 ? 'checked' : ''}>${option}</label>`
  ).join('');
  // Only encoded raster data and generated labels go into the exported file.
  const html = `<!doctype html><html lang="ko"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>구도 비교</title>
<style>
*{box-sizing:border-box}body{margin:16px;color:#222;background:#f1f1ef;font:15px/1.4 system-ui,sans-serif}
header,fieldset,label{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header{justify-content:space-between;margin-bottom:12px}fieldset{border:none;margin:0;padding:0}
label{gap:3px;min-height:36px;cursor:pointer}input{margin:0;accent-color:#262626}
main{display:grid;grid-template-columns:repeat(${labels.length},minmax(0,1fr));gap:14px}
figure{margin:0;min-width:0}figcaption{margin-bottom:6px;font-weight:700}
img{display:block;width:100%;height:auto;max-height:calc(100svh - 100px);object-fit:contain;object-position:top}
body:has(#mode1:checked) img{filter:grayscale(1)}
body:has(#mode2:checked) img{filter:grayscale(1) blur(5px)}
body:not(:has(#view0:checked)) main{display:block}
body:not(:has(#view0:checked)) img{max-height:none;width:auto;max-width:100%;margin:auto}
${labels.map((_,i)=>'body:has(#view'+(i+1)+':checked) figure:not(:nth-child('+(i+1)+')){display:none}').join('\n')}
@media(max-width:700px){main{grid-template-columns:1fr}header{gap:0}body{margin:10px}}
</style><header><fieldset aria-label="표현">${controls('mode',['원본','흑백','큰 덩어리'])}</fieldset>
<fieldset aria-label="화면">${controls('view',['나란히',...labels])}</fieldset></header>
<main>${sources.map((src,i)=>`<figure><figcaption>${labels[i]}</figcaption><img alt="시안 ${labels[i]}" src="${src}"></figure>`).join('')}</main></html>`;
  const out = resolve(values.out);
  mkdirSync(out,{recursive:true});
  const dir = mkdtempSync(join(out,'compare-'));
  const path = join(dir,'index.html');
  writeFileSync(path,html,{mode:0o600});
  return {dir,html:path,review,htmlOnly:!!values['html-only']};
}

export async function inspectBoard(page, board) {
  await page.emulate({width:1200,height:800,theme:'light'});
  await page.goto(pathToFileURL(board.html).href,0);
  const sizes = await page.eval(`return [...document.images].map(i=>[i.naturalWidth,i.naturalHeight]);`);
  if (sizes.length < 2 || sizes.some(([w,h])=>!w || !h)) throw Error('캡처를 표시할 수 없습니다.');
  const gaps = [];
  if (new Set(sizes.map(s=>s.join('x'))).size !== 1) gaps.push('이미지 치수 불일치. 뷰포트와 배율을 확인하세요.');
  const width = 1120;
  const col = (width - 32 - 14 * (sizes.length - 1)) / sizes.length;
  const tallest = Math.max(...sizes.map(([w,h]) => col * h / w));
  const height = Math.min(900, Math.max(300, Math.ceil(tallest) + 100));
  await page.emulate({width,height,theme:'light'});
  const original = join(board.dir,'original.png');
  const mass = join(board.dir,'mass.png');
  await page.shot(original);
  await page.eval("document.getElementById('mode2').click()");
  await page.shot(mass);
  return {...board,sizes,original,mass,gaps,exit:gaps.length ? 4 : board.review.length ? 1 : 0};
}

async function main() {
  let browser, page, board;
  try {
    board = makeBoard(process.argv.slice(2));
    if (board.htmlOnly) {
      console.log(JSON.stringify({...board,checked:false}));
      return;
    }
    browser = await Browser.launch();
    page = await browser.page();
    const result = await inspectBoard(page,board);
    process.exitCode = result.exit;
    console.log(JSON.stringify(result,null,2));
  } catch (e) {
    process.exitCode = board ? 3 : 2;
    console.error(JSON.stringify({error:e.message,html:board?.html,exit:process.exitCode}));
  } finally {
    page?.close();
    await browser?.close();
  }
}
if (process.argv[1] && existsSync(process.argv[1]) &&
    pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) await main();
