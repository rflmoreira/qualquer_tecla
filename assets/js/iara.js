/**
 * Iara — assistente de IA flutuante.
 * Orb (orb-animation) é o avatar e o launcher; o chat controla os fluxos.
 */
(function (global) {
    'use strict';

    const ROOT_ID = 'iara-root';
    const PANEL_ID = 'iara-panel';
    const TYPE_MAX_DURATION = 4500;
    const TYPE_BASE_STEP = 28;

    const GREETING =
        'Oi! Eu sou a Iara, a inteligência artificial do Qualquer Tecla. Estou por aqui para conversar, ajudar você a explorar as notícias e descobrir novos conteúdos. Fica à vontade!';

    const COMPOSER_SEED_TEXT = 'Oi';
    const DEFAULT_COMPOSER_PLACEHOLDER = '';
    const ADVERTISING_COMPOSER_PLACEHOLDER = 'Conte sua proposta...';
    const ADVERTISING_MIN_LENGTH = 15;
    const ADVERTISING_MAX_LENGTH = 4000;
    const ADVERTISING_API_URL = '/api/advertising-proposal';
    const ADVERTISING_OPTION_TITLE = 'Publicidade e parcerias';
    const ADVERTISING_INTRO =
        'Que bom saber do seu interesse em anunciar no Qualquer Tecla!\n\nNosso portal oferece oportunidades de divulgação para marcas, empresas, produtos e serviços relacionados ao universo da tecnologia, inteligência artificial, games, cultura digital e entretenimento.\n\nConte um pouco sobre sua ideia. Nossa equipe analisará sua proposta e entrará em contato para conversar sobre as possibilidades de parceria.';
    const ADVERTISING_SUCCESS =
        'Proposta enviada com sucesso! Nossa equipe recebeu sua mensagem e poderá entrar em contato para conversar sobre as possibilidades de divulgação no Qualquer Tecla. Obrigada pelo interesse!';

    const LAUNCHER_TIP_TEXT = 'Olá. 🖖 Posso resumir esta notícia para você, de forma objetiva e lógica.';
    const LAUNCHER_TIP_SHOW_MS = 8000;
    const LAUNCHER_TIP_FADE_MS = 280;

    let activeInstance = null;

    function assetPath(rel) {
        return global.MockData && typeof global.MockData.assetPath === 'function'
            ? global.MockData.assetPath(rel)
            : rel;
    }

    function prefersReducedMotion() {
        return Boolean(
            global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function articleUrl(slug) {
        const base = global.SITE_BASE || '';
        return `${base}noticia.html?slug=${encodeURIComponent(String(slug || '').trim())}`;
    }

    function resolveMediaUrl(src) {
        const raw = String(src || '').trim();
        if (!raw) return '';
        if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
        return assetPath(raw);
    }

    const RELATED_LIMIT = 5;

    /**
     * Completa relacionados com mesma categoria (só no fluxo Iara).
     * Não altera API.getRelatedArticles / fromMockRelated.
     */
    async function padRelatedWithCategory(article, related, limit) {
        const max = Math.max(1, Math.min(Number(limit) || RELATED_LIMIT, RELATED_LIMIT));
        const selfSlug = String((article && article.slug) || '').trim();
        const seen = new Set();
        const out = [];

        const push = (item) => {
            if (!item || !item.slug) return;
            const slug = String(item.slug).trim();
            if (!slug || slug === selfSlug || seen.has(slug)) return;
            seen.add(slug);
            out.push(item);
        };

        (Array.isArray(related) ? related : []).forEach(push);
        if (out.length >= max) return out.slice(0, max);

        const catSlug = String(
            (article && article.categories && article.categories.slug) ||
                (article && article.category_slug) ||
                ''
        ).trim();
        if (
            !catSlug ||
            !global.API ||
            typeof global.API.getAllArticles !== 'function'
        ) {
            return out.slice(0, max);
        }

        try {
            const all = await global.API.getAllArticles();
            (Array.isArray(all) ? all : []).forEach((item) => {
                if (out.length >= max) return;
                const itemCat = String(
                    (item && item.categories && item.categories.slug) ||
                        (item && item.category_slug) ||
                        ''
                ).trim();
                if (itemCat !== catSlug) return;
                push(item);
            });
        } catch (err) {
            console.error('[Iara] Fallback de categoria:', err);
        }

        return out.slice(0, max);
    }


    /* ── Typewriter (cadência do bloco Resumo por IA) ─────────────────────── */

    function createTypewriter() {
        let typeTimer = null;
        let typeToken = 0;

        const clearTypeTimer = () => {
            if (typeTimer) {
                clearTimeout(typeTimer);
                typeTimer = null;
            }
        };

        const isTextControl = (el) =>
            Boolean(el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT'));

        const stop = ({ reset, el } = {}) => {
            typeToken += 1;
            clearTypeTimer();
            if (reset && el) {
                if (isTextControl(el)) el.value = '';
                else el.textContent = '';
            }
        };

        const renderTyped = (el, visible, showCaret) => {
            if (isTextControl(el)) {
                el.value = visible;
                return;
            }
            el.textContent = '';
            el.appendChild(document.createTextNode(visible));
            if (showCaret) {
                const caret = document.createElement('span');
                caret.className = 'iara-caret-blink';
                caret.setAttribute('aria-hidden', 'true');
                el.appendChild(caret);
            }
        };

        const typeInto = (el, text, { onTick, onDone, stepMs, holdMs } = {}) =>
            new Promise((resolve) => {
                const full = String(text || '');
                stop({ reset: false });
                const token = ++typeToken;

                const finish = () => {
                    if (token !== typeToken) return;
                    renderTyped(el, full, false);
                    if (typeof onDone === 'function') onDone();
                    resolve();
                };

                if (!full) {
                    finish();
                    return;
                }

                if (prefersReducedMotion()) {
                    renderTyped(el, full, false);
                    if (typeof onTick === 'function') onTick();
                    if (typeof onDone === 'function') onDone();
                    resolve();
                    return;
                }

                /* stepMs/holdMs opcionais: mesma animação/caret, só cadência. */
                const step =
                    typeof stepMs === 'number' && Number.isFinite(stepMs)
                        ? Math.max(12, stepMs)
                        : Math.max(
                              12,
                              Math.min(
                                  TYPE_BASE_STEP,
                                  Math.floor(TYPE_MAX_DURATION / Math.max(full.length, 1))
                              )
                          );
                const hold =
                    typeof holdMs === 'number' && Number.isFinite(holdMs)
                        ? Math.max(0, holdMs)
                        : 700;

                let i = 0;
                renderTyped(el, '', true);
                if (typeof onTick === 'function') onTick();

                const tick = () => {
                    if (token !== typeToken) return;
                    i += 1;
                    const done = i >= full.length;
                    /* Caret permanece até o hold final. */
                    renderTyped(el, full.slice(0, i), true);
                    if (typeof onTick === 'function') onTick();
                    if (done) {
                        typeTimer = setTimeout(() => {
                            if (token !== typeToken) return;
                            finish();
                        }, hold);
                        return;
                    }
                    typeTimer = setTimeout(tick, step);
                };

                typeTimer = setTimeout(tick, step);
            });

        return { typeInto, stop };
    }




    /* ── Orb lazy video ───────────────────────────────────────────────────── */

    function initOrbVideos(root) {
        if (!root) return () => {};

        root.querySelectorAll('video.iara-orb__video').forEach((video) => {
            try {
                video.disablePictureInPicture = true;
            } catch (_) { /* ignore */ }
            try {
                video.disableRemotePlayback = true;
            } catch (_) { /* ignore */ }
        });

        if (prefersReducedMotion()) return () => {};

        const cleanups = [];
        const videos = root.querySelectorAll('video.iara-orb__video[data-orb-lazy]');
        videos.forEach((video) => {
            const onEnterPip = () => {
                if (
                    document.pictureInPictureElement === video &&
                    typeof document.exitPictureInPicture === 'function'
                ) {
                    document.exitPictureInPicture().catch(() => {});
                }
            };
            video.addEventListener('enterpictureinpicture', onEnterPip);
            cleanups.push(() => {
                video.removeEventListener('enterpictureinpicture', onEnterPip);
                if (
                    document.pictureInPictureElement === video &&
                    typeof document.exitPictureInPicture === 'function'
                ) {
                    document.exitPictureInPicture().catch(() => {});
                }
                try { video.pause(); } catch (_) { /* ignore */ }
            });

            const sources = Array.from(video.querySelectorAll('source[data-src]'));
            if (!sources.length) return;

            let loaded = false;

            const ensureSources = () => {
                if (loaded) return;
                loaded = true;
                sources.forEach((source) => {
                    const src = source.getAttribute('data-src');
                    if (src) source.setAttribute('src', src);
                });
                video.load();
            };

            const tryPlay = () => {
                ensureSources();
                if (document.visibilityState === 'hidden') {
                    video.pause();
                    return;
                }
                const playPromise = video.play();
                if (playPromise && typeof playPromise.catch === 'function') {
                    playPromise.catch(() => { });
                }
            };

            const onVisibility = () => {
                if (!loaded) return;
                if (document.visibilityState === 'hidden') {
                    // Não pausar o vídeo se o player de artigo estiver ativo —
                    // o pause no vídeo pode desassociar o MediaSession do <audio>
                    if (global.__iaraActiveFileController) return;
                    video.pause();
                } else {
                    if (global.__iaraActiveFileController) return;
                    tryPlay();
                }
            };
            document.addEventListener('visibilitychange', onVisibility);
            cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));

            if (!('IntersectionObserver' in global)) {
                tryPlay();
                return;
            }

            const io = new IntersectionObserver(
                (entries) => {
                    entries.forEach((entry) => {
                        if (entry.isIntersecting) tryPlay();
                        else if (loaded) video.pause();
                    });
                },
                { rootMargin: '80px', threshold: 0.01 }
            );
            io.observe(video);
            cleanups.push(() => io.disconnect());
        });

        return () => {
            cleanups.forEach((fn) => {
                try { fn(); } catch (_) { /* ignore */ }
            });
        };
    }

    function orbMarkup(sizeClass) {
        const mp4 = assetPath('assets/video/orb-animation.mp4?v=20261215restore1');
        const poster = assetPath('assets/video/orb-animation-poster.jpg?v=20261215restore1');
        return `
<div class="iara-orb ${sizeClass || ''}" aria-hidden="true">
  <video
    class="iara-orb__video"
    muted
    loop
    playsinline
    webkit-playsinline
    disablepictureinpicture
    disableremoteplayback
    x-webkit-airplay="deny"
    controlslist="nodownload noplaybackrate noremoteplayback"
    tabindex="-1"
    preload="none"
    poster="${escapeHtml(poster)}"
    data-orb-lazy="true">
    <source data-src="${escapeHtml(mp4)}" type="video/mp4">
  </video>
</div>`;
    }

    /* ── Action registry ──────────────────────────────────────────────────── */

    function buildActions(ctx) {
        return {
            summarize: {
                id: 'summarize',
                label: 'Resumir notícia',
                available: () => Boolean(ctx.summary),
                run: null /* bound per instance */
            },
            details: {
                id: 'details',
                label: 'Saiba mais',
                available: () => Boolean(ctx.title),
                run: null /* bound per instance */
            },
            related: {
                id: 'related',
                label: 'Artigos relacionados',
                available: () => Boolean(ctx.slug),
                run: null /* bound per instance */
            },
            advertising: {
                id: 'advertising',
                label: ADVERTISING_OPTION_TITLE,
                available: () => true,
                run: null /* bound per instance */
            }
        };
    }

    /* ── Instance ─────────────────────────────────────────────────────────── */

    function makeSyncElement(els) {
        const validEls = els.filter(Boolean);
        if (!validEls.length) return null;
        return new Proxy(validEls[0], {
            set(target, prop, value) {
                validEls.forEach(el => {
                    if (prop === 'onclick' && typeof value === 'function') {
                        el.onclick = value;
                    } else {
                        el[prop] = value;
                    }
                });
                return true;
            },
            get(target, prop) {
                if (prop === 'addEventListener') {
                    return (type, listener, options) => {
                        validEls.forEach(el => el.addEventListener(type, listener, options));
                    };
                }
                if (prop === 'contains') {
                    return (node) => validEls.some(el => el.contains(node));
                }
                if (prop === 'setAttribute') {
                    return (name, val) => {
                        validEls.forEach(el => el.setAttribute(name, val));
                    };
                }
                if (prop === 'classList') {
                    return {
                        add: (...args) => validEls.forEach(el => el.classList.add(...args)),
                        remove: (...args) => validEls.forEach(el => el.classList.remove(...args)),
                        toggle: (...args) => validEls.forEach(el => el.classList.toggle(...args))
                    };
                }
                if (prop === 'dataset') {
                    return new Proxy(target.dataset, {
                        set(dsTarget, dsProp, dsValue) {
                            validEls.forEach(el => el.dataset[dsProp] = dsValue);
                            return true;
                        },
                        get(dsTarget, dsProp) {
                            return dsTarget[dsProp];
                        }
                    });
                }
                if (prop === 'style') {
                    return new Proxy(target.style, {
                        set(styleTarget, styleProp, styleValue) {
                            validEls.forEach(el => el.style[styleProp] = styleValue);
                            return true;
                        },
                        get(styleTarget, styleProp) {
                            const val = styleTarget[styleProp];
                            return typeof val === 'function' ? val.bind(styleTarget) : val;
                        }
                    });
                }
                const val = target[prop];
                return typeof val === 'function' ? val.bind(target) : val;
            }
        });
    }

    function createIara(options) {
        const ctx = {
            summary: String(options.summary || '').trim(),
            title: String(options.title || '').trim(),
            slug: String(options.slug || '').trim(),
            category: String(options.category || '').trim(),
            author: String(options.author || '').trim(),
            publishedAt: String(options.publishedAt || '').trim(),
            readingTime: String(options.readingTime || '').trim(),
            sources: (Array.isArray(options.sources) ? options.sources : [])
                .map((source) => ({
                    name: String((source && source.name) || '').trim(),
                    url: String((source && source.url) || '').trim()
                }))
                .filter((source) => source.name || source.url),
            articleId: options.articleId || options.slug || '',
            audioSummaryUrl: String(options.audioSummaryUrl || '').trim(),
            audioStatus: String(options.audioStatus || '').trim()
        };

        if (!ctx.summary) return null;

        unmount();

        const typewriter = createTypewriter();
        let open = false;
        let greeted = false;
        let flowBusy = false;
        let composerLocked = false;
        let composerSeedReady = false;
        let composerSeedToken = 0;
        let composerMode = 'seed'; /* 'seed' | 'locked' | 'advertising' */
        let advertisingSubmitting = false;
        let commercialFlowStartedAt = 0;
        let advertisingCancelRow = null;
        let advertisingAbortCtrl = null;
        let chatSessionToken = 0;
        let keyboardOpen = false;
        let keyboardRafId = 0;
        let keyboardBlurTimer = null;
        let lastKbTop = null;
        let lastKbHeight = null;
        let lastViewportWidth = Math.round(
            (global.visualViewport && global.visualViewport.width) || global.innerWidth || 0
        );
        let baselineViewportHeight = Math.max(
            Math.round((global.visualViewport && global.visualViewport.height) || 0),
            Math.round(global.innerHeight || 0)
        );
        let speech = null;

        const root = document.createElement('div');
        root.id = ROOT_ID;
        root.className = 'iara fixed-bottom';
        root.innerHTML = `
<div class="iara-launcher-row">
  <button type="button" class="iara-launcher" aria-expanded="false" aria-label="Abrir chat com Iara">
    <span class="iara-launcher__hit" aria-hidden="true"></span>
    ${orbMarkup('iara-orb--launcher')}
  </button>
  <div class="iara-launcher-tip" hidden role="status" aria-live="polite"></div>
</div>
<div class="iara-dock">
  <div class="iara-audio-player is-paused" id="iara-audio-player" aria-label="Player de Áudio">
    
    <!-- MODO MINI -->
    <div class="iara-player-mini" id="iara-player-mini">
      <img src="" class="iara-player-mini__bg-cover" id="iara-player-bg-cover-mini" alt="" aria-hidden="true">

      <div class="iara-player-mini__progress">
        <div class="iara-player-mini__progress-track" id="iara-player-progress-track-mini">
          <div class="iara-player-mini__progress-fill" id="iara-player-progress-fill-mini"></div>
        </div>
      </div>
      
      <div class="iara-player-mini__body">
        <button type="button" class="iara-player-mini__expand-btn" aria-label="Expandir"><i class="ph ph-caret-up"></i></button>
        
        <div class="iara-player-mini__top">
          <div class="iara-player-mini__time-display" id="iara-player-time-display-mini">
            <span id="iara-player-time-current-mini">0:00</span>
            <span id="iara-player-time-remaining-mini">-0:00</span>
          </div>
          <div class="iara-player-mini__info">
            <div class="iara-player-mini__title" id="iara-player-title-mini"></div>
            <div class="iara-player-mini__author" id="iara-player-author-mini"></div>
          </div>
          <div class="iara-player-mini__controls">
            <button type="button" class="iara-player-mini__play-circle" id="iara-player-play-mini" aria-label="Reproduzir"><i class="ph-fill ph-play-circle"></i></button>
          </div>
        </div>
      </div>
    </div>

    <!-- MODO EXPANDIDO -->
    <div class="iara-player-expanded__ambient-bg" id="iara-player-ambient-bg"></div>
    <div class="iara-player-expanded" id="iara-player-expanded">
      <button type="button" class="iara-player-expanded__collapse-btn" id="iara-player-collapse" aria-label="Recolher"><i class="ph ph-caret-down"></i></button>
      
      <div class="iara-player-expanded__cover-wrapper">
        <img src="" class="iara-player-expanded__cover" id="iara-player-cover-expanded" alt="" aria-hidden="true">
      </div>
      
      <div class="iara-player-expanded__info-wrapper" style="display: flex; justify-content: space-between; align-items: flex-start; width: 100%; margin-bottom: 2rem;">
        <div class="iara-player-expanded__info" style="margin-bottom: 0; flex: 1;">
          <div class="iara-player-expanded__title-wrapper">
            <div class="iara-player-expanded__title" id="iara-player-title-expanded"></div>
          </div>
          <div class="iara-player-expanded__author" id="iara-player-author-expanded"></div>
        </div>
      </div>
      
      <div class="iara-player-expanded__progress-section">
        <div class="iara-player-expanded__progress-track" id="iara-player-progress-track-expanded">
          <div class="iara-player-expanded__progress-fill" id="iara-player-progress-fill-expanded"></div>
        </div>
        <div class="iara-player-expanded__time-row">
          <span id="iara-player-time-current-expanded">0:00</span>
          <span id="iara-player-time-remaining-expanded">-0:00</span>
        </div>
      </div>
      
      <div class="iara-player-expanded__main-controls">
        <button type="button" class="iara-player-expanded__btn iara-player-expanded__btn--seek" id="iara-player-seek-back" aria-label="Voltar 10 segundos"><i class="ph-fill ph-arrow-counter-clockwise"></i><span class="seek-label">-10s</span></button>
        <button type="button" class="iara-player-expanded__btn iara-player-expanded__btn--skip" id="iara-player-prev" aria-label="Artigo anterior" disabled><i class="ph-fill ph-skip-back"></i></button>
        <button type="button" class="iara-player-expanded__btn iara-player-expanded__btn--play" id="iara-player-play-expanded" aria-label="Reproduzir"><i class="ph-fill ph-play-circle"></i></button>
        <button type="button" class="iara-player-expanded__btn iara-player-expanded__btn--skip" id="iara-player-next" aria-label="Próximo artigo" disabled><i class="ph-fill ph-skip-forward"></i></button>
        <button type="button" class="iara-player-expanded__btn iara-player-expanded__btn--seek" id="iara-player-seek-forward" aria-label="Avançar 10 segundos"><i class="ph-fill ph-arrow-clockwise"></i><span class="seek-label">+10s</span></button>
      </div>

      <div class="iara-player-expanded__bottom-row">
        <div class="iara-player-expanded__bottom-controls">
          <div class="dropdown dropup">
            <button type="button" class="iara-speed-btn" id="iara-speed-control" aria-label="Velocidade de reprodução" data-bs-toggle="dropdown" aria-expanded="false">1.0x <i class="ph ph-caret-down"></i></button>
            <ul class="dropdown-menu dropdown-menu-dark iara-speed-dropdown-menu">
              <li><button type="button" class="dropdown-item iara-speed-option" data-speed="0.75">0.75x</button></li>
              <li><button type="button" class="dropdown-item iara-speed-option active" data-speed="1.0">1.0x (Normal)</button></li>
              <li><button type="button" class="dropdown-item iara-speed-option" data-speed="1.25">1.25x</button></li>
              <li><button type="button" class="dropdown-item iara-speed-option" data-speed="1.5">1.5x</button></li>
              <li><button type="button" class="dropdown-item iara-speed-option" data-speed="2.0">2.0x</button></li>
            </ul>
          </div>
          <div class="iara-player-expanded__action-group">
            <button type="button" class="iara-player-expanded__btn iara-player-expanded__btn--favorite" id="iara-player-favorite" aria-label="Favoritar artigo" aria-pressed="false">
              <i class="ph ph-heart" id="iara-player-favorite-icon"></i>
              <span id="iara-player-favorite-count">249</span>
            </button>
            <button type="button" class="iara-player-expanded__btn iara-player-expanded__btn--share" id="iara-player-share" aria-label="Compartilhar artigo"><i class="ph ph-export"></i><span id="iara-player-share-text">Enviar</span></button>
          </div>
        </div>
      </div>

      <div class="iara-player-expanded__credits">
        Áudio gerado pela <a href="sobre-iara.html">Iara</a>, ferramenta de inteligência artificial desenvolvida e treinada pela <a href="https://alt42.com.br/" target="_blank" rel="noopener noreferrer">alt42</a> para o Qualquer Tecla. Player em versão beta · v1.0
      </div>
    </div>

  </div>
</div>
<div class="iara-panel" id="${PANEL_ID}" role="dialog" aria-modal="true" aria-labelledby="iara-panel-title" hidden>
  <header class="iara-panel__header">
    ${orbMarkup('iara-orb--avatar')}
    <div class="iara-panel__identity">
      <span class="iara-panel__name" id="iara-panel-title">Iara</span>
      <span class="iara-panel__presence"><span class="iara-panel__presence-label" data-iara-presence>Online</span><span class="iara-panel__presence-dots" aria-hidden="true"></span></span>
    </div>
    <button type="button" class="iara-panel__close" aria-label="Fechar chat">
      <i class="ph ph-x" aria-hidden="true"></i>
    </button>
  </header>
  <div class="iara-panel__messages" data-iara-messages tabindex="0"></div>
  <p class="iara-panel__credits">
    Respostas geradas pela <a href="sobre-iara.html">Iara</a>
  </p>
  <footer class="iara-panel__footer">
    <form class="iara-composer" data-iara-composer>
      <input
        type="text"
        name="website"
        class="visually-hidden"
        tabindex="-1"
        autocomplete="off"
        aria-hidden="true"
        data-iara-honeypot
      />
      <textarea
        class="iara-composer__input"
        data-iara-input-surface
        data-iara-input
        rows="1"
        readonly
        aria-readonly="true"
        aria-label="Mensagem para Iara"
        placeholder=""
        maxlength="${ADVERTISING_MAX_LENGTH}"
      ></textarea>
      <button type="submit" class="iara-composer__send" data-iara-send aria-label="Enviar mensagem">
        <i class="ph ph-arrow-up" aria-hidden="true"></i>
      </button>
    </form>
  </footer>
</div>`;

        document.body.appendChild(root);

        if (global.SiteScrollbar && typeof global.SiteScrollbar.refresh === 'function') {
            global.SiteScrollbar.refresh();
        }

        const updateIaraPosition = () => {
            // Expandido precisa ocupar a viewport inteira; o translateY do mini
            // (afastamento do footer) não pode permanecer ativo nesse estado.
            if (document.body.classList.contains('iara-is-expanded')) {
                root.style.transform = 'translateY(0)';
                return;
            }
            if (keyboardOpen) {
                root.style.transform = 'none';
                return;
            }
            const footer = document.querySelector('.qt-footer-deck') || document.querySelector('#app-footer');
            if (!footer) return;
            const footerRect = footer.getBoundingClientRect();
            const windowHeight = window.innerHeight;
            if (footerRect.top < windowHeight) {
                // Mantém o mini ancorado imediatamente acima do .qt-footer-deck.
                // Limite dinâmico: sobe com o footer, mas nunca sai da viewport.
                const rootHeight = Math.max(0, root.offsetHeight || 0);
                const overlap = Math.max(0, windowHeight - footerRect.top);
                const maxLift = Math.max(0, windowHeight - rootHeight);
                const lift = Math.min(overlap, maxLift);
                root.style.transform = lift > 0 ? `translateY(-${lift}px)` : 'translateY(0)';
            } else {
                root.style.transform = 'translateY(0)';
            }
        };

        // article-listen adiciona/remove iara-is-expanded; reagir aqui evita herdar
        // o deslocamento do mini e restaura o cálculo do footer no collapse.
        let wasIaraExpanded = document.body.classList.contains('iara-is-expanded');
        const onIaraExpandedClass = () => {
            const isExpanded = document.body.classList.contains('iara-is-expanded');
            if (isExpanded === wasIaraExpanded) return;
            wasIaraExpanded = isExpanded;
            if (isExpanded) {
                root.style.transform = 'translateY(0)';
            } else {
                updateIaraPosition();
            }
        };
        const iaraExpandedObserver = new MutationObserver(onIaraExpandedClass);
        iaraExpandedObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class']
        });
        if (wasIaraExpanded) {
            root.style.transform = 'translateY(0)';
        }

        window.addEventListener('scroll', updateIaraPosition, { passive: true });
        window.addEventListener('resize', updateIaraPosition, { passive: true });
        // Initial call after a tiny delay to ensure footer is rendered
        setTimeout(updateIaraPosition, 50);

        const launcher = root.querySelector('.iara-launcher');
        const launcherTip = root.querySelector('.iara-launcher-tip');
        const panel = root.querySelector('.iara-panel');
        const messagesEl = root.querySelector('[data-iara-messages]');
        const closeBtn = root.querySelector('.iara-panel__close');
        const presenceEl = root.querySelector('.iara-panel__presence');
        const presenceLabel = root.querySelector('[data-iara-presence]');
        const composerForm = root.querySelector('[data-iara-composer]');
        const composerSurface = root.querySelector('[data-iara-input-surface]');
        const composerInput = root.querySelector('[data-iara-input]');
        const composerSend = root.querySelector('[data-iara-send]');
        const composerHoneypot = root.querySelector('[data-iara-honeypot]');

        if (panel && !panel.hasAttribute('tabindex')) {
            panel.setAttribute('tabindex', '-1');
        }

        let tipDead = false;
        let tipShowTimer = null;
        let tipHideTimer = null;

        const clearLauncherTipTimers = () => {
            if (tipShowTimer) {
                clearTimeout(tipShowTimer);
                tipShowTimer = null;
            }
            if (tipHideTimer) {
                clearTimeout(tipHideTimer);
                tipHideTimer = null;
            }
        };

        const hideLauncherTip = ({ immediate = false } = {}) => {
            clearLauncherTipTimers();
            launcher?.classList.remove('is-tip-active');
            if (!launcherTip) return;
            launcherTip.classList.remove('is-visible');
            if (immediate || prefersReducedMotion()) {
                launcherTip.hidden = true;
                launcherTip.textContent = '';
                return;
            }
            tipHideTimer = setTimeout(() => {
                tipHideTimer = null;
                if (tipDead || !launcherTip) return;
                launcherTip.hidden = true;
                launcherTip.textContent = '';
            }, LAUNCHER_TIP_FADE_MS);
        };

        const showLauncherTip = () => {
            if (tipDead || !launcherTip) return;
            clearLauncherTipTimers();
            launcher?.classList.remove('is-tip-active');
            launcherTip.textContent = LAUNCHER_TIP_TEXT;
            launcherTip.hidden = false;
            launcherTip.classList.remove('is-visible');
            requestAnimationFrame(() => {
                if (tipDead || !launcherTip) return;
                launcherTip.classList.add('is-visible');
                launcher?.classList.add('is-tip-active');
            });
            tipShowTimer = setTimeout(() => {
                tipShowTimer = null;
                if (tipDead) return;
                hideLauncherTip();
            }, LAUNCHER_TIP_SHOW_MS);
        };

        const messagesScroller = () => {
            if (
                global.SiteScrollbar &&
                typeof global.SiteScrollbar.getScroller === 'function'
            ) {
                return global.SiteScrollbar.getScroller(messagesEl) || messagesEl;
            }
            return messagesEl;
        };

        const setPresence = (label, { recording = false } = {}) => {
            if (presenceLabel) presenceLabel.textContent = label;
            if (presenceEl) {
                presenceEl.classList.toggle('is-recording', Boolean(recording));
                presenceEl.setAttribute('aria-live', recording ? 'polite' : 'off');
            }
        };

        const cleanupOrbVideos = initOrbVideos(root) || (() => {});

        const nearBottom = () => {
            const el = messagesScroller();
            const threshold = 100;
            return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
        };

        const scrollToLatest = (force) => {
            if (!force && !nearBottom()) return;
            const el = messagesScroller();
            el.scrollTop = el.scrollHeight;
        };

        const appendRow = (className) => {
            const row = document.createElement('div');
            row.className = `iara-msg ${className || ''}`.trim();
            // SimpleScrollbar envolve o host; mensagens devem ir no .ss-content,
            // senão ficam após o .ss-wrapper (height:100%) e caem na base do painel.
            messagesScroller().appendChild(row);
            scrollToLatest(true);
            return row;
        };

        const isMobileViewport = () => {
            if (!global.matchMedia) return false;
            return Boolean(
                global.matchMedia('(max-width: 767.98px)').matches ||
                    global.matchMedia('(pointer: coarse)').matches
            );
        };

        const isComposerFocused = () =>
            Boolean(composerInput && document.activeElement === composerInput);

        const resizeComposerInput = () => {
            if (!composerInput) return;
            if (composerMode !== 'advertising' || !String(composerInput.value || '').length) {
                composerInput.style.height = '';
                return;
            }
            composerInput.style.height = 'auto';
            let maxH = 104;
            if (keyboardOpen && lastKbHeight) {
                maxH = Math.max(44, Math.min(104, Math.floor(lastKbHeight * 0.28)));
            }
            const nextHeight = Math.min(composerInput.scrollHeight || 0, maxH);
            composerInput.style.height = nextHeight > 0 ? `${nextHeight}px` : '';
            if (keyboardOpen) {
                if (global.SiteScrollbar && typeof global.SiteScrollbar.refresh === 'function') {
                    global.SiteScrollbar.refresh();
                }
                scrollToLatest(false);
            }
        };

        const clearKeyboardLayout = ({ restorePosition = true } = {}) => {
            if (!keyboardOpen && lastKbTop === null && lastKbHeight === null) return;
            keyboardOpen = false;
            lastKbTop = null;
            lastKbHeight = null;
            root.classList.remove('is-keyboard-open');
            root.style.removeProperty('--iara-kb-top');
            root.style.removeProperty('--iara-kb-height');
            if (restorePosition) {
                updateIaraPosition();
            }
            resizeComposerInput();
            if (global.SiteScrollbar && typeof global.SiteScrollbar.refresh === 'function') {
                global.SiteScrollbar.refresh();
            }
        };

        const syncKeyboardViewport = () => {
            const vv = global.visualViewport || null;
            const vvWidth = Math.round((vv && vv.width) || global.innerWidth || 0);
            const vvHeight = Math.round((vv && vv.height) || global.innerHeight || 0);
            const vvTop = Math.max(0, Math.round((vv && vv.offsetTop) || 0));
            const layoutHeight = Math.max(
                Math.round(global.innerHeight || 0),
                Math.round((document.documentElement && document.documentElement.clientHeight) || 0)
            );

            if (Math.abs(vvWidth - lastViewportWidth) > 40) {
                lastViewportWidth = vvWidth;
                baselineViewportHeight = Math.max(vvHeight, layoutHeight);
            }

            if (
                !open ||
                !isMobileViewport() ||
                document.body.classList.contains('iara-is-expanded')
            ) {
                if (!isComposerFocused() && vvHeight >= baselineViewportHeight) {
                    baselineViewportHeight = Math.max(baselineViewportHeight, vvHeight, layoutHeight);
                }
                clearKeyboardLayout({
                    restorePosition: !document.body.classList.contains('iara-is-expanded')
                });
                return;
            }

            const focused = isComposerFocused();
            if (!focused && vvHeight >= baselineViewportHeight) {
                baselineViewportHeight = Math.max(baselineViewportHeight, vvHeight, layoutHeight);
            }

            // Cobre tanto resizes-visual (iOS Safari / Chrome) quanto resizes-content (Android Chrome).
            const heightDrop = Math.max(
                layoutHeight - vvHeight,
                baselineViewportHeight - vvHeight
            );
            const detected =
                (focused && heightDrop >= 80) ||
                heightDrop >= 120 ||
                (focused && vvHeight > 0 && vvHeight <= 420);

            if (!detected) {
                baselineViewportHeight = Math.max(baselineViewportHeight, vvHeight, layoutHeight);
                clearKeyboardLayout({ restorePosition: true });
                return;
            }

            const wasOpen = keyboardOpen;
            const topGap = 8;
            const bottomGap = 8;
            const availableHeight = Math.max(160, vvHeight - topGap - bottomGap);
            const targetHeight = Math.min(400, availableHeight);
            const targetTop = Math.max(vvTop + topGap, vvTop + vvHeight - bottomGap - targetHeight);

            keyboardOpen = true;
            root.style.transform = 'none';
            root.classList.add('is-keyboard-open');

            if (targetTop !== lastKbTop || targetHeight !== lastKbHeight) {
                lastKbTop = targetTop;
                lastKbHeight = targetHeight;
                root.style.setProperty('--iara-kb-top', `${targetTop}px`);
                root.style.setProperty('--iara-kb-height', `${targetHeight}px`);
                resizeComposerInput();
                if (global.SiteScrollbar && typeof global.SiteScrollbar.refresh === 'function') {
                    global.SiteScrollbar.refresh();
                }
                if (!wasOpen || nearBottom()) {
                    scrollToLatest(true);
                }
            }
        };

        const scheduleViewportSync = () => {
            if (typeof global.requestAnimationFrame !== 'function') {
                syncKeyboardViewport();
                return;
            }
            if (keyboardRafId) return;
            keyboardRafId = global.requestAnimationFrame(() => {
                keyboardRafId = 0;
                syncKeyboardViewport();
            });
        };

        const onComposerFocus = () => {
            if (keyboardBlurTimer) {
                clearTimeout(keyboardBlurTimer);
                keyboardBlurTimer = null;
            }
            scheduleViewportSync();
        };

        const onComposerBlur = () => {
            if (keyboardBlurTimer) {
                clearTimeout(keyboardBlurTimer);
                keyboardBlurTimer = null;
            }
            scheduleViewportSync();
            // Cobre o fechamento animado do teclado virtual no iOS Safari.
            keyboardBlurTimer = setTimeout(() => {
                keyboardBlurTimer = null;
                scheduleViewportSync();
            }, 140);
        };

        const onOrientationChange = () => {
            baselineViewportHeight = 0;
            lastViewportWidth = 0;
            scheduleViewportSync();
        };

        const syncComposerSendState = () => {
            if (!composerSend) return;
            if (composerMode === 'advertising') {
                composerSend.disabled =
                    advertisingSubmitting || !String(composerInput?.value || '').trim();
                return;
            }
            if (composerMode === 'seed') {
                composerSend.disabled = composerLocked || !composerSeedReady;
                return;
            }
            composerSend.disabled = true;
        };

        const resetComposerSurface = () => {
            if (composerSurface && composerSurface !== composerInput) {
                composerSurface.replaceChildren();
            }
            if (composerInput) {
                composerInput.value = '';
                composerInput.style.height = '';
            }
            if (composerHoneypot) composerHoneypot.value = '';
            composerSeedReady = false;
        };

        const setComposerSessionLocked = (locked) => {
            composerLocked = locked;
            if (composerForm) {
                composerForm.classList.toggle('is-disabled', locked);
            }
            if (composerInput && composerMode !== 'advertising') {
                composerInput.readOnly = true;
                composerInput.setAttribute('aria-readonly', 'true');
            }
            syncComposerSendState();
        };

        const disableAdvertisingCancelChip = () => {
            if (!advertisingCancelRow) return;
            advertisingCancelRow.querySelectorAll('.iara-chip').forEach((el) => {
                el.disabled = true;
            });
            advertisingCancelRow = null;
        };

        const enterAdvertisingMode = () => {
            composerMode = 'advertising';
            advertisingSubmitting = false;
            commercialFlowStartedAt = Date.now();
            composerLocked = false;
            if (composerForm) {
                composerForm.classList.remove('is-disabled');
                composerForm.classList.add('is-interactive');
            }
            if (composerInput) {
                composerInput.readOnly = false;
                composerInput.disabled = false;
                composerInput.setAttribute('aria-readonly', 'false');
                composerInput.placeholder = ADVERTISING_COMPOSER_PLACEHOLDER;
                composerInput.setAttribute(
                    'aria-label',
                    'Descreva sua proposta de publicidade ou parceria'
                );
            }
            resizeComposerInput();
            syncComposerSendState();
            composerInput?.focus({ preventScroll: true });
            scheduleViewportSync();
        };

        const exitAdvertisingMode = ({
            clearValue = true,
            disableCancel = true,
            nextMode = 'locked'
        } = {}) => {
            if (disableCancel) disableAdvertisingCancelChip();
            advertisingSubmitting = false;
            commercialFlowStartedAt = 0;
            composerMode = nextMode;
            if (composerForm) {
                composerForm.classList.remove('is-interactive');
            }
            if (composerInput) {
                composerInput.placeholder = DEFAULT_COMPOSER_PLACEHOLDER;
                composerInput.setAttribute('aria-label', 'Mensagem para Iara');
                composerInput.readOnly = true;
                composerInput.setAttribute('aria-readonly', 'true');
                if (clearValue) {
                    composerInput.value = '';
                    composerInput.style.height = '';
                }
            }
            if (composerHoneypot && clearValue) composerHoneypot.value = '';
            clearKeyboardLayout({
                restorePosition: !document.body.classList.contains('iara-is-expanded')
            });
            if (nextMode === 'locked') {
                setComposerSessionLocked(true);
            } else {
                setComposerSessionLocked(false);
                syncComposerSendState();
            }
        };

        const waitForPanelReveal = () =>
            new Promise((resolve) => {
                if (!panel || prefersReducedMotion()) {
                    resolve();
                    return;
                }
                /* Começa no meio do fade (~0.32s) — acompanha a abertura sem “travar” no fim. */
                setTimeout(resolve, 160);
            });

        const playComposerSeed = async () => {
            const token = ++composerSeedToken;
            resetComposerSurface();
            setComposerSessionLocked(false);
            if (composerSend) composerSend.disabled = true;
            if (!composerSurface) return;

            await waitForPanelReveal();
            if (token !== composerSeedToken || !open || greeted) return;

            /* Cadência próxima da digitação natural — suave, sem pausas longas entre letras. */
            await typewriter.typeInto(composerSurface, COMPOSER_SEED_TEXT, {
                stepMs: 72,
                holdMs: 280
            });

            if (token !== composerSeedToken || !open || greeted) return;

            if (composerInput) composerInput.value = COMPOSER_SEED_TEXT;
            composerSeedReady = true;
            if (composerSend) {
                composerSend.disabled = false;
                composerSend.focus({ preventScroll: true });
            }
        };

        const appendUserMessage = (text) => {
            const row = appendRow('iara-msg--user');
            const body = document.createElement('div');
            body.className = 'iara-msg__text';
            body.textContent = text;
            row.appendChild(body);
            scrollToLatest(true);
            return row;
        };

        const say = async (text) => {
            const row = appendRow('iara-msg--assistant');
            const body = document.createElement('div');
            body.className = 'iara-msg__text';
            row.appendChild(body);
            await typewriter.typeInto(body, text, {
                onTick: () => scrollToLatest(false)
            });
            scrollToLatest(true);
            return row;
        };

        const showLoading = () => {
            const row = appendRow('iara-msg--loading');
            row.innerHTML = `<img class="iara-msg__loader" src="${escapeHtml(
                assetPath('assets/img/load-more-loader.svg?v=20261209mustard5')
            )}" alt="" width="15" height="15" decoding="async" aria-hidden="true" /><span class="visually-hidden">Iara está pensando</span>`;
            scrollToLatest(true);
            return row;
        };

        const addActions = (items, { onPick } = {}) => {
            const row = appendRow('iara-msg--actions');
            const group = document.createElement('div');
            group.className = 'iara-actions';
            group.setAttribute('role', 'group');
            items.forEach((item) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'btn btn-outline-gold iara-chip';
                btn.textContent = item.label;
                btn.dataset.actionId = item.id;
                btn.addEventListener('click', () => {
                    if (btn.disabled) return;
                    group.querySelectorAll('.iara-chip').forEach((el) => {
                        el.disabled = true;
                        el.classList.toggle('is-selected', el === btn);
                    });
                    if (typeof onPick === 'function') onPick(item, btn);
                });
                group.appendChild(btn);
            });
            row.appendChild(group);
            scrollToLatest(true);
            return row;
        };

        const addSummaryCard = async (summaryText) => {
            const row = appendRow('iara-msg--summary');
            const card = document.createElement('div');
            card.className = 'iara-summary-card';
            const textEl = document.createElement('p');
            textEl.className = 'iara-summary-card__text';
            card.appendChild(textEl);
            row.appendChild(card);
            await typewriter.typeInto(textEl, summaryText, {
                onTick: () => scrollToLatest(false)
            });
            scrollToLatest(true);
            return { row, card, textEl };
        };

        const safeVoiceSeconds = (value) => {
            const n = Number(value);
            return Number.isFinite(n) && n >= 0 ? n : 0;
        };

        const formatVoiceTime = (seconds) => {
            const total = Math.max(0, Math.floor(safeVoiceSeconds(seconds)));
            const m = Math.floor(total / 60);
            const s = total % 60;
            return `${m}:${String(s).padStart(2, '0')}`;
        };

        const buildWaveBars = (count = 32) => {
            const bars = [];
            for (let i = 0; i < count; i += 1) {
                const wave =
                    0.28 +
                    0.55 * Math.abs(Math.sin(i * 0.55)) +
                    0.2 * Math.abs(Math.sin(i * 1.37 + 0.4));
                const h = Math.max(18, Math.min(100, Math.round(wave * 100)));
                bars.push(`<i style="--iara-bar:${h}%"></i>`);
            }
            return bars.join('');
        };

        const resolveIaraAvatar = () => assetPath('assets/img/brand/iara-avatar.svg');

        const mountVoiceBubble = () => {
            if (speech && typeof speech.stop === 'function') speech.stop();

            const row = appendRow('iara-msg--voice');
            const bubble = document.createElement('div');
            bubble.className = 'iara-voice';
            bubble.setAttribute('role', 'group');
            bubble.setAttribute('aria-label', 'Áudio do resumo');

            const now = new Date();
            const stamp = now.toLocaleTimeString('pt-BR', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            });

            bubble.innerHTML = `
                <button type="button" class="iara-voice__play" aria-pressed="false" aria-label="Ouvir o resumo" data-iara-voice-play>
                  <i class="ph-fill ph-play" aria-hidden="true" data-iara-speak-icon></i>
                </button>
                <button type="button" class="iara-voice__wave" aria-label="Progresso do áudio" data-iara-wave>
                  <span class="iara-voice__bars" aria-hidden="true">${buildWaveBars()}</span>
                  <span class="iara-voice__progress" data-iara-progress aria-hidden="true"></span>
                  <span class="iara-voice__knob" data-iara-knob aria-hidden="true"></span>
                </button>
                <div class="iara-voice__meta">
                  <span class="iara-voice__time" data-iara-time>0:00</span>
                  <span class="iara-voice__stamp">
                    <time datetime="${escapeHtml(now.toISOString())}">${escapeHtml(stamp)}</time>
                  </span>
                </div>
                <div class="iara-voice__avatar" aria-hidden="true">
                  <img src="${escapeHtml(resolveIaraAvatar())}" alt="" width="44" height="44" decoding="async">
                  <i class="ph-fill ph-microphone iara-voice__mic" aria-hidden="true"></i>
                </div>
                <button type="button" class="iara-voice__speed" data-iara-voice-speed aria-label="Velocidade 1x">
                  1x
                </button>`;

            row.appendChild(bubble);
            scrollToLatest(true);

            const playBtn = bubble.querySelector('[data-iara-voice-play]');
            const icon = bubble.querySelector('[data-iara-speak-icon]');
            const timeEl = bubble.querySelector('[data-iara-time]');
            const progressEl = bubble.querySelector('[data-iara-progress]');
            const knobEl = bubble.querySelector('[data-iara-knob]');
            const waveEl = bubble.querySelector('[data-iara-wave]');
            const barEls = Array.from(bubble.querySelectorAll('.iara-voice__bars i'));
            const speedBtn = bubble.querySelector('[data-iara-voice-speed]');

            const VOICE_SPEEDS = [1, 1.5, 2];
            let speedIdx = 0;

            const formatVoiceSpeed = (rate) => {
                const n = Number(rate) || 1;
                if (Number.isInteger(n)) return `${n}x`;
                return `${String(n).replace('.', ',')}x`;
            };

            let durationSec = 0;
            let currentSec = 0;
            const speechEstimate = Math.max(
                8,
                Math.round(String(ctx.summary || '').replace(/\s+/g, ' ').trim().length / 13)
            );

            const renderProgress = (current, duration, playing) => {
                currentSec = safeVoiceSeconds(current);
                const nextDur = safeVoiceSeconds(duration);
                if (nextDur > 0) durationSec = nextDur;
                const ratio =
                    durationSec > 0 ? Math.max(0, Math.min(1, currentSec / durationSec)) : 0;
                const pct = `${(ratio * 100).toFixed(2)}%`;
                if (waveEl) waveEl.style.setProperty('--iara-voice-ratio', ratio.toFixed(4));
                if (progressEl) progressEl.style.width = pct;
                for (let i = 0; i < barEls.length; i += 1) {
                    const barPos = (i + 0.5) / barEls.length;
                    barEls[i].classList.toggle('is-played', ratio > 0 && barPos <= ratio);
                }
                if (timeEl) {
                    if (playing || currentSec > 0) {
                        timeEl.textContent = formatVoiceTime(currentSec);
                    } else {
                        timeEl.textContent = formatVoiceTime(
                            durationSec > 0 ? durationSec : speechEstimate
                        );
                    }
                }
            };

            const sync = (speaking) => {
                playBtn.setAttribute('aria-pressed', speaking ? 'true' : 'false');
                playBtn.setAttribute(
                    'aria-label',
                    speaking ? 'Pausar a leitura' : 'Ouvir o resumo'
                );
                if (icon) {
                    icon.className = speaking ? 'ph-fill ph-pause' : 'ph-fill ph-play';
                }
                bubble.classList.toggle('is-playing', speaking);
            };

            const canFile = Boolean(ctx.audioSummaryUrl);
            let fileCtrlRef = null;

            if (
                canFile &&
                global.ArticleListen &&
                typeof global.ArticleListen.createSummaryAudioController === 'function'
            ) {
                const fileCtrl = global.ArticleListen.createSummaryAudioController(
                    ctx.audioSummaryUrl,
                    sync,
                    {
                        onProgress: ({ current, duration, playing }) => {
                            renderProgress(current, duration, playing);
                        }
                    }
                );
                fileCtrlRef = fileCtrl;

                const applyVoiceSpeed = () => {
                    const rate = VOICE_SPEEDS[speedIdx] || 1;
                    if (typeof fileCtrl.setPlaybackRate === 'function') {
                        fileCtrl.setPlaybackRate(rate);
                    }
                    if (speedBtn) {
                        const label = formatVoiceSpeed(rate);
                        speedBtn.textContent = label;
                        speedBtn.setAttribute('aria-label', `Velocidade ${label}`);
                    }
                };

                speech = {
                    mode: 'file',
                    async toggle() {
                        const ok = await fileCtrl.toggle();
                        applyVoiceSpeed();
                        return ok;
                    },
                    seek(sec) {
                        if (typeof fileCtrl.seek === 'function') {
                            return fileCtrl.seek(sec);
                        }
                        return false;
                    },
                    stop() {
                        fileCtrl.stop();
                    },
                    setPlaybackRate(rate) {
                        if (typeof fileCtrl.setPlaybackRate === 'function') {
                            fileCtrl.setPlaybackRate(rate);
                        }
                    }
                };
                if (typeof fileCtrl.preload === 'function') fileCtrl.preload();
                applyVoiceSpeed();

                speedBtn?.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    speedIdx = (speedIdx + 1) % VOICE_SPEEDS.length;
                    applyVoiceSpeed();
                });
            } else {
                row.remove();
                return null;
            }

            renderProgress(0, durationSec || speechEstimate, false);

            const resolveVoiceDuration = () => {
                if (durationSec > 0) return durationSec;
                if (fileCtrlRef && typeof fileCtrlRef.getDuration === 'function') {
                    const dur = safeVoiceSeconds(fileCtrlRef.getDuration());
                    if (dur > 0) {
                        durationSec = dur;
                        return dur;
                    }
                }
                return 0;
            };

            const seekFromClientX = (clientX, { optimistic = true } = {}) => {
                if (!speech || !waveEl) return false;
                const rect = waveEl.getBoundingClientRect();
                if (!rect.width) return false;
                const knobRadius = knobEl ? knobEl.offsetWidth / 2 : 5;
                const usableWidth = Math.max(1, rect.width - knobRadius * 2);
                const ratio = Math.max(
                    0,
                    Math.min(1, (clientX - rect.left - knobRadius) / usableWidth)
                );
                const dur = resolveVoiceDuration();
                const playing = bubble.classList.contains('is-playing');
                const uiDur = dur > 0 ? dur : speechEstimate;
                let applied = false;

                if (fileCtrlRef && typeof fileCtrlRef.seekRatio === 'function') {
                    applied = fileCtrlRef.seekRatio(ratio) === true;
                }
                if (!applied && typeof speech.seek === 'function' && dur > 0) {
                    const seekResult = speech.seek(ratio * dur);
                    applied = seekResult !== false;
                }

                if (optimistic && uiDur > 0) {
                    renderProgress(ratio * uiDur, uiDur, playing);
                }

                return applied;
            };

            playBtn.addEventListener('click', (event) => {
                event.preventDefault();
                if (!speech) return;
                const result = speech.toggle();
                if (result && typeof result.then === 'function') {
                    result.catch(() => { });
                }
            });

            let waveScrubbing = false;

            waveEl.addEventListener('pointerdown', (event) => {
                event.preventDefault();
                event.stopPropagation();
                waveScrubbing = true;
                try {
                    waveEl.setPointerCapture(event.pointerId);
                } catch (_) {
                    /* ignore */
                }
                const ok = seekFromClientX(event.clientX, { optimistic: true });
                if (!ok && resolveVoiceDuration() <= 0) {
                    playBtn.click();
                }
            });

            waveEl.addEventListener('pointermove', (event) => {
                if (!waveScrubbing) return;
                event.preventDefault();
                seekFromClientX(event.clientX, { optimistic: true });
            });

            const endWaveScrub = (event) => {
                if (!waveScrubbing) return;
                waveScrubbing = false;
                if (event && event.pointerId != null) {
                    try {
                        waveEl.releasePointerCapture(event.pointerId);
                    } catch (_) {
                        /* ignore */
                    }
                }
            };

            waveEl.addEventListener('pointerup', endWaveScrub);
            waveEl.addEventListener('pointercancel', endWaveScrub);

            return bubble;
        };

        const mountRelatedList = (items) => {
            const row = appendRow('iara-msg--related');
            const list = document.createElement('div');
            list.className = 'iara-related';
            list.setAttribute('role', 'list');

            (Array.isArray(items) ? items : []).forEach((item) => {
                const slug = String((item && item.slug) || '').trim();
                if (!slug) return;

                const title = String((item && item.title) || 'Sem título').trim();
                const catName = String(
                    (item.categories && (item.categories.name || item.categories.slug)) ||
                        item.category_slug ||
                        ''
                ).trim();
                const imgSrc = resolveMediaUrl(item.featured_image);

                const link = document.createElement('a');
                link.className = 'iara-related__item';
                link.href = articleUrl(slug);
                link.setAttribute('role', 'listitem');

                const thumb = document.createElement('span');
                thumb.className = 'iara-related__thumb' + (imgSrc ? '' : ' is-empty');
                thumb.setAttribute('aria-hidden', 'true');
                if (imgSrc) {
                    const img = document.createElement('img');
                    img.src = imgSrc;
                    img.alt = '';
                    img.width = 52;
                    img.height = 52;
                    img.loading = 'lazy';
                    img.decoding = 'async';
                    thumb.appendChild(img);
                }

                const body = document.createElement('span');
                body.className = 'iara-related__body';

                const titleEl = document.createElement('span');
                titleEl.className = 'iara-related__title';
                titleEl.textContent = title;
                body.appendChild(titleEl);

                if (catName) {
                    const meta = document.createElement('span');
                    meta.className = 'iara-related__meta';
                    meta.textContent = catName;
                    body.appendChild(meta);
                }

                link.appendChild(thumb);
                link.appendChild(body);
                list.appendChild(link);
            });

            row.appendChild(list);
            scrollToLatest(true);
            return row;
        };

        const mountArticleDetails = () => {
            const row = appendRow('iara-msg--details');
            const details = document.createElement('div');
            details.className = 'iara-details';

            const fields = [
                ['Editoria', ctx.category],
                ['Autor', ctx.author],
                ['Publicado', ctx.publishedAt],
                ['Leitura', ctx.readingTime ? `${ctx.readingTime} min` : '']
            ].filter(([, value]) => value);

            if (fields.length) {
                const list = document.createElement('dl');
                list.className = 'iara-details__list';
                fields.forEach(([label, value]) => {
                    const item = document.createElement('div');
                    item.className = 'iara-details__item';

                    const term = document.createElement('dt');
                    term.textContent = label;
                    const description = document.createElement('dd');
                    description.textContent = value;

                    item.append(term, description);
                    list.appendChild(item);
                });
                details.appendChild(list);
            }

            if (ctx.sources.length) {
                const heading = document.createElement('h4');
                heading.className = 'iara-details__sources-heading';
                heading.textContent = ctx.sources.length === 1 ? 'Fonte' : 'Fontes';
                details.appendChild(heading);

                const sources = document.createElement('ul');
                sources.className = 'iara-details__sources';
                ctx.sources.forEach((source) => {
                    const item = document.createElement('li');
                    const label = source.name || 'Fonte original';
                    let href = '';

                    if (source.url) {
                        try {
                            const parsed = new URL(source.url);
                            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                                href = parsed.href;
                            }
                        } catch (_) {
                            href = '';
                        }
                    }

                    if (href) {
                        const link = document.createElement('a');
                        link.href = href;
                        link.target = '_blank';
                        link.rel = 'noopener noreferrer';
                        link.textContent = label;
                        item.appendChild(link);
                    } else {
                        item.textContent = label;
                    }

                    sources.appendChild(item);
                });
                details.appendChild(sources);
            }

            row.appendChild(details);
            scrollToLatest(true);
            return row;
        };

        const offerBackToMenu = () => {
            addActions([{ id: 'back', label: 'Voltar' }], {
                onPick: () => {
                    presentMenu();
                }
            });
        };

        const runRelatedFlow = async () => {
            if (flowBusy) return;
            flowBusy = true;

            try {
                const loading = showLoading();
                await new Promise((r) => setTimeout(r, prefersReducedMotion() ? 120 : 700));

                let items = [];
                try {
                    if (
                        !ctx.slug ||
                        !global.API ||
                        typeof global.API.getArticleBySlug !== 'function' ||
                        typeof global.API.getRelatedArticles !== 'function'
                    ) {
                        throw new Error('Contexto ou API indisponível');
                    }

                    const article = await global.API.getArticleBySlug(ctx.slug);
                    if (!article) {
                        throw new Error('Artigo não encontrado');
                    }

                    const related = await global.API.getRelatedArticles(
                        article,
                        RELATED_LIMIT
                    );
                    items = await padRelatedWithCategory(
                        article,
                        related,
                        RELATED_LIMIT
                    );
                } catch (err) {
                    console.error('[Iara] Artigos relacionados:', err);
                    items = [];
                }

                loading.remove();

                if (items.length) {
                    await say('Aqui vão alguns artigos relacionados 👇');
                    mountRelatedList(items);
                } else {
                    await say(
                        'Não encontrei artigos relacionados o suficiente para esta matéria.'
                    );
                }

                offerBackToMenu();
            } finally {
                flowBusy = false;
            }
        };

        const runSummarizeFlow = async () => {
            if (flowBusy) return;
            flowBusy = true;

            try {
                const loading = showLoading();
                await new Promise((r) => setTimeout(r, prefersReducedMotion() ? 120 : 700));
                loading.remove();

                // Já veio de "Resumir notícia" — entrega o resumo direto, sem pedir confirmação.
                await say('Aqui está o resumo da notícia 👇');
                await addSummaryCard(ctx.summary);

                const canListen =
                    (Boolean(ctx.audioSummaryUrl) &&
                        (ctx.audioStatus === 'ready' || !ctx.audioStatus));

                if (!canListen) {
                    await say('Infelizmente, não consigo enviar áudio no momento. 😔');
                    return;
                }

                await say('Quer que eu leia o resumo para você?');

                await new Promise((resolveListen) => {
                    addActions(
                        [
                            { id: 'listen-offer', label: 'Ouvir resumo' },
                            { id: 'listen-skip', label: 'Agora não' }
                        ],
                        {
                            onPick: async (item) => {
                                try {
                                    if (item.id === 'listen-offer') {
                                        await say(
                                            'Claro! Vou ler o resumo para você e mandar um áudio. 😉'
                                        );
                                        setPresence('Gravando áudio', { recording: true });
                                        await new Promise((r) =>
                                            setTimeout(r, prefersReducedMotion() ? 1100 : 3400)
                                        );
                                        mountVoiceBubble();
                                        setPresence('Online', { recording: false });
                                    } else if (item.id === 'listen-skip') {
                                        await say(
                                            'Sem problemas! Se quiser ouvir depois, é só pedir. 😉'
                                        );
                                    }
                                } finally {
                                    setPresence('Online', { recording: false });
                                    resolveListen();
                                }
                            }
                        }
                    );
                });
            } finally {
                flowBusy = false;
            }

            offerBackToMenu();
        };

        let presentMenu = () => {};

        const abortAdvertisingRequest = () => {
            if (!advertisingAbortCtrl) return;
            try {
                advertisingAbortCtrl.abort();
            } catch (_) { /* ignore */ }
            advertisingAbortCtrl = null;
        };

        const mountAdvertisingCancelChip = () => {
            disableAdvertisingCancelChip();
            advertisingCancelRow = addActions(
                [{ id: 'advertising-cancel', label: 'Voltar' }],
                {
                    onPick: () => {
                        cancelAdvertisingFlow();
                    }
                }
            );
        };

        const cancelAdvertisingFlow = () => {
            const token = chatSessionToken;
            if (advertisingSubmitting) {
                abortAdvertisingRequest();
            }
            exitAdvertisingMode({
                clearValue: true,
                disableCancel: true,
                nextMode: 'locked'
            });
            if (flowBusy) return;
            if (token === chatSessionToken && open) presentMenu();
        };

        const runAdvertisingFlow = async () => {
            if (flowBusy) return;
            flowBusy = true;
            const token = chatSessionToken;
            try {
                await say(ADVERTISING_INTRO);
                if (token !== chatSessionToken || !open) return;
                enterAdvertisingMode();
                mountAdvertisingCancelChip();
            } finally {
                if (token === chatSessionToken) flowBusy = false;
            }
        };

        const submitAdvertisingProposal = async () => {
            if (composerMode !== 'advertising' || advertisingSubmitting || flowBusy) return;
            const rawText = String(composerInput?.value || '');
            const text = rawText.trim();
            if (!text) return;

            const token = chatSessionToken;

            if (text.length < ADVERTISING_MIN_LENGTH) {
                flowBusy = true;
                try {
                    await say(
                        `Conte um pouco mais sobre sua marca ou ideia (pelo menos ${ADVERTISING_MIN_LENGTH} caracteres) para que nossa equipe possa avaliar sua proposta.`
                    );
                } finally {
                    if (token === chatSessionToken) {
                        flowBusy = false;
                        composerInput?.focus({ preventScroll: true });
                    }
                }
                return;
            }

            const draft = rawText;
            const elapsedMs = commercialFlowStartedAt
                ? Math.max(0, Date.now() - commercialFlowStartedAt)
                : 0;
            const honeypotValue = String(composerHoneypot?.value || '');

            advertisingSubmitting = true;
            flowBusy = true;
            if (composerInput) {
                composerInput.readOnly = true;
                composerInput.setAttribute('aria-readonly', 'true');
            }
            syncComposerSendState();
            appendUserMessage(text);
            const loading = showLoading();

            const controller =
                typeof AbortController === 'function' ? new AbortController() : null;
            advertisingAbortCtrl = controller;

            let res = null;
            let data = null;
            let networkFailed = false;

            try {
                res = await fetch(ADVERTISING_API_URL, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json'
                    },
                    credentials: 'same-origin',
                    body: JSON.stringify({
                        channel: 'advertising',
                        proposal: text,
                        elapsedMs,
                        website: honeypotValue,
                        pageUrl: global.location ? global.location.href : '',
                        articleSlug: ctx.slug,
                        articleTitle: ctx.title
                    }),
                    signal: controller ? controller.signal : undefined
                });
                try {
                    data = await res.json();
                } catch (_) {
                    data = null;
                }
            } catch (err) {
                if (err && err.name === 'AbortError' && (token !== chatSessionToken || !open)) {
                    return;
                }
                networkFailed = true;
            } finally {
                if (advertisingAbortCtrl === controller) advertisingAbortCtrl = null;
            }

            if (token !== chatSessionToken || !open) return;

            loading.remove();

            try {
                if (!networkFailed && res && res.ok && data && data.ok === true) {
                    exitAdvertisingMode({
                        clearValue: true,
                        disableCancel: true,
                        nextMode: 'locked'
                    });
                    await say(ADVERTISING_SUCCESS);
                    if (token === chatSessionToken && open) offerBackToMenu();
                    return;
                }

                // Falha: mantém o fluxo comercial ativo e restaura o texto digitado.
                if (composerInput) {
                    composerInput.value = draft;
                    composerInput.readOnly = false;
                    composerInput.setAttribute('aria-readonly', 'false');
                }
                advertisingSubmitting = false;
                resizeComposerInput();
                syncComposerSendState();

                let errorMsg =
                    'Não foi possível encaminhar sua proposta no momento. Seu texto foi mantido no campo abaixo para você tentar enviar novamente.';
                if (!networkFailed && res && res.status === 429) {
                    errorMsg =
                        data && data.error
                            ? `${data.error} Seu texto foi mantido no campo abaixo.`
                            : 'Muitas tentativas em pouco tempo. Aguarde alguns instantes e tente enviar novamente. Seu texto foi mantido no campo abaixo.';
                } else if (!networkFailed && res && res.status === 400 && data && data.error) {
                    errorMsg = `${data.error} Seu texto foi mantido no campo abaixo para você ajustar e tentar novamente.`;
                }

                await say(errorMsg);
                if (token === chatSessionToken && open) {
                    mountAdvertisingCancelChip();
                    composerInput?.focus({ preventScroll: true });
                }
            } finally {
                if (token === chatSessionToken) {
                    advertisingSubmitting = false;
                    flowBusy = false;
                    syncComposerSendState();
                }
            }
        };

        const ACTIONS = buildActions(ctx);
        ACTIONS.summarize.run = runSummarizeFlow;
        ACTIONS.related.run = runRelatedFlow;
        ACTIONS.details.run = async () => {
            if (flowBusy) return;
            flowBusy = true;

            try {
                await say('Aqui estão os detalhes desta matéria:');
                mountArticleDetails();
                offerBackToMenu();
            } finally {
                flowBusy = false;
            }
        };
        ACTIONS.advertising.run = runAdvertisingFlow;

        const availableActions = () =>
            Object.values(ACTIONS).filter((a) => a.available());

        const startGreeting = async () => {
            if (greeted) return;
            greeted = true;
            await say(GREETING);
            presentMenu();
        };

        const hasActiveActions = () =>
            Boolean(messagesEl?.querySelector('.iara-chip:not([disabled])'));

        const clearChat = () => {
            chatSessionToken += 1;
            abortAdvertisingRequest();
            clearKeyboardLayout({ restorePosition: false });
            typewriter.stop();
            if (speech && typeof speech.stop === 'function') speech.stop();
            speech = null;
            flowBusy = false;
            greeted = false;
            exitAdvertisingMode({
                clearValue: true,
                disableCancel: true,
                nextMode: 'seed'
            });
            setPresence('Online', { recording: false });
            const scroller = messagesScroller();
            if (scroller) scroller.replaceChildren();
            if (
                messagesEl &&
                scroller !== messagesEl &&
                messagesEl.querySelector('.iara-msg')
            ) {
                messagesEl.querySelectorAll('.iara-msg').forEach((el) => el.remove());
            }
            if (global.SiteScrollbar && typeof global.SiteScrollbar.refresh === 'function') {
                global.SiteScrollbar.refresh();
            }
        };

        const setOpen = (next) => {
            const wasOpen = open;
            open = next;
            launcher?.setAttribute('aria-expanded', open ? 'true' : 'false');
            launcher?.setAttribute(
                'aria-label',
                open ? 'Fechar chat com Iara' : 'Abrir chat com Iara'
            );
            root.classList.toggle('is-open', open);

            if (open) {
                hideLauncherTip({ immediate: true });
                panel.hidden = false;
                requestAnimationFrame(() => {
                    root.classList.add('is-visible');
                });
                if (!greeted) {
                    /* Abertura vazia: seed “Oi” no composer; conversa só após o envio. */
                    playComposerSeed();
                } else if (!flowBusy && !hasActiveActions()) {
                    /* Após os chips serem usados, reoferece o menu de opções. */
                    presentMenu();
                    (closeBtn || panel).focus({ preventScroll: true });
                } else {
                    (closeBtn || panel).focus({ preventScroll: true });
                }
            } else {
                root.classList.remove('is-visible');
                clearKeyboardLayout({ restorePosition: false });
                if (wasOpen) {
                    composerSeedToken += 1;
                    typewriter.stop({ reset: true, el: composerSurface });
                    clearChat();
                    resetComposerSurface();
                    setComposerSessionLocked(false);
                    if (composerSend) composerSend.disabled = true;
                }
                const onEnd = () => {
                    if (!open) panel.hidden = true;
                    panel.removeEventListener('transitionend', onEnd);
                };
                if (prefersReducedMotion()) {
                    panel.hidden = true;
                } else {
                    panel.addEventListener('transitionend', onEnd);
                    setTimeout(onEnd, 400);
                }
                launcher?.focus({ preventScroll: true });
            }
        };

        presentMenu = () => {
            const items = availableActions().map((a) => ({ id: a.id, label: a.label }));
            if (!items.length) return;
            addActions(items, {
                onPick: (item) => {
                    const action = ACTIONS[item.id];
                    if (action && typeof action.run === 'function') action.run();
                }
            });
        };

        const onLauncherClick = () => setOpen(!open);
        const onCloseClick = () => setOpen(false);

        const submitComposer = async () => {
            if (composerMode === 'advertising') {
                await submitAdvertisingProposal();
                return;
            }
            if (composerMode !== 'seed' || composerLocked || !composerSeedReady) return;
            const text = COMPOSER_SEED_TEXT;
            resetComposerSurface();
            appendUserMessage(text);
            composerMode = 'locked';
            setComposerSessionLocked(true);
            await startGreeting();
        };

        const onComposerInput = () => {
            if (composerMode !== 'advertising') return;
            resizeComposerInput();
            syncComposerSendState();
        };

        const onComposerSubmit = (e) => {
            e.preventDefault();
            submitComposer();
        };

        const onComposerKeydown = (e) => {
            if (e.key !== 'Enter' || e.shiftKey) return;
            if (composerMode === 'advertising') {
                if (advertisingSubmitting || flowBusy) return;
                e.preventDefault();
                submitComposer();
                return;
            }
            if (composerMode !== 'seed' || composerLocked || !composerSeedReady) return;
            e.preventDefault();
            submitComposer();
        };

        const onPointerDownOutside = (e) => {
            if (!open) return;
            const target = e.target;
            if (!(target instanceof Node)) return;
            if (panel.contains(target)) return;
            if (launcher && launcher.contains(target)) return;
            setOpen(false);
        };

        const onKeydown = (e) => {
            if (!open) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                setOpen(false);
            }
        };

        resetComposerSurface();
        setComposerSessionLocked(false);
        if (composerSend) composerSend.disabled = true;

        composerForm?.addEventListener('submit', onComposerSubmit);
        composerForm?.addEventListener('keydown', onComposerKeydown);
        composerInput?.addEventListener('input', onComposerInput);
        composerInput?.addEventListener('focus', onComposerFocus);
        composerInput?.addEventListener('blur', onComposerBlur);
        window.addEventListener('orientationchange', onOrientationChange, { passive: true });
        window.addEventListener('resize', scheduleViewportSync, { passive: true });
        if (global.visualViewport) {
            global.visualViewport.addEventListener('resize', scheduleViewportSync);
            global.visualViewport.addEventListener('scroll', scheduleViewportSync);
        }

        launcher?.addEventListener('click', onLauncherClick);
        closeBtn?.addEventListener('click', onCloseClick);
        document.addEventListener('pointerdown', onPointerDownOutside, true);
        document.addEventListener('keydown', onKeydown);

        showLauncherTip();

        const destroy = () => {
            chatSessionToken += 1;
            abortAdvertisingRequest();
            if (keyboardRafId && typeof global.cancelAnimationFrame === 'function') {
                global.cancelAnimationFrame(keyboardRafId);
                keyboardRafId = 0;
            }
            if (keyboardBlurTimer) {
                clearTimeout(keyboardBlurTimer);
                keyboardBlurTimer = null;
            }
            clearKeyboardLayout({ restorePosition: false });
            tipDead = true;
            clearLauncherTipTimers();
            launcher?.classList.remove('is-tip-active');
            iaraExpandedObserver.disconnect();
            window.removeEventListener('scroll', updateIaraPosition);
            window.removeEventListener('resize', updateIaraPosition);
            window.removeEventListener('orientationchange', onOrientationChange);
            window.removeEventListener('resize', scheduleViewportSync);
            if (global.visualViewport) {
                global.visualViewport.removeEventListener('resize', scheduleViewportSync);
                global.visualViewport.removeEventListener('scroll', scheduleViewportSync);
            }
            cleanupOrbVideos();
            if (speech) speech.stop();
            typewriter.stop();
            document.removeEventListener('keydown', onKeydown);
            document.removeEventListener('pointerdown', onPointerDownOutside, true);
            launcher?.removeEventListener('click', onLauncherClick);
            closeBtn?.removeEventListener('click', onCloseClick);
            composerForm?.removeEventListener('submit', onComposerSubmit);
            composerForm?.removeEventListener('keydown', onComposerKeydown);
            composerInput?.removeEventListener('input', onComposerInput);
            composerInput?.removeEventListener('focus', onComposerFocus);
            composerInput?.removeEventListener('blur', onComposerBlur);
            if (root.parentNode) root.parentNode.removeChild(root);
        };

        return {
            destroy,
            open: () => setOpen(true),
            close: () => setOpen(false),
            player: {
                el: root.querySelector('#iara-audio-player'),
                miniEl: root.querySelector('#iara-player-mini'),
                expandedEl: root.querySelector('#iara-player-expanded'),
                expandBtn: root.querySelector('.iara-player-mini__expand-btn'),
                collapseBtn: root.querySelector('#iara-player-collapse'),
                ambientBg: root.querySelector('#iara-player-ambient-bg'),

                cover: makeSyncElement([root.querySelector('#iara-player-bg-cover-mini'), root.querySelector('#iara-player-cover-expanded')]),
                title: makeSyncElement([root.querySelector('#iara-player-title-mini'), root.querySelector('#iara-player-title-expanded')]),
                author: makeSyncElement([root.querySelector('#iara-player-author-mini'), root.querySelector('#iara-player-author-expanded')]),
                playBtn: makeSyncElement([root.querySelector('#iara-player-play-mini'), root.querySelector('#iara-player-play-expanded')]),

                prevBtn: root.querySelector('#iara-player-prev'),
                nextBtn: root.querySelector('#iara-player-next'),
                shareBtn: makeSyncElement([root.querySelector('#iara-player-share')]),
                favBtn: root.querySelector('#iara-player-favorite'),
                favIcon: root.querySelector('#iara-player-favorite-icon'),
                favCount: root.querySelector('#iara-player-favorite-count'),

                progressFill: makeSyncElement([root.querySelector('#iara-player-progress-fill-mini'), root.querySelector('#iara-player-progress-fill-expanded')]),
                progressTrack: makeSyncElement([root.querySelector('#iara-player-progress-track-mini'), root.querySelector('#iara-player-progress-track-expanded')]),

                timeCurrent: makeSyncElement([root.querySelector('#iara-player-time-current-mini'), root.querySelector('#iara-player-time-current-expanded')]),
                timeRemaining: makeSyncElement([root.querySelector('#iara-player-time-remaining-mini'), root.querySelector('#iara-player-time-remaining-expanded')]),

                seekBackBtn: root.querySelector('#iara-player-seek-back'),
                seekForwardBtn: root.querySelector('#iara-player-seek-forward'),
                speedControl: root.querySelector('#iara-speed-control')
            }
        };
    }

    function mount(options) {
        const instance = createIara(options || {});
        if (!instance) return null;
        activeInstance = instance;
        return instance;
    }

    function unmount() {
        if (activeInstance && typeof activeInstance.destroy === 'function') {
            activeInstance.destroy();
        }
        activeInstance = null;
        const leftover = document.getElementById(ROOT_ID);
        if (leftover && leftover.parentNode) leftover.parentNode.removeChild(leftover);
    }

    global.Iara = {
        mount,
        unmount,
        get active() { return activeInstance; }
    };
})(typeof window !== 'undefined' ? window : globalThis);
