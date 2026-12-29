import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Browser } from '../skills/ui-tells/browser.mjs';
import { parseArgs, collect, printResults } from '../skills/ui-tells/measure.mjs';
import { makeBoard, inspectBoard } from '../skills/ui-tells/compare.mjs';

const url = 'https://example.invalid/';
test('width defaults, explicit pairs and legacy arguments', () => {
  const parse = args => parseArgs(['shot',url,...args]).viewports;
  assert.deepEqual(parse(['--w','390']), [{width:390,height:844}]);
  assert.deepEqual(parse(['--viewport','375x812,844×390']), [{width:375,height:812},{width:844,height:390}]);
  assert.deepEqual(parse([]), [{width:1440,height:1008}]);
});
test('invalid inputs stop before launching a browser', () => {
  for (const args of [['--viewport','390'],['--w','-20'],['--wait','no'],['--theme','night'],
    ['--w','390,'],['--w','0'],['--out'],['--junk'],['--w','390','--viewport','320x400']])
    assert.throws(()=>parseArgs(['shot',url,...args]));
  const src = fileURLToPath(new URL('../skills/ui-tells/measure.mjs',import.meta.url));
  const result = spawnSync(process.execPath,[src,'contast',url,'--json'],{encoding:'utf8'});
  assert.equal(result.status,2);
  assert.equal(JSON.parse(result.stdout)[0].exit,2);
});

test('a linked skill folder still invokes the CLI', t => {
  const dir=mkdtempSync(join(tmpdir(),'ui-tells-install-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  symlinkSync(fileURLToPath(new URL('../skills/ui-tells/',import.meta.url)),join(dir,'skill'),'dir');
  const result=spawnSync(process.execPath,[join(dir,'skill','measure.mjs'),'shot','--json'],{encoding:'utf8'});
  assert.equal(result.status,2);
  assert.equal(JSON.parse(result.stdout)[0].exit,2);
});

test('comparison uses local raster captures and never interpolates names or markup', t => {
  const out = mkdtempSync(join(tmpdir(),'ui-tells-compare-'));
  t.after(()=>rmSync(out,{recursive:true,force:true}));
  const unknown=join(out,'untrusted.jpg');
  writeFileSync(unknown,'<svg onload="alert(1)"></svg>');
  const input=join(out,'<untrusted-name>.png');
  writeFileSync(input,Buffer.from('89504e470d0a1a0a','hex'));
  for (const args of [[input], Array(5).fill(input), [input,unknown], [input,url], [input,out]]) {
    assert.throws(()=>makeBoard([...args,'--out',out]));
  }
  assert.throws(()=>makeBoard([input,input]));
  const cli = fileURLToPath(new URL('../skills/ui-tells/compare.mjs',import.meta.url));
  const run=spawnSync(process.execPath,[cli,input,input,'--out',out,'--html-only'],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  const data=JSON.parse(run.stdout);
  assert.equal(data.checked,false);
  assert.equal(data.review.length,1);
  const html=readFileSync(data.html,'utf8');
  assert.match(html,/default-src 'none'/);
  assert.doesNotMatch(html,/untrusted-name/);
});

test('isolated Chromium, one tab, local files only', async t => {
  const tmp = mkdtempSync(join(tmpdir(),'ui-tells-test-'));
  const browser = await Browser.launch();
  let page, id = 0;
  t.after(async () => {
    page?.close();
    await browser.close();
    rmSync(tmp,{recursive:true,force:true});
  });
  page = await browser.page();
  await page.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  const fixture = (body,style='',meta=true) => {
    const path = join(tmp,++id+'.html');
    writeFileSync(path,'<!doctype html><html lang="ko"><meta charset="utf-8">'+
      (meta ? '<meta name="viewport" content="width=device-width,initial-scale=1">' : '')+
      '<style>body{margin:0;background:white;color:black}'+style+'</style><body>'+body+'</body></html>');
    return pathToFileURL(path).href;
  };
  async function check(cmd,href,exit=0,extra=[]) {
    const opts=parseArgs([cmd,href,'--wait','10','--out',tmp,...extra]);
    const rows=await collect(page,opts);
    assert.equal(rows.length,1);
    const r=rows[0];
    assert.equal(r.exit,exit,JSON.stringify(r).slice(0,800));
    for(const json of [false,true]){
      const lines=[];
      assert.equal(printResults(rows,json,s=>lines.push(s)),exit);
      if(json)assert.deepEqual(JSON.parse(lines.join('\n')),rows);
    }
    return r;
  }
  const landing=fixture('<main>사진</main>','main{position:sticky;top:0}@media(orientation:landscape) and (max-width:960px){main{position:relative}}');
  const position=()=>page.eval("return getComputedStyle(document.querySelector('main')).position");
  await t.test('composition viewer renders, isolates runs and separates identical files and mismatched sizes',async()=>{
    const capture = async (text, size='320x360') => (await check('shot',fixture('<h1>'+text+'</h1>'),0,['--viewport',size])).path;
    const a=await capture('One'), b=await capture('Two'), c=await capture('Three'), wide=await capture('Four','480x360');
    const compare=(...images)=>inspectBoard(page,makeBoard([...images,'--out',tmp]));
    const normal=await compare(a,b,c);
    assert.equal(normal.exit,0);
    assert.deepEqual(normal.sizes,[[640,720],[640,720],[640,720]]);
    assert.notDeepEqual(readFileSync(normal.original),readFileSync(normal.mass));
    const filter=()=>page.eval('return getComputedStyle(document.images[0]).filter');
    assert.match(await filter(),/grayscale.*blur/);
    await page.eval("document.querySelector('#view2').click();document.querySelector('#mode0').click()");
    assert.equal(await filter(),'none');
    assert.deepEqual(await page.eval("return [...document.images].map(i=>i.checkVisibility())"),[false,true,false]);
    const duplicate=await compare(a,a);
    assert.notEqual(normal.dir,duplicate.dir);
    assert.equal(duplicate.exit,1);
    const sizes=await compare(a,b,wide,a);
    assert.equal(sizes.exit,4);
    assert.equal(sizes.review.length,1);
    assert.equal(sizes.gaps.length,1);
    const broken=join(tmp,'broken.png');
    writeFileSync(broken,readFileSync(a).subarray(0,8));
    await assert.rejects(compare(a,broken),/표시할 수 없습니다/);
  });
  await t.test('recon compares two local pages at matched sizes and keeps an unavailable surface separate',async()=>{
    const first=fixture('<main><h1>One</h1><button>Choose</button></main>');
    const second=fixture('<main><h1>Two</h1><button>Change</button></main>');
    const unavailable=fixture('<h1>Sign in</h1>');
    const opts=parseArgs(['recon',first,second,unavailable,'--viewport','390x844,1280x800',
      '--expect','main button','--wait','0','--out',tmp,'--json']);
    const rows=await collect(page,opts);
    assert.equal(rows.length,6);
    assert.equal(new Set(rows.map(r=>r.path)).size,6);
    for (const size of opts.viewports) {
      const group=rows.filter(r=>r.width===size.width);
      assert.deepEqual(group.map(r=>r.url),[first,second,unavailable]);
      assert.deepEqual(group.map(r=>r.status),['measured','measured','incomplete']);
      for(const r of group){
        assert.deepEqual(r.actual,size);
        const png=readFileSync(r.path);
        assert.equal(png.readUInt32BE(16),size.width*2);
        assert.equal(png.readUInt32BE(20),size.height*2);
      }
      assert.notDeepEqual(readFileSync(group[0].path),readFileSync(group[1].path));
    }
    const lines=[];
    assert.equal(printResults(rows,true,line=>lines.push(line)),4);
    assert.deepEqual(JSON.parse(lines.join('\n')),rows);
  });
  await t.test('390 portrait and explicit landscape select different media queries',async()=>{
    const r=await check('shot',landing,0,['--w','390','--expect','main']);
    assert.deepEqual(r.actual,{width:390,height:844});
    assert.equal(await position(),'sticky');
    const wide=await check('shot',landing,0,['--viewport','844x390','--theme','dark']);
    assert.equal(wide.scheme,'dark');
    assert.equal(await position(),'relative');
    assert.notEqual(r.path,wide.path);
  });
  await t.test('no mobile meta, wrong theme, missing target and redirect are incomplete',async()=>{
    await check('overflow',fixture('ok','',false),4,['--w','390']);
    await check('contrast',fixture('<script>document.documentElement.dataset.theme="light"</script>확인'),4,['--theme','dark']);
    await check('contrast',landing,4,['--expect','#absent']);
    await check('contrast',fixture('로딩<div id="ready"></div>'),4,['--expect','#ready']);
    const redirect=fixture('<script>location.hash="different"</script>다른 화면');
    assert.ok((await check('contrast',redirect,4)).gaps.includes('요청과 다른 URL'));
  });
  await t.test('full screenshot includes content below the fold',async()=>{
    const long=fixture('<main>start</main><footer>end</footer>','main{height:1800px}');
    const height=r=>readFileSync(r.path).readUInt32BE(20);
    const viewport=height(await check('shot',long,0,['--viewport','600x800']));
    const full=height(await check('shot',long,0,['--viewport','600x800','--full']));
    assert.ok(full>=viewport*2);
  });
  await t.test('empty, hidden and mixed unsupported backgrounds cannot earn a pass',async()=>{
    assert.equal((await check('contrast',fixture('<span hidden>숨김</span>'),4)).total,0);
    const r=await check('contrast',fixture('<div>일반</div><p>복합</p><b>옅음</b>',
      'p{background:linear-gradient(red,blue)}b{color:#ddd}'),4);
    assert.equal(r.fail.length,1);
    assert.equal(r.unknown,1);
  });
  await t.test('alpha layers, single-character labels and different weight thresholds',async()=>{
    const r=await check('contrast',fixture('<div>홈</div><b>홈</b>',
      'div,b{display:block;background:rgba(0,0,0,.6);font-size:20px}'),1);
    assert.equal(r.total,2);
    assert.equal(r.fail.length,1);
    assert.equal(r.fail[0].text,'홈');
    assert.equal(r.fail[0].weight,'400');
    assert.ok(Math.abs(r.fail[0].ratio-3.657)<.01);
    const nested=await check('contrast',fixture('<div><p>한</p></div>',
      'div{background:rgba(0,0,0,.5)}p{background:rgba(0,0,0,.2)}'),1);
    assert.equal(nested.rows[0].bg,r.rows[0].bg);
  });
  await t.test('empty wrappers cannot add text or border colors',async()=>{
    const f=color=>fixture('<div></div><section></section>','div{height:90px;background:#254d78}section{height:220px;color:'+color+'}');
    const a=await check('recon',f('transparent'));
    const b=await check('recon',f('#cf2134'));
    assert.deepEqual(readFileSync(a.path),readFileSync(b.path));
    assert.deepEqual(a.census,b.census);
    assert.equal(a.census.filter(c=>c.bucket!=='gray').length,1);
    assert.deepEqual((await check('census',a.url)).census,a.census);
  });
  await t.test('equivalent CSS colors and variables match, inline constants remain distinguishable',async()=>{
    const f=(v,expr='var(--brand)')=>fixture('<div class="MuiBox-root" style="color:'+expr+'">표</div>',
      ':root{--brand:'+v+';--type:Arial}.MuiBox-root{font-family:var(--type)}');
    const a=await check('tokens',f('#254d78'));
    const b=await check('tokens',f('rgb(37, 77, 120)'));
    assert.deepEqual(a.librarySample,b.librarySample);
    assert.deepEqual(a.librarySample[0].unmatched,[]);
    const c=await check('tokens',f('#254d78','#254d78'),1);
    assert.deepEqual(c.librarySample[0].inlineConstants,['color']);
    const d=await check('tokens',f('#254d78','#dd3333'),1);
    assert.equal(d.librarySample[0].unmatched.length,1);
    await check('tokens',landing,4);
  });
  await t.test('SVG review, missing SVG and font error have JSON/text parity',async()=>{
    const bars=[0,25,50].map(x=>'<rect x="'+x+'" width="12" height="10"/>').join('');
    const chart=await check('chart',fixture('<svg width="180" height="100" viewBox="0 0 180 100">'+bars+'</svg>'),1);
    assert.equal(chart.charts[0].fillShare,10);
    await check('chart',landing,4);
    const font=await check('fonts',fixture('hello','@font-face{font-family:testfont;src:url(missing.woff2)}body{font-family:testfont}'),1);
    assert.equal(font.failed.length,1);
    await check('fonts',landing);
  });
  await t.test('overflow, idle motion, icon and navigation errors',async()=>{
    await check('overflow',fixture('<div>wide</div>','div{width:1700px}'),1);
    const m=await check('motion',fixture('<div>hover</div>','div{transition:color 200ms}'));
    assert.equal(m.runningNow,0);
    assert.equal(m.declared,1);
    const svg=join(tmp,'test.svg');
    writeFileSync(svg,'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
    assert.ok((await check('icon',pathToFileURL(svg).href)).loaded);
    await check('shot',pathToFileURL(join(tmp,'absent.html')).href,3);
    await check('overflow',landing);
  });
});
