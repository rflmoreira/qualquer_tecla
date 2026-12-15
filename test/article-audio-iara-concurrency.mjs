#!/usr/bin/env node

/**
 * Testes de regressão: Exclusividade de Reprodução e Concorrência de Áudio
 * Valida a prevenção de reprodução simultânea entre áudio do artigo e resumo da Iara.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const articleListenCode = fs.readFileSync(path.join(ROOT, 'assets/js/article-listen.js'), 'utf8');

class MockAudio {
    constructor(src) {
        this.src = src;
        this.currentSrc = src;
        this.paused = true;
        this.currentTime = 0;
        this.duration = 120;
        this.readyState = 4;
        this.listeners = new Map();
        this.style = {};
        this.volume = 1;
        this.playbackRate = 1;
        this.parentNode = null;
        this.loop = false;
        this.seekable = {
            length: 1,
            end: () => 120
        };
    }
    addEventListener(evt, fn) {
        if (!this.listeners.has(evt)) this.listeners.set(evt, []);
        this.listeners.get(evt).push(fn);
    }
    removeEventListener(evt, fn) {
        if (!this.listeners.has(evt)) return;
        this.listeners.set(evt, this.listeners.get(evt).filter(f => f !== fn));
    }
    dispatchEvent(evt) {
        const fns = (this.listeners.get(evt) || []).slice();
        fns.forEach(fn => {
            try { fn({ type: evt, target: this }); } catch (_) {}
        });
    }
    async play() {
        this.paused = false;
        this.dispatchEvent('play');
        this.dispatchEvent('playing');
        return Promise.resolve();
    }
    pause() {
        this.paused = true;
        this.dispatchEvent('pause');
    }
    load() {
        this.dispatchEvent('loadedmetadata');
        this.dispatchEvent('canplay');
    }
    removeAttribute(attr) {
        if (attr === 'src') {
            this.src = '';
            this.currentSrc = '';
        }
    }
}

function createEnvironment() {
    const doc = {
        body: {
            appendChild: (el) => { el.parentNode = doc.body; },
            removeChild: (el) => { el.parentNode = null; },
            classList: {
                contains: () => false,
                add: () => {},
                remove: () => {},
                toggle: () => {}
            }
        },
        querySelectorAll: () => [],
        getElementById: () => null,
        addEventListener: () => {},
        removeEventListener: () => {},
        visibilityState: 'visible'
    };

    const win = {
        location: { href: 'http://localhost:8765/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia', search: '' },
        document: doc,
        Audio: MockAudio,
        navigator: {
            mediaSession: {
                setActionHandler: () => {},
                metadata: null,
                playbackState: 'none'
            }
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        matchMedia: () => ({ matches: false }),
        clearTimeout,
        setTimeout,
        clearInterval,
        setInterval,
        console
    };
    win.window = win;
    win.globalThis = win;

    vm.runInNewContext(articleListenCode, win);
    return win;
}

let passed = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log(`✓  ${name}`);
        passed++;
    } catch (e) {
        console.error(`✗  ${name}`);
        console.error(e);
        process.exit(1);
    }
}

console.log('--- Iniciando testes de concorrência e exclusividade de áudio (P-01) ---');

// Teste A — Resumo para artigo
await test('Teste A — Resumo para artigo: Iniciar áudio do artigo interrompe o resumo da Iara', async () => {
    const env = createEnvironment();
    const ArticleListen = env.window.ArticleListen;

    let summarySpeaking = false;
    let summaryStopped = false;
    const summaryCtrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/summary.wav',
        (speaking, stopped) => {
            summarySpeaking = speaking;
            summaryStopped = stopped;
        }
    );

    let articleSpeaking = false;
    let articleStopped = false;
    // O controller da matéria é criado pelo bind ou createFileController
    const articleCtrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/full.wav',
        (speaking, stopped) => {
            articleSpeaking = speaking;
            articleStopped = stopped;
        }
    );

    // 1. Iniciar resumo
    await summaryCtrl.toggle();
    assert.equal(summaryCtrl.isPlaying(), true, 'Resumo deve estar reproduzindo');
    assert.equal(env.window.__iaraActiveFileController, summaryCtrl, 'Resumo deve ser o controlador ativo');
    assert.equal(articleCtrl.isPlaying(), false, 'Artigo não deve estar reproduzindo');

    // 2. Iniciar áudio completo do artigo
    await articleCtrl.toggle();

    // 3. Confirmar que resumo foi interrompido e somente artigo reproduz
    assert.equal(summaryCtrl.isPlaying(), false, 'Resumo deve ter sido interrompido');
    assert.equal(articleCtrl.isPlaying(), true, 'Artigo deve estar reproduzindo');
    assert.equal(env.window.__iaraActiveFileController, articleCtrl, 'Artigo deve ser o controlador ativo');
});

// Teste B — Artigo para resumo
await test('Teste B — Artigo para resumo: Iniciar resumo da Iara interrompe a reprodução do artigo', async () => {
    const env = createEnvironment();
    const ArticleListen = env.window.ArticleListen;

    const articleCtrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    const summaryCtrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/summary.wav',
        () => {}
    );

    // 1. Iniciar áudio do artigo
    await articleCtrl.toggle();
    assert.equal(articleCtrl.isPlaying(), true, 'Artigo deve estar reproduzindo');
    assert.equal(env.window.__iaraActiveFileController, articleCtrl, 'Artigo deve ser o controlador ativo');

    // 2. Iniciar resumo da Iara
    await summaryCtrl.toggle();

    // 3. Confirmar que artigo foi interrompido e somente resumo reproduz
    assert.equal(articleCtrl.isPlaying(), false, 'Artigo deve ter sido interrompido');
    assert.equal(summaryCtrl.isPlaying(), true, 'Resumo deve estar reproduzindo');
    assert.equal(env.window.__iaraActiveFileController, summaryCtrl, 'Resumo deve ser o controlador ativo');
});

// Teste C — Alternância repetida
await test('Teste C — Alternância repetida: Troca consecutiva entre resumo e artigo nunca gera reprodução simultânea', async () => {
    const env = createEnvironment();
    const ArticleListen = env.window.ArticleListen;

    const articleCtrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    const summaryCtrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/summary.wav',
        () => {}
    );

    for (let i = 0; i < 10; i++) {
        if (i % 2 === 0) {
            await articleCtrl.toggle();
            assert.equal(articleCtrl.isPlaying(), true, `Iteração ${i}: artigo deve estar reproduzindo`);
            assert.equal(summaryCtrl.isPlaying(), false, `Iteração ${i}: resumo deve estar parado`);
            assert.equal(env.window.__iaraActiveFileController, articleCtrl);
        } else {
            await summaryCtrl.toggle();
            assert.equal(summaryCtrl.isPlaying(), true, `Iteração ${i}: resumo deve estar reproduzindo`);
            assert.equal(articleCtrl.isPlaying(), false, `Iteração ${i}: artigo deve estar parado`);
            assert.equal(env.window.__iaraActiveFileController, summaryCtrl);
        }
    }
});

// Teste D — Pause e retomada
await test('Teste D — Pause e retomada: Pausar e retomar o controlador ativo preserva o estado sem interrupção espúria', async () => {
    const env = createEnvironment();
    const ArticleListen = env.window.ArticleListen;

    const summaryCtrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/summary.wav',
        () => {}
    );

    // 1. Iniciar reprodução
    await summaryCtrl.toggle();
    assert.equal(summaryCtrl.isPlaying(), true);
    assert.equal(env.window.__iaraActiveFileController, summaryCtrl);

    // 2. Pausar controlador ativo
    await summaryCtrl.toggle();
    assert.equal(summaryCtrl.isPlaying(), false, 'Controlador deve estar pausado');
    // A referência ao controlador ativo permanece (controlador em pausa)
    assert.equal(env.window.__iaraActiveFileController, summaryCtrl);

    // 3. Retomar controlador ativo
    await summaryCtrl.toggle();
    assert.equal(summaryCtrl.isPlaying(), true, 'Controlador deve ter retomado a reprodução');
    assert.equal(env.window.__iaraActiveFileController, summaryCtrl);

    // 4. Parada explícita (stop) limpa a referência global
    summaryCtrl.stop();
    assert.equal(summaryCtrl.isPlaying(), false);
    assert.equal(env.window.__iaraActiveFileController, null, 'Referência global deve ser anulada após stop()');
});

// Teste E — Next/Previous (Troca de faixa)
await test('Teste E — Next/Previous: Troca de faixa via swapAndPlay substitui faixa anterior sem reprodução residual', async () => {
    const env = createEnvironment();
    const ArticleListen = env.window.ArticleListen;

    const controller = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/full.wav',
        () => {}
    );

    await controller.toggle();
    assert.equal(controller.isPlaying(), true);
    assert.equal(controller.getUrl(), 'assets/audio/articles/pantheon/full.wav');
    assert.equal(env.window.__iaraActiveFileController, controller);

    // swapAndPlay para a faixa 2
    controller.swapAndPlay('assets/audio/articles/rock-in-rio-2026/full.wav');
    assert.equal(controller.getUrl(), 'assets/audio/articles/rock-in-rio-2026/full.wav');
    assert.equal(env.window.__iaraActiveFileController, controller);
    assert.equal(controller.isPlaying(), true);
});

// Teste F — Ad Break
await test('Teste F — Ad Break: Trava de anúncio impede retomada indevida e handoff é preservado', async () => {
    const env = createEnvironment();
    const ArticleListen = env.window.ArticleListen;

    const controller = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon/full.wav',
        () => {}
    );

    await controller.toggle();
    assert.equal(controller.isPlaying(), true);

    // holdForAdBreak pausa a matéria sem destruir o controlador
    controller.holdForAdBreak();
    assert.equal(controller.isPlaying(), false, 'Artigo deve ser pausado durante holdForAdBreak');

    // Durante holdForAdBreak, toggle() deve recusar retomada (retorna false)
    const toggleResult = await controller.toggle();
    assert.equal(toggleResult, false, 'Toggle deve ser bloqueado enquanto heldForAdBreak estiver ativo');
    assert.equal(controller.isPlaying(), false);

    // Liberação do hold
    controller.releaseAdBreakHold();
    const resumeResult = await controller.toggle();
    assert.equal(resumeResult, true, 'Após liberar hold, toggle deve voltar a funcionar');
    assert.equal(controller.isPlaying(), true);
});

console.log(`\nTodos os ${passed} testes de concorrência e exclusividade passaram com sucesso!\n`);
