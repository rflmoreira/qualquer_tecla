/**
 * Teste E2E em Chrome headless (desktop + mobile) do fluxo "Publicidade e parcerias" na Iara.
 * O servidor local usa createAdvertisingProposalHandler com mock do Resend — ZERO e-mails reais.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
    createAdvertisingProposalHandler,
    DEFAULT_RECIPIENT,
    EMAIL_SUBJECT,
    ORIGIN_LABEL
} from '../../scripts/advertising-proposal-api.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME_BIN =
    process.env.CHROME_BIN ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8827;
const CDP_PORT = 9267;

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

const EXPECTED_INTRO =
    'Que bom saber do seu interesse em anunciar no Qualquer Tecla!\n\nNosso portal oferece oportunidades de divulgação para marcas, empresas, produtos e serviços relacionados ao universo da tecnologia, inteligência artificial, games, cultura digital e entretenimento.\n\nConte um pouco sobre sua ideia. Nossa equipe analisará sua proposta e entrará em contato para conversar sobre as possibilidades de parceria.';

const EXPECTED_SUCCESS =
    'Proposta enviada com sucesso! Nossa equipe recebeu sua mensagem e poderá entrar em contato para conversar sobre as possibilidades de divulgação no Qualquer Tecla. Obrigada pelo interesse!';

const EXPECTED_PLACEHOLDER = 'Conte sua proposta...';

function startTestServer(port, mockState) {
    const apiHandler = createAdvertisingProposalHandler({
        fetchImpl: async (url, init) => {
            mockState.calls.push({ url, body: JSON.parse(init.body) });
            if (mockState.failNext) {
                mockState.failNext = false;
                return { ok: false, status: 500, text: async () => 'mock-failure' };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: `re_e2e_${mockState.calls.length}` })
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

async function run() {
    if (!fs.existsSync(CHROME_BIN)) {
        throw new Error(`Chromium não encontrado em CHROME_BIN=${CHROME_BIN}`);
    }

    const prevKey = process.env.RESEND_API_KEY;
    const prevFrom = process.env.ADVERTISING_EMAIL_FROM;
    const prevTo = process.env.ADVERTISING_EMAIL_TO;
    process.env.RESEND_API_KEY = 're_e2e_mock_only';
    process.env.ADVERTISING_EMAIL_FROM = 'Iara <noreply@dominio-verificado.example>';
    delete process.env.ADVERTISING_EMAIL_TO;

    const mockState = { failNext: true, calls: [] };
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-e2e-iara-adv-'));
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

        // Acelerar animações de typewriter respeitando reduced-motion para teste determinístico
        await send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
        });

        const baseUrl = `http://127.0.0.1:${PORT}`;
        await send('Page.navigate', {
            url: `${baseUrl}/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia`
        });

        for (let i = 0; i < 40; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-launcher'))`)) break;
            await sleep(150);
        }

        // 1. Abrir Iara, verificar seed "Oi" no textarea e enviar
        await ev(`document.querySelector('.iara-launcher').click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`Boolean(document.querySelector('[data-iara-send]:not(:disabled)'))`)) break;
            await sleep(100);
        }
        const seedCheck = await ev(`(() => {
            const el = document.querySelector('[data-iara-input-surface]');
            return {
                tag: el?.tagName,
                value: el?.value,
                readOnly: el?.readOnly,
                placeholder: el?.placeholder,
                formCount: document.querySelectorAll('.iara-composer').length,
                inputCount: document.querySelectorAll('.iara-composer__input').length
            };
        })()`);
        assert.equal(seedCheck.tag, 'TEXTAREA');
        assert.equal(seedCheck.value, 'Oi');
        assert.equal(seedCheck.readOnly, true);
        assert.equal(seedCheck.placeholder, '');
        assert.equal(seedCheck.formCount, 1);
        assert.equal(seedCheck.inputCount, 1);

        await ev(`document.querySelector('[data-iara-send]').click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="advertising"]:not(:disabled)'))`)) break;
            await sleep(100);
        }

        // 2. Validar ordem lógica e padrão simples da nova opção no menu
        const optionInfo = await ev(`(() => {
            const btn = document.querySelector('.iara-chip[data-action-id="advertising"]');
            const ref = document.querySelector('.iara-chip[data-action-id="details"]');
            const btnStyle = btn ? getComputedStyle(btn) : null;
            const refStyle = ref ? getComputedStyle(ref) : null;
            const order = Array.from(document.querySelectorAll('.iara-chip:not(:disabled)')).map(
                (el) => el.dataset.actionId
            );
            return {
                order,
                className: btn?.className || '',
                text: (btn?.textContent || '').trim(),
                childrenCount: btn ? btn.children.length : -1,
                textTransform: btnStyle?.textTransform || '',
                fontSize: btnStyle?.fontSize || '',
                refFontSize: refStyle?.fontSize || '',
                borderRadius: btnStyle?.borderRadius || '',
                refBorderRadius: refStyle?.borderRadius || ''
            };
        })()`);
        assert.deepEqual(optionInfo.order, ['summarize', 'details', 'related', 'advertising']);
        assert.equal(optionInfo.className, 'btn btn-outline-gold iara-chip');
        assert.equal(optionInfo.text, 'Publicidade e parcerias');
        assert.equal(optionInfo.childrenCount, 0, 'Botão não deve ter ícone, descrição nem elementos filhos');
        assert.equal(optionInfo.textTransform, 'uppercase');
        assert.equal(optionInfo.fontSize, optionInfo.refFontSize);
        assert.equal(optionInfo.borderRadius, optionInfo.refBorderRadius);

        // 3. Selecionar opção -> apresentação + placeholder + reuso do mesmo composer
        await ev(`document.querySelector('.iara-chip[data-action-id="advertising"]').click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`document.querySelector('[data-iara-input]')?.readOnly === false`)) break;
            await sleep(100);
        }

        const activeState = await ev(`(() => {
            const msgs = Array.from(document.querySelectorAll('.iara-msg--assistant .iara-msg__text'));
            const el = document.querySelector('[data-iara-input]');
            const form = document.querySelector('[data-iara-composer]');
            return {
                lastAssistantText: msgs[msgs.length - 1]?.textContent || '',
                placeholder: el?.placeholder || '',
                readOnly: el?.readOnly,
                ariaReadOnly: el?.getAttribute('aria-readonly'),
                isInteractive: form?.classList.contains('is-interactive'),
                formCount: document.querySelectorAll('.iara-composer').length,
                inputCount: document.querySelectorAll('.iara-composer__input').length,
                hasCancel: Boolean(document.querySelector('.iara-chip[data-action-id="advertising-cancel"]:not(:disabled)')),
                cancelLabel: (document.querySelector('.iara-chip[data-action-id="advertising-cancel"]:not(:disabled)')?.textContent || '').trim(),
                clientHeight: el ? el.clientHeight : 0,
                scrollHeight: el ? el.scrollHeight : 0,
                inputFontSize: el ? parseFloat(getComputedStyle(el).fontSize || '0') : 0,
                placeholderFontSize: el ? parseFloat(getComputedStyle(el, '::placeholder').fontSize || '0') : 0
            };
        })()`);
        assert.equal(activeState.lastAssistantText, EXPECTED_INTRO);
        assert.equal(activeState.placeholder, EXPECTED_PLACEHOLDER);
        assert.equal(activeState.readOnly, false);
        assert.equal(activeState.ariaReadOnly, 'false');
        assert.equal(activeState.isInteractive, true);
        assert.equal(activeState.formCount, 1);
        assert.equal(activeState.inputCount, 1);
        assert.equal(activeState.hasCancel, true);
        assert.equal(activeState.cancelLabel, 'Voltar');
        assert.ok(
            activeState.scrollHeight <= activeState.clientHeight + 1,
            `Placeholder não deve estourar a caixa no desktop (scrollHeight=${activeState.scrollHeight}, clientHeight=${activeState.clientHeight})`
        );
        assert.ok(
            activeState.placeholderFontSize < activeState.inputFontSize,
            `Placeholder deve ser menor que o texto digitado no desktop (ph=${activeState.placeholderFontSize}, input=${activeState.inputFontSize})`
        );

        // Aguardar tempo mínimo humano (heurística complementar elapsedMs >= 1200ms)
        await sleep(1300);

        // 4. Proposta curta -> orientação sem enviar ao servidor e preservando texto
        await ev(`(() => {
            const el = document.querySelector('[data-iara-input]');
            el.value = 'oi teste';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('[data-iara-send]').click();
        })()`);
        await sleep(200);
        assert.equal(mockState.calls.length, 0, 'Proposta curta não deve chamar servidor');
        assert.equal(await ev(`document.querySelector('[data-iara-input]').value`), 'oi teste');

        // 5. Proposta válida com falha upstream -> preserva texto, mantém fluxo e não confirma envio
        const proposalText =
            'Olá! Somos a Marca Exemplo e queremos patrocinar uma pauta especial sobre IA e games.';
        await ev(`(() => {
            const el = document.querySelector('[data-iara-input]');
            el.value = ${JSON.stringify(proposalText)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('[data-iara-send]').click();
        })()`);
        for (let i = 0; i < 40; i++) {
            const ready = await ev(`(() => {
                const msgs = Array.from(document.querySelectorAll('.iara-msg--assistant .iara-msg__text'));
                return (msgs[msgs.length - 1]?.textContent || '').includes('Não foi possível encaminhar');
            })()`);
            if (ready) break;
            await sleep(100);
        }
        const afterFailure = await ev(`(() => {
            const el = document.querySelector('[data-iara-input]');
            const msgs = Array.from(document.querySelectorAll('.iara-msg--assistant .iara-msg__text')).map((m) => m.textContent);
            return {
                value: el?.value,
                readOnly: el?.readOnly,
                placeholder: el?.placeholder,
                hasFalseSuccess: msgs.some((t) => t.includes('Proposta enviada com sucesso')),
                sendEnabled: !document.querySelector('[data-iara-send]').disabled
            };
        })()`);
        assert.equal(afterFailure.value, proposalText, 'Falha deve preservar texto integral');
        assert.equal(afterFailure.readOnly, false, 'Falha deve manter campo editável');
        assert.equal(afterFailure.placeholder, EXPECTED_PLACEHOLDER);
        assert.equal(afterFailure.hasFalseSuccess, false, 'Falha nunca pode confirmar sucesso');
        assert.equal(afterFailure.sendEnabled, true, 'Botão enviar deve seguir disponível para nova tentativa');
        assert.equal(mockState.calls.length, 1);

        // 6. Reenvio com sucesso -> confirmação exata, restauração do placeholder e travamento do composer
        await ev(`document.querySelector('[data-iara-send]').click()`);
        for (let i = 0; i < 40; i++) {
            const ok = await ev(`(() => {
                const msgs = Array.from(document.querySelectorAll('.iara-msg--assistant .iara-msg__text'));
                return msgs.some((m) => m.textContent === ${JSON.stringify(EXPECTED_SUCCESS)});
            })()`);
            if (ok) break;
            await sleep(100);
        }
        const afterSuccess = await ev(`(() => {
            const el = document.querySelector('[data-iara-input]');
            const form = document.querySelector('[data-iara-composer]');
            return {
                value: el?.value,
                placeholder: el?.placeholder,
                readOnly: el?.readOnly,
                isDisabled: form?.classList.contains('is-disabled'),
                isInteractive: form?.classList.contains('is-interactive'),
                sendDisabled: document.querySelector('[data-iara-send]').disabled,
                userMessagesCount: document.querySelectorAll('.iara-msg--user').length,
                hasBack: Boolean(document.querySelector('.iara-chip[data-action-id="back"]:not(:disabled)'))
            };
        })()`);
        assert.equal(afterSuccess.value, '');
        assert.equal(afterSuccess.placeholder, '');
        assert.equal(afterSuccess.readOnly, true);
        assert.equal(afterSuccess.isDisabled, true);
        assert.equal(afterSuccess.isInteractive, false);
        assert.equal(afterSuccess.sendDisabled, true);
        assert.equal(afterSuccess.hasBack, true);
        assert.ok(afterSuccess.userMessagesCount >= 2, 'Histórico deve ser preservado');

        assert.equal(mockState.calls.length, 2);
        const sentMail = mockState.calls[1].body;
        assert.deepEqual(sentMail.to, [DEFAULT_RECIPIENT]);
        assert.equal(sentMail.subject, EMAIL_SUBJECT);
        assert.ok(sentMail.text.includes(proposalText));
        assert.ok(sentMail.text.includes(ORIGIN_LABEL));
        assert.ok(sentMail.text.includes('Recebido em:'));

        // 7. Voltar ao menu, abrir novamente e cancelar -> restaura composer e não dispara envio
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
        await ev(`(() => {
            const el = document.querySelector('[data-iara-input]');
            el.value = 'Rascunho que será cancelado antes do envio';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('.iara-chip[data-action-id="advertising-cancel"]:not(:disabled)').click();
        })()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`Boolean(document.querySelector('.iara-chip[data-action-id="advertising"]:not(:disabled)'))`)) break;
            await sleep(100);
        }
        const afterCancel = await ev(`(() => {
            const el = document.querySelector('[data-iara-input]');
            const form = document.querySelector('[data-iara-composer]');
            const msgs = Array.from(document.querySelectorAll('.iara-msg--assistant .iara-msg__text')).map((m) => m.textContent);
            return {
                value: el?.value,
                placeholder: el?.placeholder,
                readOnly: el?.readOnly,
                isInteractive: form?.classList.contains('is-interactive'),
                sendDisabled: document.querySelector('[data-iara-send]').disabled,
                hasCancelCopy: msgs.some((t) => t.includes('Tudo bem! Se quiser apresentar uma proposta depois'))
            };
        })()`);
        assert.equal(afterCancel.value, '');
        assert.equal(afterCancel.placeholder, '');
        assert.equal(afterCancel.readOnly, true);
        assert.equal(afterCancel.isInteractive, false);
        assert.equal(afterCancel.sendDisabled, true);
        assert.equal(afterCancel.hasCancelCopy, false, 'Não deve exibir mensagem de cancelamento ao clicar em Voltar');
        assert.equal(mockState.calls.length, 2, 'Cancelamento não deve disparar envio');

        // 8. Validação mobile (390×844) — sem overflow horizontal e campo utilizável
        await send('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true
        });
        await sleep(250);
        await ev(`document.querySelector('.iara-chip[data-action-id="advertising"]:not(:disabled)').click()`);
        for (let i = 0; i < 40; i++) {
            if (await ev(`document.querySelector('[data-iara-input]')?.readOnly === false`)) break;
            await sleep(100);
        }
        // Aguarda recálculo de layout/media query após resize para viewport mobile
        await ev(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
        const mobileMetrics = await ev(`(() => {
            const panel = document.getElementById('iara-panel');
            const input = document.querySelector('[data-iara-input]');
            const rect = panel.getBoundingClientRect();
            const inputRect = input.getBoundingClientRect();
            const fontSize = parseFloat(getComputedStyle(input).fontSize || '0');
            return {
                panelWidth: rect.width,
                panelRight: rect.right,
                viewportW: window.innerWidth,
                docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                inputHeight: inputRect.height,
                clientHeight: input.clientHeight,
                scrollHeight: input.scrollHeight,
                fontSize,
                placeholderFontSize: parseFloat(getComputedStyle(input, '::placeholder').fontSize || '0'),
                placeholder: input.placeholder
            };
        })()`);
        assert.ok(mobileMetrics.panelRight <= mobileMetrics.viewportW + 1, 'Painel não pode vazar à direita no mobile');
        assert.equal(mobileMetrics.docOverflow, false, 'Não deve haver overflow horizontal no mobile');
        assert.ok(mobileMetrics.inputHeight >= 32, 'Campo de mensagem deve estar visível e clicável no mobile');
        assert.ok(mobileMetrics.fontSize >= 16, `Fonte interativa no mobile deve ser >=16px para evitar auto-zoom iOS (obtido: ${mobileMetrics.fontSize})`);
        assert.ok(
            mobileMetrics.scrollHeight <= mobileMetrics.clientHeight + 1,
            `Placeholder não deve estourar a caixa no mobile (scrollHeight=${mobileMetrics.scrollHeight}, clientHeight=${mobileMetrics.clientHeight})`
        );
        assert.ok(
            mobileMetrics.placeholderFontSize < mobileMetrics.fontSize,
            `Placeholder deve ser menor que o texto digitado no mobile (ph=${mobileMetrics.placeholderFontSize}, input=${mobileMetrics.fontSize})`
        );
        assert.equal(mobileMetrics.placeholder, EXPECTED_PLACEHOLDER);

        console.log('✓ Iara Publicidade e Parcerias E2E (desktop + mobile, Resend mockado): APROVADO');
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
    console.error('✗ Iara Publicidade e Parcerias E2E FALHOU:', err);
    process.exit(1);
});
