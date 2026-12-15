#!/usr/bin/env node

/**
 * Testes de regressão: Artwork do MediaSession (P-04)
 * Valida a priorização da capa original raster, fallback canônico PNG, conversão para URLs absolutas,
 * tipos MIME corretos, rejeição de SVG, atualização em trocas de faixa e preservação das P-01 e P-02.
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
        this.duration = 100;
        this.readyState = 4;
        this.listeners = new Map();
        this.style = {};
        this.volume = 1;
        this.playbackRate = 1;
        this.parentNode = null;
        this.seekable = { length: 1, end: () => this.duration };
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
    }
    removeAttribute(attr) {
        if (attr === 'src') this.src = '';
    }
}

function createEnvironment() {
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

    const mediaSession = {
        metadata: null,
        playbackState: 'none',
        setActionHandler: (act, fn) => actionHandlers.set(act, fn),
        setPositionState: (st) => positionStateCalls.push(st)
    };

    const win = {
        location: { href: 'http://localhost:8765/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia', search: '' },
        document: doc,
        Audio: MockAudio,
        URL,
        navigator: {
            mediaSession
        },
        MediaMetadata: class MockMediaMetadata {
            constructor(data) {
                Object.assign(this, data);
            }
        },
        MockData: {
            assetPath: (p) => p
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

    return { win, mediaSession, actionHandlers, positionStateCalls };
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

console.log('--- Iniciando testes de Artwork do MediaSession (P-04) ---');

// Teste A — Capa original
await test('Teste A — Capa original: Artigo com imagem raster utiliza a capa original com MIME correspondente', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const article = {
        title: 'Pantheon e a Consciência Digital',
        authors: { name: 'Mariana C.' },
        featured_image: 'assets/img/pantheon-serie.jpg'
    };

    ArticleListen.setMediaSessionMetadata(article);

    const meta = env.mediaSession.metadata;
    assert.ok(meta, 'MediaMetadata deve ser instanciado');
    assert.equal(meta.title, 'Pantheon e a Consciência Digital');
    assert.equal(meta.artist, 'Mariana C.');
    assert.ok(Array.isArray(meta.artwork) && meta.artwork.length > 0, 'Artwork deve estar preenchido');

    const primaryArt = meta.artwork[0];
    assert.ok(primaryArt.src.includes('pantheon-serie.jpg'));
    assert.equal(primaryArt.type, 'image/jpeg');
    assert.ok(primaryArt.src.startsWith('http://localhost:8765/'));
});

// Teste B — Fallback
await test('Teste B — Fallback: Artigo sem imagem utiliza o fallback raster PNG sem nenhum SVG', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const article = {
        title: 'Artigo Sem Imagem',
        authors: { name: 'Equipe Qualquer Tecla' },
        featured_image: null,
        thumbnail: null
    };

    ArticleListen.setMediaSessionMetadata(article);

    const meta = env.mediaSession.metadata;
    assert.ok(meta);
    assert.ok(Array.isArray(meta.artwork) && meta.artwork.length > 0);

    // Confirma que nenhum SVG é fornecido
    for (const art of meta.artwork) {
        assert.notEqual(art.type, 'image/svg+xml', 'SVG não pode ser enviado no artwork');
        assert.ok(!art.src.toLowerCase().endsWith('.svg'));
    }

    // O primeiro asset deve ser o PNG 512x512
    const primary = meta.artwork[0];
    assert.ok(primary.src.includes('qt-android-chrome-512x512.png'));
    assert.equal(primary.type, 'image/png');
    assert.equal(primary.sizes, '512x512');
});

// Teste C — URL absoluta
await test('Teste C — URL absoluta: Caminhos relativos são convertidos estritamente em URLs absolutas', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const article = {
        title: 'Rock in Rio 2026',
        featured_image: 'assets/img/rock-in-rio-2026.jpg'
    };

    ArticleListen.setMediaSessionMetadata(article);

    const meta = env.mediaSession.metadata;
    const art = meta.artwork[0];
    assert.ok(/^https?:\/\//.test(art.src), 'A URL do artwork deve iniciar com protocolo http ou https');
    assert.equal(art.src, 'http://localhost:8765/assets/img/rock-in-rio-2026.jpg');
});

// Teste D — Formato MIME
await test('Teste D — Formato MIME: Tipos MIME correspondem ao formato real (png, webp, jpg) e SVG cai em fallback', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    // 1. PNG
    ArticleListen.setMediaSessionMetadata({
        title: 'Teste PNG',
        featured_image: 'assets/img/brand/qt-keycap-fallback.png'
    });
    assert.equal(env.mediaSession.metadata.artwork[0].type, 'image/png');

    // 2. WebP
    ArticleListen.setMediaSessionMetadata({
        title: 'Teste WebP',
        featured_image: 'assets/img/rock-in-rio-2026-960w.webp'
    });
    assert.equal(env.mediaSession.metadata.artwork[0].type, 'image/webp');

    // 3. SVG informado como capa -> deve rejeitar e usar o fallback PNG
    ArticleListen.setMediaSessionMetadata({
        title: 'Teste SVG Rejeitado',
        featured_image: 'assets/img/placeholder-article.svg'
    });
    const fallbackArt = env.mediaSession.metadata.artwork[0];
    assert.equal(fallbackArt.type, 'image/png');
    assert.ok(fallbackArt.src.includes('qt-android-chrome-512x512.png'));
});

// Teste E — Imagem inválida
await test('Teste E — Imagem inválida: URLs inválidas ou campos vazios recorrem ao fallback sem lançar erros', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    // String vazia
    ArticleListen.setMediaSessionMetadata({ title: 'Vazio', featured_image: '' });
    assert.ok(env.mediaSession.metadata.artwork[0].src.includes('qt-android-chrome-512x512.png'));

    // Objeto vazio
    ArticleListen.setMediaSessionMetadata({});
    assert.equal(env.mediaSession.metadata.title, 'Qualquer Tecla');
    assert.ok(env.mediaSession.metadata.artwork[0].src.includes('qt-android-chrome-512x512.png'));

    // Formato desconhecido/não suportado
    ArticleListen.setMediaSessionMetadata({ title: 'Arquivo Desconhecido', featured_image: 'documento.pdf' });
    assert.ok(env.mediaSession.metadata.artwork[0].src.includes('qt-android-chrome-512x512.png'));
});

// Teste F — Troca de artigo
await test('Teste F — Troca de artigo: A capa anterior é desassociada e a nova imagem passa a ser exibida', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const art1 = {
        title: 'Artigo 1',
        slug: 'artigo-1',
        featured_image: 'assets/img/pantheon-serie.jpg'
    };
    const art2 = {
        title: 'Artigo 2',
        slug: 'artigo-2',
        featured_image: 'assets/img/warp-code-ia-dev.jpg'
    };

    // Toca o artigo 1
    ArticleListen.setMediaSessionMetadata(art1);
    assert.ok(env.mediaSession.metadata.artwork[0].src.includes('pantheon-serie.jpg'));
    assert.equal(env.mediaSession.metadata.title, 'Artigo 1');

    // Troca para o artigo 2
    ArticleListen.setMediaSessionMetadata(art2);
    assert.ok(env.mediaSession.metadata.artwork[0].src.includes('warp-code-ia-dev.jpg'));
    assert.ok(!env.mediaSession.metadata.artwork[0].src.includes('pantheon-serie.jpg'), 'Capa anterior não pode permanecer');
    assert.equal(env.mediaSession.metadata.title, 'Artigo 2');
});

// Teste G — Iara
await test('Teste G — Iara: Metadados do resumo compartilham a rotina canônica com artwork compatível', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const summaryContext = {
        title: 'Resumo Iara: GTA VI',
        artist: 'Iara',
        featured_image: 'assets/img/gta6-olhar-estendido.jpg'
    };

    ArticleListen.setMediaSessionMetadata(summaryContext);

    const meta = env.mediaSession.metadata;
    assert.equal(meta.title, 'Resumo Iara: GTA VI');
    assert.ok(meta.artwork[0].src.includes('gta6-olhar-estendido.jpg'));
    assert.equal(meta.artwork[0].type, 'image/jpeg');
});

// Teste H — Regressão P-01 e P-02
await test('Teste H — Regressão P-01 e P-02: Exclusividade mútua e sincronização de seekto/positionState continuam íntegras', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrlFull = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    const ctrlSummary = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/summary.wav',
        () => {}
    );

    // 1. P-01: Exclusividade
    await ctrlFull.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrlFull);

    await ctrlSummary.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrlSummary);
    assert.equal(ctrlFull.isPlaying(), false);

    // 2. P-02: seekto e setPositionState
    const seekHandler = env.actionHandlers.get('seekto');
    assert.ok(typeof seekHandler === 'function');
    seekHandler({ seekTime: 40 });

    assert.equal(ctrlSummary.getMediaElement().currentTime, 40);
    const lastPosState = env.positionStateCalls[env.positionStateCalls.length - 1];
    assert.equal(lastPosState.position, 40);
});

console.log(`\nTodos os ${passed} testes de Artwork do MediaSession (P-04) passaram com sucesso!\n`);
