/**
 * Teste E2E da responsividade do painel da Iara com teclado virtual no mobile.
 * Simula:
 * 1. Desktop (1440x900) — estado .is-keyboard-open não ativa.
 * 2. iOS Safari (390x844, resizes-visual via visualViewport com offsetTop).
 * 3. Tela compacta (375x667 — iPhone SE com teclado reduzindo visualViewport para 340px).
 * 4. Android Chrome (resizes-content via Emulation.setDeviceMetricsOverride).
 * 5. Proposta longa (8+ linhas) + rolagem independente da conversa sem mover a página.
 * 6. Fechamento do teclado restaurando exatamente o dimensionamento original.
 * 7. Envio (Resend mockado) e cancelamento ("Voltar") com teclado aberto.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAdvertisingProposalHandler } from '../../scripts/advertising-proposal-api.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME_BIN =
    process.env.CHROME_BIN ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8828;
const CDP_PORT = 9268;

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.mp4': 'video/mp4',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav'
};

function startTestServer(port, mockState) {
    const apiHandler = createAdvertisingProposalHandler({
        fetchImpl: async (url, init) => {
            mockState.calls.push({ url, body: JSON.parse(init.body) });
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: `re_kb_${mockState.calls.length}` })
            };
        }
    });

    const server = http.createServer(async (req, res) => {
        const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        if (reqUrl.pathname.replace(/\/+$/, '') === '/api/advertising-proposal') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const bodyText = Buffer.concat(chunks).toString('utf8');
            const out = await apiHandler(reqUrl, req.method || 'GET', {
                clientIp: '127.0.0.1',
                origin: (req.headers.origin || '').toString(),
                referer: (req.headers.referer || '').toString(),
                headers: req.headers,
                body: bodyText
            });
            Object.entries(out.headers || {}).forEach(([k, v]) => res.setHeader(k, v));
            res.writeHead(out.status);
            res.end(out.body || '');
            return;
        }

        let rel = decodeURIComponent(reqUrl.pathname);
        if (rel === '/') rel = '/index.html';
        const target = path.join(ROOT, rel.replace(/^\/+/, ''));
        if (!target.startsWith(ROOT) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
            res.writeHead(404);
            res.end();
            return;
        }
        const stat = fs.statSync(target);
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Content-Length': String(stat.size),
            'Cache-Control': 'no-store'
        });
        fs.createReadStream(target).pipe(res);
    });

    return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

const VV_SHIM_SCRIPT = `(() => {
    const state = {
        active: false,
        width: window.innerWidth,
        height: window.innerHeight,
        offsetTop: 0,
        offsetLeft: 0,
        scale: 1
    };
    const listeners = { resize: new Set(), scroll: new Set() };
    const dispatch = (type) => {
        const evt = new Event(type);
        listeners[type].forEach((fn) => {
            try { fn.call(mockVV, evt); } catch (_) {}
        });
    };
    const mockVV = {
        get width() { return state.active ? state.width : window.innerWidth; },
        get height() { return state.active ? state.height : window.innerHeight; },
        get offsetTop() { return state.active ? state.offsetTop : 0; },
        get offsetLeft() { return state.active ? state.offsetLeft : 0; },
        get pageTop() { return state.active ? state.offsetTop : 0; },
        get pageLeft() { return state.active ? state.offsetLeft : 0; },
        get scale() { return state.scale; },
        addEventListener(type, fn) { if (listeners[type]) listeners[type].add(fn); },
        removeEventListener(type, fn) { if (listeners[type]) listeners[type].delete(fn); }
    };
    try {
        Object.defineProperty(window, 'visualViewport', {
            configurable: true,
            get() { return mockVV; }
        });
    } catch (_) {}
    window.__setMockVisualViewport = ({ width, height, offsetTop = 0, active = true }) => {
        state.active = active;
        if (width != null) state.width = width;
        if (height != null) state.height = height;
        state.offsetTop = offsetTop;
        dispatch('resize');
        dispatch('scroll');
    };
    window.__resetMockVisualViewport = () => {
        state.active = false;
        state.offsetTop = 0;
        state.width = window.innerWidth;
        state.height = window.innerHeight;
        dispatch('resize');
        dispatch('scroll');
    };
})();`;

async function waitRaf(ev, frames = 3) {
    await ev(
        `new Promise((resolve) => { let n = ${frames}; const step = () => { if (--n <= 0) resolve(); else requestAnimationFrame(step); }; requestAnimationFrame(step); })`
    );
}

async function openAdvertisingFlow(ev) {
    for (let i = 0; i < 40; i++) {
        if (await ev(`Boolean(document.querySelector('.iara-launcher'))`)) break;
        await sleep(100);
    }
    await ev(`document.querySelector('.iara-launcher').click()`);
    for (let i = 0; i < 40; i++) {
        if (await ev(`Boolean(document.querySelector('[data-iara-send]:not(:disabled)'))`)) break;
        await sleep(100);
    }
    await ev(`document.querySelector('[data-iara-send]').click()`);
    for (let i = 0; i < 40; i++) {
        if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="advertising"]:not(:disabled)'))`)) break;
        await sleep(100);
    }
    await ev(`document.querySelector('.iara-chip[data-action-id="advertising"]').click()`);
    for (let i = 0; i < 40; i++) {
        if (await ev(`document.querySelector('[data-iara-input]')?.readOnly === false`)) break;
        await sleep(100);
    }
    await waitRaf(ev, 4);
}

async function measurePanel(ev) {
    return ev(`(() => {
        const root = document.getElementById('iara-root');
        const panel = document.getElementById('iara-panel');
        const header = panel.querySelector('.iara-panel__header');
        const messages = panel.querySelector('.iara-panel__messages');
        const footer = panel.querySelector('.iara-panel__footer');
        const input = panel.querySelector('[data-iara-input]');
        const sendBtn = panel.querySelector('[data-iara-send]');
        const scroller = (window.SiteScrollbar && window.SiteScrollbar.getScroller(messages)) || messages;
        const pageScroller = (window.SiteScrollbar && window.SiteScrollbar.getScroller(document.getElementById('page-scroll'))) || document.documentElement;
        const r = (el) => {
            const b = el.getBoundingClientRect();
            return { top: Math.round(b.top), bottom: Math.round(b.bottom), height: Math.round(b.height) };
        };
        return {
            kbOpen: root.classList.contains('is-keyboard-open'),
            rootTransform: root.style.transform,
            kbTopVar: root.style.getPropertyValue('--iara-kb-top'),
            kbHeightVar: root.style.getPropertyValue('--iara-kb-height'),
            panel: r(panel),
            header: r(header),
            messages: r(messages),
            footer: r(footer),
            input: r(input),
            sendBtn: r(sendBtn),
            msgScrollH: scroller.scrollHeight,
            msgClientH: scroller.clientHeight,
            msgScrollTop: scroller.scrollTop,
            pageScrollTop: pageScroller.scrollTop,
            innerHeight: window.innerHeight
        };
    })()`);
}

async function run() {
    if (!fs.existsSync(CHROME_BIN)) {
        throw new Error(`Chromium não encontrado em CHROME_BIN=${CHROME_BIN}`);
    }

    const prevKey = process.env.RESEND_API_KEY;
    const prevFrom = process.env.ADVERTISING_EMAIL_FROM;
    const prevTo = process.env.ADVERTISING_EMAIL_TO;
    process.env.RESEND_API_KEY = 're_kb_mock_only';
    process.env.ADVERTISING_EMAIL_FROM = 'Iara <noreply@dominio-verificado.example>';
    delete process.env.ADVERTISING_EMAIL_TO;

    const mockState = { calls: [] };
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-e2e-iara-kb-'));
    let server = null;
    let proc = null;
    let ws = null;

    try {
        server = await startTestServer(PORT, mockState);
        proc = spawn(
            CHROME_BIN,
            [
                `--remote-debugging-port=${CDP_PORT}`,
                `--user-data-dir=${profileDir}`,
                '--headless=new',
                '--no-first-run',
                '--no-default-browser-check',
                '--window-size=1440,900',
                'about:blank'
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] }
        );

        for (let i = 0; i < 60; i++) {
            try {
                if ((await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok) break;
            } catch (_) {}
            await sleep(100);
        }

        const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        ws = new WebSocket((targets.find((t) => t.type === 'page') || targets[0]).webSocketDebuggerUrl);
        await new Promise((r) => (ws.onopen = r));

        let id = 0;
        const send = (method, params = {}) =>
            new Promise((resolve, reject) => {
                const k = ++id;
                const timer = setTimeout(() => reject(new Error(`Timeout ${method}`)), 30_000);
                const onMsg = (ev) => {
                    const data = JSON.parse(ev.data);
                    if (data.id === k) {
                        clearTimeout(timer);
                        ws.removeEventListener('message', onMsg);
                        data.error ? reject(data.error) : resolve(data.result);
                    }
                };
                ws.addEventListener('message', onMsg);
                ws.send(JSON.stringify({ id: k, method, params }));
            });

        const ev = async (expression) => {
            const res = await send('Runtime.evaluate', {
                expression,
                returnByValue: true,
                awaitPromise: true
            });
            if (res.exceptionDetails) {
                throw new Error(
                    res.exceptionDetails.exception?.description ||
                        res.exceptionDetails.text ||
                        'Eval error'
                );
            }
            return res.result?.value;
        };

        await send('Page.enable');
        await send('Runtime.enable');
        await send('Page.addScriptToEvaluateOnNewDocument', { source: VV_SHIM_SCRIPT });
        await send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
        });

        const baseUrl = `http://127.0.0.1:${PORT}`;
        const articleUrl = `${baseUrl}/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia`;

        // 1. Desktop (1440x900) — .is-keyboard-open não ativa
        await send('Page.navigate', { url: articleUrl });
        await openAdvertisingFlow(ev);
        const desktop = await measurePanel(ev);
        assert.equal(desktop.kbOpen, false, 'Desktop não deve ativar is-keyboard-open');
        console.log('✓  1. Desktop (1440×900) inalterado');

        // 2. iOS Safari simulado (390x844, resizes-visual com offsetTop: 32, height: 480)
        await send('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true
        });
        await send('Page.navigate', { url: articleUrl });
        await openAdvertisingFlow(ev);
        const beforeKb = await measurePanel(ev);
        assert.equal(beforeKb.kbOpen, false, 'Mobile sem teclado não deve ativar is-keyboard-open');

        // Simula página parcialmente rolada para validar que a rolagem do chat não move o fundo
        await ev(`(() => {
            const ps = (window.SiteScrollbar && window.SiteScrollbar.getScroller(document.getElementById('page-scroll'))) || null;
            if (ps) ps.scrollTop = 180;
            window.__setMockVisualViewport({ width: 390, height: 480, offsetTop: 32, active: true });
        })()`);
        await waitRaf(ev, 4);

        const iosKb = await measurePanel(ev);
        assert.equal(iosKb.kbOpen, true, 'iOS resizes-visual deve ativar is-keyboard-open');
        assert.equal(iosKb.rootTransform, 'none', '#iara-root não deve ter transform com teclado aberto');
        assert.ok(iosKb.panel.top >= 32, `Painel deve ficar >= offsetTop 32 (obtido ${iosKb.panel.top})`);
        assert.ok(iosKb.panel.bottom <= 512, `Painel deve caber acima do teclado (bottom=${iosKb.panel.bottom} > 512)`);
        assert.ok(iosKb.header.top >= 32, 'Cabeçalho deve permanecer visível');
        assert.ok(iosKb.input.bottom <= 512, 'Textarea deve permanecer visível acima do teclado');
        assert.ok(iosKb.sendBtn.bottom <= 512, 'Botão enviar deve permanecer visível acima do teclado');
        console.log('✓  2. iOS Safari simulado (390×844, visualViewport=480, offsetTop=32)');

        // 5. Proposta longa + rolagem independente da conversa
        const pageTopBefore = iosKb.pageScrollTop;
        await ev(`(() => {
            const input = document.querySelector('[data-iara-input]');
            input.value = Array.from({ length: 9 }, (_, i) => 'Linha ' + (i + 1) + ' da nossa proposta comercial para o Qualquer Tecla.').join('\\n');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitRaf(ev, 4);

        const longDraft = await measurePanel(ev);
        assert.ok(longDraft.input.height > iosKb.input.height, 'Textarea deve crescer com texto longo');
        assert.ok(longDraft.footer.bottom <= 512, 'Footer deve continuar acima do teclado com proposta longa');
        assert.ok(longDraft.msgScrollH > longDraft.msgClientH, 'Área de mensagens deve ter rolagem própria');

        await ev(`(() => {
            const messages = document.querySelector('.iara-panel__messages');
            const scroller = (window.SiteScrollbar && window.SiteScrollbar.getScroller(messages)) || messages;
            scroller.scrollTop = 0;
        })()`);
        await waitRaf(ev, 2);
        const afterChatScroll = await measurePanel(ev);
        assert.equal(afterChatScroll.pageScrollTop, pageTopBefore, 'Rolagem da conversa não pode deslocar a página de fundo');
        console.log('✓  3. Proposta longa e rolagem independente preservam header, textarea e fundo');

        // 7a. Envio com teclado aberto (mock 200) -> sucesso restaura layout e fecha modo teclado
        await sleep(1300);
        await ev(`document.querySelector('[data-iara-send]').click()`);
        for (let i = 0; i < 40; i++) {
            const ok = await ev(`Array.from(document.querySelectorAll('.iara-msg--assistant .iara-msg__text')).some((m) => m.textContent.includes('Proposta enviada com sucesso'))`);
            if (ok) break;
            await sleep(100);
        }
        await waitRaf(ev, 4);
        const afterSend = await measurePanel(ev);
        assert.equal(afterSend.kbOpen, false, 'Envio concluído deve desativar is-keyboard-open');
        assert.equal(afterSend.kbTopVar, '');
        assert.equal(afterSend.kbHeightVar, '');
        assert.equal(mockState.calls.length, 1);

        // 6. Fechamento do teclado ao restaurar visualViewport e dar blur
        await ev(`document.querySelector('.iara-chip[data-action-id="back"]:not(:disabled)').click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="advertising"]:not(:disabled)'))`)) break;
            await sleep(100);
        }
        await ev(`document.querySelector('.iara-chip[data-action-id="advertising"]:not(:disabled)').click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`document.querySelector('[data-iara-input]')?.readOnly === false`)) break;
            await sleep(100);
        }
        await waitRaf(ev, 3);
        const kbAgain = await measurePanel(ev);
        assert.equal(kbAgain.kbOpen, true);

        await ev(`(() => {
            document.querySelector('[data-iara-input]').blur();
            window.__resetMockVisualViewport();
        })()`);
        await sleep(220);
        await waitRaf(ev, 3);
        const afterClose = await measurePanel(ev);
        assert.equal(afterClose.kbOpen, false, 'Fechar teclado deve restaurar painel');
        assert.equal(afterClose.panel.height, beforeKb.panel.height, 'Altura do painel deve voltar ao original');

        // 7b. Cancelamento ("Voltar") com teclado aberto (continua no fluxo comercial após reabrir o teclado)
        await ev(`window.__setMockVisualViewport({ width: 390, height: 480, offsetTop: 0, active: true })`);
        await ev(`document.querySelector('[data-iara-input]').focus({ preventScroll: true })`);
        await waitRaf(ev, 3);
        assert.equal((await measurePanel(ev)).kbOpen, true);
        await ev(`document.querySelector('.iara-chip[data-action-id="advertising-cancel"]:not(:disabled)').click()`);
        await waitRaf(ev, 3);
        const afterBack = await measurePanel(ev);
        assert.equal(afterBack.kbOpen, false, 'Voltar deve desativar is-keyboard-open');
        assert.equal(
            await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="advertising"]:not(:disabled)'))`),
            true
        );
        console.log('✓  4. Envio, fechamento do teclado e botão Voltar restauram o painel');

        // 3. Tela compacta (375x667 — iPhone SE com teclado deixando 340px)
        await send('Emulation.setDeviceMetricsOverride', {
            width: 375,
            height: 667,
            deviceScaleFactor: 2,
            mobile: true
        });
        await send('Page.navigate', { url: articleUrl });
        await openAdvertisingFlow(ev);
        await ev(`window.__setMockVisualViewport({ width: 375, height: 340, offsetTop: 0, active: true })`);
        await waitRaf(ev, 4);
        const seKb = await measurePanel(ev);
        assert.equal(seKb.kbOpen, true);
        assert.ok(seKb.panel.height <= 324, `iPhone SE: altura deve ser <= 324px (obtido ${seKb.panel.height})`);
        assert.ok(seKb.header.top >= 0 && seKb.footer.bottom <= 340, 'Header e footer visíveis em 340px');
        console.log('✓  5. Tela compacta (375×667, visualViewport=340)');

        // 4. Android Chrome (resizes-content: layout viewport encolhe de 844 para 460)
        await send('Emulation.setDeviceMetricsOverride', {
            width: 412,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true
        });
        await send('Page.navigate', { url: articleUrl });
        await openAdvertisingFlow(ev);
        await send('Emulation.setDeviceMetricsOverride', {
            width: 412,
            height: 460,
            deviceScaleFactor: 2,
            mobile: true
        });
        await waitRaf(ev, 5);
        const androidKb = await measurePanel(ev);
        assert.equal(androidKb.kbOpen, true, 'Android resizes-content deve ativar is-keyboard-open');
        assert.ok(androidKb.header.top >= 0, 'Android: header visível');
        assert.ok(androidKb.input.bottom <= 460 && androidKb.sendBtn.bottom <= 460, 'Android: textarea e botão visíveis acima de 460px');
        console.log('✓  6. Android Chrome (resizes-content 844 -> 460)');

        console.log('\n✓ iara-mobile-keyboard.mjs: TODOS OS CENÁRIOS APROVADOS');
    } finally {
        if (prevKey == null) delete process.env.RESEND_API_KEY;
        else process.env.RESEND_API_KEY = prevKey;
        if (prevFrom == null) delete process.env.ADVERTISING_EMAIL_FROM;
        else process.env.ADVERTISING_EMAIL_FROM = prevFrom;
        if (prevTo == null) delete process.env.ADVERTISING_EMAIL_TO;
        else process.env.ADVERTISING_EMAIL_TO = prevTo;

        try {
            if (ws) ws.close();
        } catch (_) {}
        if (proc && !proc.killed) {
            await new Promise((r) => {
                proc.once('exit', r);
                proc.kill('SIGTERM');
                setTimeout(() => {
                    try {
                        proc.kill('SIGKILL');
                    } catch (_) {}
                    r();
                }, 2000);
            });
        }
        if (server) {
            await new Promise((r) => server.close(() => r()));
        }
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
}

run().catch((err) => {
    console.error('✗ iara-mobile-keyboard.mjs FALHOU:', err);
    process.exit(1);
});
