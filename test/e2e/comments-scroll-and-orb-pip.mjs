import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8819;
const CDP_PORT = 9259;

const MIME = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
    '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
};

function startServer(port) {
    const server = http.createServer((req, res) => {
        let rel = decodeURIComponent((req.url || '/').split('?')[0]);
        if (rel === '/') rel = '/index.html';
        const target = path.join(ROOT, rel.replace(/^\/+/, ''));
        if (!target.startsWith(ROOT) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
            res.writeHead(404);
            res.end();
            return;
        }
        const stat = fs.statSync(target);
        const ext = path.extname(target).toLowerCase();
        const type = MIME[ext] || 'application/octet-stream';
        res.writeHead(200, {
            'Content-Type': type,
            'Content-Length': String(stat.size),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store'
        });
        fs.createReadStream(target).pipe(res);
    });
    return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

async function runScenario({ send, ev, baseUrl, viewport }) {
    await send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.mobile ? 2 : 1,
        mobile: viewport.mobile
    });

    await send('Page.navigate', {
        url: `${baseUrl}/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia`
    });
    await sleep(600);

    for (let i = 0; i < 40; i++) {
        const ready = await ev(`Boolean(
            document.querySelector('.iara-launcher video.iara-orb__video') &&
            document.querySelector('.comments-intro a[href*="politica-editorial.html"]') &&
            window.SiteScrollbar &&
            window.SiteScrollbar.getPageScroller()
        )`);
        if (ready) break;
        await sleep(150);
    }

    // 1. Verificar proteção anti-PiP no Orb do launcher e no Orb do avatar (chat aberto)
    await ev(`document.querySelector('.iara-launcher')?.click()`);
    await sleep(300);

    const orbReport = await ev(`(async () => {
        const panelOpen = Boolean(document.getElementById('iara-root')?.classList.contains('is-open'));
        const videos = Array.from(document.querySelectorAll('video.iara-orb__video'));
        const details = [];
        for (const v of videos) {
            let pipRejected = false;
            let pipErrorName = '';
            try {
                if (typeof v.requestPictureInPicture === 'function') {
                    await v.requestPictureInPicture();
                } else {
                    pipRejected = true;
                    pipErrorName = 'unsupported';
                }
            } catch (err) {
                pipRejected = true;
                pipErrorName = err?.name || 'Error';
            }
            const cs = getComputedStyle(v);
            details.push({
                hasDisablePipAttr: v.hasAttribute('disablepictureinpicture'),
                disablePipProp: v.disablePictureInPicture === true,
                hasDisableRemoteAttr: v.hasAttribute('disableremoteplayback'),
                disableRemoteProp: v.disableRemotePlayback === true,
                pointerEvents: cs.pointerEvents,
                pipRejected,
                pipErrorName,
                isPipElement: document.pictureInPictureElement === v
            });
        }
        return { panelOpen, videoCount: videos.length, details, activePip: Boolean(document.pictureInPictureElement) };
    })()`);

    assert.equal(orbReport.panelOpen, true, `[${viewport.name}] Clicar em .iara-launcher deve abrir #iara-panel`);
    assert.ok(orbReport.videoCount >= 2, `[${viewport.name}] Deve validar Orb do launcher e do avatar (>=2 vídeos)`);
    assert.equal(orbReport.activePip, false, `[${viewport.name}] Nenhum vídeo deve estar em PiP`);
    for (const d of orbReport.details) {
        assert.equal(d.hasDisablePipAttr, true, `[${viewport.name}] Falta atributo disablepictureinpicture`);
        assert.equal(d.disablePipProp, true, `[${viewport.name}] Falta propriedade disablePictureInPicture = true`);
        assert.equal(d.hasDisableRemoteAttr, true, `[${viewport.name}] Falta atributo disableremoteplayback`);
        assert.equal(d.disableRemoteProp, true, `[${viewport.name}] Falta propriedade disableRemotePlayback = true`);
        assert.equal(d.pointerEvents, 'none', `[${viewport.name}] .iara-orb__video deve ter pointer-events: none`);
        assert.equal(d.pipRejected, true, `[${viewport.name}] requestPictureInPicture() deve ser rejeitado`);
        assert.equal(d.isPipElement, false, `[${viewport.name}] Vídeo do Orb não pode entrar em PiP`);
    }

    // Fechar o chat
    await ev(`document.querySelector('.iara-panel__close')?.click()`);
    await sleep(350);

    // 2. Rolar notícia, abrir comentários e confirmar lock
    await ev(`window.SiteScrollbar.scrollTo({ top: 450, left: 0, behavior: 'auto' })`);
    await sleep(150);
    const scrollBeforeComments = await ev(`window.SiteScrollbar.getScrollTop()`);
    assert.ok(scrollBeforeComments > 300, `[${viewport.name}] Notícia deve rolar antes de abrir comentários (${scrollBeforeComments})`);

    await ev(`(document.getElementById('articleCommentBtn') || document.querySelector('.comments-launch-btn'))?.click()`);
    for (let i = 0; i < 30; i++) {
        const opened = await ev(`Boolean(document.getElementById('commentsOffcanvas')?.classList.contains('show'))`);
        if (opened) break;
        await sleep(100);
    }

    const lockedState = await ev(`(() => {
        const scroller = window.SiteScrollbar.getPageScroller();
        return {
            hasShow: Boolean(document.getElementById('commentsOffcanvas')?.classList.contains('show')),
            ssLocked: scroller?.dataset.ssLocked || '',
            overflow: scroller?.style.overflow || ''
        };
    })()`);
    assert.equal(lockedState.hasShow, true, `[${viewport.name}] #commentsOffcanvas deve estar aberto (.show)`);
    assert.equal(lockedState.ssLocked, '1', `[${viewport.name}] Scroller deve ficar travado com comentários abertos`);
    assert.equal(lockedState.overflow, 'hidden', `[${viewport.name}] Overflow do scroller deve ser hidden com comentários abertos`);

    // 3. Clicar no link de politica-editorial.html dentro de .comments-intro
    await ev(`document.querySelector('.comments-intro a[href*="politica-editorial.html"]')?.click()`);
    for (let i = 0; i < 60; i++) {
        const arrived = await ev(`Boolean(
            location.pathname.endsWith('/politica-editorial.html') &&
            (document.querySelector('#main-content h1')?.textContent || '').trim() === 'Política Editorial' &&
            !document.documentElement.classList.contains('qt-page-stream-active')
        )`);
        if (arrived) break;
        await sleep(150);
    }
    await sleep(300);

    const postNavState = await ev(`(() => {
        const scroller = window.SiteScrollbar.getPageScroller();
        return {
            pathname: location.pathname,
            h1: (document.querySelector('#main-content h1')?.textContent || '').trim(),
            hasCommentsOffcanvas: Boolean(document.getElementById('commentsOffcanvas')),
            backdropCount: document.querySelectorAll('.offcanvas-backdrop').length,
            bodyOverflow: document.body.style.overflow || '',
            hasBsOverflow: document.body.hasAttribute('data-bs-overflow'),
            hasBsPaddingRight: document.body.hasAttribute('data-bs-padding-right'),
            ssLocked: scroller?.dataset.ssLocked || '',
            scrollerOverflow: scroller?.style.overflow || '',
            scrollTop: scroller ? scroller.scrollTop : -1,
            scrollHeight: scroller ? scroller.scrollHeight : 0,
            clientHeight: scroller ? scroller.clientHeight : 0
        };
    })()`);

    assert.ok(postNavState.pathname.endsWith('/politica-editorial.html'), `[${viewport.name}] Deve navegar para politica-editorial.html`);
    assert.equal(postNavState.h1, 'Política Editorial', `[${viewport.name}] H1 esperado em politica-editorial.html`);
    assert.equal(postNavState.hasCommentsOffcanvas, false, `[${viewport.name}] #commentsOffcanvas não deve permanecer no DOM`);
    assert.equal(postNavState.backdropCount, 0, `[${viewport.name}] .offcanvas-backdrop órfão não deve permanecer`);
    assert.notEqual(postNavState.bodyOverflow, 'hidden', `[${viewport.name}] document.body.style.overflow não pode ficar hidden`);
    assert.equal(postNavState.hasBsOverflow, false, `[${viewport.name}] data-bs-overflow não deve permanecer no body`);
    assert.equal(postNavState.hasBsPaddingRight, false, `[${viewport.name}] data-bs-padding-right não deve permanecer no body`);
    assert.equal(postNavState.ssLocked, '0', `[${viewport.name}] Scroller deve estar destravado (ssLocked === '0')`);
    assert.equal(postNavState.scrollerOverflow, '', `[${viewport.name}] Scroller overflow inline deve estar limpo`);
    assert.equal(postNavState.scrollTop, 0, `[${viewport.name}] Página deve iniciar no topo (scrollTop === 0)`);
    assert.ok(postNavState.scrollHeight > postNavState.clientHeight, `[${viewport.name}] politica-editorial.html deve ser rolável`);

    // 4. Validar rolagem real via mouseWheel (CDP) e via SiteScrollbar.scrollTo
    await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.floor(viewport.width / 2),
        y: Math.floor(viewport.height / 2),
        deltaX: 0,
        deltaY: 400
    });
    await sleep(300);
    const afterWheel = await ev(`window.SiteScrollbar.getScrollTop()`);
    assert.ok(afterWheel > 100, `[${viewport.name}] Rolagem por mouseWheel deve mover a página (>100px, obtido ${afterWheel})`);

    await ev(`window.SiteScrollbar.scrollTo({ top: 0, left: 0, behavior: 'auto' })`);
    await sleep(100);
    await ev(`window.SiteScrollbar.scrollTo({ top: 220, left: 0, behavior: 'auto' })`);
    await sleep(100);
    const afterScrollTo = await ev(`window.SiteScrollbar.getScrollTop()`);
    assert.ok(afterScrollTo >= 150, `[${viewport.name}] SiteScrollbar.scrollTo deve rolar a página (>=150px, obtido ${afterScrollTo})`);

    console.log(`✓ [${viewport.name}] Orb anti-PiP e rolagem pós-comments-intro -> politica-editorial.html OK (wheel=${afterWheel}px, scrollTo=${afterScrollTo}px)`);
}

async function run() {
    if (!fs.existsSync(CHROME_BIN)) {
        throw new Error(`Chromium não encontrado em CHROME_BIN=${CHROME_BIN}`);
    }
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-e2e-comments-pip-'));
    let server = null;
    let proc = null;
    let ws = null;
    try {
        server = await startServer(PORT);
        proc = spawn(CHROME_BIN, [
            `--remote-debugging-port=${CDP_PORT}`,
            `--user-data-dir=${profileDir}`,
            '--headless=new',
            '--no-first-run',
            '--no-default-browser-check',
            '--autoplay-policy=no-user-gesture-required',
            '--window-size=1440,900',
            'about:blank'
        ], { stdio: ['ignore', 'pipe', 'pipe'] });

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
        const send = (method, params = {}) => new Promise((res, rej) => {
            const k = ++id;
            const t = setTimeout(() => rej(new Error(`Timeout ${method}`)), 30000);
            const h = (ev) => {
                const d = JSON.parse(ev.data);
                if (d.id === k) {
                    clearTimeout(t);
                    ws.removeEventListener('message', h);
                    d.error ? rej(d.error) : res(d.result);
                }
            };
            ws.addEventListener('message', h);
            ws.send(JSON.stringify({ id: k, method, params }));
        });
        const ev = async (expression) => {
            const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) {
                throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
            }
            return r.result?.value;
        };

        await send('Page.enable');
        await send('Runtime.enable');

        const baseUrl = `http://127.0.0.1:${PORT}`;
        await runScenario({
            send,
            ev,
            baseUrl,
            viewport: { name: 'desktop', width: 1440, height: 900, mobile: false }
        });
        await runScenario({
            send,
            ev,
            baseUrl,
            viewport: { name: 'mobile', width: 390, height: 844, mobile: true }
        });

        console.log('\nTodos os cenários E2E de Orb anti-PiP e rolagem pós-comments-intro passaram!');
    } finally {
        try { if (ws) ws.close(); } catch (_) {}
        try { if (proc) proc.kill('SIGKILL'); } catch (_) {}
        try { if (server) server.close(); } catch (_) {}
        try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (_) {}
    }
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});
