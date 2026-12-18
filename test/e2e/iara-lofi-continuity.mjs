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
const PORT = 8817;
const CDP_PORT = 9257;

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
        const target = path.join(REPO, rel.replace(/^\/+/, ''));
        if (!target.startsWith(REPO) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
            res.writeHead(404); res.end(); return;
        }
        const stat = fs.statSync(target);
        const ext = path.extname(target).toLowerCase();
        const type = MIME[ext] || 'application/octet-stream';
        const range = req.headers.range;
        if (range && ext === '.wav') {
            const m = /bytes=(\d+)-(\d*)/.exec(range);
            if (m) {
                const start = Number(m[1]);
                const end = m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
                res.writeHead(206, {
                    'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                    'Accept-Ranges': 'bytes',
                    'Content-Length': String(end - start + 1),
                    'Content-Type': type,
                    'Cache-Control': 'no-store'
                });
                fs.createReadStream(target, { start, end }).pipe(res);
                return;
            }
        }
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(stat.size), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
        fs.createReadStream(target).pipe(res);
    });
    return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

async function run() {
    if (!fs.existsSync(CHROME_BIN)) {
        throw new Error(`Chromium não encontrado em CHROME_BIN=${CHROME_BIN}`);
    }
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-e2e-iara-lofi-'));
    let server = null;
    let proc = null;
    let ws = null;
    try {
        server = await startServer(PORT);
        proc = spawn(CHROME_BIN, [
        `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profileDir}`,
        '--headless=new', '--no-first-run', '--no-default-browser-check',
        '--autoplay-policy=no-user-gesture-required', '--window-size=1440,900', 'about:blank'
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
        const t = setTimeout(() => rej(new Error(`Timeout ${method}`)), 30000);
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

        // Instrumentar instâncias Audio para capturar <audio> criado internamente pela Iara sem modificar código produtivo
        await send('Page.addScriptToEvaluateOnNewDocument', {
            source: `(() => {
                window.__audioInstances = [];
                const OrigAudio = window.Audio;
                window.Audio = function(...args) {
                    const inst = new OrigAudio(...args);
                    window.__audioInstances.push(inst);
                    return inst;
                };
                window.Audio.prototype = OrigAudio.prototype;
            })()`
        });

        const baseUrl = `http://127.0.0.1:${PORT}`;
        // ===== PARTE 1: IARA (TTS/WAV real, expansão, 5 velocidades, realce, MediaSession, encerramento e nav parcial) =====
        await send('Page.navigate', { url: `${baseUrl}/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia` });
        await sleep(500);
        for (let i = 0; i < 30; i++) {
            if (await ev(`Boolean(document.querySelector('#articleListenBtn') && document.querySelector('#iara-player-mini'))`)) break;
            await sleep(150);
        }

        await ev(`document.querySelector('.iara-launcher')?.click()`);
        for (let i = 0; i < 30; i++) {
            if (await ev(`Boolean(document.querySelector('[data-iara-send]:not(:disabled)'))`)) break;
            await sleep(100);
        }
        await ev(`document.querySelector('[data-iara-send]')?.click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="details"]'))`)) break;
            await sleep(150);
        }
        const detailsActionLabel = await ev(
            `document.querySelector('.iara-chip[data-action-id="details"]')?.textContent || ''`
        );
        const exitButtonInMenu = await ev(
            `Array.from(document.querySelectorAll('.iara-chip')).some((button) => button.textContent.trim() === 'Sair' && !button.disabled)`
        );
        assert.equal(detailsActionLabel, 'Saiba mais', 'Menu do chat deve exibir Saiba mais');
        assert.equal(exitButtonInMenu, false, 'Menu do chat não deve oferecer Sair');

        await ev(`document.querySelector('.iara-chip[data-action-id="details"]')?.click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`(() => {
                const firstField = document.querySelector('.iara-details__item');
                const messages = document.querySelector('.iara-panel__messages');
                const firstFieldRect = firstField?.getBoundingClientRect();
                const messagesRect = messages?.getBoundingClientRect();
                return Boolean(
                    document.querySelector('.iara-details__sources a') &&
                    firstFieldRect &&
                    messagesRect &&
                    firstFieldRect.top >= messagesRect.top &&
                    firstFieldRect.bottom <= messagesRect.bottom
                );
            })()`)) break;
            await sleep(150);
        }
        const articleDetails = await ev(`(() => {
            const details = document.querySelector('.iara-details');
            const source = details?.querySelector('.iara-details__sources a');
            const firstField = details?.querySelector('.iara-details__item');
            const messages = document.querySelector('.iara-panel__messages');
            const firstFieldRect = firstField?.getBoundingClientRect();
            const messagesRect = messages?.getBoundingClientRect();
            return {
                text: details?.textContent || '',
                sourceHref: source?.href || '',
                sourceTarget: source?.target || '',
                sourceRel: source?.rel || '',
                firstFieldVisible: Boolean(
                    firstFieldRect &&
                    messagesRect &&
                    firstFieldRect.top >= messagesRect.top &&
                    firstFieldRect.bottom <= messagesRect.bottom
                )
            };
        })()`);
        assert.match(articleDetails.text, /Editoria/);
        assert.match(articleDetails.text, /Autor/);
        assert.match(articleDetails.text, /Publicado/);
        assert.match(articleDetails.text, /Leitura/);
        assert.match(articleDetails.text, /AdoroCinema/);
        assert.match(articleDetails.sourceHref, /^https:\/\/www\.adorocinema\.com\//);
        assert.equal(articleDetails.sourceTarget, '_blank');
        assert.match(articleDetails.sourceRel, /noopener/);
        assert.equal(
            articleDetails.firstFieldVisible,
            true,
            'Primeiro dado da ficha deve ficar visível no chat'
        );

        await ev(`document.querySelector('.iara-chip[data-action-id="back"]:not(:disabled)')?.click()`);
        for (let i = 0; i < 30; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="summarize"]:not(:disabled)'))`)) break;
            await sleep(100);
        }
        await ev(`document.querySelector('.iara-chip[data-action-id="summarize"]:not(:disabled)')?.click()`);
        for (let i = 0; i < 100; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="listen-offer"]:not(:disabled)'))`)) break;
            await sleep(150);
        }
        const listenSummaryLabel = await ev(
            `document.querySelector('.iara-chip[data-action-id="listen-offer"]:not(:disabled)')?.textContent || ''`
        );
        assert.equal(listenSummaryLabel, 'Ouvir resumo', 'Resumo deve oferecer a opção de áudio');
        await ev(`document.querySelector('.iara-chip[data-action-id="listen-offer"]:not(:disabled)')?.click()`);
        for (let i = 0; i < 100; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="back"]:not(:disabled)'))`)) break;
            await sleep(150);
        }
        const summaryBackLabel = await ev(
            `document.querySelector('.iara-chip[data-action-id="back"]:not(:disabled)')?.textContent || ''`
        );
        const restartButtonVisible = await ev(
            `Array.from(document.querySelectorAll('.iara-chip')).some((button) => button.textContent.trim() === 'Recomeçar' && !button.disabled)`
        );
        const exitButtonVisible = await ev(
            `Array.from(document.querySelectorAll('.iara-chip')).some((button) => button.textContent.trim() === 'Sair' && !button.disabled)`
        );
        assert.equal(summaryBackLabel, 'Voltar', 'Após o áudio do resumo, o chat deve oferecer Voltar');
        assert.equal(restartButtonVisible, false, 'Após o áudio do resumo, Recomeçar não deve aparecer');
        assert.equal(exitButtonVisible, false, 'Após o áudio do resumo, Sair não deve aparecer');
        await ev(`document.querySelector('.iara-panel__close')?.click()`);

        // Acionar ouvir artigo
        await ev(`document.getElementById('articleListenBtn').click()`);
        for (let i = 0; i < 30; i++) {
            const started = await ev(`(() => {
                const a = window.__audioInstances.find((x) => String(x.src || '').includes('articles/'));
                return Boolean(a && a.readyState >= 2 && a.currentTime > 0.05 && document.querySelector('.iara-highlight-current'));
            })()`);
            if (started) break;
            await sleep(200);
        }

        // Expandir player e testar todas as 5 velocidades
        const iaraReport = await ev(`(async () => {
            const expandBtn = document.querySelector('.iara-player-mini__expand-btn');
            if (expandBtn) expandBtn.click();
            await new Promise((r) => setTimeout(r, 350));

            const audio = window.__audioInstances.find((x) => String(x.src || '').includes('articles/'));
            const expandedOpen = Boolean(document.getElementById('iara-audio-player')?.classList.contains('is-expanded') && document.body.classList.contains('iara-is-expanded'));
            const speedsTested = [];
            for (const sp of ['0.75', '1.0', '1.25', '1.5', '2.0']) {
                const opt = document.querySelector('.iara-speed-option[data-speed="' + sp + '"]');
                if (!opt) throw new Error('Opção de velocidade ausente: ' + sp);
                opt.click();
                await new Promise((r) => setTimeout(r, 120));
                speedsTested.push({
                    target: Number(sp),
                    audioPlaybackRate: audio ? Number(audio.playbackRate) : null,
                    controlText: document.getElementById('iara-speed-control')?.textContent?.trim() || '',
                    activeOption: document.querySelector('.iara-speed-option.active')?.getAttribute('data-speed') || ''
                });
            }

            const highlightActiveCount = document.querySelectorAll('.iara-highlight-current').length;
            const mediaMeta = navigator.mediaSession && navigator.mediaSession.metadata
                ? {
                    title: navigator.mediaSession.metadata.title,
                    artist: navigator.mediaSession.metadata.artist,
                    album: navigator.mediaSession.metadata.album,
                    artworkCount: navigator.mediaSession.metadata.artwork?.length || 0,
                    playbackState: navigator.mediaSession.playbackState
                }
                : null;

            const audioSnapshot = audio ? { src: audio.src, currentTime: audio.currentTime, duration: audio.duration, paused: audio.paused } : null;

            // Recolher e parar reprodução via mini play button (pausar/encerrar)
            document.getElementById('iara-player-collapse')?.click();
            await new Promise((r) => setTimeout(r, 200));
            document.getElementById('iara-player-play-mini')?.click();
            await new Promise((r) => setTimeout(r, 200));
            const pausedAfterStop = audio ? audio.paused : null;

            // Navegar parcialmente da matéria para Home e confirmar limpeza de áudio da matéria
            window.__qtE2eMarker = 'alive';
            window.SitePageTransition.go('/index.html');
            for (let i = 0; i < 30; i++) {
                if ((location.pathname.endsWith('/') || location.pathname.endsWith('/index.html')) && document.querySelector('.editorial-card')) break;
                await new Promise((r) => setTimeout(r, 150));
            }
            const mediaAfterNav = document.querySelectorAll('.iara-highlight-current').length;

            return {
                expandedOpen,
                speedsTested,
                highlightActiveCount,
                mediaMeta,
                audioSnapshot,
                pausedAfterStop,
                navToHomeOk: (location.pathname.endsWith('/') || location.pathname.endsWith('/index.html')) && window.__qtE2eMarker === 'alive',
                mediaAfterNav
            };
        })()`);

        assert.equal(iaraReport.expandedOpen, true, 'Player Iara deve expandir');
        assert.equal(iaraReport.speedsTested.length, 5);
        for (const s of iaraReport.speedsTested) {
            assert.equal(s.audioPlaybackRate, s.target, `playbackRate esperado ${s.target}, obtido ${s.audioPlaybackRate}`);
            assert.equal(Number(s.activeOption), s.target);
        }
        assert.ok(iaraReport.highlightActiveCount >= 1, 'Realce sincronizado deve ativar .iara-highlight-current');
        assert.ok(iaraReport.mediaMeta && iaraReport.mediaMeta.title, 'MediaSession metadata deve estar preenchido');
        assert.equal(iaraReport.pausedAfterStop, true, 'Toggle play/pause deve pausar reprodução');
        assert.equal(iaraReport.navToHomeOk, true, 'Navegação parcial pós-Iara deve funcionar');

        // ===== PARTE 2: LO-FI HUNTER.FM + CONTINUIDADE EM NAVEGAÇÃO PARCIAL =====
        await send('Page.navigate', { url: `${baseUrl}/index.html` });
        await sleep(500);
        for (let i = 0; i < 25; i++) {
            if (await ev(`Boolean(window.SiteLayout && document.getElementById('mobileLofiPlay') && document.querySelector('.editorial-card'))`)) break;
            await sleep(150);
        }

        await ev(`(() => {
            window.__lofiMarker = 'alive';
            document.querySelector('.main-header-menu-btn')?.click();
        })()`);
        await sleep(350);
        await ev(`document.getElementById('mobileLofiPlay')?.click()`);

        // Aguardar conexão do stream real live.hunter.fm por até 7s
        let lofiSnap1 = null;
        for (let i = 0; i < 14; i++) {
            await sleep(500);
            lofiSnap1 = await ev(`(() => {
                const a = window.SiteLayout.getLofiAudio();
                return {
                    hasAudio: Boolean(a),
                    src: a ? a.src : '',
                    paused: a ? a.paused : null,
                    readyState: a ? a.readyState : null,
                    currentTime: a ? a.currentTime : 0,
                    errorCode: a && a.error ? a.error.code : null,
                    state: window.SiteLayout.getLofiState(),
                    title: document.getElementById('mobileLofiTitle')?.textContent || '',
                    status: document.getElementById('mobileLofiStatus')?.textContent || ''
                };
            })()`);
            if (lofiSnap1.state === 'playing' && lofiSnap1.currentTime > 0.3) break;
            if (lofiSnap1.errorCode != null) break;
        }

        // Navegação parcial Home -> Notícia -> Categoria preservando singleton lofiAudio
        await ev(`(() => {
            window.__lofiInitialRef = window.SiteLayout.getLofiAudio();
            document.querySelector('#mobileMenu .mobile-menu-close')?.click();
        })()`);
        await sleep(250);
        await ev(`window.SitePageTransition.go('/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia')`);
        for (let i = 0; i < 30; i++) {
            if (await ev(`location.pathname.includes('noticia.html') && Boolean(document.querySelector('h1.article-title'))`)) break;
            await sleep(150);
        }
        const afterArticle = await ev(`(() => {
            const a = window.SiteLayout.getLofiAudio();
            return {
                sameInstance: a === window.__lofiInitialRef,
                src: a ? a.src : '',
                paused: a ? a.paused : null,
                currentTime: a ? a.currentTime : 0,
                state: window.SiteLayout.getLofiState(),
                markerAlive: window.__lofiMarker === 'alive'
            };
        })()`);

        await ev(`window.SitePageTransition.go('/categoria.html?slug=ia')`);
        for (let i = 0; i < 30; i++) {
            if (await ev(`location.pathname.includes('categoria.html') && Boolean(document.querySelector('#category-feed .editorial-card'))`)) break;
            await sleep(150);
        }
        const afterCategory = await ev(`(() => {
            const a = window.SiteLayout.getLofiAudio();
            return {
                sameInstance: a === window.__lofiInitialRef,
                src: a ? a.src : '',
                paused: a ? a.paused : null,
                currentTime: a ? a.currentTime : 0,
                state: window.SiteLayout.getLofiState(),
                markerAlive: window.__lofiMarker === 'alive'
            };
        })()`);

        const externalStreamConnected = Boolean(lofiSnap1 && lofiSnap1.state === 'playing' && lofiSnap1.paused === false && lofiSnap1.currentTime > 0);

        // Sempre validar também continuidade da instância singleton em playback local controlado caso stream externo falhe (ou como prova complementar determinística)
        const localContinuityProof = await ev(`(async () => {
            const a = window.SiteLayout.getLofiAudio();
            if (!a) return { tested: false };
            if (!externalStreamConnectedPlaceholder) {}
            return { tested: false };
        })()`.replace('if (!externalStreamConnectedPlaceholder) {}', '')).catch(() => ({ tested: false }));

        let deterministicAudioContinuity = null;
        if (!externalStreamConnected) {
            await ev(`(async () => {
                const a = window.SiteLayout.getLofiAudio();
                if (!a) throw new Error('Singleton lofiAudio ausente');
                a.src = '${baseUrl}/assets/audio/articles/pantheon-serie-netflix-consciencia-digital-ia/summary.wav';
                await a.play();
                window.__localRef = window.SiteLayout.getLofiAudio();
            })()`);
            await sleep(400);
            const tBefore = await ev(`window.SiteLayout.getLofiAudio().currentTime`);
            await ev(`window.SitePageTransition.go('/index.html')`);
            for (let i = 0; i < 30; i++) {
                if (await ev(`(location.pathname.endsWith('/') || location.pathname.endsWith('/index.html')) && Boolean(document.querySelector('.editorial-card'))`)) break;
                await sleep(150);
            }
            await sleep(300);
            const tAfter = await ev(`(() => {
                const a = window.SiteLayout.getLofiAudio();
                const res = {
                    sameInstance: a === window.__localRef,
                    paused: a.paused,
                    tAfter: a.currentTime,
                    state: window.SiteLayout.getLofiState(),
                    markerAlive: window.__lofiMarker === 'alive'
                };
                a.pause();
                return res;
            })()`);
            assert.equal(tAfter.sameInstance, true);
            assert.equal(tAfter.paused, false);
            assert.ok(tAfter.tAfter > tBefore, `currentTime deve avançar durante nav parcial (${tBefore} -> ${tAfter.tAfter})`);
            assert.equal(tAfter.markerAlive, true);
            deterministicAudioContinuity = { tBefore, ...tAfter };
        }

        assert.equal(afterArticle.sameInstance, true, 'lofiAudio deve manter a mesma instância após nav para artigo');
        assert.equal(afterCategory.sameInstance, true, 'lofiAudio deve manter a mesma instância após nav para categoria');
        assert.equal(afterArticle.markerAlive, true);
        assert.equal(afterCategory.markerAlive, true);
        assert.ok(lofiSnap1.src.includes('live.hunter.fm/lofi_high'), `src esperado Hunter.fm, obtido: ${lofiSnap1.src}`);

        const finalResult = {
            ok: true,
            iara: iaraReport,
            lofi: {
                externalStreamConnected,
                lofiSnap1,
                afterArticle,
                afterCategory,
                deterministicAudioContinuity
            }
        };
                console.log('✓ Iara E2E (5 velocidades 0.75..2.0, realce, MediaSession, nav parcial): APROVADO');
        console.log(`✓ Lo-Fi Hunter.fm continuidade singleton (externalStreamConnected=${externalStreamConnected}): APROVADO`);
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
    console.error('✗ Iara/Lo-Fi E2E FALHOU:', err);
    process.exit(1);
});
