/**
 * Tela de carregamento SVG + WebGL Glitch nativa — Qualquer Tecla.
 * Extraída integralmente de assets/tela_de_carregamento_svg_webgl.html sem dependência externa.
 * Expõe window.SiteLoader ({ show, hold, done, isActive, destroy }).
 */
(function (global) {
    'use strict';

    const OVERLAY_ID = 'qt-page-loader';
    const PENDING_CLASS = 'qt-loader-pending';
    const STORAGE_THEME_KEY = 'qualquer-tecla-theme';

    const BASE_WIDTH = 1280;
    const BASE_HEIGHT = 720;
    const CYCLE_SEC = 8.0;
    const HEX_CHARS = '0123456789ABCDEF';
    const HEX_LENGTH = 44;
    const HEX_INTERVAL_SEC = 0.041;
    const FADE_OUT_MS = 300;
    const SAFETY_TIMEOUT_MS = 9500;
    const BOOT_FALLBACK_AFTER_LOAD_MS = 160;
    const IMAGE_WATCHDOG_MS = 600;
    const MIN_SHOW_MS = 2500;
    const STREAM_OVERLAY_ID = 'qt-page-stream';
    const STREAM_COLUMN_COUNT = 16;
    const SKIP_BOOT_STREAM_KEY = 'qt-stream-skip-boot';
    const SKIP_BOOT_TTL_MS = 5000;

    /* Separação centralizada: SVG/WebGL só na home; demais páginas (públicas
       e admin) usam o data stream Matrix. Avaliado dinamicamente pela URL atual. */
    function isHomePath(pathname) {
        const p = String(pathname || '/').replace(/\/index\.html$/i, '/');
        return p === '/';
    }
    function getLoaderKind() {
        const href = (global.location && (global.location.href || global.location.pathname)) || '/';
        return kindFor(href);
    }
    let activeRenderKind = null;
    function activeKind() {
        return activeRenderKind || getLoaderKind();
    }

    const VERTEX_SHADER_SOURCE = [
        'attribute vec2 a_position;',
        'varying vec2 v_uv;',
        'void main() {',
        '  v_uv = a_position * 0.5 + 0.5;',
        '  v_uv.y = 1.0 - v_uv.y;',
        '  gl_Position = vec4(a_position, 0.0, 1.0);',
        '}'
    ].join('\n');

    const FRAGMENT_SHADER_SOURCE = [
        'precision mediump float;',
        'uniform sampler2D u_texture;',
        'uniform float u_time;',
        'uniform float u_glitch;',
        'uniform vec3 u_bg;',
        'uniform vec3 u_accent;',
        'uniform vec3 u_accent_alt;',
        'varying vec2 v_uv;',
        '',
        'float hash(vec2 p) {',
        '  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);',
        '}',
        '',
        'float inkAt(vec2 p) {',
        '  vec3 c = texture2D(u_texture, clamp(p, 0.0, 1.0)).rgb;',
        '  return clamp(length(c - u_bg) * 1.15, 0.0, 1.0);',
        '}',
        '',
        'void main() {',
        '  vec2 uv = v_uv;',
        '',
        '  if (u_glitch > 0.001) {',
        '    float bandFine = floor(uv.y * 42.0);',
        '    float bandCoarse = floor(uv.y * 14.0);',
        '    float stepTime = floor(u_time * 28.0);',
        '',
        '    float noiseFine = hash(vec2(bandFine, stepTime));',
        '    float noiseCoarse = hash(vec2(bandCoarse, stepTime + 19.0));',
        '',
        '    if (noiseFine > (1.0 - u_glitch * 0.58)) {',
        '      float shift = (hash(vec2(bandFine, stepTime * 1.7)) - 0.5) * 0.16 * u_glitch;',
        '      uv.x += shift;',
        '    }',
        '',
        '    if (noiseCoarse > (1.0 - u_glitch * 0.35)) {',
        '      float bigShift = (hash(vec2(bandCoarse, stepTime * 2.3)) - 0.5) * 0.24 * u_glitch;',
        '      uv.x += bigShift;',
        '    }',
        '',
        '    float blockY = floor(uv.y * 9.0);',
        '    if (hash(vec2(blockY, floor(u_time * 22.0))) > (1.0 - u_glitch * 0.25)) {',
        '      uv.y += (hash(vec2(u_time, blockY)) - 0.5) * 0.018 * u_glitch;',
        '    }',
        '  }',
        '',
        '  float brandOffset = 0.0145 * u_glitch * (0.80 + 0.20 * sin(u_time * 45.0));',
        '  float deepOffset = 0.0115 * u_glitch * (0.80 + 0.20 * cos(u_time * 38.0));',
        '  vec3 baseColor = texture2D(u_texture, clamp(uv, 0.0, 1.0)).rgb;',
        '  float inkCenter = clamp(length(baseColor - u_bg) * 1.15, 0.0, 1.0);',
        '  float inkPos = inkAt(uv + vec2(brandOffset, 0.0));',
        '  float inkNeg = inkAt(uv - vec2(deepOffset, 0.0));',
        '',
        '  float outsideText = 1.0 - smoothstep(0.28, 0.88, inkCenter);',
        '  float echoGold = clamp(pow(clamp(inkPos * 1.45, 0.0, 1.0), 0.75) * outsideText, 0.0, 1.0);',
        '  float echoDeep = clamp(pow(clamp(inkNeg * 1.35, 0.0, 1.0), 0.78) * outsideText, 0.0, 1.0);',
        '',
        '  vec3 color = baseColor;',
        '  color = mix(color, u_accent, echoGold);',
        '  color = mix(color, u_accent_alt, echoDeep * (1.0 - echoGold * 0.35));',
        '',
        '  float grain = (hash(uv * 100.0 + fract(u_time * 13.0)) - 0.5) * 0.026;',
        '  color += grain;',
        '',
        '  gl_FragColor = vec4(color, 1.0);',
        '}'
    ].join('\n');

    global.__qtLoaderBooted = true;
    if (global.__qtLoaderHeadTimer) {
        global.clearTimeout(global.__qtLoaderHeadTimer);
        global.__qtLoaderHeadTimer = null;
    }

    let state = 'idle'; // 'idle' | 'active' | 'leaving'
    let cycleId = 0;
    let holdSeq = 0;
    let bootHoldToken = null;
    let explicitHoldSeen = false;
    let holds = new Map();
    let cycleMinHideAt = 0;
    let minHideTimer = null;

    let overlayEl = null;
    let canvasEl = null;
    let svgEl = null;
    let svgRefs = null;
    let renderMode = 'none'; // 'none' | 'webgl' | 'svg'

    let gl = null;
    let glResources = null;
    let offscreen = null;
    let ctx2d = null;
    let svgImage = null;

    let renderW = BASE_WIDTH;
    let renderH = BASE_HEIGHT;
    let startTime = 0;
    let lastHexUpdate = -1;
    let hexLine1 = generateHexLine(HEX_LENGTH);
    let hexLine2 = generateHexLine(HEX_LENGTH);

    let rafId = 0;
    let isRasterizing = false;
    let hasTexture = false;
    let uploadedSvgKey = '';
    let pendingSvgKey = '';
    let imageWatchdogTimer = null;
    let leaveTimer = null;
    let cycleSafetyTimer = null;
    let bootFallbackTimer = null;
    let transitionEndHandler = null;
    let envBound = false;
    let docBound = false;
    let motionMq = null;
    let motionChangeHandler = null;
    let contextLostHandler = null;
    let contextRestoredHandler = null;
    let resizeHandler = null;
    let visibilityHandler = null;
    let themeChangeHandler = null;

    function nowMs() {
        if (global.performance && typeof global.performance.now === 'function') {
            return global.performance.now();
        }
        return Date.now();
    }

    function generateHexLine(length) {
        let result = '';
        for (let i = 0; i < length; i += 1) {
            result += HEX_CHARS[(Math.random() * 16) | 0];
        }
        return result;
    }

    function readTheme() {
        try {
            const attr = document.documentElement.getAttribute('data-theme');
            if (attr === 'light' || attr === 'dark') return attr;
            const stored = global.localStorage && global.localStorage.getItem(STORAGE_THEME_KEY);
            if (stored === 'light' || stored === 'dark') return stored;
        } catch (_) {
            /* ignore */
        }
        return 'dark';
    }

    const BRAND_ACCENT_RGB = [212 / 255, 175 / 255, 55 / 255];
    const BRAND_ACCENT_ALT_RGB = [184 / 255, 150 / 255, 46 / 255];

    function getPalette() {
        if (readTheme() === 'light') {
            return {
                bg: '#f2f2f3',
                bgRgb: [242 / 255, 242 / 255, 243 / 255],
                fg: '#0c0c0c',
                hex: '#343a40',
                accentRgb: BRAND_ACCENT_RGB,
                accentAltRgb: BRAND_ACCENT_ALT_RGB
            };
        }
        return {
            bg: '#141414',
            bgRgb: [20 / 255, 20 / 255, 20 / 255],
            fg: '#F2F2F2',
            hex: '#DCDCDC',
            accentRgb: BRAND_ACCENT_RGB,
            accentAltRgb: BRAND_ACCENT_ALT_RGB
        };
    }

    function prefersReducedMotion() {
        try {
            return Boolean(
                typeof global.matchMedia === 'function' &&
                    global.matchMedia('(prefers-reduced-motion: reduce)').matches
            );
        } catch (_) {
            return false;
        }
    }

    function computeMetrics(aspectWidth, aspectHeight, progress) {
        const cx = aspectWidth / 2;
        const cy = aspectHeight / 2;
        const scale = Math.min(aspectWidth / BASE_WIDTH, aspectHeight / BASE_HEIGHT);
        const uiScale = Math.max(0.68, scale);

        const barWidth = 420 * uiScale;
        const barHeight = 36 * uiScale;
        const barX = cx - barWidth / 2;
        const barY = cy - barHeight / 2;
        const fillWidth = Math.max(0, Math.min(barWidth, barWidth * progress));

        const titleSize = 30 * uiScale;
        const titleY = barY - 26 * uiScale;
        const strokeWidth = Math.max(1.5, 2.4 * uiScale);

        const hexSize = 14.2 * uiScale;
        const hexY1 = barY + barHeight + 27 * uiScale;
        const hexY2 = barY + barHeight + 46 * uiScale;

        return {
            aspectWidth,
            aspectHeight,
            cx,
            cy,
            uiScale,
            barWidth,
            barHeight,
            barX,
            barY,
            fillWidth,
            titleSize,
            titleY,
            strokeWidth,
            hexSize,
            hexY1,
            hexY2
        };
    }

    function computeTimeline(now) {
        const elapsed = Math.max(0, (now - startTime) / 1000) % CYCLE_SEC;

        let opacity = 1.0;
        if (elapsed < 0.8) {
            opacity = elapsed / 0.8;
        }

        let progress = 0.0;
        if (elapsed >= 0.8 && elapsed <= 4.0) {
            const t = (elapsed - 0.8) / 3.2;
            progress = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        } else if (elapsed > 4.0) {
            progress = 1.0;
        }

        const progressRatio = Math.min(1.0, elapsed / CYCLE_SEC);
        const glitch = Math.min(1.0, 0.32 + 0.68 * Math.pow(progressRatio, 1.15));

        if (elapsed < lastHexUpdate || elapsed - lastHexUpdate >= HEX_INTERVAL_SEC) {
            hexLine1 = generateHexLine(HEX_LENGTH);
            hexLine2 = generateHexLine(HEX_LENGTH);
            lastHexUpdate = elapsed;
        }

        return { elapsed, opacity, progress, glitch };
    }

    function createSVGMarkup(progress, opacity, aspectWidth, aspectHeight, palette) {
        const m = computeMetrics(aspectWidth, aspectHeight, progress);
        return (
            `<svg xmlns="http://www.w3.org/2000/svg" width="${m.aspectWidth}" height="${m.aspectHeight}" viewBox="0 0 ${m.aspectWidth} ${m.aspectHeight}">` +
            `<rect width="100%" height="100%" fill="${palette.bg}" />` +
            `<g opacity="${opacity.toFixed(3)}">` +
            `<text x="${m.cx}" y="${m.titleY}" fill="${palette.fg}" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${m.titleSize.toFixed(1)}" letter-spacing="${(1.8 * m.uiScale).toFixed(2)}" text-anchor="middle">CARREGANDO</text>` +
            `<rect x="${m.barX.toFixed(2)}" y="${m.barY.toFixed(2)}" width="${m.barWidth.toFixed(2)}" height="${m.barHeight.toFixed(2)}" fill="none" stroke="${palette.fg}" stroke-width="${m.strokeWidth.toFixed(2)}" />` +
            `<rect x="${m.barX.toFixed(2)}" y="${m.barY.toFixed(2)}" width="${m.fillWidth.toFixed(2)}" height="${m.barHeight.toFixed(2)}" fill="${palette.fg}" />` +
            `<text x="${m.cx}" y="${m.hexY1.toFixed(2)}" fill="${palette.hex}" font-family="'Courier New', Courier, monospace" font-weight="700" font-size="${m.hexSize.toFixed(1)}" letter-spacing="${(1.1 * m.uiScale).toFixed(2)}" text-anchor="middle">${hexLine1}</text>` +
            `<text x="${m.cx}" y="${m.hexY2.toFixed(2)}" fill="${palette.hex}" font-family="'Courier New', Courier, monospace" font-weight="700" font-size="${m.hexSize.toFixed(1)}" letter-spacing="${(1.1 * m.uiScale).toFixed(2)}" text-anchor="middle">${hexLine2}</text>` +
            `</g>` +
            `</svg>`
        );
    }

    function measureViewport() {
        const dpr = Math.min(global.devicePixelRatio || 1, 2);
        const vpW =
            (global.visualViewport && global.visualViewport.width) ||
            global.innerWidth ||
            document.documentElement.clientWidth ||
            BASE_WIDTH;
        const vpH =
            (global.visualViewport && global.visualViewport.height) ||
            global.innerHeight ||
            document.documentElement.clientHeight ||
            BASE_HEIGHT;

        renderW = Math.max(320, Math.floor(vpW * dpr));
        renderH = Math.max(240, Math.floor(vpH * dpr));
    }

    function removeCriticalHeadStyles() {
        document.documentElement.classList.remove(PENDING_CLASS, 'qt-arrive');
        const criticalLoader = document.getElementById('qt-loader-critical');
        if (criticalLoader && criticalLoader.parentNode) {
            criticalLoader.parentNode.removeChild(criticalLoader);
        }
        const criticalArrive = document.getElementById('qt-arrive-critical');
        if (criticalArrive && criticalArrive.parentNode) {
            criticalArrive.parentNode.removeChild(criticalArrive);
        }
    }

    function ensureOverlay() {
        const existing = document.getElementById(OVERLAY_ID);
        if (existing) {
            overlayEl = existing;
            return existing;
        }
        const body = document.body;
        if (!body) return null;

        const el = document.createElement('div');
        el.id = OVERLAY_ID;
        el.className = 'qt-page-loader';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.setAttribute('aria-label', 'Carregando');
        el.setAttribute('aria-hidden', 'false');

        if (body.firstChild) {
            body.insertBefore(el, body.firstChild);
        } else {
            body.appendChild(el);
        }
        overlayEl = el;
        return el;
    }

    function buildSvgDomTree() {
        if (!overlayEl || typeof document.createElementNS !== 'function') return null;
        if (svgEl && svgRefs && svgEl.parentNode === overlayEl) {
            return svgRefs;
        }

        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class', 'qt-page-loader__svg');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

        const bgRect = document.createElementNS(ns, 'rect');
        bgRect.setAttribute('width', '100%');
        bgRect.setAttribute('height', '100%');

        const group = document.createElementNS(ns, 'g');

        const titleText = document.createElementNS(ns, 'text');
        titleText.setAttribute('font-family', 'Arial, Helvetica, sans-serif');
        titleText.setAttribute('font-weight', '700');
        titleText.setAttribute('text-anchor', 'middle');
        titleText.textContent = 'CARREGANDO';

        const frameRect = document.createElementNS(ns, 'rect');
        frameRect.setAttribute('fill', 'none');

        const fillRect = document.createElementNS(ns, 'rect');

        const hexText1 = document.createElementNS(ns, 'text');
        hexText1.setAttribute('font-family', "'Courier New', Courier, monospace");
        hexText1.setAttribute('font-weight', '700');
        hexText1.setAttribute('text-anchor', 'middle');

        const hexText2 = document.createElementNS(ns, 'text');
        hexText2.setAttribute('font-family', "'Courier New', Courier, monospace");
        hexText2.setAttribute('font-weight', '700');
        hexText2.setAttribute('text-anchor', 'middle');

        group.appendChild(titleText);
        group.appendChild(frameRect);
        group.appendChild(fillRect);
        group.appendChild(hexText1);
        group.appendChild(hexText2);
        svg.appendChild(bgRect);
        svg.appendChild(group);
        overlayEl.appendChild(svg);

        svgEl = svg;
        svgRefs = {
            svg,
            bgRect,
            group,
            titleText,
            frameRect,
            fillRect,
            hexText1,
            hexText2
        };
        return svgRefs;
    }

    function updateSvgDomFrame(progress, opacity) {
        const refs = buildSvgDomTree();
        if (!refs) return;
        const palette = getPalette();
        const m = computeMetrics(renderW, renderH, progress);

        refs.svg.setAttribute('viewBox', `0 0 ${m.aspectWidth} ${m.aspectHeight}`);
        refs.bgRect.setAttribute('fill', palette.bg);
        refs.group.setAttribute('opacity', opacity.toFixed(3));

        refs.titleText.setAttribute('x', String(m.cx));
        refs.titleText.setAttribute('y', String(m.titleY));
        refs.titleText.setAttribute('fill', palette.fg);
        refs.titleText.setAttribute('font-size', m.titleSize.toFixed(1));
        refs.titleText.setAttribute('letter-spacing', (1.8 * m.uiScale).toFixed(2));

        refs.frameRect.setAttribute('x', m.barX.toFixed(2));
        refs.frameRect.setAttribute('y', m.barY.toFixed(2));
        refs.frameRect.setAttribute('width', m.barWidth.toFixed(2));
        refs.frameRect.setAttribute('height', m.barHeight.toFixed(2));
        refs.frameRect.setAttribute('stroke', palette.fg);
        refs.frameRect.setAttribute('stroke-width', m.strokeWidth.toFixed(2));

        refs.fillRect.setAttribute('x', m.barX.toFixed(2));
        refs.fillRect.setAttribute('y', m.barY.toFixed(2));
        refs.fillRect.setAttribute('width', m.fillWidth.toFixed(2));
        refs.fillRect.setAttribute('height', m.barHeight.toFixed(2));
        refs.fillRect.setAttribute('fill', palette.fg);

        const hexSizeStr = m.hexSize.toFixed(1);
        const hexTrackingStr = (1.1 * m.uiScale).toFixed(2);

        refs.hexText1.setAttribute('x', String(m.cx));
        refs.hexText1.setAttribute('y', m.hexY1.toFixed(2));
        refs.hexText1.setAttribute('fill', palette.hex);
        refs.hexText1.setAttribute('font-size', hexSizeStr);
        refs.hexText1.setAttribute('letter-spacing', hexTrackingStr);
        refs.hexText1.textContent = hexLine1;

        refs.hexText2.setAttribute('x', String(m.cx));
        refs.hexText2.setAttribute('y', m.hexY2.toFixed(2));
        refs.hexText2.setAttribute('fill', palette.hex);
        refs.hexText2.setAttribute('font-size', hexSizeStr);
        refs.hexText2.setAttribute('letter-spacing', hexTrackingStr);
        refs.hexText2.textContent = hexLine2;
    }

    function clearImageWatchdog() {
        if (imageWatchdogTimer) {
            global.clearTimeout(imageWatchdogTimer);
            imageWatchdogTimer = null;
        }
    }

    function destroyWebGLResources(loseContextNow) {
        clearImageWatchdog();
        isRasterizing = false;
        hasTexture = false;
        uploadedSvgKey = '';
        pendingSvgKey = '';

        if (svgImage) {
            svgImage.onload = null;
            svgImage.onerror = null;
            try {
                svgImage.removeAttribute('src');
            } catch (_) {
                /* ignore */
            }
            svgImage = null;
        }

        if (canvasEl) {
            if (contextLostHandler) {
                canvasEl.removeEventListener('webglcontextlost', contextLostHandler);
                contextLostHandler = null;
            }
            if (contextRestoredHandler) {
                canvasEl.removeEventListener('webglcontextrestored', contextRestoredHandler);
                contextRestoredHandler = null;
            }
            if (canvasEl.parentNode) {
                canvasEl.parentNode.removeChild(canvasEl);
            }
            canvasEl = null;
        }

        if (gl) {
            try {
                if (glResources) {
                    if (glResources.texture) gl.deleteTexture(glResources.texture);
                    if (glResources.quadBuffer) gl.deleteBuffer(glResources.quadBuffer);
                    if (glResources.vs) gl.deleteShader(glResources.vs);
                    if (glResources.fs) gl.deleteShader(glResources.fs);
                    if (glResources.program) gl.deleteProgram(glResources.program);
                }
                gl.bindTexture(gl.TEXTURE_2D, null);
                gl.bindBuffer(gl.ARRAY_BUFFER, null);
                gl.useProgram(null);
                if (loseContextNow && !gl.isContextLost()) {
                    const ext = gl.getExtension('WEBGL_lose_context');
                    if (ext && typeof ext.loseContext === 'function') {
                        ext.loseContext();
                    }
                }
            } catch (_) {
                /* ignore */
            }
            gl = null;
        }

        glResources = null;
        offscreen = null;
        ctx2d = null;
    }

    function destroySvgDom() {
        if (svgEl && svgEl.parentNode) {
            svgEl.parentNode.removeChild(svgEl);
        }
        svgEl = null;
        svgRefs = null;
    }

    function compileShader(context, type, source) {
        const shader = context.createShader(type);
        if (!shader) return null;
        context.shaderSource(shader, source);
        context.compileShader(shader);
        if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) {
            context.deleteShader(shader);
            return null;
        }
        return shader;
    }

    function initWebGLRenderer() {
        if (!overlayEl) return false;
        if (renderMode === 'webgl' && gl && canvasEl && glResources) return true;

        destroySvgDom();
        destroyWebGLResources(false);

        const canvas = document.createElement('canvas');
        canvas.className = 'qt-page-loader__canvas';
        canvas.setAttribute('aria-hidden', 'true');
        overlayEl.appendChild(canvas);
        canvasEl = canvas;

        let context = null;
        try {
            const opts = { antialias: false, alpha: false };
            context =
                canvas.getContext('webgl', opts) ||
                canvas.getContext('experimental-webgl', opts);
        } catch (_) {
            context = null;
        }

        if (!context) {
            destroyWebGLResources(false);
            return false;
        }

        const off = document.createElement('canvas');
        let c2d = null;
        try {
            c2d = off.getContext('2d');
        } catch (_) {
            c2d = null;
        }
        if (!c2d) {
            destroyWebGLResources(false);
            return false;
        }

        const vs = compileShader(context, context.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
        const fs = compileShader(context, context.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
        if (!vs || !fs) {
            if (vs) context.deleteShader(vs);
            if (fs) context.deleteShader(fs);
            destroyWebGLResources(false);
            return false;
        }

        const program = context.createProgram();
        if (!program) {
            context.deleteShader(vs);
            context.deleteShader(fs);
            destroyWebGLResources(false);
            return false;
        }

        context.attachShader(program, vs);
        context.attachShader(program, fs);
        context.linkProgram(program);
        if (!context.getProgramParameter(program, context.LINK_STATUS)) {
            context.deleteProgram(program);
            context.deleteShader(vs);
            context.deleteShader(fs);
            destroyWebGLResources(false);
            return false;
        }

        context.useProgram(program);

        const quadBuffer = context.createBuffer();
        context.bindBuffer(context.ARRAY_BUFFER, quadBuffer);
        context.bufferData(
            context.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
            context.STATIC_DRAW
        );

        const posLoc = context.getAttribLocation(program, 'a_position');
        context.enableVertexAttribArray(posLoc);
        context.vertexAttribPointer(posLoc, 2, context.FLOAT, false, 0, 0);

        const texture = context.createTexture();
        context.bindTexture(context.TEXTURE_2D, texture);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.LINEAR);

        const timeUniform = context.getUniformLocation(program, 'u_time');
        const glitchUniform = context.getUniformLocation(program, 'u_glitch');
        const bgUniform = context.getUniformLocation(program, 'u_bg');
        const accentUniform = context.getUniformLocation(program, 'u_accent');
        const accentAltUniform = context.getUniformLocation(program, 'u_accent_alt');

        gl = context;
        offscreen = off;
        ctx2d = c2d;
        glResources = {
            vs,
            fs,
            program,
            quadBuffer,
            texture,
            timeUniform,
            glitchUniform,
            bgUniform,
            accentUniform,
            accentAltUniform
        };
        svgImage = new Image();

        contextLostHandler = (ev) => {
            if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
            if (state === 'idle') return;
            switchToSvgMode();
        };
        contextRestoredHandler = () => {
            /* Quando o contexto cair durante o loader, mantemos o SVG direto sem flicker. */
        };
        canvas.addEventListener('webglcontextlost', contextLostHandler);
        canvas.addEventListener('webglcontextrestored', contextRestoredHandler);

        renderMode = 'webgl';
        overlayEl.classList.remove('is-svg-fallback');
        applyCanvasDimensions();
        const palette = getPalette();
        context.clearColor(palette.bgRgb[0], palette.bgRgb[1], palette.bgRgb[2], 1.0);
        context.clear(context.COLOR_BUFFER_BIT);
        return true;
    }

    function applyCanvasDimensions() {
        measureViewport();
        if (canvasEl && offscreen && gl) {
            if (canvasEl.width !== renderW || canvasEl.height !== renderH) {
                canvasEl.width = renderW;
                canvasEl.height = renderH;
                offscreen.width = renderW;
                offscreen.height = renderH;
                gl.viewport(0, 0, renderW, renderH);
                uploadedSvgKey = '';
            }
        }
    }

    function switchToSvgMode() {
        stopLoop();
        destroyWebGLResources(false);
        renderMode = 'svg';
        if (overlayEl) {
            overlayEl.classList.add('is-svg-fallback');
        }
        measureViewport();
        if (prefersReducedMotion()) {
            updateSvgDomFrame(1.0, 1.0);
        } else {
            const frame = computeTimeline(nowMs());
            updateSvgDomFrame(frame.progress, frame.opacity);
            startLoop();
        }
    }

    function stopLoop() {
        if (rafId) {
            global.cancelAnimationFrame(rafId);
            rafId = 0;
        }
    }

    function drawWebGLFrame(elapsed, glitch) {
        if (!gl || !glResources || !hasTexture || state === 'idle') return;
        const palette = getPalette();
        gl.uniform1f(glResources.timeUniform, elapsed);
        gl.uniform1f(glResources.glitchUniform, glitch);
        if (glResources.bgUniform) {
            gl.uniform3f(glResources.bgUniform, palette.bgRgb[0], palette.bgRgb[1], palette.bgRgb[2]);
        }
        if (glResources.accentUniform) {
            gl.uniform3f(
                glResources.accentUniform,
                palette.accentRgb[0],
                palette.accentRgb[1],
                palette.accentRgb[2]
            );
        }
        if (glResources.accentAltUniform) {
            gl.uniform3f(
                glResources.accentAltUniform,
                palette.accentAltRgb[0],
                palette.accentAltRgb[1],
                palette.accentAltRgb[2]
            );
        }
        gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    function renderFrame(now) {
        if (state === 'idle' || !overlayEl) {
            rafId = 0;
            return;
        }

        if (document.visibilityState === 'hidden') {
            rafId = 0;
            return;
        }

        if (prefersReducedMotion()) {
            stopLoop();
            if (renderMode !== 'svg') {
                switchToSvgMode();
            } else {
                updateSvgDomFrame(1.0, 1.0);
            }
            return;
        }

        const frame = computeTimeline(now);

        if (renderMode === 'svg') {
            updateSvgDomFrame(frame.progress, frame.opacity);
            rafId = global.requestAnimationFrame(renderFrame);
            return;
        }

        if (!gl || !glResources || !ctx2d || !offscreen || !svgImage) {
            switchToSvgMode();
            return;
        }

        const palette = getPalette();
        const svgKey =
            renderW +
            'x' +
            renderH +
            '|' +
            palette.bg +
            '|' +
            palette.fg +
            '|' +
            palette.hex +
            '|' +
            frame.opacity.toFixed(3) +
            '|' +
            frame.progress.toFixed(4) +
            '|' +
            hexLine1 +
            '|' +
            hexLine2;

        if (svgKey !== uploadedSvgKey && !isRasterizing) {
            isRasterizing = true;
            pendingSvgKey = svgKey;
            const capturedCycle = cycleId;
            const capturedElapsed = frame.elapsed;
            const capturedGlitch = frame.glitch;

            const svgString = createSVGMarkup(
                frame.progress,
                frame.opacity,
                renderW,
                renderH,
                palette
            );
            const svgDataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);

            clearImageWatchdog();
            imageWatchdogTimer = global.setTimeout(() => {
                imageWatchdogTimer = null;
                if (state === 'idle' || capturedCycle !== cycleId) return;
                isRasterizing = false;
                if (!hasTexture) {
                    switchToSvgMode();
                }
            }, IMAGE_WATCHDOG_MS);

            svgImage.onload = function () {
                clearImageWatchdog();
                isRasterizing = false;
                if (state === 'idle' || capturedCycle !== cycleId || renderMode !== 'webgl') {
                    return;
                }
                if (!gl || !glResources || !ctx2d || !offscreen || !svgImage) return;

                try {
                    ctx2d.clearRect(0, 0, renderW, renderH);
                    ctx2d.drawImage(svgImage, 0, 0, renderW, renderH);

                    gl.bindTexture(gl.TEXTURE_2D, glResources.texture);
                    gl.texImage2D(
                        gl.TEXTURE_2D,
                        0,
                        gl.RGBA,
                        gl.RGBA,
                        gl.UNSIGNED_BYTE,
                        offscreen
                    );

                    uploadedSvgKey = pendingSvgKey;
                    hasTexture = true;
                    drawWebGLFrame(capturedElapsed, capturedGlitch);
                } catch (_) {
                    switchToSvgMode();
                }
            };

            svgImage.onerror = function () {
                clearImageWatchdog();
                isRasterizing = false;
                if (state === 'idle' || capturedCycle !== cycleId) return;
                if (!hasTexture) {
                    switchToSvgMode();
                }
            };

            svgImage.src = svgDataUrl;
        } else if (hasTexture) {
            drawWebGLFrame(frame.elapsed, frame.glitch);
        }

        rafId = global.requestAnimationFrame(renderFrame);
    }

    function startLoop() {
        if (state === 'idle' || activeKind() === 'matrix') return;
        if (prefersReducedMotion()) {
            stopLoop();
            if (renderMode !== 'svg') {
                switchToSvgMode();
            } else {
                measureViewport();
                updateSvgDomFrame(1.0, 1.0);
            }
            return;
        }
        if (document.visibilityState === 'hidden') return;
        if (!rafId) {
            rafId = global.requestAnimationFrame(renderFrame);
        }
    }

    function bindRuntimeListeners() {
        if (envBound || activeKind() === 'matrix') return;
        envBound = true;

        resizeHandler = () => {
            if (state === 'idle') return;
            applyCanvasDimensions();
            if (renderMode === 'svg') {
                if (prefersReducedMotion()) {
                    updateSvgDomFrame(1.0, 1.0);
                } else {
                    const frame = computeTimeline(nowMs());
                    updateSvgDomFrame(frame.progress, frame.opacity);
                }
            }
        };
        global.addEventListener('resize', resizeHandler, { passive: true });
        if (global.visualViewport && typeof global.visualViewport.addEventListener === 'function') {
            global.visualViewport.addEventListener('resize', resizeHandler, { passive: true });
        }

        visibilityHandler = () => {
            if (state === 'idle') return;
            if (document.visibilityState === 'hidden') {
                stopLoop();
            } else {
                startLoop();
            }
        };
        document.addEventListener('visibilitychange', visibilityHandler);

        themeChangeHandler = () => {
            if (state === 'idle') return;
            uploadedSvgKey = '';
            if (renderMode === 'webgl' && gl && !hasTexture) {
                const palette = getPalette();
                gl.clearColor(palette.bgRgb[0], palette.bgRgb[1], palette.bgRgb[2], 1.0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            } else if (renderMode === 'svg') {
                if (prefersReducedMotion()) {
                    updateSvgDomFrame(1.0, 1.0);
                } else {
                    const frame = computeTimeline(nowMs());
                    updateSvgDomFrame(frame.progress, frame.opacity);
                }
            }
        };
        global.addEventListener('qualquer-tecla:themechange', themeChangeHandler);

        if (typeof global.matchMedia === 'function') {
            motionMq = global.matchMedia('(prefers-reduced-motion: reduce)');
            motionChangeHandler = () => {
                if (state === 'idle') return;
                if (motionMq.matches) {
                    switchToSvgMode();
                } else {
                    if (initWebGLRenderer()) {
                        startLoop();
                    } else {
                        switchToSvgMode();
                    }
                }
            };
            if (typeof motionMq.addEventListener === 'function') {
                motionMq.addEventListener('change', motionChangeHandler);
            }
        }
    }

    function unbindRuntimeListeners() {
        if (!envBound) return;
        envBound = false;

        if (resizeHandler) {
            global.removeEventListener('resize', resizeHandler);
            if (
                global.visualViewport &&
                typeof global.visualViewport.removeEventListener === 'function'
            ) {
                global.visualViewport.removeEventListener('resize', resizeHandler);
            }
            resizeHandler = null;
        }
        if (visibilityHandler) {
            document.removeEventListener('visibilitychange', visibilityHandler);
            visibilityHandler = null;
        }
        if (themeChangeHandler) {
            global.removeEventListener('qualquer-tecla:themechange', themeChangeHandler);
            themeChangeHandler = null;
        }
        if (motionMq && motionChangeHandler && typeof motionMq.removeEventListener === 'function') {
            motionMq.removeEventListener('change', motionChangeHandler);
        }
        motionMq = null;
        motionChangeHandler = null;
    }

    function clearAllSafetyTimers() {
        if (cycleSafetyTimer) {
            global.clearTimeout(cycleSafetyTimer);
            cycleSafetyTimer = null;
        }
        if (bootFallbackTimer) {
            global.clearTimeout(bootFallbackTimer);
            bootFallbackTimer = null;
        }
        holds.forEach((entry) => {
            if (entry && entry.timer) global.clearTimeout(entry.timer);
        });
    }

    function clearLeaveTransition() {
        if (leaveTimer) {
            global.clearTimeout(leaveTimer);
            leaveTimer = null;
        }
        if (overlayEl && transitionEndHandler) {
            overlayEl.removeEventListener('transitionend', transitionEndHandler);
            transitionEndHandler = null;
        }
    }

    function armCycleSafetyTimer(capturedCycle) {
        if (cycleSafetyTimer) {
            global.clearTimeout(cycleSafetyTimer);
        }
        cycleSafetyTimer = global.setTimeout(() => {
            cycleSafetyTimer = null;
            if (state === 'idle' || capturedCycle !== cycleId) return;
            forceHide('safety-timeout');
        }, SAFETY_TIMEOUT_MS);
    }

    /* —— Data stream Matrix: overlay compartilhado com a transição MPA —— */

    function buildStreamColumnText(len) {
        const parts = [];
        for (let i = 0; i < len; i++) {
            const r = Math.random();
            if (r < 0.07) parts.push(Math.random() < 0.5 ? 'Q' : 'T');
            else if (r < 0.42) parts.push(Math.random() < 0.5 ? '0' : '1');
            else if (r < 0.68) parts.push('·');
            else if (r < 0.84) parts.push('—');
            else if (r < 0.93) parts.push('|');
            else parts.push('/');
        }
        return parts.join('\n');
    }

    function ensureStreamOverlay() {
        let root = document.getElementById(STREAM_OVERLAY_ID);
        if (root) return root;
        if (!document.body) return null;

        root = document.createElement('div');
        root.id = STREAM_OVERLAY_ID;
        root.className = 'qt-page-stream';
        root.setAttribute('aria-hidden', 'true');
        root.setAttribute('role', 'presentation');

        const inner = document.createElement('div');
        inner.className = 'qt-page-stream-cols';

        for (let i = 0; i < STREAM_COLUMN_COUNT; i++) {
            const col = document.createElement('span');
            col.className = 'qt-page-stream-col';
            col.setAttribute('aria-hidden', 'true');
            const len = 12 + Math.floor(Math.random() * 14);
            col.textContent = buildStreamColumnText(len);
            inner.appendChild(col);
        }

        root.appendChild(inner);
        document.body.appendChild(root);
        return root;
    }

    let streamHideTimer = null;
    let streamTransitionEndHandler = null;
    let bootStreamSkipped = false;

    function clearStreamHideHandlers(el) {
        if (streamHideTimer) {
            global.clearTimeout(streamHideTimer);
            streamHideTimer = null;
        }
        if (el && streamTransitionEndHandler) {
            el.removeEventListener('transitionend', streamTransitionEndHandler);
            streamTransitionEndHandler = null;
        }
    }

    function runStream(opts) {
        const el = ensureStreamOverlay();
        if (!el) return null;
        clearStreamHideHandlers(el);

        const wasLeaving = el.classList.contains('is-leaving');
        const wasRunningIdle =
            el.classList.contains('is-running') && !el.classList.contains('is-on');
        if (wasLeaving || wasRunningIdle) {
            el.classList.remove('is-leaving', 'is-running', 'is-on');
            void el.offsetWidth;
        }

        el.classList.add('is-on', 'is-running');
        el.classList.toggle('is-blocking', !!(opts && opts.block));
        return el;
    }

    function hideStream(onDone) {
        const el = document.getElementById(STREAM_OVERLAY_ID);
        if (!el) {
            clearStreamHideHandlers(null);
            if (typeof onDone === 'function') onDone();
            return;
        }
        clearStreamHideHandlers(el);
        if (prefersReducedMotion()) {
            if (el.parentNode) el.parentNode.removeChild(el);
            if (typeof onDone === 'function') onDone();
            return;
        }
        el.classList.remove('is-on', 'is-blocking');
        el.classList.add('is-leaving');
        const finish = () => {
            clearStreamHideHandlers(el);
            if (el.classList.contains('is-leaving') && el.parentNode) {
                el.parentNode.removeChild(el);
            }
            if (typeof onDone === 'function') onDone();
        };
        streamTransitionEndHandler = (ev) => {
            if (ev.target !== el) return;
            if (ev.propertyName && ev.propertyName !== 'opacity') return;
            finish();
        };
        el.addEventListener('transitionend', streamTransitionEndHandler);
        streamHideTimer = global.setTimeout(finish, FADE_OUT_MS + 90);
    }

    function streamIsOn() {
        const el = document.getElementById(STREAM_OVERLAY_ID);
        return !!(el && el.classList.contains('is-on'));
    }

    function startMatrixRenderer() {
        const el = runStream({ block: true });
        if (!el) return false;
        overlayEl = el;
        global.requestAnimationFrame(() => {
            if (overlayEl && overlayEl.isConnected) {
                removeCriticalHeadStyles();
            }
        });
        return true;
    }

    function startRenderer() {
        if (activeKind() === 'matrix') return startMatrixRenderer();
        if (!ensureOverlay()) return false;
        bindRuntimeListeners();
        measureViewport();
        global.requestAnimationFrame(() => {
            if (overlayEl && overlayEl.isConnected) {
                removeCriticalHeadStyles();
            }
        });

        if (prefersReducedMotion()) {
            renderMode = 'svg';
            overlayEl.classList.add('is-svg-fallback');
            updateSvgDomFrame(1.0, 1.0);
            return true;
        }

        if (initWebGLRenderer()) {
            startLoop();
            return true;
        }

        switchToSvgMode();
        return true;
    }

    function reactivateFromLeaving() {
        clearLeaveTransition();
        state = 'active';
        if (overlayEl) {
            if (activeKind() === 'matrix') runStream({ block: true });
            overlayEl.classList.remove('is-leaving');
            overlayEl.setAttribute('aria-hidden', 'false');
        }
        startLoop();
    }

    function clearMinHideTimer() {
        if (minHideTimer) {
            global.clearTimeout(minHideTimer);
            minHideTimer = null;
        }
    }

    /* Conclusão natural do ciclo: respeita o tempo mínimo de exibição do boot.
       Safety timeouts e forceHide não passam por aqui — nunca prendem o usuário. */
    function completeCycle() {
        if (state !== 'active') return;
        const capturedCycle = cycleId;
        const remain = cycleMinHideAt - nowMs();
        if (remain > 0) {
            clearMinHideTimer();
            minHideTimer = global.setTimeout(() => {
                minHideTimer = null;
                if (state === 'active' && holds.size === 0 && capturedCycle === cycleId) {
                    beginHide();
                }
            }, remain);
            return;
        }
        beginHide();
    }

    function registerHold(key, isInternalBoot) {
        clearMinHideTimer();
        if (!isInternalBoot) {
            explicitHoldSeen = true;
            if (bootHoldToken && holds.has(bootHoldToken)) {
                const bootEntry = holds.get(bootHoldToken);
                if (bootEntry && bootEntry.timer) global.clearTimeout(bootEntry.timer);
                holds.delete(bootHoldToken);
                bootHoldToken = null;
            }
        }

        const token = key || '__qt_hold_' + (++holdSeq);
        const existing = holds.get(token);
        if (existing && existing.timer) {
            global.clearTimeout(existing.timer);
        }

        const capturedCycle = cycleId;
        const timer = global.setTimeout(() => {
            const current = holds.get(token);
            if (!current || current.cycleId !== capturedCycle) return;
            holds.delete(token);
            if (holds.size === 0 && state === 'active' && capturedCycle === cycleId) {
                completeCycle();
            }
        }, SAFETY_TIMEOUT_MS);

        holds.set(token, {
            token,
            cycleId: capturedCycle,
            createdAt: nowMs(),
            timer
        });
        return token;
    }

    function show(options) {
        const opts = options && typeof options === 'object' ? options : {};
        const key = opts.key || null;
        if (!opts._internalBoot) {
            bootStreamSkipped = false;
        }

        if (state === 'idle') {
            cycleId += 1;
            startTime = nowMs();
            activeRenderKind = getLoaderKind();
            cycleMinHideAt =
                opts._internalBoot && activeRenderKind === 'glitch' && !prefersReducedMotion()
                    ? startTime + MIN_SHOW_MS
                    : 0;
            clearMinHideTimer();
            lastHexUpdate = -1;
            uploadedSvgKey = '';
            state = 'active';
            if (!startRenderer()) {
                state = 'idle';
                activeRenderKind = null;
                removeCriticalHeadStyles();
                return null;
            }
        } else if (state === 'leaving') {
            reactivateFromLeaving();
        }

        armCycleSafetyTimer(cycleId);
        return registerHold(key, Boolean(opts._internalBoot));
    }

    function hold(key) {
        if (state === 'idle') {
            if (bootStreamSkipped && key === 'qt-public-init') {
                return '__qt_skipped_boot__';
            }
            return show({ key: key || null });
        }
        if (state === 'leaving') {
            reactivateFromLeaving();
        }
        armCycleSafetyTimer(cycleId);
        return registerHold(key || null, false);
    }

    function teardown() {
        const currentCycle = cycleId;
        clearLeaveTransition();
        clearAllSafetyTimers();
        clearMinHideTimer();
        cycleMinHideAt = 0;
        stopLoop();
        unbindRuntimeListeners();
        destroyWebGLResources(true);
        destroySvgDom();
        removeCriticalHeadStyles();

        if (overlayEl && overlayEl.parentNode) {
            overlayEl.parentNode.removeChild(overlayEl);
        }
        overlayEl = null;
        renderMode = 'none';
        holds.clear();
        bootHoldToken = null;
        activeRenderKind = null;
        state = 'idle';

        if (currentCycle === cycleId) {
            isRasterizing = false;
        }
    }

    function beginHide() {
        if (state !== 'active') return;

        clearLeaveTransition();
        removeCriticalHeadStyles();

        if (!overlayEl) {
            teardown();
            return;
        }

        if (prefersReducedMotion()) {
            teardown();
            return;
        }

        state = 'leaving';
        overlayEl.setAttribute('aria-hidden', 'true');
        if (activeKind() === 'matrix') {
            /* is-on segura opacity 1 via animation fill; sem removê-la a
               transição de saída não interpola. */
            overlayEl.classList.remove('is-on', 'is-blocking');
        }
        overlayEl.classList.add('is-leaving');

        const capturedCycle = cycleId;
        const finish = () => {
            if (state !== 'leaving' || capturedCycle !== cycleId) return;
            teardown();
        };

        transitionEndHandler = (ev) => {
            if (ev.target !== overlayEl) return;
            if (ev.propertyName && ev.propertyName !== 'opacity') return;
            finish();
        };
        overlayEl.addEventListener('transitionend', transitionEndHandler);
        leaveTimer = global.setTimeout(finish, FADE_OUT_MS + 90);
    }

    function forceHide() {
        clearMinHideTimer();
        holds.forEach((entry) => {
            if (entry && entry.timer) global.clearTimeout(entry.timer);
        });
        holds.clear();
        bootHoldToken = null;
        if (state === 'active') {
            beginHide();
        } else if (state === 'idle') {
            removeCriticalHeadStyles();
        }
    }

    function done(token) {
        if (token === '__qt_skipped_boot__') {
            bootStreamSkipped = false;
            return;
        }
        if (token != null) {
            const entry = holds.get(token);
            if (entry) {
                if (entry.timer) global.clearTimeout(entry.timer);
                holds.delete(token);
                if (token === bootHoldToken) bootHoldToken = null;
            }
        } else if (bootHoldToken && holds.has(bootHoldToken)) {
            const bootEntry = holds.get(bootHoldToken);
            if (bootEntry && bootEntry.timer) global.clearTimeout(bootEntry.timer);
            holds.delete(bootHoldToken);
            bootHoldToken = null;
        } else if (holds.size > 0) {
            const oldestKey = holds.keys().next().value;
            const oldestEntry = holds.get(oldestKey);
            if (oldestEntry && oldestEntry.timer) global.clearTimeout(oldestEntry.timer);
            holds.delete(oldestKey);
        }

        if (holds.size === 0 && state === 'active') {
            completeCycle();
        }
    }

    function isActive() {
        return state !== 'idle';
    }

    /* Navegação MPA: cede o overlay para a transição de saída sem flash.
       Matrix: o stream já é o overlay de saída — só solta o ciclo.
       Glitch: teardown imediato para nunca sobrepor as duas animações. */
    function yieldToNavigation() {
        if (state === 'idle') return;
        if (activeKind() === 'matrix') {
            clearLeaveTransition();
            clearAllSafetyTimers();
            clearMinHideTimer();
            cycleMinHideAt = 0;
            holds.clear();
            bootHoldToken = null;
            activeRenderKind = null;
            state = 'idle';
            overlayEl = null;
            renderMode = 'none';
        } else {
            teardown();
        }
    }

    function releaseBootFallback() {
        bootStreamSkipped = false;
        if (bootFallbackTimer) {
            global.clearTimeout(bootFallbackTimer);
            bootFallbackTimer = null;
        }
        if (bootHoldToken && holds.has(bootHoldToken)) {
            done(bootHoldToken);
        } else if (holds.size === 0 && state === 'active') {
            completeCycle();
        }
    }

    function bindDocumentLifecycle() {
        if (docBound) return;
        docBound = true;

        const onPageShow = (event) => {
            if (event && event.persisted) {
                teardown();
            }
        };
        global.addEventListener('pageshow', onPageShow);

        const scheduleBootFallback = () => {
            if (explicitHoldSeen) return;
            if (bootFallbackTimer) global.clearTimeout(bootFallbackTimer);
            bootFallbackTimer = global.setTimeout(() => {
                bootFallbackTimer = null;
                if (!explicitHoldSeen) {
                    releaseBootFallback();
                }
            }, BOOT_FALLBACK_AFTER_LOAD_MS);
        };

        if (document.readyState === 'complete') {
            scheduleBootFallback();
        } else {
            global.addEventListener('load', scheduleBootFallback, { once: true });
        }
    }

    function consumeSkipBootStream() {
        try {
            if (!global.sessionStorage) return false;
            const raw = global.sessionStorage.getItem(SKIP_BOOT_STREAM_KEY);
            if (!raw) return false;
            global.sessionStorage.removeItem(SKIP_BOOT_STREAM_KEY);
            const ts = Number(raw);
            return Number.isFinite(ts) && ts > 0 && Date.now() - ts < SKIP_BOOT_TTL_MS;
        } catch (_) {
            return false;
        }
    }

    function bootInitial() {
        bindDocumentLifecycle();
        const shouldSkipMatrix = consumeSkipBootStream();
        if (shouldSkipMatrix && getLoaderKind() === 'matrix') {
            bootStreamSkipped = true;
            removeCriticalHeadStyles();
            return;
        }
        if (document.body) {
            bootHoldToken = show({ key: '__qt_boot__', _internalBoot: true });
            return;
        }
        if (document.readyState === 'loading') {
            document.addEventListener(
                'DOMContentLoaded',
                () => {
                    if (state === 'idle' && document.documentElement.classList.contains(PENDING_CLASS)) {
                        bootHoldToken = show({ key: '__qt_boot__', _internalBoot: true });
                    }
                },
                { once: true }
            );
        }
    }

    function kindFor(url) {
        try {
            return isHomePath(new URL(url, global.location.href).pathname) ? 'glitch' : 'matrix';
        } catch (_) {
            return isHomePath(global.location && global.location.pathname) ? 'glitch' : 'matrix';
        }
    }

    global.SiteLoader = {
        show,
        hold,
        done,
        isActive,
        kindFor,
        yieldToNavigation,
        destroy: teardown
    };

    global.SitePageStream = {
        ensure: ensureStreamOverlay,
        run: runStream,
        hide: hideStream,
        isOn: streamIsOn,
        stopNow: function () {
            const el = document.getElementById(STREAM_OVERLAY_ID);
            clearStreamHideHandlers(el);
            if (el && el.parentNode) el.parentNode.removeChild(el);
        }
    };

    bootInitial();
})(window);
