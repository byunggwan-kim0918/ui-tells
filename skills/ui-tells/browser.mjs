// One isolated Chromium profile per run. Never attach to an existing debug port.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

function findBrowser() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const installed = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find(existsSync);
  if (installed) return installed;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ||
    join(homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright');
  if (!existsSync(cache)) return;
  for (const d of readdirSync(cache).sort().reverse()) {
    for (const rel of [
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
      'chrome-headless-shell-mac-arm64/chrome-headless-shell',
      'chrome-headless-shell-mac/chrome-headless-shell',
      'chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux/headless_shell',
      'chrome-headless-shell-linux64/chrome-headless-shell',
    ]) {
      const bin = join(cache, d, rel);
      if (existsSync(bin)) return bin;
    }
  }
}

export class Browser {
  static async launch() {
    const bin = findBrowser();
    if (!bin) throw new Error('브라우저를 찾지 못했습니다. CHROME_PATH를 확인하세요.');
    const b = new Browser();
    b.profile = mkdtempSync(join(tmpdir(), 'ui-tells-'));
    try {
      b.proc = spawn(bin, [
        '--remote-debugging-port=0', '--user-data-dir=' + b.profile, '--headless=new',
        '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-sync', '--disable-extensions',
        '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
        'about:blank',
      ], { stdio: 'ignore' });
      b.closed = new Promise(resolve => {
        b.proc.once('error', e => { b.error = e; resolve(); });
        b.proc.once('exit', () => { b.exited = true; resolve(); });
      });
      const path = join(b.profile, 'DevToolsActivePort');
      for (let i = 0; i < 200; i++) {
        if (b.error) throw b.error;
        if (b.exited) throw new Error('브라우저 시작 중 종료됨');
        if (existsSync(path)) {
          const [port, endpoint] = readFileSync(path, 'utf8').split('\n');
          if (/^\d+$/.test(port) && endpoint) {
            b.origin = 'http://127.0.0.1:' + port;
            return b;
          }
        }
        await sleep(100);
      }
      throw new Error('브라우저 시작 시간 초과');
    } catch (e) {
      await b.close();
      throw e;
    }
  }

  async page() {
    const request = async (path, method = 'GET') => {
      const r = await fetch(this.origin + '/json/' + path, { method, signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error('CDP HTTP ' + r.status);
      return r.json();
    };
    const t = (await request('list')).find(x => x.type === 'page') || await request('new?about:blank', 'PUT');
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('브라우저 연결 시간 초과')), 5000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('브라우저 연결 실패')); };
    });
    const page = new Page(ws);
    await page.send('Page.enable');
    await page.send('Network.enable');
    await page.send('Page.setLifecycleEventsEnabled', { enabled: true });
    return page;
  }

  async close() {
    if (this.proc?.pid && !this.exited) {
      this.proc.kill();
      await Promise.race([this.closed, sleep(2500, undefined, { ref: false })]);
      if (!this.exited) { this.proc.kill('SIGKILL'); await this.closed; }
    }
    rmSync(this.profile, { force: true, recursive: true, maxRetries: 3 });
  }
}

class Page {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = event => {
      const m = JSON.parse(event.data);
      if (m.method) return this.onEvent?.(m.method, m.params);
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    };
    ws.onclose = () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('브라우저 연결 종료'));
      }
      this.pending.clear();
    };
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.ws.send(JSON.stringify({ id, method, params }));
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('시간 초과 ' + method));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  async emulate({ width, height, theme }) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 2, mobile: width < 500,
    });
    await this.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: theme }],
    });
  }

  async goto(url, waitMs) {
    // Filter by loader so a late event from a previous document cannot satisfy this navigation.
    const loaded = new Set(), statuses = new Map();
    this.onEvent = (method, data) => {
      if (method === 'Page.lifecycleEvent' && data.name === 'load') loaded.add(data.loaderId);
      if (method === 'Network.responseReceived' && data.type === 'Document')
        statuses.set(data.loaderId, data.response.status);
    };
    try {
      const { loaderId, errorText, isDownload } = await this.send('Page.navigate', { url });
      if (errorText || isDownload) throw new Error(errorText || '문서 대신 다운로드 응답');
      const deadline = Date.now() + 25000;
      while (loaderId && !loaded.has(loaderId)) {
        if (Date.now() > deadline) throw new Error('문서 로드 시간 초과');
        await sleep(25);
      }
      await sleep(waitMs);
      return statuses.get(loaderId);
    } finally {
      this.onEvent = null;
    }
  }

  async eval(body) {
    const r = await this.send('Runtime.evaluate', {
      expression: '(()=>{' + body + '})()', returnByValue: true, awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || '평가 실패');
    return r.result.value;
  }

  async shot(path, full = false) {
    mkdirSync(dirname(path), { recursive: true });
    const options = { format: 'png', captureBeyondViewport: full };
    if (full) {
      const { cssContentSize } = await this.send('Page.getLayoutMetrics');
      options.clip = { ...cssContentSize, scale: 1 };
    }
    const r = await this.send('Page.captureScreenshot', options);
    writeFileSync(path, Buffer.from(r.data, 'base64'));
  }

  close() { this.ws.close(); }
}
