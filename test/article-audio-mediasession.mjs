#!/usr/bin/env node

/**
 * Testes de regressão: Sincronização de MediaSession (P-02)
 * Valida o registro de 'seekto', o uso de 'setPositionState', tratamento de limites,
 * sincronização de playbackRate, transição entre faixas e preservação da governança P-01.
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
        this.fastSeekCalledWith = null;
        this.seekable = {
            length: 1,
            end: () => this.duration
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
    fastSeek(target) {
        this.fastSeekCalledWith = target;
        this.currentTime = target;
        this.dispatchEvent('seeked');
    }
    removeAttribute(attr) {
        if (attr === 'src') {
            this.src = '';
            this.currentSrc = '';
        }
    }
}

function createEnvironment(options = {}) {
    const actionHandlers = new Map();
    const positionStateCalls = [];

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

    const mediaSession = options.noMediaSession ? undefined : {
        metadata: null,
        playbackState: 'none',
        setActionHandler: (action, handler) => {
            actionHandlers.set(action, handler);
        },
        setPositionState: options.noSetPositionState ? undefined : (state) => {
            if (options.throwOnSetPositionState) {
                throw new Error('MediaSession internal platform exception');
            }
            positionStateCalls.push(state ? { ...state } : state);
        }
    };

    const win = {
        location: {
            href: 'http://localhost:8765/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia',
            search: ''
        },
        document: doc,
        Audio: MockAudio,
        navigator: {
            mediaSession
        },
        MediaMetadata: class MockMediaMetadata {
            constructor(data) {
                Object.assign(this, data);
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

    return {
        win,
        actionHandlers,
        positionStateCalls,
        getLastPositionState: () => positionStateCalls[positionStateCalls.length - 1]
    };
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

console.log('--- Iniciando testes de sincronização de MediaSession (P-02) ---');

// Teste A — Atualização da posição
await test('Teste A — Atualização da posição: Iniciar reprodução e avançar currentTime atualiza setPositionState', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    let progressData = null;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {},
        { onProgress: (p) => { progressData = p; } }
    );

    // Registra como controlador ativo
    await ctrl.toggle();
    assert.equal(env.win.navigator.mediaSession.playbackState, 'playing');

    const lastState = env.getLastPositionState();
    assert.ok(lastState, 'setPositionState deve ter sido invocado no play/playing');
    assert.equal(lastState.duration, 120);
    assert.equal(lastState.position, 0);
    assert.equal(lastState.playbackRate, 1);

    // Simula avanço de tempo
    const audioEl = ctrl.getMediaElement();
    audioEl.currentTime = 35;
    audioEl.dispatchEvent('timeupdate');

    // Força sincronização explícita ou simula passagem de tempo
    ctrl.syncPositionState(true);
    const updatedState = env.getLastPositionState();
    assert.equal(updatedState.position, 35);
    assert.equal(updatedState.duration, 120);
});

// Teste B — Seekto
await test('Teste B — Seekto: Handler seekto encaminha posição ao controlador ativo com fastSeek opcional', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    await ctrl.toggle();

    const seekHandler = env.actionHandlers.get('seekto');
    assert.ok(typeof seekHandler === 'function', "Handler 'seekto' deve estar registrado");

    // Seek normal para 45 segundos
    seekHandler({ seekTime: 45, fastSeek: false });
    const audioEl = ctrl.getMediaElement();
    assert.equal(audioEl.currentTime, 45);
    assert.equal(env.getLastPositionState().position, 45);

    // Seek rápido com fastSeek: true
    seekHandler({ seekTime: 80, fastSeek: true });
    assert.equal(audioEl.fastSeekCalledWith, 80);
    assert.equal(audioEl.currentTime, 80);
    assert.equal(env.getLastPositionState().position, 80);
});

// Teste C — Limites
await test('Teste C — Limites: Posições negativas ou além da duração são clampadas com segurança', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    await ctrl.toggle();

    const seekHandler = env.actionHandlers.get('seekto');

    // Posição negativa -> clamp para 0
    seekHandler({ seekTime: -15 });
    const audioEl = ctrl.getMediaElement();
    assert.equal(audioEl.currentTime, 0);
    assert.equal(env.getLastPositionState().position, 0);

    // Posição maior que duration (120) -> clamp para 120
    seekHandler({ seekTime: 999 });
    assert.equal(audioEl.currentTime, 120);
    assert.equal(env.getLastPositionState().position, 120);

    // Entrada inválida (NaN ou nula) -> ignorada sem erro
    seekHandler({ seekTime: NaN });
    assert.equal(audioEl.currentTime, 120);

    seekHandler(null);
    assert.equal(audioEl.currentTime, 120);

    // Duração zerada / não finita -> setPositionState não pode ser chamado com duration <= 0
    audioEl.duration = 0;
    const callsBefore = env.positionStateCalls.length;
    ctrl.syncPositionState(true);
    assert.equal(env.positionStateCalls.length, callsBefore, 'Não deve chamar setPositionState com duração <= 0');
});

// Teste D — PlaybackRate
await test('Teste D — PlaybackRate: Alterações de velocidade sincronizam com MediaSession', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    await ctrl.toggle();

    ctrl.setPlaybackRate(1.25);
    assert.equal(ctrl.getPlaybackRate(), 1.25);
    assert.equal(env.getLastPositionState().playbackRate, 1.25);

    ctrl.setPlaybackRate(1.75);
    assert.equal(ctrl.getPlaybackRate(), 1.75);
    assert.equal(env.getLastPositionState().playbackRate, 1.75);

    // Disparo de ratechange nativo no elemento
    const audioEl = ctrl.getMediaElement();
    audioEl.playbackRate = 2.0;
    audioEl.dispatchEvent('ratechange');
    assert.equal(env.getLastPositionState().playbackRate, 2.0);
});

// Teste E — Troca de faixa
await test('Teste E — Troca de faixa: swapAndPlay atualiza duração e reinicia posição no MediaSession', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    await ctrl.toggle();

    const seekHandler = env.actionHandlers.get('seekto');
    seekHandler({ seekTime: 50 });
    assert.equal(env.getLastPositionState().position, 50);

    // Simula troca de faixa para um áudio mais longo (240s)
    const audioEl = ctrl.getMediaElement();
    audioEl.duration = 240;
    ctrl.swapAndPlay('http://localhost:8765/assets/audio/articles/rock-in-rio-2026-guia-completo/full.wav');

    // Quando o áudio começa a tocar a nova faixa
    audioEl.currentTime = 0;
    audioEl.dispatchEvent('playing');

    const stateAfterSwap = env.getLastPositionState();
    assert.equal(stateAfterSwap.duration, 240);
    assert.equal(stateAfterSwap.position, 0);
});

// Teste F — Alternância P-01
await test('Teste F — Alternância P-01: MediaSession seekto e positionState atuam estritamente no controlador ativo', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrlArt = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    const ctrlSummary = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/summary.wav',
        () => {}
    );

    // 1. Toca o artigo completo
    await ctrlArt.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrlArt);

    const seekHandler = env.actionHandlers.get('seekto');
    seekHandler({ seekTime: 30 });
    assert.equal(ctrlArt.getMediaElement().currentTime, 30);

    // 2. Toca o resumo (interrompe o artigo)
    await ctrlSummary.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrlSummary);
    assert.equal(ctrlArt.isPlaying(), false);

    // Seek deve atuar exclusivamente no resumo
    seekHandler({ seekTime: 12 });
    assert.equal(ctrlSummary.getMediaElement().currentTime, 12);
    assert.equal(ctrlArt.isPlaying(), false, 'Artigo anterior deve permanecer parado');

    // Controlador inativo não deve sobrescrever o MediaSession
    const callsCountBefore = env.positionStateCalls.length;
    ctrlArt.syncPositionState(true);
    assert.equal(env.positionStateCalls.length, callsCountBefore, 'Controlador inativo não pode chamar setPositionState');

    // 3. Destruição do resumo limpa o estado
    ctrlSummary.stop();
    assert.equal(env.win.__iaraActiveFileController, null);
});

// Teste G — Compatibilidade
await test('Teste G — Compatibilidade: Ausência de setPositionState ou de mediaSession não quebra reprodução', async () => {
    // 1. Ambiente sem setPositionState
    const envNoSet = createEnvironment({ noSetPositionState: true });
    const ctrl1 = envNoSet.win.ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    await ctrl1.toggle();
    ctrl1.seek(25);
    ctrl1.setPlaybackRate(1.5);
    ctrl1.stop();

    // 2. Ambiente sem mediaSession completamente
    const envNoMedia = createEnvironment({ noMediaSession: true });
    const ctrl2 = envNoMedia.win.ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    await ctrl2.toggle();
    ctrl2.seek(40);
    ctrl2.setPlaybackRate(1.2);
    ctrl2.stop();

    // 3. Exceção lançada pelo sistema operacional ao chamar setPositionState
    const envThrow = createEnvironment({ throwOnSetPositionState: true });
    const ctrl3 = envThrow.win.ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    // Deve capturar silenciosamente sem interromper o toggle ou o seek
    await ctrl3.toggle();
    assert.equal(ctrl3.isPlaying(), true);
    ctrl3.seek(15);
    assert.equal(ctrl3.getMediaElement().currentTime, 15);
    ctrl3.stop();
});

// Teste H — Pause e resume
await test('Teste H — Pause e resume: Estado de posição permanece coerente e sincronizado', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );

    // Play
    await ctrl.toggle();
    assert.equal(env.win.navigator.mediaSession.playbackState, 'playing');

    ctrl.seek(55);
    assert.equal(env.getLastPositionState().position, 55);

    // Pause
    await ctrl.toggle();
    assert.equal(env.win.navigator.mediaSession.playbackState, 'paused');
    assert.equal(env.getLastPositionState().position, 55);

    // Resume
    await ctrl.toggle();
    assert.equal(env.win.navigator.mediaSession.playbackState, 'playing');
    assert.equal(env.getLastPositionState().position, 55);
});

console.log(`\nTodos os ${passed} testes de MediaSession (P-02) passaram com sucesso!\n`);
