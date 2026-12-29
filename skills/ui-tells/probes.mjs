// These functions run inside the inspected document. They never change application state.
function visible(el) {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

function textOf(el) {
  return [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('').trim();
}

function rgb(value) {
  const match = /^rgba?\(([^)]+)\)$/.exec(value);
  if (!match) return null;
  const parts = match[1].split(',').map(Number);
  return parts.every(Number.isFinite) ? parts : null;
}

export function expression(fn, arg) {
  return [visible, textOf, rgb].join('\n') + '\nreturn (' + fn + ')(' + JSON.stringify(arg) + ');';
}

export function hasTarget(selector) {
  return [...document.querySelectorAll(selector)].some(visible);
}

export function documentState() {
  const root = document.documentElement;
  return {
    href: location.href,
    actual: { width: innerWidth, height: innerHeight },
    scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    themeHint: root.dataset.theme || document.body?.dataset.theme ||
      (root.classList.contains('dark') ? 'dark' : root.classList.contains('light') ? 'light' : null),
    bodyBackground: document.body && getComputedStyle(document.body).backgroundColor,
    hasContent: !!document.body && [...document.body.querySelectorAll('*'), document.body]
      .some(el => visible(el) && (textOf(el) || el.matches('img,svg,video,canvas,input,button,select,textarea,iframe') ||
        getComputedStyle(el).backgroundImage !== 'none' || getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')),
  };
}

// Style occurrences, never a measurement of visible pixels. Count each visible border color once per element.
export function census() {
  const seen = new Map();
  let unsupported = 0;
  function record(color, role) {
    const c = rgb(color);
    if (!c) { unsupported++; return; }
    if (c[3] === 0) return;
    const [r, g, b] = c.map(v => v / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let bucket = 'gray';
    if (d >= 0.06 && d / (1 - Math.abs(max + min - 1)) >= 0.12) {
      const hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      bucket = 'H' + ((Math.round(hue * 4) * 15) % 360);
    }
    const item = seen.get(bucket) || { bucket, count: 0, text: 0, border: 0, background: 0, sample: color };
    item.count++;
    item[role]++;
    seen.set(bucket, item);
  }
  for (const el of document.querySelectorAll('*')) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    if (textOf(el)) record(cs.color, 'text');
    record(cs.backgroundColor, 'background');
    const borders = new Set();
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if (parseFloat(cs['border' + side + 'Width']) > 0) borders.add(cs['border' + side + 'Color']);
    }
    for (const color of borders) record(color, 'border');
  }
  return { census: [...seen.values()].sort((a,b) => b.count - a.count), unsupported, unit: 'style occurrences' };
}

export function contrast() {
  const lum = color => {
    const [r,g,b] = color.map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126*r + 0.7152*g + 0.0722*b;
  };
  const over = (fg, bg) => fg.slice(0, 3).map((v,i) => bg[i] + (v - bg[i]) * (fg[3] ?? 1));
  const round = values => values.map(v => +v.toFixed(3));
  function background(el) {
    const layers = [];
    let opaque = false;
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (+s.opacity !== 1 || s.mixBlendMode !== 'normal' || s.filter !== 'none' ||
          s.backdropFilter !== 'none' || s.maskImage !== 'none') return null;
      if (opaque) continue;
      const c = rgb(s.backgroundColor);
      if (!c || s.backgroundImage !== 'none' || s.backgroundClip === 'text') return null;
      layers.push(c);
      opaque = (c[3] ?? 1) === 1;
    }
    // If a native dark canvas could be showing through, white is not a safe fallback.
    if (!opaque && getComputedStyle(document.documentElement).colorScheme.includes('dark')) return null;
    return layers.reduceRight((bg, fg) => over(fg, bg), [255,255,255]);
  }
  const pairs = new Map(), unknown = [];
  let samples = 0;
  for (const el of document.querySelectorAll('*')) {
    const text = textOf(el).slice(0, 28);
    if (!text || !visible(el)) continue;
    samples++;
    const s = getComputedStyle(el);
    const color = s.webkitTextFillColor || s.color;
    const fg = rgb(color), bg = background(el);
    if (!fg || !bg || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      unknown.push(text);
      continue;
    }
    const l1 = lum(over(fg, bg)), l2 = lum(bg);
    const ratio = (Math.max(l1,l2)+0.05) / (Math.min(l1,l2)+0.05);
    const px = parseFloat(s.fontSize);
    const need = px >= 24 || (px >= 14 * 96 / 72 && parseInt(s.fontWeight,10) >= 700) ? 3 : 4.5;
    const key = [color, bg, s.fontSize, s.fontWeight, need].join('|');
    if (!pairs.has(key)) pairs.set(key, {
      ratio: +ratio.toFixed(3), need, pass: ratio >= need, size: s.fontSize,
      weight: s.fontWeight, color, bg: 'rgb(' + round(bg).join(',') + ')', text,
    });
  }
  const rows = [...pairs.values()].sort((a,b) => a.ratio - b.ratio);
  return { samples, total: rows.length, rows, fail: rows.filter(r => !r.pass),
    unknown: unknown.length, unknownSample: unknown.slice(0,12) };
}

export function fonts() {
  const used = new Map();
  for (const el of document.querySelectorAll('body,body *')) {
    if (!textOf(el) || !visible(el)) continue;
    const name = getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g,'').trim();
    used.set(name, (used.get(name) || 0) + 1);
  }
  const faces = [...document.fonts].map(f => ({
    family: f.family.replace(/["']/g,''), weight: f.weight, status: f.status,
  }));
  const requested = [...used.entries()].sort((a,b) => b[1] - a[1]);
  return { requested, declared: [...new Set(faces.map(f => f.family))],
    failed: faces.filter(f => f.status === 'error'), loading: faces.filter(f => f.status === 'loading').length,
    loadedSample: faces.filter(f => f.status === 'loaded').slice(0,10) };
}

// Compare effective values only. CSSOM cannot prove which source declaration won the cascade.
export function tokens() {
  const nameSet = new Set();
  let unreadableSheets = 0;
  function names(style) {
    if (!style) return;
    for (const prop of style) if (prop.startsWith('--')) nameSet.add(prop);
  }
  function visit(sheet) {
    let rules;
    try { rules = sheet.cssRules; } catch { unreadableSheets++; return; }
    for (const rule of rules || []) {
      names(rule.style);
      if (rule.cssRules) visit(rule);
    }
  }
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) visit(sheet);
  for (const el of document.querySelectorAll('[style]')) names(el.style);
  const scratch = document.createElement('span').style;
  const norm = val => {
    const v = val.trim().toLowerCase();
    if (!/^(#|rgba?\(|hsla?\(|[a-z]+$)/.test(v)) return v;
    scratch.color = '';
    scratch.color = v;
    return scratch.color || v;
  };
  const lib = /recharts|chartjs|chart-js|nivo|leaflet|mapboxgl|MuiBox|Mui[A-Z]|ant-|chakra|rdp|react-datepicker|Toastify|radix/;
  const suspects = [...document.querySelectorAll('[class]')].filter(el => lib.test(el.getAttribute('class')) && visible(el));
  const natives = [...document.querySelectorAll('select,input[type=checkbox],input[type=radio],input[type=file],input[type=date],progress,meter')].filter(visible);
  const sample = elements => elements.slice(0,40).map(el => {
    const cs = getComputedStyle(el);
    const values = new Set([...nameSet].map(name => norm(cs.getPropertyValue(name))).filter(Boolean));
    const unmatched = [], inlineConstants = [];
    for (const prop of ['borderTopLeftRadius','borderTopWidth','boxShadow','fontFamily','backgroundColor','color']) {
      const value = norm(cs[prop]);
      if (!value || ['none','0px','rgba(0, 0, 0, 0)'].includes(value)) continue;
      if (!values.has(value)) unmatched.push(prop + '=' + value.slice(0,40));
      if (el.style[prop] && !el.style[prop].includes('var(')) inlineConstants.push(prop);
    }
    return { tag: el.tagName.toLowerCase(), cls: (el.getAttribute('class') || '').slice(0,44), unmatched, inlineConstants };
  });
  return {
    comparison: 'computed values only', declaredTokens: nameSet.size, unreadableSheets,
    libraryElements: suspects.length, librarySample: sample(suspects),
    nativeControls: natives.length, nativeSample: sample(natives),
    nativeAppearance: natives.filter(el => getComputedStyle(el).appearance !== 'none').length,
  };
}

export function recon() {
  const gs = (e) => getComputedStyle(e);
  const out = {};
  const texts = [...document.querySelectorAll('h1,h2,h3,h4,p,span,div,a,button,td,th,li')].filter(e => {
    const hasText = [...e.childNodes].some(n => n.nodeType===3 && n.textContent.trim().length>0);
    const r = e.getBoundingClientRect();
    return hasText && r.width>0 && r.height>0 && gs(e).visibility!=='hidden';
  });
  const tb = new Map();
  for (const e of texts) {
    const s = gs(e);
    const k = [s.fontFamily.split(',')[0].replace(/["']/g,''), s.fontSize, s.fontWeight, s.lineHeight, s.letterSpacing].join(' | ');
    const c = tb.get(k) || { n:0, tags:new Set(), sample:'' };
    c.n++; c.tags.add(e.tagName.toLowerCase());
    if (!c.sample) c.sample = e.textContent.trim().slice(0,36);
    tb.set(k, c);
  }
  out.type = [...tb.entries()].sort((a,b)=>b[1].n-a[1].n).slice(0,14)
    .map(([k,v]) => ({ spec:k, n:v.n, tags:[...v.tags].join(','), sample:v.sample }));

  const rad = new Map(), bor = new Map(), sh = new Map(), mo = new Map();
  for (const e of document.querySelectorAll('*')) {
    const r = e.getBoundingClientRect(); if (r.width<20 || r.height<12) continue;
    const s = gs(e);
    if (s.borderTopLeftRadius !== '0px') rad.set(s.borderTopLeftRadius, (rad.get(s.borderTopLeftRadius)||0)+1);
    if (s.borderTopWidth !== '0px') { const k = s.borderTopWidth+' '+s.borderTopStyle; bor.set(k,(bor.get(k)||0)+1); }
    if (s.boxShadow && s.boxShadow !== 'none') { const k = s.boxShadow.slice(0,64); sh.set(k,(sh.get(k)||0)+1); }
    if (s.transitionDuration !== '0s') {
      const k = s.transitionProperty.slice(0,60)+' | '+s.transitionDuration+' | '+s.transitionTimingFunction;
      mo.set(k,(mo.get(k)||0)+1);
    }
  }
  const top = (m,n=8) => [...m.entries()].sort((a,b)=>b[1]-a[1]).slice(0,n);
  out.radius = top(rad); out.border = top(bor,5); out.shadow = top(sh,5); out.motion = top(mo);

  // 오버슈트 커브(제어점 >1)는 "스프링"이다. 있고 없고가 인상을 크게 가른다
  out.overshoot = [...mo.keys()].filter(k => /cubic-bezier\(([^)]*)\)/.test(k))
    .filter(k => (k.match(/cubic-bezier\(([^)]*)\)/)||[])[1]?.split(',').map(Number).some(v=>v>1||v<0));

  // 대문자 마이크로 라벨 (양수 자간) — 현행 제품 UI 의 흔한 관용구
  out.microLabels = texts.filter(e => {
    const s = gs(e);
    return s.textTransform === 'uppercase' && parseFloat(s.letterSpacing) > 0.3 && parseFloat(s.fontSize) <= 13;
  }).slice(0,6).map(e => { const s = gs(e); return e.textContent.trim().slice(0,20)+' ('+s.fontSize+'/'+s.fontWeight+' ls '+s.letterSpacing+')'; });

  const b = gs(document.body);
  out.body = { bg: b.backgroundColor, color: b.color, font: b.fontFamily.slice(0,64) };
  out.title = document.title;
  return out;
}

export function overflow() {
  const W = document.documentElement.clientWidth;
  const total = document.documentElement.scrollWidth - W;
  const leaks = [];
  for (const el of document.querySelectorAll('body *')) {
    const b = el.getBoundingClientRect();
    if (b.right <= W + 1 && b.width <= W + 1) continue;
    let p = el.parentElement, scrollable = false;
    while (p && p !== document.body) {
      const ov = getComputedStyle(p).overflowX;
      if (ov === 'auto' || ov === 'scroll' || ov === 'hidden') { scrollable = true; break; }
      p = p.parentElement;
    }
    if (scrollable) continue;
    const par = el.parentElement;
    const ps = par ? getComputedStyle(par) : null;
    leaks.push({
      tag: el.tagName.toLowerCase(),
      cls: (el.className||'').toString().slice(0,60),
      width: Math.round(b.width), right: Math.round(b.right),
      // 이게 진짜 원인일 때가 많다
      parentDisplay: ps ? ps.display : null,
      parentMinWidth: ps ? ps.minWidth : null,
      hint: ps && /grid|flex/.test(ps.display) && getComputedStyle(el).minWidth === 'auto'
        ? 'grid/flex 자식의 min-width:auto — 이 요소에 min-w-0 을 주면 해소될 수 있다' : null,
      text: (el.textContent||'').trim().slice(0,28),
    });
  }
  return { viewport: W, overflowPx: total, leakCount: leaks.length, leaks: leaks.slice(0,10) };
}

export function motion() {
  const decl = [];
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el);
    if (s.transitionDuration !== '0s') decl.push({
      kind: 'transition', prop: s.transitionProperty.slice(0,50),
      dur: s.transitionDuration, ease: s.transitionTimingFunction,
      cls: (el.className||'').toString().slice(0,44),
    });
    if (s.animationName !== 'none') decl.push({
      kind: 'animation', name: s.animationName, dur: s.animationDuration,
      ease: s.animationTimingFunction, iter: s.animationIterationCount,
      cls: (el.className||'').toString().slice(0,44),
    });
  }
  const keyframes = [...document.styleSheets].flatMap(ss => {
    try { return [...ss.cssRules].filter(r => r.type === CSSRule.KEYFRAMES_RULE).map(r => r.name); }
    catch { return []; }
  });
  const running = document.getAnimations ? document.getAnimations().length : null;
  return {
    declared: decl.length,
    keyframes: [...new Set(keyframes)],
    runningNow: running,
    // 같은 속도와 곡선이 반복되는 이유는 실제 사용 장면에서 판단한다.
    byEase: Object.entries(decl.reduce((a,d)=>{const k=d.dur+' '+d.ease;a[k]=(a[k]||0)+1;return a;},{}))
      .sort((a,b)=>b[1]-a[1]).slice(0,6),
    sample: decl.slice(0,8),
  };
}

export function chart() {
  const out = [];
  for (const svg of document.querySelectorAll('svg')) {
    const box = svg.getBoundingClientRect();
    if (box.width < 160 || box.height < 90) continue; // 아이콘·장식 제외
    const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const vbW = vb.length === 4 ? vb[2] : box.width;
    const vbH = vb.length === 4 ? vb[3] : box.height;

    /* 막대 가려내기 — 폭으로만 거르면 "좁고 긴 음영 밴드"가 그대로 통과한다(실제로 그랬다).
       차트의 막대는 **서로 폭이 같다**. 그래서 폭을 반올림해 묶고 가장 큰 무리를 막대로 본다.
       배경·음영·클립은 혼자 다른 폭이라 자동으로 떨어진다. */
    const rects = [...svg.querySelectorAll('rect')].filter(r => !r.closest('defs,clipPath,mask,pattern'))
      .map(r => ({
        w: +r.getAttribute('width') || 0,
        h: +r.getAttribute('height') || 0,
        op: parseFloat(getComputedStyle(r).opacity || '1'),
      }))
      .filter(r => r.w > 0 && r.w <= vbW * 0.25 && r.h > 0 && r.h <= vbH && r.op > 0.15);
    const byWidth = new Map();
    for (const r of rects) {
      const k = Math.round(r.w);
      if (!byWidth.has(k)) byWidth.set(k, []);
      byWidth.get(k).push(r);
    }
    const biggest = [...byWidth.values()].sort((a, b) => b.length - a.length)[0] || [];
    const bars = biggest.length >= 3 ? biggest : []; // 3개 미만이면 막대 차트가 아니다
    const tallest = bars.length ? Math.max(...bars.map(b => b.h)) : null;

    const paths = [...svg.querySelectorAll('path')].filter(p => (p.getAttribute('d') || '').length > 40);
    const allLines = [...svg.querySelectorAll('line')];
    const isH = l => Math.abs((+l.getAttribute('y1')) - (+l.getAttribute('y2'))) < 1;
    // 격자선은 보통 점선이다. 실선 가로선은 데이터 눈금(어제 값 등)일 수 있어 가른다
    const dashed = l => (l.getAttribute('stroke-dasharray') || getComputedStyle(l).strokeDasharray || 'none') !== 'none';
    const gridH = allLines.filter(l => isH(l) && dashed(l)).length;
    const gridV = allLines.filter(l => !isH(l) && dashed(l)).length;
    const dataTicks = allLines.filter(l => isH(l) && !dashed(l)).length;

    const texts = [...svg.querySelectorAll('text')];

    // 계열 색 — 무지개인지 본다
    const hues = [...new Set([...svg.querySelectorAll('rect,path,circle')].map(e => getComputedStyle(e).fill))]
      .map(f => {
        const m = (f || '').match(/rgba?\(([^)]+)\)/); if (!m) return null;
        const [r, g, b] = m[1].split(',').map(Number).map(v => v / 255);
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
        if (d < 0.06) return null; // 무채
        let h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return Math.round(h * 60);
      })
      .filter(h => h !== null)
      .sort((a, b) => a - b);
    // 서로 30° 넘게 떨어진 유채색이 4개 이상이면 무지개로 본다
    const distinct = hues.filter((h, i) => i === 0 || h - hues[i - 1] > 30);

    out.push({
      size: Math.round(box.width) + 'x' + Math.round(box.height),
      viewBox: vbW + 'x' + vbH,
      bars: bars.length,
      paths: paths.length,
      tallestBar: tallest ? +tallest.toFixed(1) : null,
      // viewBox 높이 대비. 축과 비교 목적을 검토할 단서다.
      fillShare: tallest ? +(tallest / vbH * 100).toFixed(2) : null,
      gridH, gridV, dataTicks,
      labels: texts.length,
      hues: distinct,
      rainbow: distinct.length >= 4,
    });
  }
  return out;
}
