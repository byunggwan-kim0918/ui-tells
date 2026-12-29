import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const repo = fileURLToPath(new URL('../',import.meta.url));
const dir = join(repo,'skills/ui-tells');
const files = readdirSync(dir,{withFileTypes:true}).filter(d=>d.isFile() && !d.name.startsWith('.')).map(d=>d.name);
const read = file=>readFileSync(join(dir,file),'utf8');

test('entry, companion documents and portable relative paths',()=>{
  const entry=read('SKILL.md');
  const front=/^---\nname: ui-tells\ndescription: (".+")\n---/u.exec(entry);
  assert.ok(front);
  const description=JSON.parse(front[1]);
  assert.ok(description.length>0 && description.length<=1024);
  for(const name of files.filter(f=>f.endsWith('.md') && f!=='SKILL.md'))
    assert.ok(entry.includes(']('+name+')'),name);
  for(const name of files) {
    const body=read(name);
    assert.doesNotMatch(body,/\/(?:Users|home)\/[^\/\s]+\//);
    if (!name.endsWith('.md')) continue;
    for(const [,link] of body.matchAll(/\]\(([^)]+)\)/g)){
      if (/^https?:|^#/.test(link)) continue;
      assert.ok(files.includes(link.split('#')[0]),name+' -> '+link);
    }
  }
});

test('evaluation, README and runtime links resolve',()=>{
  for(const name of ['README.md','tests/triggers.md','tests/briefs.md','tests/evaluation.md']){
    const path=join(repo,name);
    for(const [,link] of readFileSync(path,'utf8').matchAll(/\]\(([^)]+)\)/g)){
      if (/^https?:|^#/.test(link)) continue;
      assert.ok(readFileSync(resolve(dirname(path),link.split('#')[0]),'utf8').trim().length);
    }
  }
  for(const name of files.filter(f=>f.endsWith('.mjs'))){
    for(const [,link] of read(name).matchAll(/from ['"]([^'"]+)['"]/g)){
      if (link.startsWith('node:')) continue;
      assert.ok(link.startsWith('./') && files.includes(link.slice(2)),link);
    }
  }
  for(const name of ['measure.mjs','compare.mjs','audit.sh']) {
    assert.ok(files.includes(name));
    assert.ok(read('SKILL.md').includes(name));
    assert.ok(read('verification.md').includes(name));
  }
});
