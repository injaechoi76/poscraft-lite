// 실제 태블릿·휴대폰의 브라우저 화면을 원격으로 누른다 (Chrome DevTools 프로토콜, ADB 포트 포워딩 경유).
//
// 준비: 기기마다 한 번  adb -s <기기> forward tcp:<포트> localabstract:chrome_devtools_remote
// 그 기기의 Chrome 에 열려 있는 매장 화면(테이블오더 · KDS · 사장님앱)을 찾아, 화면의 버튼을 글자로 찾아 실제 터치를 보낸다.
// 다른 탭은 건드리지 않는다.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class DeviceUi {
  constructor({ name, port, urlPart }) {
    this.name = name;
    this.port = port;
    this.urlPart = urlPart;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }

  /** 매장 화면 탭 중 지금 화면에 보이는 것에 붙는다 */
  async connect() {
    const list = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
    const pages = list.filter((t) => t.type === 'page' && t.url.includes(this.urlPart));
    if (pages.length === 0) throw new Error(`${this.name}: 매장 화면(${this.urlPart}) 탭을 찾지 못했습니다.`);
    let chosen = null;
    for (const page of pages) {
      await this.#open(page.webSocketDebuggerUrl);
      const visible = await this.eval('document.visibilityState').catch(() => 'hidden');
      if (visible === 'visible') {
        chosen = page;
        break;
      }
      this.close();
    }
    if (!chosen) {
      // 화면이 꺼져 있거나 다른 탭이 앞에 있다 — 첫 탭에 붙어 둔다 (호출하는 쪽이 visible 여부를 확인한다)
      await this.#open(pages[0].webSocketDebuggerUrl);
      chosen = pages[0];
    }
    this.url = chosen.url;
    return this;
  }

  #open(wsUrl) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      ws.addEventListener('open', () => {
        this.ws = ws;
        resolve();
      });
      ws.addEventListener('error', () => reject(new Error(`${this.name}: 원격 조작 통로에 연결하지 못했습니다.`)));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        const waiter = msg.id ? this.pending.get(msg.id) : null;
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(`${this.name}: ${msg.error.message}`));
        else waiter.resolve(msg.result);
      });
      ws.addEventListener('close', () => {
        for (const w of this.pending.values()) w.reject(new Error(`${this.name}: 연결이 끊겼습니다.`));
        this.pending.clear();
      });
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // 무시
    }
    this.ws = null;
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name}: ${method} 응답 없음`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** 화면 안에서 식을 계산해 값을 가져온다 */
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`${this.name}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }

  visible() {
    return this.eval('document.visibilityState === "visible"').catch(() => false);
  }

  text() {
    return this.eval('document.body.innerText');
  }

  /**
   * 보이는 버튼 중 글자가 맞는 것을 찾아 실제 터치를 보낸다. 찾지 못하면 false.
   * `pattern` 은 정규식 원문, `within` 을 주면 그 글자가 든 카드(가장 가까운 묶음) 안에서만 찾는다.
   * `scope`(카드 이름표의 정규식)를 주면, 이름표가 둘 이상 든 묶음(= 여러 카드를 담은 목록)으로는 올라가지 않는다 — 옆 카드의 버튼을 누르지 않게.
   */
  async tap(pattern, { within, scope, last = false, random = false } = {}) {
    const found = await this.eval(`(() => {
      const re = new RegExp(${JSON.stringify(pattern)});
      const within = ${within ? `new RegExp(${JSON.stringify(within)})` : 'null'};
      const scope = ${scope ? `new RegExp(${JSON.stringify(scope)}, 'g')` : 'null'};
      const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4; };
      const matches = (b) => shown(b) && !b.disabled && re.test(b.innerText.replace(/\\s+/g, ' ').trim());
      let buttons;
      if (within) {
        // 그 글자가 적힌 가장 작은 요소에서 출발해, 맞는 버튼이 처음 나오는 묶음(= 그 카드)까지만 올라간다
        buttons = [];
        const anchors = [...document.querySelectorAll('*')].filter((el) => shown(el) && el.innerText && el.innerText.length < 120 && within.test(el.innerText) && ![...el.children].some((c) => within.test(c.innerText || '')));
        for (const anchor of anchors) {
          for (let el = anchor, depth = 0; el && depth < 7; el = el.parentElement, depth++) {
            if (scope && (el.innerText.match(scope) || []).length > 1) break;
            const inside = [...el.querySelectorAll('button, [role=button]')].filter(matches);
            if (inside.length > 0) {
              buttons.push(...inside.filter((b) => !buttons.includes(b)));
              break;
            }
          }
        }
      } else {
        buttons = [...document.querySelectorAll('button, [role=button], a')].filter(matches);
      }
      const target = ${last ? 'buttons[buttons.length - 1]' : random ? 'buttons[Math.floor(Math.random() * buttons.length)]' : 'buttons[0]'};
      if (!target) return null;
      target.scrollIntoView({ block: 'center', inline: 'center' });
      const r = target.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: target.innerText.replace(/\\s+/g, ' ').trim().slice(0, 40) };
    })()`);
    if (!found) return false;
    await sleep(120);
    await this.touch(found.x, found.y);
    return found.label || true;
  }

  /** 화면의 한 점을 실제 터치로 누른다 (화면 좌표, CSS 픽셀) */
  async touch(x, y) {
    // 구형 WebView(83)는 원격 터치 신호에 답하지 않을 때가 있다 — 그러면 같은 자리를 마우스 클릭으로 누른다
    if (!this.touchUnsupported) {
      try {
        await Promise.race([
          (async () => {
            await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
            await sleep(60);
            await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          })(),
          sleep(2500).then(() => {
            throw new Error('touch timeout');
          }),
        ]);
        return;
      } catch {
        this.touchUnsupported = true;
      }
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(40);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  /** 입력칸(CSS 선택자)을 눌러 초점을 주고 글자를 넣는다 (기존 값은 지운다) */
  async type(selector, text) {
    const point = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    if (!point) return false;
    await this.touch(point.x, point.y);
    await sleep(250);
    await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); })()`);
    await this.send('Input.insertText', { text });
    return true;
  }

  /** 조건이 참이 될 때까지 기다린다 (화면 안에서 계산하는 식). 시간 안에 안 되면 false */
  async waitFor(expression, timeoutMs = 8000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await this.eval(`Boolean(${expression})`).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  }
}
