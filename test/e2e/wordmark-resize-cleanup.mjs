import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = ROOT;
const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8816;
const CDP_PORT = 9256;

const MIME = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp4': 'video/mp4'
};

function startServer(port) {
    const server = http.createServer((req, res) => {
        let rel = decodeURIComponent((req.url || '/').split('?')[0]);
        if (rel === '/') rel = '/index.html';
        const target = path.join(REPO, rel.replace(/^\/+/, ''));
        if (!target.startsWith(REPO) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
            res.writeHead(404); res.end(); return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        fs.createReadStream(target).pipe(res);
    });
    return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

async function run() {
    if (!fs.existsSync(CHROME_BIN)) {
        throw new Error(`Chromium não encontrado em CHROME_BIN=${CHROME_BIN}`);
    }
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-e2e-f05-'));
    let server = null;
    let proc = null;
    let ws = null;
    try {
        server = await startServer(PORT);
        proc = spawn(CHROME_BIN, [
        `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profileDir}`,
        '--headless=new', '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', 'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    for (let i = 0; i < 60; i++) {
        try { if ((await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok) break; } catch (_) {}
        await sleep(100);
    }
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    ws = new WebSocket((targets.find((t) => t.type === 'page') || targets[0]).webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0;
    const send = (method, params = {}) => new Promise((res, rej) => {
        const k = ++id;
        const t = setTimeout(() => rej(new Error(`Timeout ${method}`)), 25000);
        const h = (ev) => {
            const d = JSON.parse(ev.data);
            if (d.id === k) { clearTimeout(t); ws.removeEventListener('message', h); d.error ? rej(d.error) : res(d.result); }
        };
        ws.addEventListener('message', h);
        ws.send(JSON.stringify({ id: k, method, params }));
    });
    const ev = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
        return r.result?.value;
    };

        await send('Page.enable');
        await send('Runtime.enable');
        await send('Page.addScriptToEvaluateOnNewDocument', {
            source: `(() => {
                const origAdd = window.addEventListener.bind(window);
                const origRemove = window.removeEventListener.bind(window);
                const activeResize = new Set();
                let wordmarkAdded = 0;
                let wordmarkRemoved = 0;
                const activeWordmark = new Set();
                window.addEventListener = function(type, fn, opts) {
                    if (type === 'resize' && typeof fn === 'function') {
                        activeResize.add(fn);
                        if (String(fn).includes('is-liquid-static')) {
                            wordmarkAdded += 1;
                            activeWordmark.add(fn);
                        }
                    }
                    return origAdd(type, fn, opts);
                };
                window.removeEventListener = function(type, fn, opts) {
                    if (type === 'resize' && typeof fn === 'function') {
                        activeResize.delete(fn);
                        if (activeWordmark.has(fn)) {
                            wordmarkRemoved += 1;
                            activeWordmark.delete(fn);
                        }
                    }
                    return origRemove(type, fn, opts);
                };
                window.__resizeStats = () => ({
                    activeResizeTotal: activeResize.size,
                    activeWordmark: activeWordmark.size,
                    wordmarkAdded,
                    wordmarkRemoved
                });
            })()`
        });

        await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
        await sleep(500);
        for (let i = 0; i < 25; i++) {
            if (await ev(`Boolean(document.querySelector('.editorial-card') && window.QualquerTeclaMassiveBrand && window.SitePageTransition)`)) break;
            await sleep(150);
        }

        // Ativar static fallback na Home (força bindStaticWordmarkResize)
        await ev(`window.QualquerTeclaMassiveBrand.activateStatic(document.querySelector('.massive-brand-text'), 'test-static', { persistSession: true })`);
        await sleep(250);
        const onHomeFirst = await ev(`window.__resizeStats()`);
        assert.equal(onHomeFirst.activeWordmark, 1, 'Deve registrar exatamente 1 listener ao ativar wordmark estático na Home');

        // Spy não-invasivo em SitePageRouter.cleanupCurrentPage para observar estado IMEDIATAMENTE na desmontagem
        await ev(`(() => {
            window.__cleanupSnapshots = [];
            const orig = window.SitePageRouter.cleanupCurrentPage;
            window.SitePageRouter.cleanupCurrentPage = function(...args) {
                const r = orig.apply(this, args);
                window.__cleanupSnapshots.push(window.__resizeStats());
                return r;
            };
        })()`);

        // Navegação parcial real Home -> Artigo SEM redimensionar janela
        await ev(`(() => { window.__qtNavAlive = true; window.SitePageTransition.go('/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia'); })()`);
        for (let i = 0; i < 30; i++) {
            if (await ev(`location.pathname.includes('noticia.html') && Boolean(document.querySelector('h1.article-title'))`)) break;
            await sleep(150);
        }
        await sleep(250);
        const afterLeaveHome = await ev(`({ current: window.__resizeStats(), atCleanup: window.__cleanupSnapshots[0] })`);
        assert.equal(afterLeaveHome.atCleanup.activeWordmark, 0, 'Cleanup deve remover o listener IMEDIATAMENTE na desmontagem (sem aguardar resize)');
        assert.equal(afterLeaveHome.atCleanup.wordmarkRemoved, 1);
        assert.equal(afterLeaveHome.current.activeWordmark, 1, 'Na página de destino o footer estático ativo mantém exatamente 1 listener');

        // Voltar à Home via navegação parcial -> deve registrar novamente só 1 listener
        await ev(`window.SitePageTransition.go('/index.html')`);
        for (let i = 0; i < 30; i++) {
            if (await ev(`(location.pathname.endsWith('/') || location.pathname.endsWith('/index.html')) && Boolean(document.querySelector('.editorial-card'))`)) break;
            await sleep(150);
        }
        await sleep(300);
        const backHome = await ev(`window.__resizeStats()`);
        assert.equal(backHome.activeWordmark, 1, 'Ao voltar à Home deve existir exatamente 1 listener ativo');

        // Repetir múltiplos ciclos de navegação parcial SEM nenhum evento resize
        const cycleCounts = [];
        for (let c = 0; c < 4; c++) {
            await ev(`window.SitePageTransition.go('/categoria.html?slug=ia')`);
            for (let i = 0; i < 30; i++) {
                if (await ev(`location.pathname.includes('categoria.html') && Boolean(document.querySelector('#category-feed .editorial-card'))`)) break;
                await sleep(120);
            }
            await sleep(150);
            const offHome = await ev(`window.__resizeStats()`);
            assert.equal(offHome.activeWordmark, 1, `Ciclo ${c}: sem acúmulo fora da Home (activeWordmark === 1 e snapshot no cleanup === 0)`);

            await ev(`window.SitePageTransition.go('/index.html')`);
            for (let i = 0; i < 30; i++) {
                if (await ev(`(location.pathname.endsWith('/') || location.pathname.endsWith('/index.html')) && Boolean(document.querySelector('.editorial-card'))`)) break;
                await sleep(120);
            }
            await sleep(200);
            const inHome = await ev(`window.__resizeStats()`);
            assert.equal(inHome.activeWordmark, 1, `Ciclo ${c}: na Home activeWordmark deve ser exatamente 1`);
            cycleCounts.push({ offHome: offHome.activeWordmark, inHome: inHome.activeWordmark });
        }

        // Confirmar que resize funciona após os ciclos de navegação
        await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 900, deviceScaleFactor: 1, mobile: false });
        await ev(`window.dispatchEvent(new Event('resize'))`);
        await sleep(350);
        const fontSizeBefore = await ev(`document.querySelector('.massive-brand-text')?.style.getPropertyValue('--static-wordmark-font-size')`);
        await send('Emulation.setDeviceMetricsOverride', { width: 760, height: 900, deviceScaleFactor: 1, mobile: false });
        await ev(`window.dispatchEvent(new Event('resize'))`);
        await sleep(350);
        const fontSizeAfter = await ev(`document.querySelector('.massive-brand-text')?.style.getPropertyValue('--static-wordmark-font-size')`);

        // Simular remoção do footer antes de desmontar -> activeWordmark deve ficar permanentemente 0 sem qualquer resize
        await ev(`(() => { const f = document.getElementById('app-footer'); if (f) f.remove(); window.SitePageRouter.cleanupCurrentPage({ fromPartialNav: true }); })()`);
        const afterFooterDetached = await ev(`window.__resizeStats()`);
        assert.equal(afterFooterDetached.activeWordmark, 0, 'Quando container é removido e página desmonta, 0 listeners permanecem');
        const finalStats = await ev(`({ ...window.__resizeStats(), snapshotsAtCleanup: window.__cleanupSnapshots.length, allCleanupsZeroed: window.__cleanupSnapshots.every(s => s.activeWordmark === 0), partialAlive: window.__qtNavAlive === true })`);
        assert.equal(finalStats.partialAlive, true);
        assert.equal(finalStats.activeWordmark, 0);
        assert.equal(finalStats.allCleanupsZeroed, true, 'Todos os cleanups intermediários zeraram activeWordmark imediatamente');
        assert.equal(finalStats.wordmarkAdded, finalStats.wordmarkRemoved);
        assert.ok(fontSizeBefore && fontSizeAfter && fontSizeBefore !== fontSizeAfter, `Resize deve recalcular font-size (${fontSizeBefore} -> ${fontSizeAfter})`);

                console.log('✓ F-05 Cleanup imediato de resize listener na navegação parcial: APROVADO');
    } finally {
        try { if (ws) ws.close(); } catch (_) {}
        if (proc && !proc.killed) {
            await new Promise((r) => { proc.once('exit', r); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} r(); }, 2000); });
        }
        if (server) {
            await new Promise((r) => server.close(() => r()));
        }
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
}

run().catch((err) => {
    console.error('✗ F-05 FALHOU:', err);
    process.exit(1);
});
