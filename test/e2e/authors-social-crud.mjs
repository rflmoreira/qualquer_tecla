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
const PORT = 8815;
const CDP_PORT = 9255;

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon'
};

function startServer(port) {
    const server = http.createServer((req, res) => {
        let rel = decodeURIComponent((req.url || '/').split('?')[0]);
        if (rel === '/admin' || rel === '/admin/') rel = '/admin/index.html';
        const target = path.join(REPO, rel.replace(/^\/+/, ''));
        if (!target.startsWith(REPO) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
            res.writeHead(404);
            res.end();
            return;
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
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-e2e-f01-'));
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
        await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/admin/index.html` });
        await sleep(300);
        await ev(`sessionStorage.setItem('qualquer-tecla_admin_session', JSON.stringify({ email: 'rafael@qualquertecla.com.br', role: 'admin', ts: Date.now() }))`);
        await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/admin/autores.html` });
        await sleep(500);
        for (let i = 0; i < 40; i++) {
            if (await ev(`Boolean(document.getElementById('authorSocialFields') && document.querySelector('#authors-grid .author-edit-btn') && !document.documentElement.classList.contains('qt-loader-pending'))`)) break;
            await sleep(150);
        }

        const result = await ev(`(async () => {
            const EXPECTED_PROVIDERS = ['instagram', 'x', 'linkedin', 'youtube', 'tiktok', 'github', 'website'];
            const container = document.getElementById('authorSocialFields');
            const inputs = [...container.querySelectorAll('input[data-social-net]')];
            const labels = [...container.querySelectorAll('label.col-form-label')];
            const providers = inputs.map((i) => i.getAttribute('data-social-net'));
            const labelAssocOk = inputs.every((inp, idx) => Boolean(inp.id) && labels[idx] && labels[idx].htmlFor === inp.id);

            // Escolher primeiro autor que tenha socialLinks (ou editar o primeiro autor)
            const authorsBefore = await window.API.getAllAuthors();
            const targetIdx = Math.max(0, authorsBefore.findIndex((a) => Array.isArray(a.socialLinks) && a.socialLinks.length > 0));
            const targetAuthor = authorsBefore[targetIdx];
            const editBtns = document.querySelectorAll('#authors-grid .author-edit-btn');
            editBtns[targetIdx].click();
            await new Promise((r) => setTimeout(r, 300));

            // 1. Verificar carregamento de links existentes na edição
            const loadedValues = {};
            inputs.forEach((inp) => { loadedValues[inp.getAttribute('data-social-net')] = inp.value; });
            const expectedLoadedOk = (targetAuthor.socialLinks || []).every((sl) => loadedValues[sl.id] === sl.url);

            // 2. Editar uma URL, remover outra (se houver) e adicionar GitHub + Website
            const setInputVal = (net, val) => {
                const inp = container.querySelector('input[data-social-net="' + net + '"]');
                if (!inp) throw new Error('Input ausente: ' + net);
                inp.value = val;
            };
            const firstSeedNet = targetAuthor.socialLinks && targetAuthor.socialLinks[0] ? targetAuthor.socialLinks[0].id : 'instagram';
            const secondSeedNet = targetAuthor.socialLinks && targetAuthor.socialLinks[1] ? targetAuthor.socialLinks[1].id : null;
            setInputVal(firstSeedNet, 'https://instagram.com/qualquertecla.editado');
            if (secondSeedNet) setInputVal(secondSeedNet, ''); // remoção
            setInputVal('github', 'https://github.com/qualquer-tecla-oficial');
            setInputVal('website', 'https://qualquertecla.com.br/autor-teste');

            // Testar proteção contra XSS no campo nome/bio mantendo links intactos
            const xssPayload = '<img src=x onerror="window.__xssTriggered=1">';
            const bioInput = document.getElementById('authorBio');
            const originalBio = bioInput.value;
            bioInput.value = xssPayload;

            // Submeter formulário
            document.getElementById('authorForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await new Promise((r) => setTimeout(r, 450));

            // 3. Recuperar dados salvos via API e reabrir editor do mesmo autor
            const authorsAfterSave = await window.API.getAllAuthors();
            const savedAuthor = authorsAfterSave.find((a) => a.id === targetAuthor.id);
            const savedMap = Object.fromEntries((savedAuthor.socialLinks || []).map((s) => [s.id, s.url]));

            const newBtnIdx = authorsAfterSave.findIndex((a) => a.id === targetAuthor.id);
            document.querySelectorAll('#authors-grid .author-edit-btn')[newBtnIdx].click();
            await new Promise((r) => setTimeout(r, 300));

            const reloadedValues = {};
            container.querySelectorAll('input[data-social-net]').forEach((inp) => {
                reloadedValues[inp.getAttribute('data-social-net')] = inp.value;
            });

            // 4. Novo autor com payload XSS e 7 provedores
            document.getElementById('authorModal').querySelector('[data-bs-dismiss="modal"]')?.click();
            await new Promise((r) => setTimeout(r, 250));
            document.getElementById('btnNewAuthor').click();
            await new Promise((r) => setTimeout(r, 250));
            document.getElementById('authorName').value = '<script>window.__xssTriggered=2</' + 'script>Autor Novo';
            document.getElementById('authorSlug').value = 'autor-novo-xss-test';
            document.getElementById('authorBio').value = 'Bio <b>negrito</b>';
            EXPECTED_PROVIDERS.forEach((p) => {
                container.querySelector('input[data-social-net="' + p + '"]').value = 'https://example.com/' + p;
            });
            document.getElementById('authorForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await new Promise((r) => setTimeout(r, 450));

            const authorsFinal = await window.API.getAllAuthors();
            const createdAuthor = authorsFinal.find((a) => a.slug === 'autor-novo-xss-test');

            // Restaurar bio original em memória apenas para higiene do contexto
            const xssInjectedDom = document.querySelectorAll('#authors-grid img[src="x"], #authors-grid script').length;

            return {
                providers,
                providersExactMatch: JSON.stringify(providers) === JSON.stringify(EXPECTED_PROVIDERS),
                labelAssocOk,
                expectedLoadedOk,
                secondSeedNet,
                savedMap,
                reloadedValues,
                reloadedHasCanonicalKeys: (savedAuthor.socialLinks || []).every((s) => typeof s.id === 'string' && !('network' in s)),
                createdCount: createdAuthor ? (createdAuthor.socialLinks || []).length : 0,
                createdProviders: createdAuthor ? createdAuthor.socialLinks.map((s) => s.id) : [],
                xssTriggered: window.__xssTriggered || null,
                xssInjectedDom,
                originalBioLen: originalBio.length
            };
        })()`);

        assert.equal(result.providersExactMatch, true, 'Deve renderizar os 7 provedores canônicos na ordem correta');
        assert.equal(result.labelAssocOk, true, 'Labels devem estar semanticamente associados via for/id');
        assert.equal(result.expectedLoadedOk, true, 'Links sociais existentes devem ser carregados nos inputs na edição');
        assert.equal(result.reloadedHasCanonicalKeys, true, 'Links persistidos devem usar chave canônica id sem network');
        assert.equal(result.savedMap.github, 'https://github.com/qualquer-tecla-oficial');
        assert.equal(result.savedMap.website, 'https://qualquertecla.com.br/autor-teste');
        if (result.secondSeedNet && result.secondSeedNet !== 'github' && result.secondSeedNet !== 'website') {
            assert.equal(result.savedMap[result.secondSeedNet], undefined, 'URL limpa deve ser removida');
        }
        assert.equal(result.reloadedValues.github, 'https://github.com/qualquer-tecla-oficial');
        assert.equal(result.reloadedValues.website, 'https://qualquertecla.com.br/autor-teste');
        assert.equal(result.createdCount, 7, 'Novo autor deve persistir todos os 7 provedores sem perda');
        assert.deepEqual(result.createdProviders, ['instagram', 'x', 'linkedin', 'youtube', 'tiktok', 'github', 'website']);
        assert.equal(result.xssTriggered, null, 'Payloads XSS não podem executar');
        assert.equal(result.xssInjectedDom, 0, 'Payloads XSS não podem virar nós HTML no DOM');

                console.log('✓ F-01 CRUD completo de autores (7 provedores, round-trip, remoção, reabertura e XSS): APROVADO');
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
    console.error('✗ F-01 FALHOU:', err);
    process.exit(1);
});
