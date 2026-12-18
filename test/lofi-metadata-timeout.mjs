import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const layoutCode = fs.readFileSync(path.join(ROOT, 'assets/js/layout.js'), 'utf8');

function createHarness(fetchImpl) {
    const els = new Map();
    const docListeners = [];
    const winListeners = [];
    const timerLog = { created: 0, cleared: 0, active: new Set() };

    function makeEl(id = '', tag = 'DIV') {
        const listeners = {};
        const attrs = {};
        const classes = new Set();
        const icon = id === 'mobileLofiPlay' ? { className: 'ph-fill ph-speaker-slash' } : null;
        const el = {
            id,
            tagName: tag.toUpperCase(),
            nodeType: 1,
            dataset: {},
            style: {},
            hidden: false,
            textContent: '',
            innerHTML: '',
            children: [],
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                contains: (x) => classes.has(x),
                toggle: (x, f) => { const on = f === undefined ? !classes.has(x) : Boolean(f); on ? classes.add(x) : classes.delete(x); return on; }
            },
            setAttribute: (k, v) => { attrs[k] = String(v); if (k === 'id') el.id = String(v); },
            getAttribute: (k) => (k in attrs ? attrs[k] : null),
            removeAttribute: (k) => { delete attrs[k]; },
            addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
            removeEventListener: (ev, fn) => { if (listeners[ev]) listeners[ev] = listeners[ev].filter((x) => x !== fn); },
            dispatchEvent: (ev) => { for (const fn of listeners[ev.type] || []) fn(ev); },
            querySelector: (sel) => {
                if (sel === 'i' || sel === '[data-lofi-audio-icon]') return icon;
                if (sel === '#mobileLofiTitle') return els.get('mobileLofiTitle') || null;
                if (sel === '#mobileLofiStatus') return els.get('mobileLofiStatus') || null;
                if (sel === '#mobileLofiPlay') return els.get('mobileLofiPlay') || null;
                return null;
            },
            querySelectorAll: () => [],
            closest: () => null,
            appendChild: (c) => { el.children.push(c); return c; },
            insertAdjacentHTML: () => {},
            contains: () => false
        };
        if (id) els.set(id, el);
        return el;
    }

    for (const id of [
        'app-header', 'app-mobile-menu', 'app-footer', 'app-search',
        'mobileMenu', 'mobileLofiPlayer', 'mobileLofiPlay', 'mobileLofiBgCover',
        'mobileLofiTitle', 'mobileLofiStatus', 'mobileLofiLiveLabel', 'mobileLofiProgressFill'
    ]) {
        makeEl(id);
    }

    const appMobile = els.get('app-mobile-menu');
    Object.defineProperty(appMobile, 'innerHTML', {
        get: () => '',
        set: () => {}
    });

    const head = makeEl('head', 'HEAD');
    const body = makeEl('body', 'BODY');
    const docEl = makeEl('html', 'HTML');
    let nowMs = 1_700_000_000_000;

    class MockAudio {
        constructor() { this.paused = true; this.preload = 'none'; this.src = ''; }
        addEventListener() {}
        pause() { this.paused = true; }
        play() { return Promise.resolve(); }
    }

    class MockDate extends Date {
        static now() { return nowMs; }
    }

    const wrappedSetTimeout = (fn, ms, ...args) => {
        const scaled = ms === 10000 ? 35 : ms >= 1000 ? 5000 : ms;
        const t = setTimeout(() => {
            timerLog.active.delete(t);
            fn(...args);
        }, scaled);
        timerLog.created += 1;
        timerLog.active.add(t);
        return t;
    };
    const wrappedClearTimeout = (t) => {
        if (t != null && timerLog.active.has(t)) {
            timerLog.cleared += 1;
            timerLog.active.delete(t);
        }
        clearTimeout(t);
    };

    const sandbox = {
        URL,
        URLSearchParams,
        Date: MockDate,
        AbortController,
        Audio: MockAudio,
        Promise,
        Set,
        Map,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Math,
        JSON,
        encodeURIComponent,
        decodeURIComponent,
        fetch: fetchImpl,
        setTimeout: wrappedSetTimeout,
        clearTimeout: wrappedClearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        requestAnimationFrame: () => 0,
        matchMedia: () => ({ matches: false }),
        navigator: {},
        localStorage: { getItem: () => null, setItem: () => {} },
        location: { href: 'http://127.0.0.1:8765/index.html', origin: 'http://127.0.0.1:8765', pathname: '/index.html', search: '', hash: '' },
        document: {
            documentElement: docEl,
            head,
            body,
            querySelector: (sel) => (sel === 'link[rel="icon"]' ? {} : null),
            querySelectorAll: () => [],
            getElementById: (id) => els.get(id) || null,
            createElement: (tag) => makeEl('', tag),
            addEventListener: (ev, fn) => docListeners.push({ ev, fn })
        },
        addEventListener: (ev, fn) => winListeners.push({ ev, fn }),
        SITE_BASE: '',
        console
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(layoutCode, sandbox);
    return {
        sandbox,
        els,
        timerLog,
        advanceClock: (ms) => { nowMs += ms; },
        triggerRefresh: () => els.get('mobileMenu').dispatchEvent({ type: 'show.bs.offcanvas' }),
        cleanupTimers: () => {
            for (const t of timerLog.active) clearTimeout(t);
            timerLog.active.clear();
        }
    };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const summary = {};

// 1. Resposta imediata
{
    let calls = 0;
    const h = createHarness(async () => {
        calls += 1;
        return {
            ok: true,
            status: 200,
            json: async () => ({
                name: 'Lo-Fi',
                live: { now: { name: 'Midnight Chai', singers: ['Nujabes'] } }
            })
        };
    });
    h.sandbox.SiteLayout.mount();
    await wait(25);
    assert.equal(calls, 1);
    assert.equal(h.els.get('mobileLofiTitle').textContent, 'Midnight Chai');
    assert.equal(h.els.get('mobileLofiStatus').textContent, 'Nujabes');
    assert.equal(h.timerLog.cleared >= 1, true, 'Timer deve ser limpo em resposta imediata');
    h.cleanupTimers();
    summary.immediateOk = true;
}

// 2. Resposta HTTP com erro (500 + cancelamento de stream)
{
    let cancelCalled = 0;
    let calls = 0;
    const h = createHarness(async () => {
        calls += 1;
        return {
            ok: false,
            status: 500,
            body: { cancel: async () => { cancelCalled += 1; } },
            json: async () => ({})
        };
    });
    h.sandbox.SiteLayout.mount();
    await wait(25);
    assert.equal(calls, 2, 'Tentativa principal + fallback /stations');
    assert.equal(cancelCalled, 2, 'Corpo de respostas HTTP erro deve ser cancelado');
    // Confirmar que lofiMetaInFlight foi liberado chamando novamente
    h.advanceClock(30000);
    h.triggerRefresh();
    await wait(25);
    assert.equal(calls, 4, 'Nova tentativa após erro HTTP deve executar normalmente');
    h.cleanupTimers();
    summary.httpErrorOk = true;
}

// 3. Falha de conexão
{
    let calls = 0;
    const h = createHarness(async () => {
        calls += 1;
        throw new Error('ECONNRESET');
    });
    h.sandbox.SiteLayout.mount();
    await wait(25);
    assert.equal(calls, 1);
    h.triggerRefresh();
    await wait(25);
    assert.equal(calls, 2, 'lofiMetaInFlight deve liberar após falha de conexão');
    h.cleanupTimers();
    summary.connectionErrorOk = true;
}

// 4. Timeout durante a requisição (fetch travado) + 5. Respostas concorrentes + 9. Nova tentativa após falha
{
    let calls = 0;
    let abortedCount = 0;
    let hangFirst = true;
    const h = createHarness(async (_url, opts) => {
        calls += 1;
        if (hangFirst) {
            return new Promise((_resolve, reject) => {
                opts.signal.addEventListener('abort', () => {
                    abortedCount += 1;
                    reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                });
            });
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({ name: 'Lo-Fi', live: { now: { name: 'Recovered Track', singers: ['Hunter'] } } })
        };
    });
    h.sandbox.SiteLayout.mount();
    // Disparar chamada concorrente imediatamente enquanto a 1ª está em voo
    h.triggerRefresh();
    await wait(10);
    assert.equal(calls, 1, 'Chamada concorrente deve ser ignorada enquanto lofiMetaInFlight estiver true');
    await wait(55); // esperar timeout escalado (35ms)
    assert.equal(abortedCount, 1, 'Timeout durante fetch deve abortar AbortController');
    hangFirst = false;
    h.triggerRefresh();
    await wait(25);
    assert.equal(calls, 2, 'Nova tentativa após timeout deve executar e liberar lofiMetaInFlight');
    assert.equal(h.els.get('mobileLofiTitle').textContent, 'Recovered Track');
    h.cleanupTimers();
    summary.fetchTimeoutAndConcurrencyOk = true;
}

// 5. Timeout durante o consumo do corpo (fetch resolve res.ok=true, mas res.json() trava!)
{
    let calls = 0;
    let abortedDuringBody = false;
    let hangBody = true;
    const h = createHarness(async (_url, opts) => {
        calls += 1;
        if (hangBody) {
            return {
                ok: true,
                status: 200,
                json: () => new Promise((_resolve, reject) => {
                    opts.signal.addEventListener('abort', () => {
                        abortedDuringBody = true;
                        reject(Object.assign(new Error('Body aborted'), { name: 'AbortError' }));
                    });
                })
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({ name: 'Lo-Fi', live: { now: { name: 'After Body Timeout', singers: ['OK'] } } })
        };
    });
    h.sandbox.SiteLayout.mount();
    await wait(60); // > 35ms timeout
    assert.equal(abortedDuringBody, true, 'Timeout deve permanecer ativo até concluir res.json() e abortar corpo travado');
    hangBody = false;
    h.triggerRefresh();
    await wait(25);
    assert.equal(calls, 2, 'lofiMetaInFlight deve liberar após timeout durante leitura do corpo');
    assert.equal(h.els.get('mobileLofiTitle').textContent, 'After Body Timeout');
    h.cleanupTimers();
    summary.bodyTimeoutOk = true;
}

// 6. JSON inválido
{
    let calls = 0;
    const h = createHarness(async () => {
        calls += 1;
        return {
            ok: true,
            status: 200,
            json: async () => { throw new SyntaxError('Unexpected token < in JSON'); }
        };
    });
    h.sandbox.SiteLayout.mount();
    await wait(25);
    assert.equal(calls, 1);
    h.triggerRefresh();
    await wait(25);
    assert.equal(calls, 2, 'JSON inválido deve liberar lofiMetaInFlight para próxima tentativa');
    h.cleanupTimers();
    summary.invalidJsonOk = true;
}

// 7. Ícone do controle acompanha o estado da reprodução
{
    const h = createHarness(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ name: 'Lo-Fi', live: { now: { name: 'Track', singers: ['Artist'] } } })
    }));
    h.sandbox.SiteLayout.mount();
    const playBtn = h.els.get('mobileLofiPlay');
    const icon = playBtn.querySelector('i');
    assert.equal(icon.className, 'ph-fill ph-speaker-slash');
    playBtn.dispatchEvent({ type: 'click', preventDefault() {} });
    assert.equal(icon.className, 'ph-fill ph-speaker-high');
    playBtn.dispatchEvent({ type: 'click', preventDefault() {} });
    assert.equal(icon.className, 'ph-fill ph-speaker-slash');
    h.cleanupTimers();
    summary.lofiIconStateOk = true;
}

console.log('✓ F-04 Timeout de fetch, corpo HTTP e estados do ícone Lo-Fi: APROVADO');
