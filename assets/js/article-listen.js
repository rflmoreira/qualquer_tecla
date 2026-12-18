/**
 * Botão Ouvir na meta da matéria: áudio pré-gerado (WAV).
 * Sem arquivo disponível, Ouvir e controles de reprodução ficam desabilitados.
 * Nunca dispara geração no servidor.
 */
(function (global) {
    'use strict';

    function isLofiActive() {
        return Boolean(
            global.SiteLayout &&
            typeof global.SiteLayout.isLofiActive === 'function' &&
            global.SiteLayout.isLofiActive()
        );
    }

    function formatTime(sec) {
        if (!Number.isFinite(sec)) return '0:00';
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return m + ':' + (s < 10 ? '0' : '') + s;
    }

    function resolveAbsoluteUrl(u) {
        try {
            return new URL(u, window.location.href).href;
        } catch (_) {
            return String(u || '');
        }
    }

    /**
     * Normaliza uma URL de áudio para comparação de identidade de recurso.
     * Desconsidera especificamente o parâmetro canônico de versionamento 'v' (?v=hash),
     * preservando a origem, o caminho e todos os outros parâmetros de consulta
     * ordenados de forma determinística (ex.: ?quality=high vs ?quality=low permanecem diferentes).
     * Trata URLs relativas e absolutas sem lançar exceções e rejeita entradas vazias.
     *
     * @param {string} rawUrl
     * @returns {string}
     */
    function normalizeAudioResourceUrl(rawUrl) {
        const str = String(rawUrl || '').trim();
        if (!str) return '';
        try {
            const base = (typeof window !== 'undefined' && window.location && window.location.href)
                ? window.location.href
                : 'http://localhost/';
            const parsed = new URL(str, base);
            parsed.searchParams.delete('v');
            parsed.searchParams.sort();
            parsed.hash = '';
            return parsed.href;
        } catch (_) {
            return '';
        }
    }

    /**
     * Compara se duas URLs de áudio apontam para o mesmo recurso canônico.
     * Rejeita comparações com qualquer entrada vazia ou inválida.
     *
     * @param {string} urlA
     * @param {string} urlB
     * @returns {boolean}
     */
    function isSameAudioResource(urlA, urlB) {
        const normA = normalizeAudioResourceUrl(urlA);
        const normB = normalizeAudioResourceUrl(urlB);
        if (!normA || !normB) return false;
        return normA === normB;
    }

    /**
     * Timeline observacional (somente ?mediaSessionDebug=1).
     * NÃO monkey-patcha HTMLMediaElement.prototype.
     * NÃO altera semântica de play/pause/load — só registra nos call sites.
     */
    const IaraAudioTrace = (function createIaraAudioTrace() {
        const enabled = (() => {
            try {
                return typeof location !== 'undefined' &&
                    String(location.search || '').includes('mediaSessionDebug=1');
            } catch (_) {
                return false;
            }
        })();

        const noop = () => {};
        if (!enabled) {
            return {
                enabled: false,
                log: noop,
                mark: noop,
                watchMedia: noop,
                trackPlay: (_el, promise) => promise,
                noteEl: noop,
                getCtrlId: () => '',
                snapshotEl: () => null
            };
        }

        const STORAGE_KEY = '__iaraAudioTimelineV1';
        const MAX_ENTRIES = 800;
        const timeline = [];
        const elIds = new WeakMap();
        let elSeq = 0;
        let ctrlSeq = 0;
        const watched = new WeakSet();
        const watchedList = [];
        const stallState = new WeakMap();
        const MEDIA_EVENTS = [
            'play', 'playing', 'pause', 'waiting', 'stalled', 'suspend',
            'ended', 'error', 'emptied', 'abort', 'loadedmetadata',
            'canplay', 'canplaythrough', 'loadstart', 'durationchange'
        ];

        function srcTail(elOrUrl) {
            const raw = typeof elOrUrl === 'string'
                ? elOrUrl
                : ((elOrUrl && (elOrUrl.currentSrc || elOrUrl.src)) || '');
            const s = String(raw || '');
            if (!s) return '';
            const parts = s.split('/').filter(Boolean);
            return parts.slice(-3).join('/');
        }

        function noteEl(el, role) {
            if (!el || typeof el !== 'object') return '';
            if (!elIds.has(el)) {
                elSeq += 1;
                elIds.set(el, (role ? role + '-' : 'el-') + elSeq);
            }
            return elIds.get(el);
        }

        function getCtrlId(ctrl) {
            if (!ctrl || typeof ctrl !== 'object') return '';
            if (ctrl.__iaraTraceCtrlId) return ctrl.__iaraTraceCtrlId;
            ctrlSeq += 1;
            ctrl.__iaraTraceCtrlId = 'ctrl-' + ctrlSeq;
            return ctrl.__iaraTraceCtrlId;
        }

        function snapshotEl(el) {
            if (!el) return null;
            let err = null;
            try {
                if (el.error) {
                    err = { code: el.error.code, message: el.error.message || '' };
                }
            } catch (_) { /* ignore */ }
            return {
                elId: noteEl(el),
                src: srcTail(el),
                paused: !!el.paused,
                ended: !!el.ended,
                readyState: el.readyState,
                networkState: el.networkState,
                currentTime: Number.isFinite(el.currentTime) ? Number(el.currentTime.toFixed(3)) : el.currentTime,
                duration: Number.isFinite(el.duration) ? Number(el.duration.toFixed(3)) : String(el.duration),
                muted: !!el.muted,
                volume: el.volume,
                inDom: !!(el.parentNode),
                error: err
            };
        }

        function activeCtrlSnap() {
            const ctrl = global.__iaraActiveFileController;
            if (!ctrl) return { ctrlId: null, ctrlUrl: null, ctrlPlaying: null, transitioning: null };
            return {
                ctrlId: getCtrlId(ctrl),
                ctrlUrl: typeof ctrl.getUrl === 'function' ? srcTail(ctrl.getUrl()) : null,
                ctrlPlaying: typeof ctrl.isPlaying === 'function' ? ctrl.isPlaying() : null,
                transitioning: typeof ctrl.isTransitioning === 'function' ? ctrl.isTransitioning() : null
            };
        }

        function persist() {
            try {
                sessionStorage.setItem(STORAGE_KEY, JSON.stringify(timeline.slice(-MAX_ENTRIES)));
            } catch (_) { /* ignore quota */ }
        }

        function log(event, details) {
            const el = details && details.el;
            const snap = el ? snapshotEl(el) : null;
            const ctrlSnap = activeCtrlSnap();
            const entry = {
                ts: new Date().toISOString(),
                tPerf: typeof performance !== 'undefined' ? performance.now() : 0,
                visibilityState: typeof document !== 'undefined' ? document.visibilityState : null,
                event: String(event || ''),
                elId: snap ? snap.elId : (details && details.elId) || null,
                src: snap ? snap.src : (details && details.src) || null,
                paused: snap ? snap.paused : null,
                ended: snap ? snap.ended : null,
                readyState: snap ? snap.readyState : null,
                networkState: snap ? snap.networkState : null,
                currentTime: snap ? snap.currentTime : null,
                duration: snap ? snap.duration : null,
                inDom: snap ? snap.inDom : null,
                mediaError: snap ? snap.error : null,
                playResult: details && details.playResult != null ? details.playResult : null,
                playErrorName: details && details.playErrorName != null ? details.playErrorName : null,
                playErrorMessage: details && details.playErrorMessage != null ? details.playErrorMessage : null,
                ctrlId: (details && details.ctrlId) || ctrlSnap.ctrlId,
                ctrlUrl: ctrlSnap.ctrlUrl,
                ctrlPlaying: ctrlSnap.ctrlPlaying,
                isSwapping: (details && details.isSwapping != null)
                    ? details.isSwapping
                    : ctrlSnap.transitioning,
                pageToken: global.__iaraArticlePageToken != null ? global.__iaraArticlePageToken : null,
                autoNextGen: global.__iaraTraceAutoNextGen != null ? global.__iaraTraceAutoNextGen : null,
                note: details && details.note != null ? details.note : null,
                extra: details && details.extra != null ? details.extra : null
            };
            timeline.push(entry);
            if (timeline.length > MAX_ENTRIES) timeline.splice(0, timeline.length - MAX_ENTRIES);
            global.__iaraAudioTimeline = timeline;
            persist();
            try {
                if (typeof console !== 'undefined' && console.debug) {
                    console.debug('[IaraAudioTrace]', entry.event, entry);
                }
            } catch (_) { /* ignore */ }
            return entry;
        }

        function mark(label) {
            log('MARK', { note: String(label || ''), extra: { manual: true } });
        }

        function trackPlay(el, promise, note, meta) {
            const base = Object.assign({ el: el, note: note || 'play' }, meta || {});
            log('play-call', base);
            if (!promise || typeof promise.then !== 'function') {
                log('play-result', Object.assign({}, base, {
                    playResult: 'no-promise',
                    extra: { pausedAfter: el ? !!el.paused : null }
                }));
                return promise;
            }
            // Observa a mesma Promise sem alterar a cadeia do caller.
            promise.then(
                () => {
                    log('play-resolved', Object.assign({}, base, {
                        playResult: 'resolved',
                        extra: { pausedAfter: el ? !!el.paused : null }
                    }));
                },
                (err) => {
                    log('play-rejected', Object.assign({}, base, {
                        playResult: 'rejected',
                        playErrorName: err && err.name ? String(err.name) : 'Error',
                        playErrorMessage: err && err.message ? String(err.message) : String(err || '')
                    }));
                }
            );
            return promise;
        }

        function watchMedia(el, role) {
            if (!el || watched.has(el)) return;
            watched.add(el);
            watchedList.push(el);
            noteEl(el, role || 'media');
            log('watch-attach', { el: el, note: role || 'media' });
            MEDIA_EVENTS.forEach((evtName) => {
                el.addEventListener(evtName, () => {
                    const extra = {};
                    if (evtName === 'error' && el.error) {
                        extra.errorCode = el.error.code;
                        extra.errorMessage = el.error.message || '';
                    }
                    log('media:' + evtName, { el: el, note: role || 'media', extra: extra });
                });
            });
            // timeupdate amostrado (observacional)
            let lastTu = 0;
            el.addEventListener('timeupdate', () => {
                const now = Date.now();
                if (now - lastTu < 1000) return;
                lastTu = now;
                log('media:timeupdate', { el: el, note: role || 'media' });
            });
        }

        // SILENT_STALL: só diagnóstico — não pausa/reinicia/recupera.
        setInterval(() => {
            try {
                const fromDom = typeof document !== 'undefined'
                    ? Array.from(document.querySelectorAll('audio'))
                    : [];
                const nodes = fromDom.slice();
                for (let i = 0; i < watchedList.length; i++) {
                    const el = watchedList[i];
                    if (el && nodes.indexOf(el) < 0) nodes.push(el);
                }
                nodes.forEach((el) => {
                    if (!el || el.paused || el.ended) {
                        stallState.delete(el);
                        return;
                    }
                    const t = Number(el.currentTime);
                    if (!Number.isFinite(t)) return;
                    const prev = stallState.get(el);
                    if (!prev) {
                        stallState.set(el, { t: t, hits: 0 });
                        return;
                    }
                    if (Math.abs(t - prev.t) < 0.05) {
                        prev.hits += 1;
                        if (prev.hits === 2) {
                            log('SILENT_STALL', {
                                el: el,
                                note: 'currentTime not advancing while paused=false',
                                extra: { stalledAt: t, samples: prev.hits }
                            });
                        }
                    } else {
                        prev.t = t;
                        prev.hits = 0;
                    }
                });
            } catch (_) { /* ignore */ }
        }, 1000);

        ['visibilitychange', 'pagehide', 'pageshow', 'freeze', 'resume'].forEach((evtName) => {
            try {
                const target = evtName === 'visibilitychange' ? document : global;
                target.addEventListener(evtName, (e) => {
                    log('lifecycle:' + evtName, {
                        note: evtName,
                        extra: {
                            persisted: e && typeof e.persisted === 'boolean' ? e.persisted : null,
                            visibilityState: document.visibilityState
                        }
                    });
                });
            } catch (_) { /* ignore */ }
        });

        try {
            const saved = sessionStorage.getItem(STORAGE_KEY);
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) {
                    parsed.forEach((row) => timeline.push(row));
                }
            }
        } catch (_) { /* ignore */ }

        global.__iaraAudioTimeline = timeline;
        global.__iaraMark = mark;
        global.__iaraDumpTimeline = () => JSON.stringify({
            timestamp: new Date().toISOString(),
            visibilityState: document.visibilityState,
            entries: timeline.slice()
        }, null, 2);

        log('TRACE_INIT', { note: 'observational timeline ready', extra: { restored: timeline.length } });

        return {
            enabled: true,
            log: log,
            mark: mark,
            watchMedia: watchMedia,
            trackPlay: trackPlay,
            noteEl: noteEl,
            getCtrlId: getCtrlId,
            snapshotEl: snapshotEl
        };
    })();

    function createHighlighter(articleSlug) {
        let blocks = [];
        let totalChars = 0;
        let activeEl = null;
        let blocksPrepared = false;
        let currentSlug = (articleSlug && typeof articleSlug === 'string') ? articleSlug.trim() : null;

        const parseBlocks = () => {
            blocks = [];
            totalChars = 0;
            let blockCounter = 0;
            const selectors = [
                '.article-title',
                '.article-subtitle',
                '.article-content h1',
                '.article-content h2',
                '.article-content h3',
                '.article-content p',
                '.article-content li'
            ];

            const els = Array.from(document.querySelectorAll(selectors.join(', ')));

            for (const el of els) {
                // Descarta elementos que pertençam a blocos editoriais descartados pelo TTS
                if (typeof el.closest === 'function' && el.closest('blockquote, figure, figcaption, iframe, video, audio, svg')) {
                    continue;
                }

                // Evita duplicar parágrafo interno de item de lista
                if (el.tagName === 'P' && typeof el.closest === 'function' && el.closest('li')) {
                    continue;
                }

                // Extrai o texto aplicando a mesma sanitização de links e espaços do pipeline TTS
                const rawText = el.textContent || el.innerText || '';
                const cleanText = rawText
                    .replace(/https?:\/\/\S+/gi, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();

                if (!cleanText) continue;

                totalChars += cleanText.length;

                let blockId = null;
                if (el.classList && el.classList.contains('article-title')) {
                    blockId = 'article-title';
                } else if (el.classList && el.classList.contains('article-subtitle')) {
                    blockId = 'article-subtitle';
                } else if (el.id) {
                    blockId = el.id;
                } else if (el.dataset && el.dataset.blockId) {
                    blockId = el.dataset.blockId;
                } else {
                    blockCounter++;
                    blockId = `block-${blockCounter}`;
                }

                blocks.push({
                    id: blockId,
                    el,
                    text: cleanText,
                    startRatio: 0,
                    endRatio: 0
                });
            }

            if (blocks.length > 0) {
                const effectiveSlug = currentSlug ||
                    (global.__iaraNav && global.__iaraNav.currentSlug) ||
                    (typeof document !== 'undefined' && document.body && document.body.dataset && document.body.dataset.articleSlug) ||
                    null;

                const timelineRegistry = (global && global.ArticleAudioTimelines) ||
                    (typeof window !== 'undefined' && window.ArticleAudioTimelines) ||
                    (typeof globalThis !== 'undefined' && globalThis.ArticleAudioTimelines) ||
                    null;

                let timelineData = (timelineRegistry && typeof timelineRegistry.get === 'function')
                    ? timelineRegistry.get(effectiveSlug)
                    : null;

                // Verificação de integridade entre áudio atual e timeline registrada
                let isTimelineIncompatible = false;
                if (timelineData && timelineData.audioHash) {
                    const currentArt = (global.__iaraNav && global.__iaraNav.currentArt) ||
                        (global.MockData && Array.isArray(global.MockData.articles)
                            ? global.MockData.articles.find(a => a && a.slug === effectiveSlug)
                            : null);

                    const expectedAudioHash = (currentArt && (currentArt.audio_full_wav_sha256 || currentArt.audio_full_hash)) || null;
                    if (expectedAudioHash && timelineData.audioHash !== expectedAudioHash) {
                        isTimelineIncompatible = true;
                        timelineData.incompatible = true;
                        if (typeof console !== 'undefined' && console.warn) {
                            console.warn(`[highlighter] Incompatibilidade detectada para '${effectiveSlug}': a timeline registrada (hash ${timelineData.audioHash.slice(0, 12)}) não corresponde ao áudio atual (hash ${expectedAudioHash.slice(0, 12)}). Rejeitando timeline desatualizada.`);
                        }
                    }
                }

                // Associação baseada em IDs estáveis com fallback posicional resiliente
                if (!isTimelineIncompatible && timelineData && Array.isArray(timelineData.blocks) && timelineData.blocks.length > 0) {
                    const timelineMap = new Map();
                    timelineData.blocks.forEach(tb => {
                        if (tb.id) timelineMap.set(tb.id, tb);
                    });

                    let matchedCount = 0;
                    for (let i = 0; i < blocks.length; i++) {
                        const b = blocks[i];
                        const tb = timelineMap.get(b.id) || (timelineData.blocks.length === blocks.length ? timelineData.blocks[i] : null);
                        if (tb) {
                            matchedCount++;
                            b.id = tb.id;
                            b.sectionId = tb.sectionId || null;
                            b.displayStartSec = tb.displayStartSec != null ? tb.displayStartSec : tb.startSec;
                            b.displayEndSec = tb.displayEndSec != null ? tb.displayEndSec : tb.endSec;
                            b.displayDurSec = tb.displayDurSec != null ? tb.displayDurSec : (b.displayEndSec - b.displayStartSec);
                            b.speechStartSec = tb.speechStartSec != null ? tb.speechStartSec : b.displayStartSec;
                            b.speechEndSec = tb.speechEndSec != null ? tb.speechEndSec : b.displayEndSec;
                            b.speechDurSec = tb.speechDurSec != null ? tb.speechDurSec : (b.speechEndSec - b.speechStartSec);
                            b.rateChSec = tb.rateChSec != null ? tb.rateChSec : 0;
                            b.startSec = b.displayStartSec;
                            b.endSec = b.displayEndSec;
                            b.startRatio = tb.startRatio;
                            b.endRatio = tb.endRatio;
                            b.startSample = tb.startSample;
                            b.endSample = tb.endSample;
                            b.confidence = tb.confidence;
                            b.alignmentMethod = tb.alignmentMethod || timelineData.alignmentMethod || 'measured-acoustic';
                        }
                    }

                    // Se a maioria dos blocos foi encontrada, interpola apenas blocos faltantes
                    if (matchedCount > 0 && matchedCount >= Math.floor(blocks.length * 0.5)) {
                        for (let i = 0; i < blocks.length; i++) {
                            const b = blocks[i];
                            if (!b.startSec && b.startSec !== 0) {
                                const prev = blocks[i - 1];
                                const next = blocks.slice(i + 1).find(item => item.startSec != null);
                                const pSec = prev ? prev.endSec : 0;
                                const nSec = next ? next.startSec : (timelineData.durationSec || pSec + 5);
                                b.startSec = pSec;
                                b.endSec = nSec;
                                b.displayStartSec = b.startSec;
                                b.displayEndSec = b.endSec;
                                b.startRatio = prev ? prev.endRatio : 0;
                                b.endRatio = next ? next.startRatio : 1.0;
                                b.alignmentMethod = 'interpolated-acoustic';
                            }
                        }
                        if (!(Number.isFinite(timelineData.narrationOffsetSec) && timelineData.narrationOffsetSec > 0)) {
                            blocks[0].startRatio = 0.0;
                            blocks[0].displayStartSec = 0.0;
                            blocks[0].startSec = 0.0;
                        }
                        blocks[blocks.length - 1].endRatio = 1.0;
                    } else {
                        // Fallback heurístico somente se não houver casamento suficiente
                        applyHeuristicFallback();
                    }
                } else {
                    applyHeuristicFallback();
                }

                function applyHeuristicFallback() {
                    const PARAGRAPH_CADENCE_WEIGHT = 14;
                    let totalWeight = 0;
                    for (const b of blocks) {
                        totalWeight += Math.max(16, (b.text ? b.text.length : 1) + PARAGRAPH_CADENCE_WEIGHT);
                    }

                    let currentOffset = 0;
                    for (let i = 0; i < blocks.length; i++) {
                        const b = blocks[i];
                        const weight = Math.max(16, (b.text ? b.text.length : 1) + PARAGRAPH_CADENCE_WEIGHT);
                        b.startRatio = currentOffset / totalWeight;
                        currentOffset += weight;
                        b.endRatio = currentOffset / totalWeight;
                        b.alignmentMethod = isTimelineIncompatible ? 'incompatible-hash-fallback' : 'heuristic-fallback';
                    }

                    blocks[0].startRatio = 0.0;
                    blocks[blocks.length - 1].endRatio = 1.0;
                }
            }
        };

        const scrollToActiveBlock = (isDragging = false) => {
            if (!activeEl || typeof activeEl.getBoundingClientRect !== 'function') return;
            if (typeof global.isArticleExpanded === 'function' && !global.isArticleExpanded()) {
                if (typeof activeEl.closest === 'function' && activeEl.closest('#article-content-rest')) {
                    return;
                }
            }
            if (typeof activeEl.closest === 'function' && activeEl.closest('[aria-hidden="true"]')) {
                return;
            }
            const rect = activeEl.getBoundingClientRect();
            const viewHeight = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800;

            const isMostlyVisible = (rect.top >= viewHeight * 0.1 && rect.bottom <= viewHeight * 0.9) ||
                (rect.top < viewHeight * 0.1 && rect.bottom > viewHeight * 0.5);

            if (!isMostlyVisible && typeof window.scrollTo === 'function') {
                const scrollY = typeof window.scrollY === 'number' ? window.scrollY : 0;
                const offset = rect.top + scrollY - (viewHeight / 2) + (rect.height / 2);
                const motionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
                window.scrollTo({
                    top: Math.max(0, offset),
                    behavior: (motionQuery && motionQuery.matches) || isDragging ? 'auto' : 'smooth'
                });
            }
        };

        const highlight = (ratio, curSec, totalDurSec) => {
            if (!blocks.length) {
                parseBlocks();
                if (!blocks.length) return;
                if (document.body && document.body.classList) {
                    document.body.classList.add('iara-reading-active');
                }
            }

            const r = Math.max(0, Math.min(1, Number(ratio) || 0));
            let target = null;

            // Prioridade para currentTime em segundos se disponível
            const hasCurSec = typeof curSec === 'number' && Number.isFinite(curSec) && curSec >= 0;
            const dur = (typeof totalDurSec === 'number' && Number.isFinite(totalDurSec) && totalDurSec > 0)
                ? totalDurSec
                : (blocks[blocks.length - 1]?.displayEndSec || 0);
            const sec = hasCurSec ? curSec : (dur > 0 ? r * dur : null);

            if (sec !== null && sec >= 0 && dur > 0) {
                if (sec >= dur) {
                    target = blocks[blocks.length - 1];
                } else if (sec <= 0) {
                    target = blocks[0];
                } else {
                    for (let i = 0; i < blocks.length; i++) {
                        const b = blocks[i];
                        const bStart = b.displayStartSec != null ? b.displayStartSec : (b.startRatio * dur);
                        const bEnd = b.displayEndSec != null ? b.displayEndSec : (b.endRatio * dur);
                        if (sec >= bStart && (sec < bEnd || i === blocks.length - 1)) {
                            target = b;
                            break;
                        }
                    }
                }
            }

            // Fallback para ratio se não localizou por segundos
            if (!target) {
                if (r >= 1) {
                    target = blocks[blocks.length - 1];
                } else {
                    for (let i = 0; i < blocks.length; i++) {
                        const b = blocks[i];
                        if (r >= b.startRatio && (r < b.endRatio || i === blocks.length - 1)) {
                            target = b;
                            break;
                        }
                    }
                }
            }

            if (!target && blocks.length > 0 && r < blocks[0].startRatio) {
                if (activeEl) {
                    activeEl.classList.remove('iara-highlight-current');
                    activeEl = null;
                }
                return;
            }

            if (!target) target = blocks[0];
            if (!target.el) return;
            if (activeEl === target.el) return;

            if (activeEl) {
                activeEl.classList.remove('iara-highlight-current');
            }

            target.el.classList.add('iara-highlight-current');
            activeEl = target.el;

            const isDragging = typeof document !== 'undefined' && document.body && document.body.classList && document.body.classList.contains('iara-is-dragging');
            scrollToActiveBlock(isDragging);
        };

        const handleResize = () => {
            scrollToActiveBlock(false);
        };

        const reset = () => {
            if (activeEl) {
                activeEl.classList.remove('iara-highlight-current');
            }
            activeEl = null;
            blocksPrepared = false;
            if (document.body && document.body.classList) {
                document.body.classList.remove('iara-reading-active');
            }
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                window.removeEventListener('resize', handleResize);
            }
        };

        const prepare = (forceReparse = false) => {
            if (forceReparse || !blocksPrepared || !blocks.length) {
                parseBlocks();
                blocksPrepared = blocks.length > 0;
            }
            return blocks;
        };

        const start = () => {
            prepare(false);
            if (document.body && document.body.classList) {
                document.body.classList.add('iara-reading-active');
            }
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                window.addEventListener('resize', handleResize, { passive: true });
            }
        };

        const getBlocks = () => blocks;

        const setArticleSlug = (slug) => {
            currentSlug = (slug && typeof slug === 'string') ? slug.trim() : null;
            blocksPrepared = false;
            if (blocks.length > 0) {
                parseBlocks();
                blocksPrepared = blocks.length > 0;
            }
        };

        const getCurrentSlug = () => currentSlug;

        return { prepare, start, highlight, reset, getBlocks, setArticleSlug, getCurrentSlug };
    }

    function syncButton(button, speaking) {
        if (!button) return;
        const icon = button.querySelector('[data-listen-icon]');
        const label = button.querySelector('[data-listen-label]');
        button.setAttribute('aria-pressed', speaking ? 'true' : 'false');
        button.setAttribute(
            'aria-label',
            speaking ? 'Pausar leitura com Iara' : 'Ouvir com Iara'
        );
        button.classList.toggle('is-playing', !!speaking);
        if (icon) {
            icon.className = speaking ? 'ph ph-pause' : 'ph ph-speaker-high';
        }
        if (label) label.textContent = 'Ouvir com Iara';
    }

    const MEDIA_SESSION_FALLBACK_ARTWORK_512 = 'assets/img/brand/qt-android-chrome-512x512.png?v=20261209mustard5';
    const MEDIA_SESSION_FALLBACK_ARTWORK_192 = 'assets/img/brand/qt-android-chrome-192x192.png?v=20261209mustard5';

    function getArtworkMimeType(url) {
        if (!url || typeof url !== 'string') return '';
        const clean = url.split('?')[0].split('#')[0].toLowerCase();
        if (clean.endsWith('.png')) return 'image/png';
        if (clean.endsWith('.webp')) return 'image/webp';
        if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
        if (clean.endsWith('.gif')) return 'image/gif';
        return '';
    }

    function setMediaSessionMetadata(art) {
        if (!navigator.mediaSession || !art) return;

        let artwork = [];
        const candidateThumb = typeof art.featured_image === 'string' && art.featured_image.trim()
            ? art.featured_image.trim()
            : (typeof art.thumbnail === 'string' && art.thumbnail.trim() ? art.thumbnail.trim() : '');

        // 1. Tenta a imagem original do artigo (apenas se for formato raster compatível)
        const candidateMime = getArtworkMimeType(candidateThumb);
        if (candidateThumb && candidateMime) {
            const src = window.MockData && typeof window.MockData.assetPath === 'function'
                ? window.MockData.assetPath(candidateThumb)
                : candidateThumb;
            const absoluteSrc = resolveAbsoluteUrl(src);
            const finalMime = getArtworkMimeType(absoluteSrc) || candidateMime;
            artwork.push({ src: absoluteSrc, sizes: '512x512', type: finalMime });
        } else {
            // 2. Fallback raster canônico de alta compatibilidade (PNG 512x512 + 192x192 da marca)
            const fallback512Src = window.MockData && typeof window.MockData.assetPath === 'function'
                ? window.MockData.assetPath(MEDIA_SESSION_FALLBACK_ARTWORK_512)
                : MEDIA_SESSION_FALLBACK_ARTWORK_512;
            const fallback512Abs = resolveAbsoluteUrl(fallback512Src);

            const fallback192Src = window.MockData && typeof window.MockData.assetPath === 'function'
                ? window.MockData.assetPath(MEDIA_SESSION_FALLBACK_ARTWORK_192)
                : MEDIA_SESSION_FALLBACK_ARTWORK_192;
            const fallback192Abs = resolveAbsoluteUrl(fallback192Src);

            if (fallback512Abs) {
                artwork.push({ src: fallback512Abs, sizes: '512x512', type: 'image/png' });
            }
            if (fallback192Abs) {
                artwork.push({ src: fallback192Abs, sizes: '192x192', type: 'image/png' });
            }
        }

        try {
            const authorName = (art.authors && typeof art.authors.name === 'string')
                ? art.authors.name
                : (typeof art.author === 'string' && art.author ? art.author : 'Equipe Qualquer Tecla');

            navigator.mediaSession.metadata = new MediaMetadata({
                title: art.title || 'Qualquer Tecla',
                artist: authorName,
                album: 'Qualquer Tecla Artigos',
                artwork
            });
        } catch (e) {
            console.warn('Erro ao definir metadados do MediaSession:', e);
        }
    }

    function createFileController(url, onChrome, opts = {}) {
        let ctrlApi = null;
        let audio = null;
        let currentUrl = String(url || '');
        let isSwappingAudio = false;
        let pendingSwapUrl = null;
        // Pausado por Next manual→ad: impede toggle/play de retomar a matéria durante o anúncio.
        let heldForAdBreak = false;
        const ctrlTraceId = IaraAudioTrace.enabled ? ('ctrl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)) : '';

        let currentOnChrome = onChrome;
        let currentOpts = opts;
        let currentOnProgress = typeof currentOpts.onProgress === 'function' ? currentOpts.onProgress : null;
        let currentOnBuffering = typeof currentOpts.onBuffering === 'function' ? currentOpts.onBuffering : null;
        let currentOnBeforePlay = typeof currentOpts.onBeforePlay === 'function' ? currentOpts.onBeforePlay : null;

        const ensurePreparedForPlayback = () => {
            if (typeof currentOnBeforePlay === 'function') {
                currentOnBeforePlay();
            }
        };

        // Anti-flicker only (~300ms). Not an animation timer.
        let loadingShowTimer = null;
        let bufferingDesired = false;

        const setChrome = (v, stopped = false) => {
            if (typeof currentOnChrome === 'function') currentOnChrome(v, stopped);
        };

        const isPlayingNow = () => Boolean(audio && !audio.paused);

        const emitBuffering = (on) => {
            if (typeof currentOnBuffering === 'function') currentOnBuffering(on);
        };

        const clearLoadingShowTimer = () => {
            if (loadingShowTimer) {
                clearTimeout(loadingShowTimer);
                loadingShowTimer = null;
            }
        };

        const requestBufferingShow = () => {
            bufferingDesired = true;
            if (loadingShowTimer) return;
            loadingShowTimer = setTimeout(() => {
                loadingShowTimer = null;
                if (bufferingDesired) emitBuffering(true);
            }, 300);
        };

        const requestBufferingHide = () => {
            bufferingDesired = false;
            clearLoadingShowTimer();
            emitBuffering(false);
        };

        /** canplay*: cancel pending flash only; do not force-hide a visible loader. */
        const cancelPendingBufferingShow = () => {
            clearLoadingShowTimer();
        };

        const effectiveDuration = (el) => {
            if (!el) return 0;
            const dur = Number(el.duration);
            if (Number.isFinite(dur) && dur > 0) return dur;
            try {
                if (el.seekable && el.seekable.length > 0) {
                    const end = Number(el.seekable.end(el.seekable.length - 1));
                    if (Number.isFinite(end) && end > 0) return end;
                }
            } catch (_) {
                /* ignore */
            }
            return 0;
        };

        let lastPositionUpdateTs = 0;
        let lastReportedPosition = -1;
        let lastReportedDuration = -1;
        let lastReportedRate = -1;

        const syncMediaSessionPositionState = (force = false) => {
            if (!navigator.mediaSession || typeof navigator.mediaSession.setPositionState !== 'function') {
                return;
            }
            // Regra P-01/P-02: Somente o controlador ativo governa o MediaSession.
            if (!ctrlApi || window.__iaraActiveFileController !== ctrlApi) {
                return;
            }
            if (!audio || (!isPlayingNow() && isLofiActive())) {
                return;
            }

            const dur = effectiveDuration(audio);
            // Duração deve ser finita e estritamente positiva (> 0)
            if (!Number.isFinite(dur) || dur <= 0) {
                return;
            }

            const currentRaw = Number(audio.currentTime);
            const pos = Number.isFinite(currentRaw) ? Math.max(0, Math.min(dur, currentRaw)) : 0;

            const rateRaw = Number(audio.playbackRate);
            const rate = Number.isFinite(rateRaw) && rateRaw > 0 ? rateRaw : 1.0;

            const now = Date.now();
            if (!force) {
                // Throttle de ~1000ms durante reprodução contínua (timeupdate) para evitar chamadas redundantes
                const elapsed = now - lastPositionUpdateTs;
                if (elapsed < 1000 &&
                    Math.abs(pos - lastReportedPosition) < 1.5 &&
                    dur === lastReportedDuration &&
                    rate === lastReportedRate) {
                    return;
                }
            }

            try {
                navigator.mediaSession.setPositionState({
                    duration: dur,
                    playbackRate: rate,
                    position: pos
                });
                lastPositionUpdateTs = now;
                lastReportedPosition = pos;
                lastReportedDuration = dur;
                lastReportedRate = rate;
            } catch (_) {
                /* ignore */
            }
        };

        const emitProgress = () => {
            if (!currentOnProgress || !audio) return;
            const currentRaw = Number(audio.currentTime);
            const current = Number.isFinite(currentRaw) && currentRaw >= 0 ? currentRaw : 0;
            const duration = effectiveDuration(audio);
            currentOnProgress({
                current,
                duration,
                playing: isPlayingNow(),
                ratio: duration > 0 ? current / duration : 0
            });
        };

        const syncPlaybackState = () => {
            if (!navigator.mediaSession) return;
            if (ctrlApi && window.__iaraActiveFileController !== ctrlApi) return;
            if (!isPlayingNow() && isLofiActive()) return;
            navigator.mediaSession.playbackState = isPlayingNow() ? 'playing' : 'paused';
        };

        const cleanup = () => {
            IaraAudioTrace.log('cleanup', {
                el: audio,
                ctrlId: ctrlTraceId,
                isSwapping: isSwappingAudio,
                note: 'cleanup'
            });
            isSwappingAudio = false;
            pendingSwapUrl = null;
            requestBufferingHide();
            if (audio) {
                try {
                    IaraAudioTrace.log('pause-call', { el: audio, ctrlId: ctrlTraceId, note: 'cleanup' });
                    audio.pause();
                    IaraAudioTrace.log('removeAttribute-src', { el: audio, ctrlId: ctrlTraceId, note: 'cleanup' });
                    audio.removeAttribute('src');
                    IaraAudioTrace.log('load-call', { el: audio, ctrlId: ctrlTraceId, note: 'cleanup' });
                    audio.load();
                    if (audio.parentNode) {
                        IaraAudioTrace.log('destroy-audio', {
                            el: audio,
                            ctrlId: ctrlTraceId,
                            note: 'cleanup:removeChild'
                        });
                        audio.parentNode.removeChild(audio);
                    }
                } catch (_) {
                    /* ignore */
                }
                audio = null;
            }
            if (ctrlApi && window.__iaraActiveFileController === ctrlApi) {
                window.__iaraActiveFileController = null;
                if (!isLofiActive() && navigator.mediaSession && typeof navigator.mediaSession.setPositionState === 'function') {
                    try {
                        navigator.mediaSession.setPositionState();
                    } catch (_) {
                        try {
                            navigator.mediaSession.setPositionState({});
                        } catch (_) {}
                    }
                }
            }
            setChrome(false, true);
            if (currentOnProgress) currentOnProgress({ current: 0, duration: 0, playing: false });
        };

        const ensure = () => {
            if (audio) return audio;
            audio = new Audio(currentUrl);
            audio.style.display = 'none';
            if (document.body) document.body.appendChild(audio);
            audio.preload = 'metadata';
            IaraAudioTrace.noteEl(audio, 'article');
            IaraAudioTrace.watchMedia(audio, 'article');
            IaraAudioTrace.log('create-audio', {
                el: audio,
                ctrlId: ctrlTraceId,
                note: 'ensure:create',
                src: String(currentUrl || '')
            });
            audio.addEventListener('ended', () => {
                requestBufferingHide();
                setChrome(false, true);
                emitProgress();
                syncPlaybackState();
                syncMediaSessionPositionState(true);
                if (typeof currentOpts.onEnded === 'function') currentOpts.onEnded();
            });
            audio.addEventListener('play', () => {
                setChrome(true, false);
                emitProgress();
                syncPlaybackState();
                syncMediaSessionPositionState(true);
                if (currentOpts && currentOpts.isArticle && __iaraNav.currentArt) {
                    setMediaSessionMetadata(__iaraNav.currentArt);
                }
                // Bugfix iOS Safari: re-registrar os handlers a cada play
                // porque o iOS deleta a associação do MediaSession quando o src
                // do áudio muda em background (ex: no swapAndPlay).
                if (typeof registerMediaSessionHandlers === 'function') {
                    registerMediaSessionHandlers();
                }
            });
            audio.addEventListener('playing', () => {
                requestBufferingHide();
                syncPlaybackState();
                syncMediaSessionPositionState(true);
                // Handoff ad→faixa: só para o ad quando a próxima faixa confirma playing.
                stopAdAudio();
            });
            audio.addEventListener('waiting', () => {
                requestBufferingShow();
            });
            audio.addEventListener('stalled', () => {
                requestBufferingShow();
            });
            audio.addEventListener('canplay', () => {
                cancelPendingBufferingShow();
                syncMediaSessionPositionState(true);
            });
            audio.addEventListener('canplaythrough', () => {
                cancelPendingBufferingShow();
            });
            audio.addEventListener('pause', () => {
                // Ignorar pause transiente de swapAndPlay (pause→src→load→play).
                // isSwappingAudio já serializa o swap; evita flag separada no elemento.
                if (isSwappingAudio) return;
                requestBufferingHide();
                setChrome(false, true);
                emitProgress();
                syncPlaybackState();
                syncMediaSessionPositionState(true);
            });
            audio.addEventListener('timeupdate', () => {
                emitProgress();
                syncMediaSessionPositionState(false);
            });
            audio.addEventListener('loadedmetadata', () => {
                emitProgress();
                syncMediaSessionPositionState(true);
            });
            audio.addEventListener('durationchange', () => {
                emitProgress();
                syncMediaSessionPositionState(true);
            });
            audio.addEventListener('ratechange', () => {
                syncMediaSessionPositionState(true);
            });
            audio.addEventListener('seeked', () => {
                emitProgress();
                syncMediaSessionPositionState(true);
            });
            audio.addEventListener('error', () => {
                // Durante swap, não destruir o elemento — a recuperação de play trata o caso.
                if (isSwappingAudio) return;
                cleanup();
            });
            return audio;
        };

        ctrlApi = {
            mode: 'file',
            __iaraTraceCtrlId: ctrlTraceId,
            isArticleController() {
                return Boolean(currentOpts && currentOpts.isArticle);
            },
            ensurePrepared() {
                ensurePreparedForPlayback();
            },
            updateCallbacks(newOnChrome, newOpts) {
                currentOnChrome = newOnChrome;
                currentOpts = newOpts || {};
                currentOnProgress = typeof currentOpts.onProgress === 'function' ? currentOpts.onProgress : null;
                currentOnBuffering = typeof currentOpts.onBuffering === 'function' ? currentOpts.onBuffering : null;
                currentOnBeforePlay = typeof currentOpts.onBeforePlay === 'function' ? currentOpts.onBeforePlay : null;
                // Rebind: cancel pending show-delay so old timer cannot flash the new button.
                // If buffering is still desired, re-arm delay against the new callback.
                clearLoadingShowTimer();
                if (bufferingDesired) {
                    loadingShowTimer = setTimeout(() => {
                        loadingShowTimer = null;
                        if (bufferingDesired) emitBuffering(true);
                    }, 300);
                } else {
                    emitBuffering(false);
                }
            },
            emitCurrentProgress() {
                emitProgress();
                setChrome(isPlayingNow(), false);
            },
            swapAndPlay(newUrl) {
                if (!audio) return;
                const target = String(newUrl || '');
                if (!target) return;

                IaraAudioTrace.log('swapAndPlay', {
                    el: audio,
                    ctrlId: ctrlTraceId,
                    isSwapping: isSwappingAudio,
                    note: 'swapAndPlay',
                    src: target,
                    extra: { from: String(currentUrl || ''), to: target }
                });

                if (isSwappingAudio) {
                    pendingSwapUrl = target;
                    IaraAudioTrace.log('swapAndPlay-coalesce', {
                        el: audio,
                        ctrlId: ctrlTraceId,
                        isSwapping: true,
                        note: 'pendingSwapUrl',
                        src: target
                    });
                    return;
                }

                const processSwap = (targetUrl) => {
                    if (!audio) return;
                    if (window.__iaraActiveFileController && window.__iaraActiveFileController !== ctrlApi) {
                        if (typeof window.__iaraActiveFileController.stop === 'function') {
                            window.__iaraActiveFileController.stop();
                        }
                    }
                    window.__iaraActiveFileController = ctrlApi;
                    // Nova faixa: libera hold do ad manual (se houver).
                    heldForAdBreak = false;
                    isSwappingAudio = true;
                    pendingSwapUrl = null;
                    currentUrl = targetUrl;
                    ensurePreparedForPlayback();
                    let swapWatchdogTimer = null;
                    let stuckVisArmed = false;
                    // Mantém faixa audível enquanto a próxima bufferiza em BG.
                    ensureAdHandoffWarm();
                    IaraAudioTrace.log('swapAndPlay-process', {
                        el: audio,
                        ctrlId: ctrlTraceId,
                        isSwapping: true,
                        note: 'processSwap',
                        src: targetUrl
                    });

                    try {
                        IaraAudioTrace.log('pause-call', {
                            el: audio,
                            ctrlId: ctrlTraceId,
                            isSwapping: true,
                            note: 'swapAndPlay'
                        });
                        audio.pause();
                        IaraAudioTrace.log('src-set', {
                            el: audio,
                            ctrlId: ctrlTraceId,
                            isSwapping: true,
                            note: 'swapAndPlay',
                            src: targetUrl
                        });
                        audio.src = targetUrl;
                        IaraAudioTrace.log('load-call', {
                            el: audio,
                            ctrlId: ctrlTraceId,
                            isSwapping: true,
                            note: 'swapAndPlay'
                        });
                        audio.load();
                    } catch (_) {
                        /* ignore */
                    }

                    if (audio.readyState < 3) {
                        requestBufferingShow();
                    }

                    const clearSwapWatchdog = () => {
                        if (swapWatchdogTimer) {
                            clearTimeout(swapWatchdogTimer);
                            swapWatchdogTimer = null;
                        }
                    };

                    const isSwapStuck = () => {
                        if (!audio || currentUrl !== targetUrl) return false;
                        const ct = Number(audio.currentTime) || 0;
                        return audio.readyState < 3 && ct < 0.05;
                    };

                    const finishSwapLock = () => {
                        clearSwapWatchdog();
                        if (!audio) {
                            isSwappingAudio = false;
                            pendingSwapUrl = null;
                            return;
                        }
                        if (pendingSwapUrl && pendingSwapUrl !== currentUrl) {
                            const nextUrl = pendingSwapUrl;
                            pendingSwapUrl = null;
                            processSwap(nextUrl);
                            return;
                        }
                        pendingSwapUrl = null;
                        isSwappingAudio = false;
                        syncPlaybackState();
                        IaraAudioTrace.log('swapAndPlay-unlock', {
                            el: audio,
                            ctrlId: ctrlTraceId,
                            isSwapping: false,
                            note: 'finishSwapLock'
                        });
                    };

                    const armResumeOnVisible = (reason) => {
                        if (stuckVisArmed) return;
                        stuckVisArmed = true;
                        const resumeOnVisible = () => {
                            if (document.visibilityState !== 'visible') return;
                            document.removeEventListener('visibilitychange', resumeOnVisible);
                            if (!audio || currentUrl !== targetUrl) return;
                            // Stuck BG: paused=false + readyState=0 — ainda precisa de nudge.
                            if (!isSwapStuck() && !audio.paused) return;
                            const p = audio.play();
                            IaraAudioTrace.trackPlay(audio, p, 'swapAndPlay:resumeOnVisible', {
                                ctrlId: ctrlTraceId
                            });
                            if (p && typeof p.then === 'function') {
                                p.then(() => { stopAdAudio(); }).catch(() => { /* ignore */ });
                            }
                        };
                        document.addEventListener('visibilitychange', resumeOnVisible);
                        IaraAudioTrace.log('arm-resumeOnVisible', {
                            el: audio,
                            ctrlId: ctrlTraceId,
                            note: reason || 'swapAndPlay:resume'
                        });
                    };

                    const attemptPlay = (isRetry) => {
                        if (!audio) {
                            finishSwapLock();
                            return;
                        }
                        markIaraPlayerHasStarted();
                        const playPromise = audio.play();
                        IaraAudioTrace.trackPlay(audio, playPromise, isRetry ? 'swapAndPlay:retry' : 'swapAndPlay', {
                            ctrlId: ctrlTraceId,
                            isSwapping: true
                        });
                        if (playPromise === undefined || typeof playPromise.then !== 'function') {
                            if (audio && !audio.paused) stopAdAudio();
                            finishSwapLock();
                            return;
                        }
                        playPromise.then(() => {
                            // play() resolveu: sessão da próxima faixa ativa; libera o ad.
                            clearSwapWatchdog();
                            stopAdAudio();
                            // Android costuma pintar MediaSession só com playback ativo.
                            if (__iaraNav.currentArt) {
                                setMediaSessionMetadata(__iaraNav.currentArt);
                            }
                            finishSwapLock();
                        }).catch((err) => {
                            if (err && err.name === 'AbortError') {
                                finishSwapLock();
                                return;
                            }
                            if (!isRetry && audio && currentUrl === targetUrl) {
                                let retried = false;
                                const retryOnce = () => {
                                    if (retried) return;
                                    retried = true;
                                    if (!audio) {
                                        finishSwapLock();
                                        return;
                                    }
                                    audio.removeEventListener('canplay', retryOnce);
                                    audio.removeEventListener('loadeddata', retryOnce);
                                    if (currentUrl !== targetUrl) {
                                        finishSwapLock();
                                        return;
                                    }
                                    attemptPlay(true);
                                };
                                audio.addEventListener('canplay', retryOnce);
                                audio.addEventListener('loadeddata', retryOnce);
                                if (audio.readyState >= 2) {
                                    retryOnce();
                                }
                                return;
                            }
                            if (err && err.name === 'NotAllowedError' && document.visibilityState !== 'visible') {
                                ensureAdHandoffWarm();
                                armResumeOnVisible('swapAndPlay:NotAllowedError');
                            } else {
                                console.error('Audio swap play error:', err);
                            }
                            finishSwapLock();
                        });
                    };

                    // Se o play() fica pendente com readyState=0 (não rejeita), reaquecer ad.
                    swapWatchdogTimer = setTimeout(() => {
                        swapWatchdogTimer = null;
                        if (!audio || currentUrl !== targetUrl) return;
                        if (!isSwapStuck()) return;
                        IaraAudioTrace.log('swapAndPlay-watchdog', {
                            el: audio,
                            ctrlId: ctrlTraceId,
                            isSwapping: true,
                            note: 'silent-stall-handoff',
                            extra: {
                                readyState: audio.readyState,
                                paused: audio.paused,
                                currentTime: audio.currentTime,
                                visibilityState: document.visibilityState
                            }
                        });
                        ensureAdHandoffWarm();
                        if (document.visibilityState !== 'visible') {
                            armResumeOnVisible('swapAndPlay:silentStall');
                        }
                    }, 2500);

                    attemptPlay(false);
                };

                processSwap(target);
            },
            getUrl() {
                // URL pretendida: pending coalescido tem prioridade sobre o swap em curso.
                return pendingSwapUrl || currentUrl;
            },
            isTransitioning() {
                return isSwappingAudio;
            },
            getCurrentTime() {
                return audio ? audio.currentTime : 0;
            },
            async play() {
                const el = ensure();
                if (!el) return false;
                if (!el.paused) {
                    ensurePreparedForPlayback();
                    syncPlaybackState();
                    return true;
                }
                // Next manual→ad / ad audível: não retomar a matéria.
                if (heldForAdBreak || isAdAudioPlaying()) {
                    IaraAudioTrace.log('toggle-blocked', {
                        el: el,
                        ctrlId: ctrlTraceId,
                        note: heldForAdBreak ? 'heldForAdBreak' : 'adAudioPlaying'
                    });
                    return false;
                }
                ensurePreparedForPlayback();
                // Exclusividade de reprodução: interrompe qualquer outro controlador ativo
                if (window.__iaraActiveFileController && window.__iaraActiveFileController !== ctrlApi) {
                    if (typeof window.__iaraActiveFileController.stop === 'function') {
                        window.__iaraActiveFileController.stop();
                    }
                }
                window.__iaraActiveFileController = ctrlApi;
                try {
                    markIaraPlayerHasStarted();
                    const dur = effectiveDuration(el);
                    if (dur && el.currentTime >= dur - 0.5) {
                        el.currentTime = 0;
                    }
                    if (el.readyState < 3) {
                        requestBufferingShow();
                    }
                    const playPromise = el.play();
                    IaraAudioTrace.trackPlay(el, playPromise, 'toggle', { ctrlId: ctrlTraceId });
                    await playPromise;
                    return true;
                } catch (err) {
                    if (err && err.name === 'AbortError') {
                        return true;
                    }
                    console.error('Audio play error:', err);
                    if (err && err.name === 'NotAllowedError') {
                        requestBufferingHide();
                        setChrome(false, true);
                        emitProgress();
                        return 'blocked';
                    }
                    cleanup();
                    return false;
                }
            },
            pause() {
                if (!audio || audio.paused) {
                    return true;
                }
                IaraAudioTrace.log('pause-call', {
                    el: audio,
                    ctrlId: ctrlTraceId,
                    note: 'ctrl:pause'
                });
                audio.pause();
                return true;
            },
            async toggle() {
                const el = ensure();
                if (!el) return false;
                if (!el.paused) {
                    IaraAudioTrace.log('pause-call', {
                        el: el,
                        ctrlId: ctrlTraceId,
                        note: 'toggle:pause'
                    });
                    el.pause();
                    return true;
                }
                return ctrlApi.play();
            },
            /**
             * Next manual: pausa a matéria e invalida retomada até swapAndPlay / release.
             * Não toca em adAudio.
             */
            holdForAdBreak() {
                heldForAdBreak = true;
                if (!audio || audio.paused) {
                    IaraAudioTrace.log('holdForAdBreak', {
                        el: audio,
                        ctrlId: ctrlTraceId,
                        note: 'already-paused',
                        extra: { heldForAdBreak: true }
                    });
                    return;
                }
                try {
                    IaraAudioTrace.log('pause-call', {
                        el: audio,
                        ctrlId: ctrlTraceId,
                        note: 'holdForAdBreak'
                    });
                    audio.pause();
                } catch (_) { /* ignore */ }
                IaraAudioTrace.log('holdForAdBreak', {
                    el: audio,
                    ctrlId: ctrlTraceId,
                    note: 'article-paused-for-ad',
                    extra: { heldForAdBreak: true, paused: audio ? audio.paused : null }
                });
            },
            releaseAdBreakHold() {
                heldForAdBreak = false;
            },
            seekRatio(ratio) {
                if (isAdAudioPlaying() || isAdBreakActive()) return false;
                const el = ensure();
                if (!el) return false;
                const dur = effectiveDuration(el);
                if (!(dur > 0)) return false;
                ensurePreparedForPlayback();
                const r = Math.max(0, Math.min(1, Number(ratio) || 0));
                const next = Math.max(0, Math.min(dur, dur * r));
                try {
                    el.currentTime = next;
                    emitProgress();
                    syncMediaSessionPositionState(true);
                    return true;
                } catch (_) {
                    return false;
                }
            },
            seek(seconds, fastSeek = false) {
                if (isAdAudioPlaying() || isAdBreakActive()) return false;
                const el = ensure();
                if (!el) return false;
                ensurePreparedForPlayback();
                const dur = effectiveDuration(el);
                const next = Math.max(0, Number(seconds) || 0);
                const clamped = dur > 0 ? Math.min(dur, next) : next;
                try {
                    if (fastSeek && typeof el.fastSeek === 'function') {
                        try {
                            el.fastSeek(clamped);
                        } catch (_) {
                            el.currentTime = clamped;
                        }
                    } else {
                        el.currentTime = clamped;
                    }
                    emitProgress();
                    syncMediaSessionPositionState(true);
                    return true;
                } catch (_) {
                    return false;
                }
            },
            preload() {
                ensure();
            },
            stop: cleanup,
            isPlaying: isPlayingNow,
            getDuration: () => effectiveDuration(audio),
            seekBy(delta) {
                // ±10s bloqueado enquanto o anúncio está audível.
                if (isAdAudioPlaying()) return false;
                const el = ensure();
                if (!el) return false;
                ensurePreparedForPlayback();
                const dur = effectiveDuration(el);
                try {
                    const next = Math.max(
                        0,
                        Math.min(dur > 0 ? dur : Number.POSITIVE_INFINITY, el.currentTime + Number(delta))
                    );
                    el.currentTime = next;
                    emitProgress();
                    syncMediaSessionPositionState(true);
                    return true;
                } catch (_) {
                    return false;
                }
            },
            setPlaybackRate(rate) {
                const el = ensure();
                if (!el) return;
                try {
                    el.playbackRate = Number(rate) || 1;
                    syncMediaSessionPositionState(true);
                } catch (_) { }
            },
            getPlaybackRate() {
                return audio ? audio.playbackRate : 1;
            },
            syncPositionState(force = true) {
                syncMediaSessionPositionState(force);
            },
            setVolume(vol) {
                const el = ensure();
                if (el) el.volume = Math.max(0, Math.min(1, vol));
            },
            getVolume() {
                return audio ? audio.volume : 1;
            },
            getMediaElement() {
                return audio;
            }
        };
        return ctrlApi;
    }

    // ── Estado de navegação do MediaSession (fonte única) ───────────────
    const __iaraNav = {
        currentSlug: null,
        currentArt: null,
        nextArt: null,
        prevArt: null,
        advance: null
    };

    /** Slug da faixa efetivamente em reprodução (sobrevive a rebind DOM atrasado em BG). */
    function getPlayingSlug(fallbackSlug) {
        if (__iaraNav.currentSlug) return String(__iaraNav.currentSlug);
        try {
            const mp = window.Iara && window.Iara.active && window.Iara.active.player;
            const fromDom = mp && mp.el ? mp.el.dataset.iaraCurrentArticle : '';
            if (fromDom) return String(fromDom);
        } catch (_) { /* ignore */ }
        return fallbackSlug ? String(fallbackSlug) : '';
    }

    /** Marca o player como já iniciado (scrub/tip liberados). */
    function markIaraPlayerHasStarted() {
        try {
            const mp = window.Iara && window.Iara.active && window.Iara.active.player;
            if (mp && mp.el) mp.el.classList.add('has-started');
        } catch (_) { /* ignore */ }
    }

    /**
     * Hover/seek do progresso: has-started OU áudio com metadata.
     * Ad break continua bloqueado no call site.
     */
    function canInteractProgress(controller, mpEl) {
        if (mpEl && mpEl.classList.contains('has-started')) return true;
        const audio = controller && typeof controller.getMediaElement === 'function'
            ? controller.getMediaElement()
            : null;
        return Boolean(audio && audio.currentSrc && audio.readyState >= 1);
    }

    /**
     * Atualiza player in-page + MediaSession para a faixa tocando.
     * Usado no advance seamless (rebind DOM pode não rodar em BG).
     */
    function applyPlayingArticleChrome(art) {
        if (!art || !art.slug) return;
        // Não sobrescrever "Anúncio" no meio do ad break.
        if (isAdBreakActive()) return;
        __iaraNav.currentSlug = art.slug;
        __iaraNav.currentArt = art;
        const activeCtrl = window.__iaraActiveFileController;
        const articleActive = Boolean(
            isArticleAudioPlaying() ||
            (activeCtrl && typeof activeCtrl.isTransitioning === 'function' && activeCtrl.isTransitioning())
        );
        if (articleActive || !isLofiActive()) {
            setMediaSessionMetadata(art);
        }

        const mp = window.Iara && window.Iara.active && window.Iara.active.player;
        if (!mp || !mp.el) return;

        // Não remover has-started: o tip/scrub do progresso não pode
        // depender do gap até o próximo speaking após advance/rebind.
        mp.el.dataset.iaraCurrentArticle = art.slug;
        delete mp.el.dataset.userInteracted;

        if (mp.title) mp.title.textContent = art.title || 'Qualquer Tecla';
        if (mp.author) {
            mp.author.textContent = (art.authors && art.authors.name) || 'Equipe Qualquer Tecla';
        }

        const rawThumb = art.featured_image || art.thumbnail || 'assets/img/placeholder-article.svg';
        const src = window.MockData && typeof window.MockData.assetPath === 'function'
            ? window.MockData.assetPath(rawThumb)
            : rawThumb;
        if (mp.cover) mp.cover.src = src;
        if (mp.ambientBg) mp.ambientBg.style.backgroundImage = `url(${src})`;

        if (mp.nextBtn) mp.nextBtn.disabled = isAdBreakActive() || !__iaraNav.nextArt;
        if (mp.prevBtn) mp.prevBtn.disabled = isAdBreakActive() || !__iaraNav.prevArt;

        requestAnimationFrame(() => {
            observeMarqueeTitles(mp);
        });

        if (window.FavoritesStore && mp.favBtn && mp.favIcon && mp.favCount) {
            mp.favIcon.classList.remove('ph-fill');
            mp.favIcon.classList.add('ph');
            mp.favIcon.style.color = '';
            mp.favCount.textContent = '—';
            mp.favBtn.setAttribute('aria-pressed', 'false');
            window.FavoritesStore.getState(art.slug).then((state) => {
                if (getPlayingSlug('') !== art.slug) return;
                if (state.isFavorited) {
                    mp.favIcon.classList.remove('ph');
                    mp.favIcon.classList.add('ph-fill');
                    mp.favIcon.style.color = 'var(--qualquer-tecla-gold)';
                    mp.favBtn.setAttribute('aria-pressed', 'true');
                } else {
                    mp.favIcon.classList.remove('ph-fill');
                    mp.favIcon.classList.add('ph');
                    mp.favIcon.style.color = '';
                    mp.favBtn.setAttribute('aria-pressed', 'false');
                }
                mp.favCount.textContent = state.total;
            }).catch(() => {
                if (getPlayingSlug('') !== art.slug) return;
                mp.favCount.textContent = '-';
            });
        }

        IaraAudioTrace.log('applyPlayingArticleChrome', {
            note: 'chrome+mediasession',
            extra: {
                slug: art.slug,
                title: art.title || null
            }
        });
    }

    let articleListPromise = null;
    let activeBindCleanup = null;
    let playerUiInterval = null;
    let handlingEnded = false;
    let outsideClickBound = false;
    let marqueeObserver = null;

    // Auto-next "próximo episódio": sessão isolada (não é generation global do áudio).
    let autoNextGen = 0;
    global.__iaraTraceAutoNextGen = autoNextGen;
    let autoNextTimer = null;
    let autoNextSession = null;

    function bumpAutoNextGen() {
        autoNextGen += 1;
        global.__iaraTraceAutoNextGen = autoNextGen;
        return autoNextGen;
    }

    const AD_BREAK_SEC = 8;
    const AD_BREAK_MS = AD_BREAK_SEC * 1000;
    const AD_BREAK_SRC = 'assets/audio/qt-ad-break.wav';
    const AD_BREAK_ARTWORK = 'assets/img/brand/qt-ad-break-cover.jpg?v=20261206mustard1';
    let adAudio = null;
    let adBreakChromeBackup = null;

    function stopAdAudio() {
        if (!adAudio) return;
        IaraAudioTrace.log('stopAdAudio', {
            el: adAudio,
            note: 'stopAdAudio'
        });
        try {
            adAudio.loop = false;
            IaraAudioTrace.log('pause-call', { el: adAudio, note: 'stopAdAudio' });
            adAudio.pause();
            // Não resetar currentTime aqui: seek→0 após ended gera blip audível
            // do início do wav. playAdAudio() já zera antes de tocar de novo.
        } catch (_) {
            /* ignore */
        }
    }

    /** Progresso visual do anúncio na barra/tempos do player (sem seek). */
    function updateAdBreakProgressUi() {
        if (!adAudio) return;
        if (!isAdBreakActive()) return;
        const mp = window.Iara && window.Iara.active && window.Iara.active.player;
        if (!mp) return;

        const cur = Math.max(0, Number(adAudio.currentTime) || 0);
        const durRaw = Number(adAudio.duration);
        const hasDur = Number.isFinite(durRaw) && durRaw > 0;
        const ratio = hasDur ? Math.max(0, Math.min(1, cur / durRaw)) : (adAudio.ended ? 1 : 0);

        if (mp.progressFill) mp.progressFill.style.width = (ratio * 100) + '%';
        if (mp.author) mp.author.textContent = 'Qualquer Tecla';
        if (mp.timeCurrent) mp.timeCurrent.textContent = formatTime(cur);
        if (mp.timeRemaining) {
            const rem = hasDur ? Math.max(0, durRaw - cur) : 0;
            mp.timeRemaining.textContent = '-' + formatTime(rem);
        }
    }

    function ensureAdProgressBinding() {
        if (!adAudio || adAudio.__iaraAdProgressBound) return;
        adAudio.__iaraAdProgressBound = true;
        const onTick = () => {
            updateAdBreakProgressUi();
        };
        adAudio.addEventListener('timeupdate', onTick);
        adAudio.addEventListener('durationchange', onTick);
        adAudio.addEventListener('seeked', onTick);
        adAudio.addEventListener('ended', () => {
            // Preenche a barra a 100% no instante do fim.
            if (!isAdBreakActive()) return;
            const mp = window.Iara && window.Iara.active && window.Iara.active.player;
            if (mp && mp.progressFill) mp.progressFill.style.width = '100%';
            updateAdBreakProgressUi();
        });
    }

    /**
     * Mantém o ad audível durante o handoff swap→próxima faixa (só BG).
     * Só prolonga um ad que ainda está tocando — nunca reinicia do zero após ended
     * (isso causava um trecho do início do anúncio ao avançar para a próxima faixa).
     */
    function ensureAdHandoffWarm() {
        if (!adAudio) return;
        if (document.visibilityState === 'visible') {
            // Em foreground o swap não precisa do ad como aquecedor.
            return;
        }
        try {
            // Ad já acabou ou está pausado: não dar play() / currentTime=0.
            if (adAudio.paused || adAudio.ended) {
                IaraAudioTrace.log('ensureAdHandoffWarm', {
                    el: adAudio,
                    note: 'skip-restart-ended-or-paused',
                    extra: {
                        paused: adAudio.paused,
                        ended: adAudio.ended,
                        currentTime: adAudio.currentTime
                    }
                });
                return;
            }
            adAudio.loop = true;
            IaraAudioTrace.log('ensureAdHandoffWarm', {
                el: adAudio,
                note: 'ad-loop-until-article-playing',
                extra: {
                    paused: adAudio.paused,
                    ended: adAudio.ended,
                    loop: adAudio.loop,
                    currentTime: adAudio.currentTime
                }
            });
        } catch (_) {
            /* ignore */
        }
    }

    function setMediaSessionAdBreak(/* remainingSec */) {
        if (!navigator.mediaSession) return;
        const artSrc = resolveAbsoluteUrl(AD_BREAK_ARTWORK);
        try {
            // Tempo do anúncio NÃO vai em artist (parece "author" no Now Playing).
            // Progresso fica só em time-current / time-remaining no player.
            navigator.mediaSession.metadata = new MediaMetadata({
                title: 'Anúncio',
                artist: 'Qualquer Tecla',
                album: 'Qualquer Tecla',
                artwork: [{ src: artSrc, sizes: '1024x1024', type: 'image/jpeg' }]
            });
            navigator.mediaSession.playbackState = 'playing';
            if (typeof navigator.mediaSession.setPositionState === 'function') {
                try {
                    navigator.mediaSession.setPositionState();
                } catch (_) {
                    try {
                        navigator.mediaSession.setPositionState({});
                    } catch (_) {}
                }
            }
        } catch (e) {
            console.warn('Erro ao definir metadados do anúncio no MediaSession:', e);
        }
    }

    /**
     * Avanço com ad break completo (manual / MediaSession next).
     * __iaraNav.advance permanece o swap imediato (pós-ad).
     */
    function requestAdvanceWithAd(targetArt) {
        if (!targetArt) return;
        // Next durante anúncio: ignorar (não pular, não iniciar segundo fluxo).
        if (isAdAudioPlaying()) return;
        if (isAdBreakActive()) {
            // Já em anúncio: segundo next = pular o ad e avançar.
            clearAutoNext();
            if (typeof __iaraNav.advance === 'function') {
                __iaraNav.advance(targetArt);
            }
            return;
        }
        if (isAutoNextActive()) {
            clearAutoNext();
        }

        // Artigo 1 ⏹️ antes do anúncio — não usa stopAdAudio; não toca adAudio.
        const activeCtrl = window.__iaraActiveFileController;
        if (activeCtrl && typeof activeCtrl.holdForAdBreak === 'function') {
            activeCtrl.holdForAdBreak();
        }

        startAutoNext(
            targetArt,
            getPlayingSlug(''),
            'ad',
            (art) => {
                if (typeof __iaraNav.advance === 'function') {
                    __iaraNav.advance(art);
                }
            },
            () => false
        );
    }

    function playAdAudio() {
        if (!adAudio) {
            adAudio = new Audio(resolveAbsoluteUrl(AD_BREAK_SRC));
            adAudio.preload = 'auto';
            IaraAudioTrace.noteEl(adAudio, 'ad');
            IaraAudioTrace.watchMedia(adAudio, 'ad');
            IaraAudioTrace.log('create-audio', {
                el: adAudio,
                note: 'playAdAudio:create',
                src: 'assets/audio/qt-ad-break.wav'
            });
        }
        ensureAdProgressBinding();
        try {
            // Sem loop na contagem do ad; o loop liga só no handoff (finishAdBreak/swap).
            adAudio.loop = false;
            IaraAudioTrace.log('pause-call', { el: adAudio, note: 'playAdAudio:reset' });
            adAudio.pause();
            adAudio.currentTime = 0;
            updateAdBreakProgressUi();
            const playPromise = adAudio.play();
            IaraAudioTrace.trackPlay(adAudio, playPromise, 'playAdAudio');
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch(() => {
                    /* ignore autoplay / abort */
                });
            }
        } catch (_) {
            /* ignore */
        }
    }

    function formatAdCountdown(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        return '0:' + (s < 10 ? '0' : '') + s;
    }

    function backupAdBreakChrome() {
        const mp = window.Iara && window.Iara.active && window.Iara.active.player;
        if (!mp || !mp.el) {
            adBreakChromeBackup = null;
            return;
        }
        adBreakChromeBackup = {
            title: mp.title ? String(mp.title.textContent || '') : '',
            author: mp.author ? String(mp.author.textContent || '') : '',
            timeCurrent: mp.timeCurrent ? String(mp.timeCurrent.textContent || '') : '',
            timeRemaining: mp.timeRemaining ? String(mp.timeRemaining.textContent || '') : ''
        };
    }

    function restoreAdBreakChrome() {
        if (!adBreakChromeBackup) return;
        const mp = window.Iara && window.Iara.active && window.Iara.active.player;
        const backup = adBreakChromeBackup;
        adBreakChromeBackup = null;
        if (!mp || !mp.el) return;
        if (mp.title) mp.title.textContent = backup.title;
        if (mp.author) mp.author.textContent = backup.author;
        if (mp.timeCurrent) mp.timeCurrent.textContent = backup.timeCurrent;
        if (mp.timeRemaining) mp.timeRemaining.textContent = backup.timeRemaining;
        refreshIaraTitleMarquees();
    }

    function updateAdBreakCountdown(remainingSec) {
        const label = 'Anúncio';
        const timeStr = formatAdCountdown(remainingSec);
        const mp = window.Iara && window.Iara.active && window.Iara.active.player;
        if (mp) {
            if (mp.title) mp.title.textContent = label;
            // Autor = marca; tempo fica só nos campos de tempo / barra.
            if (mp.author) mp.author.textContent = 'Qualquer Tecla';
            const adCover = resolveAbsoluteUrl(AD_BREAK_ARTWORK);
            if (mp.cover) mp.cover.src = adCover;
            if (mp.ambientBg) mp.ambientBg.style.backgroundImage = `url(${adCover})`;
            // Título curto: reavaliar marquee (não herdar animação da matéria anterior).
            refreshIaraTitleMarquees();
        }
        setMediaSessionAdBreak(remainingSec);
        updateAdBreakProgressUi();
        getPlayButtons().forEach((btn) => {
            let count = btn.querySelector('.iara-auto-next-count');
            if (!count) {
                btn.insertAdjacentHTML(
                    'beforeend',
                    '<span class="iara-auto-next-count" aria-hidden="true">' +
                        '<span class="iara-auto-next-count__label"></span>' +
                        '<span class="iara-auto-next-count__time"></span>' +
                    '</span>'
                );
                count = btn.querySelector('.iara-auto-next-count');
            }
            if (!count) return;
            const labelEl = count.querySelector('.iara-auto-next-count__label');
            const timeEl = count.querySelector('.iara-auto-next-count__time');
            if (labelEl) labelEl.textContent = label;
            if (timeEl) timeEl.textContent = timeStr;
            btn.setAttribute('aria-label', 'Anúncio em reprodução — clique para cancelar');
        });
    }

    const PLAY_RING_HTML =
        '<svg class="iara-auto-next-ring" viewBox="0 0 44 44" width="44" height="44" aria-hidden="true" focusable="false">' +
        '<circle class="iara-auto-next-ring__track" cx="22" cy="22" r="20.75" fill="none" />' +
        '<circle class="iara-auto-next-ring__prog" cx="22" cy="22" r="20.75" fill="none" pathLength="100" />' +
        '</svg>';

    /** Mini + expanded play buttons that share visual ring states. */
    function getPlayButtons() {
        return [
            document.getElementById('iara-player-play-mini'),
            document.getElementById('iara-player-play-expanded')
        ].filter(Boolean);
    }

    /**
     * Marca o player como sem áudio utilizável (não confundir com loading).
     * Desabilita só controles de reprodução; expand/fav/share/nav permanecem.
     */
    function setIaraPlaybackUnavailable(unavailable) {
        const mp =
            window.Iara && window.Iara.active && window.Iara.active.player
                ? window.Iara.active.player
                : null;
        const playerEl =
            (mp && mp.el) || document.getElementById('iara-audio-player');
        if (playerEl) {
            playerEl.classList.toggle('is-unavailable', !!unavailable);
        }

        getPlayButtons().forEach((btn) => {
            btn.disabled = !!unavailable;
            if (unavailable) {
                btn.setAttribute('aria-disabled', 'true');
            } else {
                btn.removeAttribute('aria-disabled');
            }
        });

        if (!mp) return;

        if (mp.seekBackBtn) {
            mp.seekBackBtn.disabled = !!unavailable;
            if (unavailable) mp.seekBackBtn.setAttribute('aria-disabled', 'true');
            else mp.seekBackBtn.removeAttribute('aria-disabled');
        }
        if (mp.seekForwardBtn) {
            mp.seekForwardBtn.disabled = !!unavailable;
            if (unavailable) mp.seekForwardBtn.setAttribute('aria-disabled', 'true');
            else mp.seekForwardBtn.removeAttribute('aria-disabled');
        }
        if (mp.speedControl) {
            mp.speedControl.disabled = !!unavailable;
            if (unavailable) {
                mp.speedControl.setAttribute('aria-disabled', 'true');
                mp.speedControl.removeAttribute('data-bs-toggle');
            } else {
                mp.speedControl.removeAttribute('aria-disabled');
                mp.speedControl.setAttribute('data-bs-toggle', 'dropdown');
            }
        }
    }

    /** Update play/pause glyph without wiping the ring SVG. */
    function setPlayBtnIcon(btn, iconClass) {
        if (!btn) return;
        let icon = btn.querySelector('i');
        if (!icon) {
            btn.insertAdjacentHTML('afterbegin', '<i class="' + iconClass + '"></i>');
            return;
        }
        icon.className = iconClass;
    }

    /** Structural only: ensure SVG ring exists. Does not set state classes. */
    function ensurePlayRing(btn) {
        if (!btn) return null;
        let ring = btn.querySelector('.iara-auto-next-ring');
        if (ring) return ring;
        let icon = btn.querySelector('i');
        if (!icon) {
            btn.insertAdjacentHTML('afterbegin', '<i class="ph-fill ph-play-circle"></i>');
            icon = btn.querySelector('i');
        }
        if (icon && icon.insertAdjacentHTML) {
            icon.insertAdjacentHTML('afterend', PLAY_RING_HTML);
        } else {
            btn.insertAdjacentHTML('beforeend', PLAY_RING_HTML);
        }
        return btn.querySelector('.iara-auto-next-ring');
    }

    /** Remove ring only when neither auto-next nor loading is active. */
    function removePlayRingIfIdle(btn) {
        if (!btn) return;
        if (
            btn.classList.contains('is-auto-next') ||
            btn.classList.contains('is-ad-break') ||
            btn.classList.contains('is-audio-loading')
        ) {
            return;
        }
        const ring = btn.querySelector('.iara-auto-next-ring');
        if (ring) ring.remove();
    }

    function clearPlayBtnLoadingUi() {
        const player = document.getElementById('iara-audio-player');
        getPlayButtons().forEach((btn) => {
            btn.classList.remove('is-audio-loading');
            btn.removeAttribute('aria-busy');
            removePlayRingIfIdle(btn);
        });
        if (player) player.classList.remove('is-audio-loading');
    }

    function isAutoNextActive() {
        return Boolean(autoNextSession);
    }

    function isAdBreakActive() {
        return Boolean(autoNextSession && autoNextSession.mode === 'ad');
    }

    /** Anúncio efetivamente audível (fonte de verdade para bloquear play da matéria). */
    function isAdAudioPlaying() {
        return Boolean(adAudio && !adAudio.paused && !adAudio.ended);
    }

    /** Desabilita −10 / ◀ / ▶ / +10 durante o anúncio; reativa ao sair. */
    function setAdTransportButtonsLocked(locked) {
        const mp = window.Iara && window.Iara.active && window.Iara.active.player;
        if (!mp) return;
        const playerEl = mp.el || document.getElementById('iara-audio-player');
        const unavailable = Boolean(playerEl && playerEl.classList.contains('is-unavailable'));
        const lock = Boolean(locked);

        const setBtn = (btn, forceDisable) => {
            if (!btn) return;
            const disable = forceDisable || unavailable;
            btn.disabled = disable;
            if (disable) btn.setAttribute('aria-disabled', 'true');
            else btn.removeAttribute('aria-disabled');
        };

        // ±10s: só ad ou unavailable
        setBtn(mp.seekBackBtn, lock);
        setBtn(mp.seekForwardBtn, lock);

        // Next/Prev: durante ad forçar off; ao sair, respeitar vizinhos da lista
        if (lock) {
            setBtn(mp.prevBtn, true);
            setBtn(mp.nextBtn, true);
        } else {
            setBtn(mp.prevBtn, !__iaraNav.prevArt);
            setBtn(mp.nextBtn, !__iaraNav.nextArt);
        }
    }

    function restoreAutoNextUi() {
        const player = document.getElementById('iara-audio-player');
        getPlayButtons().forEach((btn) => {
            btn.classList.remove('is-auto-next');
            btn.classList.remove('is-ad-break');
            btn.style.removeProperty('--iara-auto-next-drain-duration');
            btn.querySelectorAll('.iara-auto-next-count').forEach((el) => el.remove());
            if (!btn.querySelector('i')) {
                btn.insertAdjacentHTML('afterbegin', '<i class="ph-fill ph-play-circle"></i>');
            }
            removePlayRingIfIdle(btn);
            if (
                !btn.getAttribute('aria-label') ||
                /próximo artigo|anúncio/i.test(btn.getAttribute('aria-label') || '')
            ) {
                btn.setAttribute('aria-label', 'Reproduzir');
            }
        });
        if (player) {
            player.classList.remove('is-auto-next');
            player.classList.remove('is-ad-break');
            player.style.removeProperty('--iara-auto-next-drain-duration');
        }
        restoreAdBreakChrome();
        setAdTransportButtonsLocked(false);
    }

    /**
     * @param {{ keepAdAudio?: boolean }} [opts] — keepAdAudio: preserva ad durante handoff swapAndPlay
     */
    function clearAutoNext(opts) {
        bumpAutoNextGen();
        IaraAudioTrace.log('clearAutoNext', {
            note: 'clearAutoNext',
            extra: { keepAdAudio: !!(opts && opts.keepAdAudio) }
        });
        if (autoNextTimer) {
            clearInterval(autoNextTimer);
            autoNextTimer = null;
        }
        // Em handoff seamless, o ad permanece até playing/play resolve da próxima faixa.
        if (!(opts && opts.keepAdAudio)) {
            stopAdAudio();
            // Cancelamento do ad (play/dismiss): permite retomar matéria depois.
            const activeCtrl = window.__iaraActiveFileController;
            if (activeCtrl && typeof activeCtrl.releaseAdBreakHold === 'function') {
                activeCtrl.releaseAdBreakHold();
            }
        }
        autoNextSession = null;
        restoreAutoNextUi();
    }

    /**
     * @param {number} [drainSec] — duração visual do anel; omitir = default CSS (5s)
     * @param {{ adBreak?: boolean, remainingSec?: number }} [opts]
     */
    function renderAutoNextUi(drainSec, opts) {
        const player = document.getElementById('iara-audio-player');
        const buttons = getPlayButtons();
        if (!buttons.length) return;
        const isAd = Boolean(opts && opts.adBreak);
        const drainValue = Number.isFinite(drainSec) && drainSec > 0 ? drainSec + 's' : '';
        if (player) {
            player.classList.add('is-auto-next');
            player.classList.toggle('is-ad-break', isAd);
            if (drainValue) player.style.setProperty('--iara-auto-next-drain-duration', drainValue);
            else player.style.removeProperty('--iara-auto-next-drain-duration');
        }
        buttons.forEach((btn) => {
            if (drainValue) btn.style.setProperty('--iara-auto-next-drain-duration', drainValue);
            else btn.style.removeProperty('--iara-auto-next-drain-duration');
            btn.classList.toggle('is-ad-break', isAd);
            if (!btn.classList.contains('is-auto-next')) {
                btn.classList.add('is-auto-next');
                if (!btn.querySelector('i')) {
                    btn.insertAdjacentHTML('afterbegin', '<i class="ph-fill ph-play-circle"></i>');
                }
                btn.querySelectorAll('.iara-auto-next-count').forEach((el) => el.remove());
                ensurePlayRing(btn);
            } else {
                ensurePlayRing(btn);
            }
            if (isAd) {
                btn.setAttribute('aria-label', 'Anúncio em reprodução — clique para cancelar');
            } else {
                btn.setAttribute('aria-label', 'Próximo artigo em breve — clique para cancelar');
            }
        });
        if (isAd) {
            const remaining = Number.isFinite(opts.remainingSec) ? opts.remainingSec : AD_BREAK_SEC;
            updateAdBreakCountdown(remaining);
        }
        setAdTransportButtonsLocked(isAd);
    }

    /**
     * Finaliza o ad break com uma única fonte de verdade (timer JS).
     * Invalida a sessão antes de avançar para impedir callbacks obsoletos.
     * Mantém adAudio tocando durante o handoff — stop só em playing/play resolve.
     */
    function finishAdBreak(myGen, advanceFn) {
        if (autoNextGen !== myGen) return;
        if (!autoNextSession || autoNextSession.gen !== myGen || autoNextSession.mode !== 'ad') return;

        const art = autoNextSession.nextArt;
        if (autoNextTimer) {
            clearInterval(autoNextTimer);
            autoNextTimer = null;
        }
        autoNextSession = null;
        bumpAutoNextGen();
        // Se o wav ainda toca (handoff cedo em BG), prolonga com loop.
        // Se já ended: silenciar — não reaquecer do início.
        if (adAudio && !adAudio.paused && !adAudio.ended) {
            ensureAdHandoffWarm();
        } else {
            stopAdAudio();
        }
        IaraAudioTrace.log('finishAdBreak', {
            note: 'finishAdBreak',
            extra: {
                myGen: myGen,
                nextSlug: art && art.slug ? art.slug : null,
                keepAdPlaying: !!(adAudio && !adAudio.paused && !adAudio.ended),
                adLoop: !!(adAudio && adAudio.loop)
            }
        });
        restoreAutoNextUi();
        if (typeof advanceFn === 'function' && art) {
            advanceFn(art);
        }
    }

    /**
     * @param {object} nextArt
     * @param {string} sourceSlug
     * @param {'early'|'ended-fallback'|'ad'} mode
     * @param {(art: object) => void} [advanceFn] — obrigatório em ended-fallback e ad
     * @param {() => boolean} [getIsDead] — consulta dead atual no tick do timer
     */
    function startAutoNext(nextArt, sourceSlug, mode, advanceFn, getIsDead) {
        if (!nextArt) return;
        if (isAutoNextActive()) return;

        if (autoNextTimer) {
            clearInterval(autoNextTimer);
            autoNextTimer = null;
        }
        const myGen = bumpAutoNextGen();
        const slug = String(sourceSlug || '');
        let resolvedMode = 'early';
        if (mode === 'ad') resolvedMode = 'ad';
        else if (mode === 'ended-fallback') resolvedMode = 'ended-fallback';

        const isTimed = resolvedMode === 'ad' || resolvedMode === 'ended-fallback';
        const remainingSec = resolvedMode === 'ad'
            ? AD_BREAK_SEC
            : (resolvedMode === 'ended-fallback' ? 5 : undefined);

        autoNextSession = {
            gen: myGen,
            mode: resolvedMode,
            nextArt,
            sourceSlug: slug,
            remaining: remainingSec,
            startedAt: resolvedMode === 'ad' ? performance.now() : undefined
        };

        IaraAudioTrace.log('startAutoNext', {
            note: 'startAutoNext',
            extra: {
                mode: resolvedMode,
                myGen: myGen,
                sourceSlug: slug,
                nextSlug: nextArt && nextArt.slug ? nextArt.slug : null
            }
        });

        if (resolvedMode === 'ad') {
            backupAdBreakChrome();
            renderAutoNextUi(AD_BREAK_SEC, { adBreak: true, remainingSec: AD_BREAK_SEC });
            updateAdBreakCountdown(AD_BREAK_SEC);
            playAdAudio();
        } else {
            renderAutoNextUi();
        }

        if (!isTimed) return;
        if (typeof advanceFn !== 'function') return;

        if (resolvedMode === 'ad') {
            // Avança quando o wav do ad termina (áudio separado completo).
            // Fallback de segurança se 'ended' não disparar.
            let adFinishArmed = false;
            const tryFinishAd = () => {
                if (adFinishArmed) return;
                if (autoNextGen !== myGen) return;
                if (!autoNextSession || autoNextSession.gen !== myGen || autoNextSession.mode !== 'ad') return;
                adFinishArmed = true;
                if (adAudio) {
                    try { adAudio.removeEventListener('ended', onAdEndedNatural); } catch (_) { /* ignore */ }
                }
                const currentSlug = getPlayingSlug('');
                if (slug && currentSlug && currentSlug !== slug) {
                    clearAutoNext();
                    return;
                }
                finishAdBreak(myGen, advanceFn);
            };
            const onAdEndedNatural = () => {
                IaraAudioTrace.log('ad-ended-natural', {
                    el: adAudio,
                    note: 'ad-break-complete'
                });
                tryFinishAd();
            };
            if (adAudio) {
                adAudio.loop = false;
                adAudio.addEventListener('ended', onAdEndedNatural);
            }

            autoNextTimer = setInterval(() => {
                if (autoNextGen !== myGen) return;
                if (!autoNextSession || autoNextSession.gen !== myGen || autoNextSession.mode !== 'ad') return;
                if (typeof getIsDead === 'function' && getIsDead()) {
                    clearAutoNext();
                    return;
                }

                const startedAt = autoNextSession.startedAt || performance.now();
                const elapsed = performance.now() - startedAt;
                const adDurMs = (adAudio && Number.isFinite(adAudio.duration) && adAudio.duration > 0)
                    ? (adAudio.duration * 1000)
                    : AD_BREAK_MS;
                const totalMs = Math.max(AD_BREAK_MS, adDurMs);

                const remainingMs = Math.max(0, totalMs - elapsed);
                const remainingDisplay = Math.max(0, Math.ceil(remainingMs / 1000));
                if (autoNextSession.remaining !== remainingDisplay) {
                    autoNextSession.remaining = remainingDisplay;
                    updateAdBreakCountdown(remainingDisplay || 0);
                }

                // Fallback: wav deveria ter disparado 'ended'; margem de 1.5s.
                if (elapsed >= totalMs + 1500) {
                    tryFinishAd();
                }
            }, 100);
            return;
        }

        // ended-fallback: countdown legado de 5s (sem áudio de anúncio).
        autoNextTimer = setInterval(() => {
            if (autoNextGen !== myGen) return;
            if (!autoNextSession || autoNextSession.gen !== myGen) return;
            if (typeof getIsDead === 'function' && getIsDead()) {
                clearAutoNext();
                return;
            }

            autoNextSession.remaining -= 1;
            if (autoNextSession.remaining > 0) {
                return;
            }

            if (autoNextGen !== myGen) return;
            if (!autoNextSession || autoNextSession.gen !== myGen) return;
            if (typeof getIsDead === 'function' && getIsDead()) {
                clearAutoNext();
                return;
            }
            const currentSlug = getPlayingSlug('');
            if (slug && currentSlug && currentSlug !== slug) {
                clearAutoNext();
                return;
            }

            const art = autoNextSession.nextArt;
            clearInterval(autoNextTimer);
            autoNextTimer = null;
            autoNextSession = null;
            bumpAutoNextGen();
            restoreAutoNextUi();
            advanceFn(art);
        }, 1000);
    }

    function loadArticleList() {
        if (!window.API || typeof window.API.getAllArticles !== 'function') {
            return Promise.resolve([]);
        }
        if (!articleListPromise) {
            articleListPromise = window.API.getAllArticles()
                .then((list) => list || [])
                .catch(() => []);
        }
        return articleListPromise;
    }

    function neighborsFor(list, slug) {
        const idx = (list || []).findIndex((a) => a && a.slug === slug);
        if (idx < 0) return { nextArt: null, prevArt: null };
        return {
            nextArt: idx < list.length - 1 ? list[idx + 1] : null,
            prevArt: idx > 0 ? list[idx - 1] : null
        };
    }

    function applyNavNeighbors(slug) {
        return loadArticleList().then((list) => {
            const neighbors = neighborsFor(list, slug);
            __iaraNav.nextArt = neighbors.nextArt;
            __iaraNav.prevArt = neighbors.prevArt;
            return neighbors;
        });
    }

    /**
     * Marquee só se o título realmente transborda o container.
     * Textos curtos (ex.: "Anúncio") ficam estáticos.
     */
    function syncTitleMarquee(tEl) {
        if (!tEl) return;
        const parent = tEl.parentElement;
        if (!parent) return;

        tEl.classList.remove('is-marquee');
        parent.classList.remove('has-marquee');
        tEl.style.removeProperty('--marquee-dist');
        // Força layout sem animação antes de medir.
        void tEl.offsetWidth;

        const scrollW = tEl.scrollWidth;
        const clientW = tEl.clientWidth;
        const overflow = scrollW - clientW;
        // Folga anti-jitter: só anima se passar de ~8px.
        if (!(clientW > 0 && overflow > 8)) return;

        tEl.classList.add('is-marquee');
        parent.classList.add('has-marquee');
        tEl.style.setProperty('--marquee-dist', '-' + (overflow + 24) + 'px');
    }

    function refreshIaraTitleMarquees() {
        const mp = window.Iara && window.Iara.active && window.Iara.active.player;
        if (!mp) return;
        const titles = [];
        if (mp.miniEl) titles.push(mp.miniEl.querySelector('#iara-player-title-mini'));
        if (mp.expandedEl) titles.push(mp.expandedEl.querySelector('#iara-player-title-expanded'));
        titles.forEach((tEl) => {
            if (!tEl) return;
            if (tEl.__iaraMarqueeFrame) cancelAnimationFrame(tEl.__iaraMarqueeFrame);
            tEl.__iaraMarqueeFrame = requestAnimationFrame(() => {
                tEl.__iaraMarqueeFrame = 0;
                syncTitleMarquee(tEl);
            });
        });
    }

    function ensureMarqueeObserver() {
        if (marqueeObserver || typeof ResizeObserver !== 'function') return marqueeObserver;
        marqueeObserver = new ResizeObserver((entries) => {
            entries.forEach((entry) => {
                const parent = entry.target;
                const tEl = parent.querySelector('.iara-player-mini__title, .iara-player-expanded__title');
                if (!tEl) return;
                if (tEl.__iaraMarqueeFrame) cancelAnimationFrame(tEl.__iaraMarqueeFrame);
                tEl.__iaraMarqueeFrame = requestAnimationFrame(() => {
                    tEl.__iaraMarqueeFrame = 0;
                    syncTitleMarquee(tEl);
                });
            });
        });
        return marqueeObserver;
    }

    function observeMarqueeTitles(mp) {
        const observer = ensureMarqueeObserver();
        if (!observer || !mp) return;
        try {
            observer.disconnect();
        } catch (_) {
            /* ignore */
        }
        const titles = [];
        if (mp.miniEl) titles.push(mp.miniEl.querySelector('#iara-player-title-mini'));
        if (mp.expandedEl) titles.push(mp.expandedEl.querySelector('#iara-player-title-expanded'));
        titles.forEach((titleEl) => {
            if (titleEl && titleEl.parentElement) {
                observer.observe(titleEl.parentElement);
            }
        });
        refreshIaraTitleMarquees();
    }

    function ensureOutsideClickListener() {
        if (outsideClickBound) return;
        outsideClickBound = true;
        document.addEventListener('click', (e) => {
            const activeMp = window.Iara && window.Iara.active && window.Iara.active.player;
            if (!activeMp || !activeMp.el) return;
            if (!activeMp.el.classList.contains('is-expanded')) return;
            if (activeMp.el.contains(e.target)) return;
            activeMp.el.classList.remove('is-expanded');
            document.body.classList.remove('iara-is-expanded');
        });
    }

    function clearPlayerUiInterval() {
        if (playerUiInterval) {
            clearInterval(playerUiInterval);
            playerUiInterval = null;
        }
    }

    function syncArticleCollapseLock(locked) {
        if (global.ArticleExpand && typeof global.ArticleExpand.setCollapseLocked === 'function') {
            global.ArticleExpand.setCollapseLocked(Boolean(locked));
        }
    }

    function isArticleAudioPlaying() {
        const ctrl = global.__iaraActiveFileController;
        return Boolean(
            ctrl &&
            typeof ctrl.isArticleController === 'function' &&
            ctrl.isArticleController() &&
            typeof ctrl.isPlaying === 'function' &&
            ctrl.isPlaying()
        );
    }

    const registerMediaSessionHandlers = () => {
        if (!navigator.mediaSession) return;
        try {
            navigator.mediaSession.setActionHandler('play', () => {
                // Não ressuscitar matéria enquanto o anúncio toca.
                if (isAdAudioPlaying() || isAdBreakActive()) return;
                const ctrl = window.__iaraActiveFileController;
                if (!ctrl) return;
                if (typeof ctrl.play === 'function') {
                    ctrl.play();
                } else if (typeof ctrl.isPlaying !== 'function' || !ctrl.isPlaying()) {
                    ctrl.toggle();
                }
            });
            navigator.mediaSession.setActionHandler('pause', () => {
                // Não interferir no adAudio; ignore pause de matéria durante anúncio.
                if (isAdAudioPlaying() || isAdBreakActive()) return;
                const ctrl = window.__iaraActiveFileController;
                if (!ctrl) return;
                if (typeof ctrl.pause === 'function') {
                    ctrl.pause();
                } else if (typeof ctrl.isPlaying === 'function' && ctrl.isPlaying()) {
                    ctrl.toggle();
                }
            });
            navigator.mediaSession.setActionHandler('nexttrack', () => {
                if (isAdAudioPlaying()) return;
                if (__iaraNav.nextArt) {
                    requestAdvanceWithAd(__iaraNav.nextArt);
                }
            });
            navigator.mediaSession.setActionHandler('previoustrack', () => {
                if (isAdAudioPlaying()) return;
                if (__iaraNav.prevArt && typeof __iaraNav.advance === 'function') {
                    __iaraNav.advance(__iaraNav.prevArt);
                } else {
                    const ctrl = window.__iaraActiveFileController;
                    if (ctrl && typeof ctrl.seek === 'function') {
                        ctrl.seek(0);
                    } else if (ctrl && typeof ctrl.seekRatio === 'function') {
                        ctrl.seekRatio(0);
                    }
                }
            });
            try {
                navigator.mediaSession.setActionHandler('seekto', (details) => {
                    if (isAdAudioPlaying() || isAdBreakActive()) return;
                    const ctrl = window.__iaraActiveFileController;
                    if (!ctrl) return;
                    if (!details || typeof details.seekTime !== 'number' || !Number.isFinite(details.seekTime)) return;
                    if (typeof ctrl.seek === 'function') {
                        ctrl.seek(details.seekTime, Boolean(details.fastSeek));
                    }
                });
            } catch (_) { }
            try {
                navigator.mediaSession.setActionHandler('seekbackward', null);
                navigator.mediaSession.setActionHandler('seekforward', null);
            } catch (_) { }
        } catch (_) { }
    };

    if (!isLofiActive()) {
        registerMediaSessionHandlers();
    }

    /**
     * @param {HTMLButtonElement} button
     * @param {object} article
     */
    function bind(button, article) {
        if (!button || !article) return null;

        if (typeof activeBindCleanup === 'function') {
            activeBindCleanup();
        }

        let dead = false;
        let autoNextDismissed = false;
        let hadFiniteDuration = false;
        // Faixa deste bind; advance seamless atualiza currentSlug/currentArt mesmo sem rebind.
        __iaraNav.currentSlug = article.slug;
        __iaraNav.currentArt = article;
        const highlighter = createHighlighter(article ? article.slug : null);

        const setPlayBtnLoading = (on) => {
            if (dead) return;
            const buttons = getPlayButtons();
            const player = document.getElementById('iara-audio-player');
            if (!buttons.length) return;

            if (on) {
                // Prioridade visual: auto-next / ad-break > loading
                if (
                    isAutoNextActive() ||
                    buttons.some((b) => b.classList.contains('is-auto-next') || b.classList.contains('is-ad-break'))
                ) {
                    return;
                }
                buttons.forEach((btn) => {
                    btn.classList.add('is-audio-loading');
                    ensurePlayRing(btn);
                    btn.setAttribute('aria-busy', 'true');
                });
                if (player) player.classList.add('is-audio-loading');
                return;
            }

            buttons.forEach((btn) => {
                btn.classList.remove('is-audio-loading');
                btn.removeAttribute('aria-busy');
                removePlayRingIfIdle(btn);
            });
            if (player) player.classList.remove('is-audio-loading');
        };

        const onBuffering = (isBuffering) => {
            setPlayBtnLoading(Boolean(isBuffering));
        };

        activeBindCleanup = () => {
            dead = true;
            syncArticleCollapseLock(false);
            clearAutoNext();
            clearPlayBtnLoadingUi();
            clearPlayerUiInterval();
            highlighter.reset();
            document.body.classList.remove('iara-is-expanded');
            document.body.classList.remove('iara-is-dragging');
        };

        const audioUrl = String(article.audio_full_url || '').trim();
        const canFile = Boolean(audioUrl);

        // Adoção do controller: URL pretendida (pending||current) OU transição em curso.
        const activeCtrl = window.__iaraActiveFileController;
        const sameUrl = Boolean(
            activeCtrl &&
            typeof activeCtrl.getUrl === 'function' &&
            audioUrl &&
            isSameAudioResource(activeCtrl.getUrl() || '', audioUrl)
        );
        const adoptTransitioning = Boolean(
            activeCtrl &&
            !sameUrl &&
            typeof activeCtrl.isTransitioning === 'function' &&
            activeCtrl.isTransitioning()
        );
        const adopt = sameUrl || adoptTransitioning;

        let controller = null;
        let isDraggingProgress = false;

        const updateTimeUI = (cur, dur) => {
            const mp = window.Iara && window.Iara.active && window.Iara.active.player;
            if (!mp) return;
            const rem = Math.max(0, dur - cur);
            const currentStr = formatTime(cur);
            const remainStr = '-' + formatTime(rem);
            if (mp.timeCurrent) mp.timeCurrent.textContent = currentStr;
            if (mp.timeRemaining) mp.timeRemaining.textContent = remainStr;
        };

        const updateProgressUI = (ratio) => {
            const mp = window.Iara && window.Iara.active && window.Iara.active.player;
            if (!mp || !mp.progressFill) return;
            mp.progressFill.style.width = (ratio * 100) + '%';
        };

            const onProgress = (data) => {
            if (dead || !data) return;
            if (isDraggingProgress) return;
            // Durante anúncio, a barra/tempo vêm de adAudio — não sobrescrever.
            if (isAdBreakActive() || isAdAudioPlaying()) return;

            const cur = Number(data.current) || 0;
            const durRaw = Number(data.duration);
            const dur = Number.isFinite(durRaw) ? durRaw : 0;
            const ratio = dur > 0 ? (cur / dur) : 0;

            if (highlighter && typeof highlighter.highlight === 'function') {
                highlighter.highlight(ratio, cur, dur);
            }

            updateTimeUI(cur, dur);
            updateProgressUI(ratio);

            // Auto-next antecipado: faltam <= 5s (só com duration finita).
            if (
                !autoNextDismissed &&
                !isAutoNextActive() &&
                __iaraNav.nextArt &&
                Number.isFinite(durRaw) &&
                durRaw > 0 &&
                cur >= durRaw - 5
            ) {
                hadFiniteDuration = true;
                startAutoNext(__iaraNav.nextArt, getPlayingSlug(article.slug), 'early');
            } else if (Number.isFinite(durRaw) && durRaw > 0) {
                hadFiniteDuration = true;
            }
        };

        const updateIaraPlayerState = (speaking, paused) => {
            if (dead) return;
            if (!window.Iara || !window.Iara.active) return;
            const mp = window.Iara.active.player;
            if (!mp || !mp.el) return;

            // Bind obsoleto após advance seamless: não reverter capa/título/MediaSession.
            const playingSlug = getPlayingSlug(article.slug);
            const bindOwnsChrome = !playingSlug || playingSlug === article.slug;

            if (bindOwnsChrome && mp.el.dataset.iaraCurrentArticle !== article.slug) {
                applyPlayingArticleChrome(article);
            }

            const isActuallyPaused = paused || !speaking;

            if (speaking) {
                mp.el.classList.add('has-started');
            }

            const syncPlayIcon = (isPaused) => {
                const iconClass = isPaused ? 'ph-fill ph-play-circle' : 'ph-fill ph-pause-circle';
                const label = isPaused ? 'Reproduzir' : 'Pausar';
                const autoNext = isAutoNextActive();
                const adBreak = isAdBreakActive();
                getPlayButtons().forEach((btn) => {
                    setPlayBtnIcon(btn, iconClass);
                    if (adBreak || btn.classList.contains('is-ad-break')) {
                        btn.setAttribute('aria-label', 'Anúncio em reprodução — clique para cancelar');
                    } else if (autoNext || btn.classList.contains('is-auto-next')) {
                        btn.setAttribute('aria-label', 'Próximo artigo em breve — clique para cancelar');
                    } else {
                        btn.setAttribute('aria-label', label);
                    }
                });
            };

            if (isActuallyPaused) {
                mp.el.classList.add('is-paused');
                syncPlayIcon(true);
            } else {
                mp.el.classList.remove('is-paused');
                syncPlayIcon(false);
            }
        };

        const syncNavButtons = () => {
            if (dead) return;
            if (!window.Iara || !window.Iara.active || !window.Iara.active.player) return;
            const mp = window.Iara.active.player;
            // Durante anúncio, manter Next/Prev apagados (não reabilitar via vizinhos).
            if (isAdBreakActive()) {
                if (mp.nextBtn) {
                    mp.nextBtn.disabled = true;
                    mp.nextBtn.setAttribute('aria-disabled', 'true');
                }
                if (mp.prevBtn) {
                    mp.prevBtn.disabled = true;
                    mp.prevBtn.setAttribute('aria-disabled', 'true');
                }
                return;
            }
            if (mp.nextBtn) {
                mp.nextBtn.disabled = !__iaraNav.nextArt;
                if (__iaraNav.nextArt) mp.nextBtn.removeAttribute('aria-disabled');
                else mp.nextBtn.setAttribute('aria-disabled', 'true');
            }
            if (mp.prevBtn) {
                mp.prevBtn.disabled = !__iaraNav.prevArt;
                if (__iaraNav.prevArt) mp.prevBtn.removeAttribute('aria-disabled');
                else mp.prevBtn.setAttribute('aria-disabled', 'true');
            }
        };

        // Sempre recalcular vizinhos para o slug da faixa/página atual.
        // (Não pular em adoptTransitioning — nextArt obsoleto quebrava o 2º ended.)
        const navReady = applyNavNeighbors(article.slug);
        navReady.then(() => {
            if (dead) return;
            syncNavButtons();
            const isPlaying = controller ? controller.isPlaying() : false;
            updateIaraPlayerState(isPlaying, !isPlaying);
        });

        const setupIaraPlayerEvents = () => {
            if (dead) return;
            if (!window.Iara || !window.Iara.active) return;
            const mp = window.Iara.active.player;
            if (!mp || !mp.el) return;

            ensureOutsideClickListener();

            if (mp.progressTrack && !mp.progressTrack.dataset.eventsBound) {
                mp.progressTrack.dataset.eventsBound = 'true';
                mp.progressTrack.style.cursor = 'pointer';

                const updateSeek = (e, isFinal) => {
                    if (mp.el && mp.el.classList.contains('is-unavailable')) return;
                    // Anúncio: barra só visual — sem seek.
                    if (isAdAudioPlaying() || isAdBreakActive()) return;
                    if (!controller || controller.mode !== 'file') return;
                    const activeTrack = mp.el.classList.contains('is-expanded')
                        ? mp.el.querySelector('#iara-player-progress-track-expanded')
                        : mp.el.querySelector('#iara-player-progress-track-mini');
                    if (!activeTrack) return;
                    const rect = activeTrack.getBoundingClientRect();
                    const clientX = (e && e.touches && e.touches[0])
                        ? e.touches[0].clientX
                        : ((e && e.clientX != null)
                            ? e.clientX
                            : (e && e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : 0));
                    let x = clientX - rect.left;
                    let ratio = rect.width > 0 ? (x / rect.width) : 0;
                    ratio = Math.max(0, Math.min(1, Number(ratio) || 0));

                    updateProgressUI(ratio);

                    if (mp.el && !isFinal) {
                        mp.el.classList.add('is-dragging');
                        if (document.body && document.body.classList) {
                            document.body.classList.add('iara-is-dragging');
                        }
                    }

                    let dur = 0;
                    let cur = 0;
                    if (controller && typeof controller.getDuration === 'function') {
                        const rawDur = Number(controller.getDuration());
                        dur = Number.isFinite(rawDur) ? Math.max(0, rawDur) : 0;
                        cur = dur * ratio;
                        updateTimeUI(cur, dur);
                    }

                    if (highlighter && typeof highlighter.highlight === 'function') {
                        highlighter.highlight(ratio, cur, dur);
                    }

                    if (isFinal) {
                        if (controller && typeof controller.seekRatio === 'function') {
                            controller.seekRatio(ratio);
                        }
                    }
                };

                const onMove = (e) => {
                    if (!isDraggingProgress) return;
                    if (e && typeof e.preventDefault === 'function') {
                        e.preventDefault();
                    }
                    updateSeek(e, false);
                };

                const onEnd = (e) => {
                    if (!isDraggingProgress) return;
                    isDraggingProgress = false;
                    try {
                        const touchEvt = (e && e.type && typeof e.type.includes === 'function' && e.type.includes('touch'))
                            ? (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0] : e)
                            : e;
                        updateSeek(touchEvt, true);
                    } finally {
                        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                            window.removeEventListener('mousemove', onMove);
                            window.removeEventListener('mouseup', onEnd);
                            window.removeEventListener('touchmove', onMove);
                            window.removeEventListener('touchend', onEnd);
                        }
                        if (mp.el) mp.el.classList.remove('is-dragging');
                        if (document.body && document.body.classList) {
                            document.body.classList.remove('iara-is-dragging');
                        }
                    }
                };

                // Tip único no body (fixed). Nunca reparentar no hover — mover o nó
                // para fora da track dispara mouseleave e esconde o tip na 1ª passagem.
                const ensureFloatingHoverTip = () => {
                    let tip = document.getElementById('iara-player-progress-hover-time-float');
                    if (!tip) {
                        tip = document.createElement('div');
                        tip.id = 'iara-player-progress-hover-time-float';
                        tip.className = 'iara-player-progress-hover-time is-viewport-floating';
                        tip.setAttribute('aria-hidden', 'true');
                        tip.hidden = true;
                        tip.textContent = '0:00';
                        document.body.appendChild(tip);
                    }
                    return tip;
                };

                const updateHoverTimeTip = (track, ratio, clientX) => {
                    const tip = ensureFloatingHoverTip();
                    let label = '0:00';
                    if (controller && typeof controller.getDuration === 'function') {
                        const dur = controller.getDuration();
                        if (dur > 0) label = formatTime(dur * ratio);
                    }
                    tip.textContent = label;
                    tip.hidden = false;

                    const rect = track.getBoundingClientRect();
                    void tip.offsetWidth;
                    const tipW = tip.offsetWidth || 40;
                    const tipH = tip.offsetHeight || 18;
                    const clampedX = Math.max(
                        tipW / 2 + 4,
                        Math.min(window.innerWidth - tipW / 2 - 4, clientX)
                    );
                    // Sempre acima da borda superior da track (mini ou expandido).
                    tip.style.left = clampedX + 'px';
                    tip.style.top = Math.max(4, rect.top - tipH - 6) + 'px';
                    tip.style.bottom = 'auto';
                };

                const hideHoverTimeTips = () => {
                    const tip = document.getElementById('iara-player-progress-hover-time-float');
                    if (!tip) return;
                    tip.hidden = true;
                    tip.textContent = '0:00';
                    tip.style.left = '';
                    tip.style.top = '';
                    tip.style.bottom = '';
                };

                // Bind direto nas tracks (não via Proxy sync) para o leave do expandido
                // não cancelar o hover do mini.
                const miniTrackEl = mp.el.querySelector('#iara-player-progress-track-mini');
                const expandedTrackEl = mp.el.querySelector('#iara-player-progress-track-expanded');

                let hoverHideTimer = 0;
                let lastPointerX = -1;
                let lastPointerY = -1;

                const onProgressHoverMove = (e) => {
                    if (isDraggingProgress) return;
                    if (isAdAudioPlaying() || isAdBreakActive()) return;
                    if (!canInteractProgress(controller, mp.el)) return;
                    const track = e.currentTarget;
                    const wantExpanded = mp.el.classList.contains('is-expanded');
                    if (wantExpanded && track !== expandedTrackEl) return;
                    if (!wantExpanded && track !== miniTrackEl) return;
                    lastPointerX = e.clientX;
                    lastPointerY = e.clientY;
                    if (hoverHideTimer) {
                        window.clearTimeout(hoverHideTimer);
                        hoverHideTimer = 0;
                    }
                    const rect = track.getBoundingClientRect();
                    let ratio = (e.clientX - rect.left) / rect.width;
                    ratio = Math.max(0, Math.min(1, ratio));
                    track.style.setProperty('--hover-ratio', ratio);
                    track.classList.add('is-hovering');
                    updateHoverTimeTip(track, ratio, e.clientX);
                };

                const clearHover = (e) => {
                    if (e && e.currentTarget) {
                        const wantExpanded = mp.el && mp.el.classList.contains('is-expanded');
                        if (wantExpanded && e.currentTarget !== expandedTrackEl) return;
                        if (!wantExpanded && e.currentTarget !== miniTrackEl) return;
                    }
                    // Debounce: layout no 1º hover pode disparar mouseleave fantasma.
                    // Checa a posição do evento de leave (não o last move na track),
                    // senão o tip nunca some no leave real.
                    if (hoverHideTimer) window.clearTimeout(hoverHideTimer);
                    const track = e && e.currentTarget;
                    const leaveX = e && typeof e.clientX === 'number' ? e.clientX : lastPointerX;
                    const leaveY = e && typeof e.clientY === 'number' ? e.clientY : lastPointerY;
                    hoverHideTimer = window.setTimeout(() => {
                        hoverHideTimer = 0;
                        if (track && leaveX >= 0 && leaveY >= 0) {
                            const under = document.elementFromPoint(leaveX, leaveY);
                            if (under && (track === under || track.contains(under))) return;
                        }
                        if (mp.el) {
                            if (miniTrackEl) miniTrackEl.classList.remove('is-hovering');
                            if (expandedTrackEl) expandedTrackEl.classList.remove('is-hovering');
                        }
                        hideHoverTimeTips();
                        if (controller && typeof controller.emitCurrentProgress === 'function') {
                            controller.emitCurrentProgress();
                        }
                    }, 50);
                };

                if (miniTrackEl) {
                    miniTrackEl.addEventListener('mousemove', onProgressHoverMove);
                    miniTrackEl.addEventListener('mouseleave', clearHover);
                }
                if (expandedTrackEl) {
                    expandedTrackEl.addEventListener('mousemove', onProgressHoverMove);
                    expandedTrackEl.addEventListener('mouseleave', clearHover);
                }
                mp.progressTrack.addEventListener('touchend', clearHover);
                mp.progressTrack.addEventListener('touchcancel', clearHover);

                mp.progressTrack.addEventListener('mousedown', (e) => {
                    if (isAdAudioPlaying() || isAdBreakActive()) return;
                    if (!canInteractProgress(controller, mp.el)) return;
                    if (controller && typeof controller.ensurePrepared === 'function') {
                        controller.ensurePrepared();
                    }
                    if (mp.el) mp.el.dataset.userInteracted = 'true';
                    hideHoverTimeTips();
                    if (miniTrackEl) miniTrackEl.classList.remove('is-hovering');
                    if (expandedTrackEl) expandedTrackEl.classList.remove('is-hovering');
                    isDraggingProgress = true;
                    updateSeek(e, false);
                    window.addEventListener('mousemove', onMove, { passive: false });
                    window.addEventListener('mouseup', onEnd);
                });

                let touchMode = '';
                let touchStartX = 0;
                let touchStartY = 0;

                const isMiniCollapsed = () =>
                    Boolean(mp.el && !mp.el.classList.contains('is-expanded'));

                /**
                 * Só a faixa inferior do mini (não a tela inteira).
                 * Evita o bug de "64px da borda" que engolia o seek horizontal no mini todo.
                 */
                const isInMiniHomeGestureZone = (clientY) => {
                    if (!isMiniCollapsed()) return false;
                    const mini = mp.el.querySelector('#iara-player-mini');
                    if (!mini) return false;
                    const rect = mini.getBoundingClientRect();
                    const fromMiniBottom = rect.bottom - clientY;
                    return fromMiniBottom >= 0 && fromMiniBottom <= Math.max(24, rect.height * 0.35);
                };

                const releaseSeekForSystemGesture = () => {
                    if (touchMode === 'seek') {
                        isDraggingProgress = false;
                        if (mp.el) mp.el.classList.remove('is-dragging');
                        document.body.classList.remove('iara-is-dragging');
                    }
                    touchMode = 'ignore';
                };

                mp.el.addEventListener('touchstart', (e) => {
                    if (e.touches.length !== 1) return;

                    if (e.target.closest('button') || e.target.closest('a')) {
                        touchMode = 'ignore';
                        return;
                    }

                    touchStartX = e.touches[0].clientX;
                    touchStartY = e.touches[0].clientY;

                    // Faixa inferior: não capturar (gesto de home).
                    if (isInMiniHomeGestureZone(touchStartY)) {
                        touchMode = 'ignore';
                        return;
                    }

                    if (mp.progressTrack.contains(e.target)) {
                        if (isAdAudioPlaying() || isAdBreakActive() || !canInteractProgress(controller, mp.el)) {
                            touchMode = 'ignore';
                            return;
                        }
                        if (controller && typeof controller.ensurePrepared === 'function') {
                            controller.ensurePrepared();
                        }
                        touchMode = 'seek';
                        isDraggingProgress = true;
                        updateSeek(e, false);
                    } else {
                        touchMode = '';
                    }
                }, { passive: true });

                mp.el.addEventListener('touchmove', (e) => {
                    if (touchMode === 'scroll' || touchMode === 'ignore') return;

                    const dx = Math.abs(e.touches[0].clientX - touchStartX);
                    const dy = Math.abs(e.touches[0].clientY - touchStartY);

                    // Vertical na faixa inferior (home baixo→cima): solta sem preventDefault.
                    // Não aborta seek horizontal no restante do mini.
                    if (
                        isMiniCollapsed() &&
                        dy > 8 &&
                        dy > dx &&
                        (isInMiniHomeGestureZone(touchStartY) || isInMiniHomeGestureZone(e.touches[0].clientY))
                    ) {
                        releaseSeekForSystemGesture();
                        return;
                    }

                    if (touchMode === '') {
                        if (isAdAudioPlaying() || isAdBreakActive()) {
                            touchMode = 'ignore';
                            return;
                        }
                        if (isInMiniHomeGestureZone(e.touches[0].clientY)) {
                            touchMode = 'ignore';
                            return;
                        }
                        if (dx > 7 && dx > dy) {
                            if (controller && typeof controller.ensurePrepared === 'function') {
                                controller.ensurePrepared();
                            }
                            touchMode = 'seek';
                            isDraggingProgress = true;
                            updateSeek(e, false);
                        } else if (dy > 7 && dy > dx) {
                            touchMode = 'scroll';
                            return;
                        }
                    }

                    if (touchMode === 'seek') {
                        if (e.cancelable) e.preventDefault();
                        updateSeek(e, false);
                    }
                }, { passive: false });

                const onElTouchEnd = (e) => {
                    if (touchMode === 'seek') {
                        isDraggingProgress = false;
                        try {
                            const touchEvt = (e && e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0] : e;
                            updateSeek(touchEvt, true);
                        } finally {
                            if (mp.el) mp.el.classList.remove('is-dragging');
                            if (document.body && document.body.classList) {
                                document.body.classList.remove('iara-is-dragging');
                            }
                        }
                    }
                    touchMode = '';
                };

                mp.el.addEventListener('touchend', onElTouchEnd);
                mp.el.addEventListener('touchcancel', onElTouchEnd);
            }

            if (mp.seekBackBtn && !mp.seekBackBtn.dataset.eventsBound) {
                mp.seekBackBtn.dataset.eventsBound = 'true';
                mp.seekBackBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (mp.el && mp.el.classList.contains('is-unavailable')) return;
                    if (isAdAudioPlaying() || isAdBreakActive()) return;
                    if (controller && controller.mode === 'file') controller.seekBy(-10);
                };
            }
            if (mp.seekForwardBtn && !mp.seekForwardBtn.dataset.eventsBound) {
                mp.seekForwardBtn.dataset.eventsBound = 'true';
                mp.seekForwardBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (mp.el && mp.el.classList.contains('is-unavailable')) return;
                    if (isAdAudioPlaying() || isAdBreakActive()) return;
                    if (controller && controller.mode === 'file') controller.seekBy(10);
                };
            }

            if (mp.speedControl && !mp.speedControl.dataset.eventsBound) {
                mp.speedControl.dataset.eventsBound = 'true';

                if (mp.speedControl) {
                    const dropdownMenu = mp.speedControl.nextElementSibling;
                    if (dropdownMenu && dropdownMenu.classList.contains('iara-speed-dropdown-menu')) {
                        const options = dropdownMenu.querySelectorAll('.iara-speed-option');
                        options.forEach((option) => {
                            option.addEventListener('click', (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                if (mp.el && mp.el.classList.contains('is-unavailable')) return;

                                const nextSpd = parseFloat(option.dataset.speed) || 1.0;
                                const displaySpd = Number.isInteger(nextSpd) ? nextSpd.toFixed(1) : nextSpd.toString();

                                mp.speedControl.innerHTML = `${displaySpd}x <i class="ph ph-caret-down"></i>`;

                                options.forEach((opt) => opt.classList.remove('active'));
                                option.classList.add('active');

                                if (controller && controller.mode === 'file') {
                                    controller.setPlaybackRate(nextSpd);
                                }

                                const bsDropdown = window.bootstrap && window.bootstrap.Dropdown
                                    ? window.bootstrap.Dropdown.getInstance(mp.speedControl)
                                    : null;
                                if (bsDropdown) {
                                    bsDropdown.hide();
                                }
                            });
                        });
                    }
                }
            }

            if (mp.expandBtn && !mp.expandBtn.dataset.eventsBound) {
                mp.expandBtn.dataset.eventsBound = 'true';
                mp.expandBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (mp.el && !mp.el.classList.contains('is-expanded')) {
                        // No rodapé o mini sobe via translateY para ficar acima do
                        // .qt-footer-deck. Expandir com scroll smooth + zerar o
                        // transform no mesmo frame faz o mini "pular" para baixo.
                        // Scroll instantâneo remove o overlap; o mini permanece
                        // visualmente no mesmo ponto da viewport e aí cresce.
                        const footer =
                            document.querySelector('.qt-footer-deck') ||
                            document.querySelector('#app-footer');
                        if (footer) {
                            const footerRect = footer.getBoundingClientRect();
                            const windowHeight = window.innerHeight;
                            const overlap = Math.max(0, windowHeight - footerRect.top);
                            if (overlap > 0) {
                                window.scrollBy({ top: -overlap, behavior: 'auto' });
                            }
                        }

                        const iaraRoot = document.getElementById('iara-root');
                        if (iaraRoot) {
                            iaraRoot.style.transform = 'translateY(0)';
                        }

                        mp.el.classList.add('is-expanded');
                        document.body.classList.add('iara-is-expanded');
                    }
                });
            }

            if (mp.collapseBtn && !mp.collapseBtn.dataset.eventsBound) {
                mp.collapseBtn.dataset.eventsBound = 'true';
                mp.collapseBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (mp.el) {
                        mp.el.classList.remove('is-expanded');
                        document.body.classList.remove('iara-is-expanded');
                    }
                };
            }

            if (mp.playBtn) {
                mp.playBtn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    if (mp.el && mp.el.classList.contains('is-unavailable')) return;
                    if (!canFile) return;
                    // Durante anúncio: ignorar (não cancelar ad, não play da matéria).
                    if (isAdAudioPlaying()) return;
                    if (isAutoNextActive()) {
                        autoNextDismissed = true;
                        clearAutoNext();
                        return;
                    }
                    if (controller && controller.mode === 'file') {
                        markIaraPlayerHasStarted();
                        controller.toggle();
                    } else if (canFile) {
                        markIaraPlayerHasStarted();
                        button.click();
                    }
                };
            }

            if (mp.shareBtn) {
                mp.shareBtn.onclick = async () => {
                    try {
                        if (navigator.share) {
                            await navigator.share({
                                title: article.title || 'Qualquer Tecla',
                                url: window.location.href
                            });
                        } else {
                            await navigator.clipboard.writeText(window.location.href);
                            const originalHTML = mp.shareBtn.innerHTML;
                            mp.shareBtn.innerHTML = '<i class="ph ph-check"></i>';
                            setTimeout(() => { if (mp.shareBtn) mp.shareBtn.innerHTML = originalHTML; }, 1800);
                        }
                    } catch (_) { }
                };
            }

            if (mp.favBtn && window.FavoritesStore) {
                mp.favBtn.onclick = async (e) => {
                    e.stopPropagation();
                    if (!article || !article.slug) return;
                    if (mp.favBtn.disabled || mp.favBtn.dataset.isPending === 'true') return;

                    mp.favBtn.dataset.isPending = 'true';
                    mp.favBtn.style.pointerEvents = 'none';

                    try {
                        const nextState = await window.FavoritesStore.toggleFavorite(article.slug);
                        if (dead) return;
                        if (mp.el.dataset.iaraCurrentArticle !== article.slug) return;

                        if (mp.favIcon) {
                            if (nextState.isFavorited) {
                                mp.favIcon.classList.remove('ph');
                                mp.favIcon.classList.add('ph-fill');
                                mp.favIcon.style.color = 'var(--qualquer-tecla-gold)';
                                mp.favBtn.setAttribute('aria-pressed', 'true');
                            } else {
                                mp.favIcon.classList.remove('ph-fill');
                                mp.favIcon.classList.add('ph');
                                mp.favIcon.style.color = '';
                                mp.favBtn.setAttribute('aria-pressed', 'false');
                            }
                        }
                        if (mp.favCount) {
                            mp.favCount.textContent = nextState.total;
                        }
                    } catch (err) {
                        console.error('[Favorites] Erro ao alternar favorito', err);
                    } finally {
                        mp.favBtn.dataset.isPending = 'false';
                        mp.favBtn.style.pointerEvents = '';
                    }
                };
            }

            if (mp.nextBtn) {
                mp.nextBtn.onclick = () => {
                    if (isAdAudioPlaying()) return;
                    autoNextDismissed = true;
                    if (__iaraNav.nextArt) requestAdvanceWithAd(__iaraNav.nextArt);
                };
            }

            if (mp.prevBtn) {
                mp.prevBtn.onclick = () => {
                    if (isAdAudioPlaying()) return;
                    autoNextDismissed = true;
                    clearAutoNext();
                    if (__iaraNav.prevArt) {
                        advanceToArticle(__iaraNav.prevArt);
                    } else if (controller && typeof controller.seekRatio === 'function') {
                        controller.seekRatio(0);
                    }
                };
            }
        };

        const prepareArticleForAudio = () => {
            if (dead) return;
            const wasExpanded = typeof global.isArticleExpanded === 'function'
                ? global.isArticleExpanded()
                : true;
            if (typeof global.expandArticle === 'function') {
                global.expandArticle({ immediate: true, reason: 'audio' });
            }
            if (highlighter && typeof highlighter.prepare === 'function') {
                highlighter.prepare(!wasExpanded);
            }
        };

        const onChrome = (speaking, stopped = false) => {
            if (dead) return;
            syncButton(button, speaking);
            if (speaking) {
                prepareArticleForAudio();
                highlighter.start();
            }

            const isPlaying = controller ? controller.isPlaying() : false;
            syncArticleCollapseLock(Boolean(isPlaying && !stopped));
            const paused = !isPlaying && !stopped;
            const active = !stopped;

            updateIaraPlayerState(active, paused);

            if (navigator.mediaSession && (isPlaying || !isLofiActive())) {
                navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
            }

            if (active && !paused) {
                clearPlayerUiInterval();
                playerUiInterval = setInterval(() => {
                    if (dead) {
                        clearPlayerUiInterval();
                        return;
                    }
                    const pausedNow = (!controller || !controller.isPlaying());
                    updateIaraPlayerState(true, pausedNow);
                    syncButton(button, !pausedNow);
                }, 500);
            } else {
                clearPlayerUiInterval();
            }
        };

        const advanceToArticle = (targetArt) => {
            // Cancela early da faixa que está acabando; após o swap resetamos para a nova.
            autoNextDismissed = true;
            if (!targetArt || dead) {
                clearAutoNext();
                return;
            }
            const targetUrl = '?slug=' + targetArt.slug;
            const canSeamlessSwap = Boolean(
                targetArt.audio_full_url &&
                controller &&
                controller.mode === 'file' &&
                typeof controller.swapAndPlay === 'function'
            );
            // Preserva adAudio no handoff seamless; stop ocorre em playing/play resolve.
            clearAutoNext({ keepAdAudio: canSeamlessSwap });

            if (canSeamlessSwap) {
                const audioSrc = targetArt.audio_full_url;

                // Em BG o rebind DOM pode não rodar: chrome + MediaSession mudam aqui.
                applyPlayingArticleChrome(targetArt);
                // Mesmo bind continua vivo sem rebind — liberar early/onEnded da nova faixa.
                autoNextDismissed = false;
                hadFiniteDuration = false;

                if (controller.swapAndPlay) {
                    controller.swapAndPlay(audioSrc);
                    window.__iaraActiveFileController = controller;

                    // Em background, a atualização visual (updateArticleContent) é congelada
                    // pelo requestAnimationFrame. Sem isso, __iaraNav.nextArt fica obsoleto.
                    applyNavNeighbors(targetArt.slug).then(() => {
                        if (dead) return;
                        syncNavButtons();
                        // Reaplica metadados após vizinhos (alguns Androids só pintam com sessão playing).
                        if (getPlayingSlug('') === targetArt.slug) {
                            setMediaSessionMetadata(targetArt);
                        }
                    });
                }

                const doDomUpdate = () => {
                    const useLoader =
                        window.SiteLoader &&
                        typeof window.SiteLoader.show === 'function' &&
                        !document.body.classList.contains('iara-is-expanded') &&
                        !document.hidden;
                    const navToken = useLoader ? window.SiteLoader.show() : null;
                    const releaseNavLoader = () => {
                        if (
                            navToken != null &&
                            window.SiteLoader &&
                            typeof window.SiteLoader.done === 'function'
                        ) {
                            window.SiteLoader.done(navToken);
                        }
                    };

                    try {
                        window.history.pushState({}, '', targetUrl);
                        if (window.SitePageTransition && typeof window.SitePageTransition.syncCurrentUrl === 'function') {
                            window.SitePageTransition.syncCurrentUrl();
                        }
                    } catch (_) {
                        console.warn('history.pushState blockeado no ambiente atual. Atualizando via injeção direta de slug.');
                    }

                    const container = document.getElementById('article-container');
                    if (container) {
                        container.innerHTML = '<div class="py-5 my-5 text-center" style="min-height: 60vh; display: flex; flex-direction: column; align-items: center; justify-content: center;"><div class="spinner-border text-gold" role="status" style="width: 3rem; height: 3rem;"></div><p class="mt-4 font-editorial" style="font-size: 1.25rem;">Carregando próximo artigo...</p></div>';
                    }

                    if (typeof window.updateArticleContent === 'function') {
                        try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch (_) { }
                        setTimeout(() => {
                            try {
                                const res = window.updateArticleContent(targetArt.slug);
                                if (res && typeof res.then === 'function') {
                                    res.then(
                                        () => releaseNavLoader(),
                                        (err) => {
                                            releaseNavLoader();
                                            console.error('Erro no updateArticleContent assíncrono:', err);
                                            window.location.assign(targetUrl);
                                        }
                                    );
                                } else {
                                    releaseNavLoader();
                                }
                            } catch (err) {
                                releaseNavLoader();
                                console.error('Erro no updateArticleContent síncrono:', err);
                                window.location.assign(targetUrl);
                            }
                        }, 10);
                    } else {
                        releaseNavLoader();
                        window.location.assign(targetUrl);
                    }
                };

                doDomUpdate();
                return;
            }

            const finalUrl = targetUrl + '&autoplay=1';
            if (window.SitePageTransition && typeof window.SitePageTransition.go === 'function') {
                window.SitePageTransition.go(finalUrl);
            } else {
                window.location.href = finalUrl;
            }
        };

        __iaraNav.advance = advanceToArticle;

        // Usa o advance do bind vivo (pós-rebind), não o closure do bind morto.
        const liveAdvance = (art) => {
            if (typeof __iaraNav.advance === 'function') {
                __iaraNav.advance(art);
            }
        };

        const onEnded = () => {
            if (dead) return;
            // Ad break manual já em curso: não reencadear nem retomar a matéria.
            if (isAdBreakActive()) return;
            if (handlingEnded) return;
            handlingEnded = true;
            setTimeout(() => { handlingEnded = false; }, 2000);

            const finishWithoutAdvance = () => {
                if (controller) controller.stop();
                if (window.Iara && window.Iara.active && window.Iara.active.player) {
                    const mp = window.Iara.active.player;
                    if (mp.progressFill) mp.progressFill.style.width = '100%';
                    if (mp.timeCurrent && mp.timeRemaining && controller && typeof controller.getDuration === 'function') {
                        const hasStarted = mp.el.classList.contains('has-started');
                        const userInteracted = mp.el.dataset.userInteracted === 'true';
                        if (hasStarted || userInteracted) {
                            const dur = controller.getDuration();
                            mp.timeCurrent.textContent = formatTime(dur);
                            mp.timeRemaining.textContent = '-0:00';
                        }
                    }
                }
            };

            // Usar faixa TOCANDO, não article.slug do bind (em BG o rebind pode não ocorrer).
            const playingSlug = getPlayingSlug(article.slug);

            const logEndedBranch = (branch, nextArt) => {
                IaraAudioTrace.log('onEnded-branch', {
                    note: branch,
                    ctrlId: controller && controller.__iaraTraceCtrlId
                        ? controller.__iaraTraceCtrlId
                        : null,
                    extra: {
                        branch: branch,
                        articleSlug: article.slug,
                        playingSlug: playingSlug,
                        nextSlug: nextArt && nextArt.slug ? nextArt.slug : null,
                        autoNextDismissed: autoNextDismissed,
                        hadFiniteDuration: hadFiniteDuration
                    }
                });
            };

            const chainAd = (nextArt, branch) => {
                if (dead) return;
                if (!nextArt) {
                    logEndedBranch('no-next', null);
                    finishWithoutAdvance();
                    return;
                }
                logEndedBranch(branch, nextArt);
                clearAutoNext();
                startAutoNext(nextArt, playingSlug, 'ad', liveAdvance, () => dead);
            };

            // Confirma próxima faixa na lista canônica da faixa TOCANDO antes de qualquer cleanup.
            // !__iaraNav.nextArt sozinho NÃO é fim da lista (pode estar stale pós-rebind).
            const cachedNext = __iaraNav.nextArt;
            applyNavNeighbors(playingSlug).then((neighbors) => {
                if (dead) return;
                const nextArt = (neighbors && neighbors.nextArt) || null;

                if (!nextArt) {
                    logEndedBranch('no-next', null);
                    finishWithoutAdvance();
                    return;
                }

                // Há próxima faixa real: nunca destruir o elemento — encadear ad→advance.
                if (autoNextDismissed) {
                    chainAd(nextArt, 'dismissed');
                    return;
                }

                const session = autoNextSession;

                // Caminho principal: sessão early ativa → ad break → navega.
                if (session && session.mode === 'early' && session.gen === autoNextGen) {
                    const slug = session.sourceSlug;
                    const currentSlug = getPlayingSlug('');
                    if (slug && currentSlug && currentSlug !== slug) {
                        chainAd(nextArt, 'early-mismatch');
                        return;
                    }
                    const art = session.nextArt || nextArt;
                    chainAd(art, 'ad');
                    return;
                }

                // Fallback: duration nunca foi finita → ad break pós-ended.
                if (!hadFiniteDuration) {
                    if (isAutoNextActive()) return;
                    chainAd(nextArt, 'ad');
                    return;
                }

                // Duration finita mas early não armou (ex.: seek abrupto ao fim) → ad break.
                chainAd(nextArt, 'ad');
            }).catch(() => {
                if (dead) return;
                // Rede/lista falhou: só destrói se também não houver cache de próxima.
                if (cachedNext) {
                    chainAd(cachedNext, 'ad');
                    return;
                }
                logEndedBranch('no-next', null);
                finishWithoutAdvance();
            });
        };
        const controllerOpts = {
            isArticle: true,
            onBeforePlay: prepareArticleForAudio,
            onProgress,
            onEnded,
            onBuffering
        };

        // Seamless transition recovery — getUrl() = pending||current (URL pretendida).
        // Se o controller ainda está em transição (isTransitioning), adota sem destruir
        // mesmo quando o artigo renderizado ainda não é o destino final (janela ~10 ms).
        if (activeCtrl && adopt) {
            // Nova faixa após advance seamless: não herdar dismiss da faixa anterior.
            autoNextDismissed = false;
            controller = activeCtrl;
            if (typeof controller.updateCallbacks === 'function') {
                controller.updateCallbacks(onChrome, controllerOpts);
            }
            const isPlayingNowOrSwapping = Boolean(
                (typeof controller.isPlaying === 'function' && controller.isPlaying()) ||
                (typeof controller.isTransitioning === 'function' && controller.isTransitioning())
            );
            if (isPlayingNowOrSwapping) {
                prepareArticleForAudio();
                if (typeof controller.isPlaying === 'function' && controller.isPlaying()) {
                    highlighter.start();
                }
            }
            if (typeof controller.emitCurrentProgress === 'function') {
                controller.emitCurrentProgress();
            }
            if (controller && typeof controller.isPlaying === 'function') {
                const isPlaying = controller.isPlaying();
                syncButton(button, isPlaying);
                syncArticleCollapseLock(isPlaying);
            }
        }

        button.hidden = false;
        if (!canFile) {
            // Mudança deliberada: artigo sem áudio encerra o controller anterior
            // para não deixar áudio/MediaSession do artigo anterior ativos.
            if (window.__iaraActiveFileController && typeof window.__iaraActiveFileController.stop === 'function') {
                window.__iaraActiveFileController.stop();
                window.__iaraActiveFileController = null;
            }
            button.disabled = true;
            button.setAttribute('aria-disabled', 'true');
            syncButton(button, false);
            setupIaraPlayerEvents();
            setIaraPlaybackUnavailable(true);
            updateIaraPlayerState(false, true);
            return null;
        }
        button.disabled = false;
        button.removeAttribute('aria-disabled');
        setIaraPlaybackUnavailable(false);

        if (activeCtrl && !adopt) {
            IaraAudioTrace.log('rebind-stop', {
                ctrlId: IaraAudioTrace.getCtrlId(activeCtrl),
                note: 'bind:!adopt → stop()',
                extra: {
                    sameUrl: sameUrl,
                    adoptTransitioning: adoptTransitioning,
                    audioUrl: String(audioUrl || '')
                }
            });
            if (typeof activeCtrl.stop === 'function') {
                activeCtrl.stop();
            }
        }

        if (!controller && canFile) {
            controller = createFileController(audioUrl, onChrome, controllerOpts);
            if (typeof controller.preload === 'function') {
                controller.preload();
            }
            window.__iaraActiveFileController = controller;
        }

        button.hidden = false;
        syncButton(button, controller ? controller.isPlaying() : false);

        setupIaraPlayerEvents();
        {
            const isPlaying = controller ? controller.isPlaying() : false;
            updateIaraPlayerState(isPlaying, !isPlaying);
        }

        {
            const params = new URLSearchParams(window.location.search);
            const isAutoPlay = params.get('autoplay') === '1';

            if (isAutoPlay) {
                const newUrl = new URL(window.location.href);
                newUrl.searchParams.delete('autoplay');
                try {
                    window.history.replaceState(window.history.state || {}, document.title, newUrl.toString());
                } catch (_) {
                    /* ignore */
                }

                setTimeout(() => {
                    if (dead || button.hidden) return;
                    button.click();
                }, 800);
            }
        }

        button.addEventListener('click', async () => {
            if (dead) return;
            // Bloqueia retomada da matéria enquanto o anúncio está audível.
            if (isAdAudioPlaying()) return;
            if (window.__iaraActiveFileController && window.__iaraActiveFileController !== controller) {
                if (typeof window.__iaraActiveFileController.stop === 'function') {
                    window.__iaraActiveFileController.stop();
                }
            }

            if (canFile && (!controller || controller.mode !== 'file')) {
                controller = createFileController(audioUrl, onChrome, controllerOpts);
                window.__iaraActiveFileController = controller;
            }

            if (controller && controller.mode === 'file') {
                markIaraPlayerHasStarted();
                const ok = await controller.toggle();

                if (ok === 'blocked') {
                    const resumeOnVisible = () => {
                        if (document.visibilityState === 'visible') {
                            document.removeEventListener('visibilitychange', resumeOnVisible);
                            if (!dead && controller && !controller.isPlaying() && !isAdAudioPlaying()) {
                                controller.toggle();
                            }
                        }
                    };
                    document.addEventListener('visibilitychange', resumeOnVisible);
                }
            }
        });

        return {
            stop() {
                if (controller) controller.stop();
            }
        };
    }

    /**
     * Controlador de arquivo para Iara (áudio do resumo).
     */
    function createSummaryAudioController(url, onChrome, opts) {
        return createFileController(url, onChrome, opts);
    }

    /* ── Lifecycle: preservação de estado visual ao retornar do background ─────────── */
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;

        const mp = global.Iara && global.Iara.active && global.Iara.active.player;
        if (mp && mp.el) {
            const isCurrentlyExpanded = mp.el.classList.contains('is-expanded');

            if (isCurrentlyExpanded) {
                // Preserva o estado expandido escolhido pelo usuário
                mp.el.classList.add('is-expanded');
                if (document.body && document.body.classList) {
                    document.body.classList.add('iara-is-expanded');
                }
                const iaraRoot = document.getElementById('iara-root');
                if (iaraRoot) {
                    iaraRoot.style.transform = 'translateY(0)';
                }
            } else {
                // Preserva o estado recolhido (mini)
                mp.el.classList.remove('is-expanded');
                if (document.body && document.body.classList) {
                    document.body.classList.remove('iara-is-expanded');
                }
            }
        }

        // Re-sincroniza o progresso visual caso o áudio tenha continuado em background
        const ctrl = global.__iaraActiveFileController;
        if (ctrl && typeof ctrl.emitCurrentProgress === 'function') {
            ctrl.emitCurrentProgress();
        }
    });

    function unmount() {
        if (typeof activeBindCleanup === 'function') {
            activeBindCleanup();
            activeBindCleanup = null;
        }
        const activeCtrl = global.__iaraActiveFileController;
        if (activeCtrl && typeof activeCtrl.stop === 'function') {
            activeCtrl.stop();
        }
        global.__iaraActiveFileController = null;
        stopAdAudio();
        if (adAudio) {
            try {
                adAudio.removeAttribute('src');
                adAudio.load();
            } catch (_) {}
            adAudio = null;
        }
        __iaraNav.currentSlug = null;
        __iaraNav.currentArt = null;
        __iaraNav.nextArt = null;
        __iaraNav.prevArt = null;
        __iaraNav.advance = null;
        if (marqueeObserver) {
            try { marqueeObserver.disconnect(); } catch (_) {}
        }
        const hoverTip = document.getElementById('iara-player-progress-hover-time-float');
        if (hoverTip && hoverTip.parentNode) {
            hoverTip.parentNode.removeChild(hoverTip);
        }
        if (document.body && document.body.classList) {
            document.body.classList.remove('iara-is-expanded', 'iara-is-dragging', 'iara-reading-active');
        }
    }

    global.ArticleListen = {
        bind,
        unmount,
        createSummaryAudioController,
        createHighlighter,
        setMediaSessionMetadata,
        isSameAudioResource,
        normalizeAudioResourceUrl,
        isPlaying: isArticleAudioPlaying,
    };
})(typeof window !== 'undefined' ? window : globalThis);
