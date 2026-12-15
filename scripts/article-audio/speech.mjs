/**
 * speech.mjs — Domínio de Texto e Fala do Qualquer Tecla (ALT42).
 * 
 * Consolidação coesa da limpeza editorial, normalização fonética PT-BR,
 * léxico declarativo de pronúncia, delimitação semântica de seções (H2/H3/Lead)
 * e planejamento de blocos de síntese (1 seção = 1 chamada).
 */
import { createHash } from 'node:crypto';

// ============================================================================
// 1. CONSTANTES E LIMITES DE TEXTO
// ============================================================================

export const MAX_FULL_CHARS = 48_000;
export const MAX_SUMMARY_CHARS = 8_000;
export const STYLE_CHAR_RESERVE = 192;

/**
 * Identificador da segmentação e modelo. Entra no hash do áudio completo para não
 * reutilizar WAV gerado pelo modelo anterior.
 */
export const TTS_PIPELINE_ID = 'h2-whole-gemini31-v1';

/**
 * Teto oficial de tokens de entrada declarado na documentação oficial do modelo Gemini TTS.
 * https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-tts-preview
 */
export const GEMINI_TTS_MODEL_TOKEN_LIMIT = 8192;
export const GEMINI_TTS_INPUT_TOKEN_LIMIT = GEMINI_TTS_MODEL_TOKEN_LIMIT;

/**
 * Orçamento efetivo de tokens por chamada adotado no projeto Qualquer Tecla.
 * Define uma folga de segurança estrutural de 50% (4.096 tokens) em relação ao teto do modelo (8.192 tokens),
 * garantindo margem para variações na contagem e metadados de fala sem risco de rejeição por tamanho.
 */
export const TTS_PROJECT_TOKEN_BUDGET = 4096;

export const MAX_TTS_CALL_CHARS = GEMINI_TTS_INPUT_TOKEN_LIMIT - STYLE_CHAR_RESERVE;

/** Pausa estrutural conservadora pós-abertura (lead) em milissegundos. */
export const EDITORIAL_LEAD_PAUSE_MS = 250;

/** Pausa estrutural conservadora entre seções temáticas (H2/H3) em milissegundos. */
export const EDITORIAL_SECTION_PAUSE_MS = 150;

/**
 * Margem acústica de encerramento editorial (outro padding) em milissegundos.
 * Garante que a narração termine com decaimento confortável de estúdio antes
 * do encerramento físico do arquivo WAV e do evento ended do player.
 */
export const EDITORIAL_OUTRO_PAUSE_MS = 750;

// ============================================================================
// 2. NORMALIZAÇÃO FONÉTICA E ORTOTIPOGRÁFICA PT-BR
// ============================================================================

const UNITS = [
    'zero',
    'um',
    'dois',
    'três',
    'quatro',
    'cinco',
    'seis',
    'sete',
    'oito',
    'nove',
    'dez',
    'onze',
    'doze',
    'treze',
    'quatorze',
    'quinze',
    'dezesseis',
    'dezessete',
    'dezoito',
    'dezenove'
];
const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const HUNDREDS = [
    '',
    'cento',
    'duzentos',
    'trezentos',
    'quatrocentos',
    'quinhentos',
    'seiscentos',
    'setecentos',
    'oitocentos',
    'novecentos'
];
const MONTHS = [
    '',
    'janeiro',
    'fevereiro',
    'março',
    'abril',
    'maio',
    'junho',
    'julho',
    'agosto',
    'setembro',
    'outubro',
    'novembro',
    'dezembro'
];
const MONTH_LENGTHS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function cardinal(value) {
    const number = Number(value);
    if (number < 20) return UNITS[number];
    if (number < 100) {
        const ten = Math.floor(number / 10);
        const unit = number % 10;
        return unit ? `${TENS[ten]} e ${UNITS[unit]}` : TENS[ten];
    }
    if (number === 100) return 'cem';
    if (number < 1000) {
        const hundred = Math.floor(number / 100);
        const rest = number % 100;
        const head = HUNDREDS[hundred];
        return rest ? `${head} e ${cardinal(rest)}` : head;
    }
    const thousands = Math.floor(number / 1000);
    const rest = number % 1000;
    const head = thousands === 1 ? 'mil' : `${cardinal(thousands)} mil`;
    if (!rest) return head;
    const join = rest < 100 || rest % 100 === 0 ? ' e ' : ' ';
    return `${head}${join}${cardinal(rest)}`;
}

function feminineCardinal(value) {
    return cardinal(value).replace(/\bum\b/g, 'uma').replace(/\bdois\b/g, 'duas');
}

function hourPhrase(hour) {
    if (hour === 0) return 'meia-noite';
    const words = feminineCardinal(hour);
    return hour === 1 ? `${words} hora` : `${words} horas`;
}

function minutePhrase(minute) {
    if (minute === 0) return '';
    return cardinal(minute);
}

function isLeapYear(year) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year, month) {
    if (month === 2) return isLeapYear(year) ? 29 : 28;
    return MONTH_LENGTHS[month] || 0;
}

function expandYear(token) {
    const year = Number(token);
    if (token.length === 4) return year;
    return year <= 49 ? 2000 + year : 1900 + year;
}

function validDate(day, month, year) {
    if (month < 1 || month > 12 || day < 1) return false;
    return day <= daysInMonth(year, month);
}

function datePhrase(day, month, year) {
    const dayWords = day === 1 ? 'primeiro' : cardinal(day);
    return `${dayWords} de ${MONTHS[month]} de ${cardinal(year)}`;
}

export function replaceTimes(text) {
    return text.replace(/(?<!\d)(\d{1,2})h(\d{1,2})?(?!\d)/gi, (match, hourToken, minuteToken) => {
        const hour = Number(hourToken);
        const minute = minuteToken == null ? 0 : Number(minuteToken);
        if (hour > 23 || minute > 59) return match;
        const minutes = minutePhrase(minute);
        return minutes ? `${hourPhrase(hour)} e ${minutes}` : hourPhrase(hour);
    });
}

export function replaceDates(text) {
    return text.replace(/(?<!\d)(\d{2})\/(\d{2})\/(\d{4}|\d{2})(?!\d)/g, (match, dayToken, monthToken, yearToken) => {
        const day = Number(dayToken);
        const month = Number(monthToken);
        const year = expandYear(yearToken);
        if (!validDate(day, month, year)) return match;
        return datePhrase(day, month, year);
    });
}

export function replaceOrdinals(text) {
    return text.replace(/(?<!\w)2[ªa]\s+temporada\b/gi, 'segunda temporada');
}

const KNOWN_PATH_ROOTS = new Set([
    'assets', 'scripts', 'test', 'tests', 'src', 'config', 'dist', 'build',
    'node_modules', 'public', 'static', 'lib', 'bin', 'usr', 'etc', 'var', 'opt', 'home'
]);

const TECHNICAL_SLASH_TERMS = new Set([
    'tcp/ip', 'ci/cd', 'i/o', 'ac/dc', 'os/2', 'p/e', 'ui/ux'
]);

const TECHNICAL_SLASH_UNITS = new Set([
    'km/h', 'm/s', 'cm/s', 'mm/s', 'kb/s', 'mb/s', 'gb/s', 'tb/s', 'bit/s', 'bytes/s', 'l/s', 'kg/s'
]);

/**
 * Normaliza barras inclinadas contextuais usadas como conectores associativos ou
 * coordenativos editoriais entre termos (ex: 'Sony/Marvel' -> 'Sony e Marvel'),
 * preservando estritamente datas, frações, proporções numéricas, URLs, caminhos de
 * arquivos relativos ou absolutos, siglas técnicas e unidades de medida.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeSlashConjunctions(text) {
    const source = String(text ?? '');
    if (!source || !source.includes('/')) return source;

    // Conjunção alternativa consagrada e/ou -> e ou (evita 'e e ou')
    let out = source.replace(/(?<!\p{L})e\s*\/\s*ou(?!\p{L})/gui, 'e ou');

    // Captura termos alfabéticos Unicode (podendo conter hífen) separados por barra
    // Usa grupo de captura frontal ($1) evitando lookbehinds incompatíveis
    const regex = /(^|[^\p{L}\p{N}\/])([\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*)\s*\/\s*([\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*)(?=[^\p{L}\p{N}\/]|$)/gu;

    return out.replace(regex, (match, prefix, left, right, offset, fullStr) => {
        const pairLower = `${left}/${right}`.toLowerCase();

        // 1. Siglas técnicas consagradas
        if (TECHNICAL_SLASH_TERMS.has(pairLower)) return match;

        // 2. Unidades de medida técnicas
        if (TECHNICAL_SLASH_UNITS.has(pairLower)) return match;

        // 3. Inspeção do token sem espaços no qual a barra se localiza
        const matchStart = offset + prefix.length;
        const lastSpaceBefore = Math.max(
            fullStr.lastIndexOf(' ', matchStart - 1),
            fullStr.lastIndexOf('\n', matchStart - 1),
            fullStr.lastIndexOf('\t', matchStart - 1)
        );
        const tokenStart = lastSpaceBefore === -1 ? 0 : lastSpaceBefore + 1;

        const matchEnd = offset + match.length;
        const nextSpaceAfter = fullStr.slice(matchEnd).search(/[\s\r\n]/);
        const tokenEnd = nextSpaceAfter === -1 ? fullStr.length : matchEnd + nextSpaceAfter;

        const token = fullStr.slice(tokenStart, tokenEnd).trim();
        const cleanedToken = token.replace(/^[(\"“'‘\[{<]+|[)\"”'’\]}>,.:;?!]+$/g, '');

        // a) URLs e protocolos (http://, https://, file://, etc.)
        if (cleanedToken.includes('://')) return match;

        // b) Caminhos absolutos, relativos explícitos ou home (/usr, ./config, ../scripts, ~/dir)
        if (/^(\/|\.\/|\.\.\/|~\/)/.test(cleanedToken)) return match;

        // c) Caminhos com múltiplos segmentos de diretório (ex: assets/js/modules/player)
        const slashCount = (cleanedToken.match(/\//g) || []).length;
        if (slashCount > 1) return match;

        // d) Prefixos conhecidos de diretórios / pastas de sistema ou projeto
        const leftLower = left.toLowerCase();
        if (KNOWN_PATH_ROOTS.has(leftLower)) return match;

        // e) Extensões de arquivos no sufixo do token (ex: file.js)
        if (/\.[a-zA-Z0-9]{1,8}$/.test(cleanedToken)) return match;

        // Conjunção associativa ou coordenativa editorial
        return `${prefix}${left} e ${right}`;
    });
}

/**
 * Normaliza espaçamentos redundantes adjacentes a parênteses.
 */
export function normalizePunctuationSpacing(text) {
    return text.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
}

/**
 * Normalização contextual de siglas e acrônimos (singular e plural).
 * Preserva estritamente palavras em minúsculas (ex: 'ia' do verbo ir).
 */
export function replaceAcronyms(text) {
    return text
        // Plural de siglas com s minúsculo (evita leitura como palavra única contínua e remove ponto terminal artificial no s)
        .replace(/\bUIs\b/g, 'U-Is')
        .replace(/\bAPIs\b/g, 'A. P. I. s')
        .replace(/\bCPUs\b/g, 'C. P. U. s')
        .replace(/\bGPUs\b/g, 'G. P. U. s')
        .replace(/\bLLMs\b/g, 'L. L. M. s')
        .replace(/\bAGIs\b/g, 'A. G. I. s')
        // Siglas em caixa alta estrita (case-sensitive estrito, jamais afeta 'ia' minúsculo)
        .replace(/(?<!\p{L})IA(?!\p{L})/gu, 'I.A.')
        .replace(/(?<!\p{L})UI(?!\p{L})/gu, 'U.I.')
        .replace(/(?<!\p{L})BRT(?!\p{L})/gu, 'B.R.T.')
        .replace(/(?<!\p{L})API(?!\p{L})/gu, 'A.P.I.')
        .replace(/(?<!\p{L})GPU(?!\p{L})/gu, 'G.P.U.');
}

/**
 * Tabela declarativa de léxico fonético para TTS em português brasileiro (Leda).
 */
export const GLOBAL_SPEECH_LEXICON = Object.freeze([
    // Nomes próprios compostos (devem preceder palavras isoladas)
    {
        id: 'ken-liu',
        pattern: /\bKen\s+Liu\b/gi,
        replacement: 'Ken Liú',
        category: 'person_name',
        homologated: true,
        justification: 'Garante acento tônico oxítono final no sobrenome chinês Liu (/liˈu/) evitando ditongo decrescente atonal.'
    },
    {
        id: 'cixin-liu',
        pattern: /\bCixin\s+Liu\b/gi,
        replacement: 'Tsi-xín Liú',
        category: 'person_name',
        homologated: true,
        justification: 'Respelling fonético do pinyin chinês /tsʰɨ.ɕin/ adaptado ao sistema fonológico do português brasileiro.'
    },
    {
        id: 'hard-sci-fi',
        pattern: /\bhard\s+sci-fi\b/gi,
        replacement: 'hard sai-fai',
        category: 'genre_term',
        homologated: true,
        justification: 'Evita a leitura literal silábica brasileira "ski-fi" ou "ci-fi", padronizando a dicção internacional aceita.'
    },

    // Nomes próprios de palavra única
    {
        id: 'pantheon',
        pattern: /\bPantheon\b/gi,
        replacement: 'Pânteon',
        category: 'work_title',
        homologated: true,
        justification: 'Fixa a pronúncia documental brasileira padrão (proparoxítona Pân-te-on), eliminando tentativas de fricativa dental inglesa /θ/ ou variações de estresse.'
    },

    // Regras de pronúncia homologadas para voz em português brasileiro
    {
        id: 'rock-in-rio',
        pattern: /\bRock\s+in\s+Rio\b/gi,
        replacement: 'Róque in Rio',
        category: 'event_brand',
        homologated: true,
        justification: 'Preserva a fonética brasileira consagrada (/ˌʁɔk ĩ ˈʁi.u/), evitando que o topônimo Rio seja lido como /ˈɹiː.oʊ/ por interferência da regra anglófona.'
    },
    {
        id: 'progressao-fonetica',
        pattern: /\b(P|p)rogress(ão|ões)\b/g,
        replacement: (match, p, suf) => {
            const isCap = p === 'P';
            const isPlural = suf === 'ões';
            if (isCap) {
                return isPlural ? 'Progreções' : 'Progreção';
            }
            return isPlural ? 'progreções' : 'progreção';
        },
        category: 'phonetic_orthoepy',
        homologated: true,
        justification: 'Garante pronúncia oxítona e sibilante surda natural em português brasileiro (-são/-sões), evitando que o radical seja capturado pela fonética do cognato inglês progression em matérias técnicas ou de jogos sem introduzir quebras ou pausas de hífen.'
    },
    {
        id: 'perigosa-ortoepia',
        pattern: /\b(P|p)erigosa\b/g,
        replacement: (match, p) => (p === 'P' ? 'Peri-gosa' : 'peri-gosa'),
        category: 'phonetic_orthoepy',
        homologated: true,
        justification: 'Garante articulação precisa da oclusiva velar sonora /ɡ/ e do tap alveolar /ɾ/ natural em português brasileiro, eliminando a distorção "peridosa" (contaminação com o cognato espanhol) e impedindo o fechamento vocálico indevido da primeira sílaba ("pirigosa") sem produzir pausas artificiais e sem alterar o texto editorial exibido.'
    },

    // Regras de pronúncia homologadas para voz em português brasileiro
    {
        id: 'jota-quest',
        pattern: /\bJota\s+Quest\b/gi,
        replacement: (match) => {
            if (match === match.toUpperCase()) {
                return 'JOTA CUÉSTI';
            }
            if (match[0] === match[0].toUpperCase()) {
                return 'Jota Cuésti';
            }
            return 'jota cuésti';
        },
        category: 'music_artist',
        homologated: true,
        justification: 'Fixa a pronúncia consagrada em português brasileiro da banda (/ˈʒɔ.tɐ ˈkʷɛs.tʃi/), eliminando a leitura anglicizada de "Jota" ([ˈdʒɑtə]) quando isolado e assegurando o ditongo /kw/ e a epêntese natural /tʃi/ em "Questi" sem alterar palavras isoladas.'
    }
]);

/**
 * Aplica as regras de substituição do léxico fonético global de forma determinística e ordenada.
 * Suporta opção includeExperimental para validação e testes de regras preparadas.
 *
 * @param {string} text
 * @param {{ includeExperimental?: boolean }} [options]
 * @returns {string}
 */
export function applySpeechLexicon(text, options = {}) {
    let out = String(text ?? '');
    if (!out) return '';

    const includeExperimental = Boolean(options?.includeExperimental);

    for (const entry of GLOBAL_SPEECH_LEXICON) {
        if (entry.homologated === false && !includeExperimental) {
            continue;
        }
        out = out.replace(entry.pattern, entry.replacement);
    }

    return out;
}

/**
 * Normaliza dois pontos finais soltos ao término de sentenças, parágrafos ou antes de listas
 * (como introduções de vídeos, embeds ou itens de enumeração) para ponto final,
 * evitando entonações suspensas inadequadas no decaimento melódico.
 */
export function sanitizeDanglingColons(text) {
    return text.replace(/:[ \t]*(?=\r?\n|$)/g, (match, offset, str) => {
        return str[offset - 1] === '.' ? '' : '.';
    });
}

/**
 * Normaliza perguntas interrogativas para fala em português brasileiro,
 * PRESERVANDO rigorosamente toda a intenção interrogativa e a pontuação '?' original.
 *
 * Elimina apenas formatações anômalas (espaços redundantes antes de '?', múltiplos '???'),
 * garantindo que perguntas diretas, reflexivas ou em tópicos cheguem intactas à síntese TTS.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeCumulativeRhetoricalQuestions(text) {
    let out = String(text || '');
    if (!out || !out.includes('?')) return out;

    // Normaliza múltiplos pontos de interrogação redundantes (ex: ??? -> ?)
    out = out.replace(/\?{2,}/g, '?');

    // Normaliza espaços espúrios antes do ponto de interrogação (ex: "palavra   ?" -> "palavra?")
    out = out.replace(/\s+\?/g, '?');

    return out;
}

/**
 * Normalização fonética unificada para fala em português brasileiro (TTS).
 * Aplicada simetricamente a resumos e leituras completas de todos os artigos.
 * @param {string} text
 * @returns {string}
 */
export function normalizeForSpeech(text, options = {}) {
    const source = String(text ?? '');
    if (!source) return '';
    return normalizeCumulativeRhetoricalQuestions(
        sanitizeDanglingColons(
            applySpeechLexicon(
                replaceAcronyms(
                    normalizeSlashConjunctions(
                        replaceOrdinals(
                            replaceDates(
                                replaceTimes(
                                    normalizePunctuationSpacing(source)
                                )
                            )
                        )
                    )
                ),
                options
            )
        )
    );
}

// ============================================================================
// 3. EXTRAÇÃO E LIMPEZA EDITORIAL
// ============================================================================

function contentSource(raw) {
    if (Array.isArray(raw)) {
        return raw
            .map((block) => {
                if (typeof block === 'string') return block;
                if (block && typeof block.html === 'string') return block.html;
                if (block && typeof block.content === 'string') return block.content;
                return '';
            })
            .join('\n\n');
    }
    return String(raw || '');
}

export function stripToPlainText(raw) {
    const text = contentSource(raw);
    return text
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<figcaption[\s\S]*?<\/figcaption>/gi, ' ')
        .replace(/<(blockquote|figure|iframe|video|audio|svg)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([,.:;?!])/g, '$1')
        .trim();
}

export function hashScript(text) {
    return createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function spokenPlain(value) {
    return normalizeForSpeech(stripToPlainText(value));
}

// ============================================================================
// 4. ESTRUTURA SEMÂNTICA E HEADINGS
// ============================================================================

/**
 * Separa o HTML em abertura (antes do primeiro H2 ou H3) e uma fatia por H2/H3.
 * Cada H2 ou H3 inicia uma nova seção editorial independente.
 * Sem H2/H3, o corpo inteiro é um único bloco.
 * @param {string} html
 * @returns {{ kind: 'lead'|'h2'|'h3'|'plain', heading?: string, text: string }[]}
 */
export function splitHtmlBySections(html) {
    const source = contentSource(html);
    if (!/<h[23]\b/i.test(source)) {
        const text = stripToPlainText(source);
        return text ? [{ kind: 'plain', text }] : [];
    }
    const marks = [];
    const re = /<(h[23])\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let match;
    while ((match = re.exec(source))) {
        marks.push({
            start: match.index,
            end: match.index + match[0].length,
            level: match[1].toLowerCase(),
            headingText: stripToPlainText(match[2])
        });
    }
    if (!marks.length) {
        const text = stripToPlainText(source);
        return text ? [{ kind: 'plain', text }] : [];
    }
    const pieces = [];
    const lead = stripToPlainText(source.slice(0, marks[0].start));
    if (lead) pieces.push({ kind: 'lead', text: lead });
    for (let i = 0; i < marks.length; i += 1) {
        const end = i + 1 < marks.length ? marks[i + 1].start : source.length;
        const text = stripToPlainText(source.slice(marks[i].start, end));
        if (text) pieces.push({ kind: marks[i].level, heading: marks[i].headingText, text });
    }
    return pieces;
}

/**
 * Extrai a estrutura editorial completa do artigo, preservando metadados semânticos
 * (abertura/lead, seções com headings H2/H3, texto comum) e indicando pausas
 * estruturais exclusivamente nas fronteiras editoriais reais.
 *
 * @param {{ title?: string, subtitle?: string, content?: string|array }} article
 * @returns {Array<{ index: number, type: 'lead'|'section'|'plain', heading: string|null, level: string|null, text: string, pauseAfterMs: number }>}
 */
export function editorialSections(article = {}) {
    const title = spokenPlain(article.title || '');
    const subtitle = spokenPlain(article.subtitle || '');
    const pieces = splitHtmlBySections(article.content || '').map((piece) => ({
        ...piece,
        text: normalizeForSpeech(piece.text)
    }));
    const hasHeadings = pieces.some((piece) => piece.kind === 'h2' || piece.kind === 'h3');

    if (!hasHeadings) {
        const body = pieces[0] ? pieces[0].text : '';
        const opening = [title, subtitle, body].filter(Boolean);
        const text = opening.join('\n\n');
        return text ? [{
            index: 0,
            type: 'plain',
            heading: title || null,
            level: null,
            text,
            pauseAfterMs: 0
        }] : [];
    }

    const lead = pieces.find((piece) => piece.kind === 'lead');
    const opening = [title, subtitle, lead ? lead.text : ''].filter(Boolean);
    const sections = [];

    if (opening.length) {
        sections.push({
            index: 0,
            type: 'lead',
            heading: title || null,
            level: 'h1',
            text: opening.join('\n\n'),
            pauseAfterMs: EDITORIAL_LEAD_PAUSE_MS
        });
    }

    for (const piece of pieces) {
        if ((piece.kind === 'h2' || piece.kind === 'h3') && piece.text) {
            sections.push({
                index: sections.length,
                type: 'section',
                heading: piece.heading || null,
                level: piece.kind,
                text: piece.text,
                pauseAfterMs: EDITORIAL_SECTION_PAUSE_MS
            });
        }
    }

    // A última seção editorial não possui pausa estrutural posterior (encerra naturalmente)
    if (sections.length > 0) {
        sections[sections.length - 1].pauseAfterMs = 0;
    }

    return sections;
}

/**
 * Abertura (manchete, subtítulo e texto antes do primeiro H2/H3), depois cada H2/H3
 * com o seu conteúdo até o próximo H2/H3. Texto sem H2/H3 fica num bloco só.
 * Projeção textual direta de editorialSections garantindo compatibilidade total.
 * @param {{ title?: string, subtitle?: string, content?: string|array }} article
 * @returns {string[]}
 */
export function editorialSegments(article = {}) {
    return editorialSections(article).map((s) => s.text);
}

function prepareSpeechSegment(seg) {
    return String(seg || '')
        .replace(/^([^\n]{3,120})(?<![.!?…:])(\r?\n|$)/, (m, line, nl) => {
            const trimmed = line.trimEnd();
            if (!trimmed || /[.!?…:]$/.test(trimmed)) return m;
            return trimmed + '.' + nl;
        })
        .replace(/\n[ \t]+/g, '\n\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

// ============================================================================
// 5. PLANEJAMENTO DE BLOCOS DE SÍNTESE
// ============================================================================

/**
 * Uma chamada por segmento editorial. Não fatia por caracteres.
 * O limite real é conferido por countTokens antes de generateContent.
 * @param {string[]|string} segments
 * @returns {string[]}
 */
export function buildChunkSynthesisPlan(segments) {
    const list = Array.isArray(segments) ? segments : [segments];
    const calls = [];
    for (const segment of list) {
        const text = String(segment || '').trim();
        if (text) calls.push(text);
    }
    return calls;
}

/**
 * Planeja blocos de síntese consolidados com rastreabilidade completa e metadados explícitos
 * das fronteiras de cada chamada TTS. Suporta strings simples ou objetos de seção com metadados semânticos.
 *
 * @param {Array<string|object>|string|object} segments
 * @param {number} [maxChars]
 * @param {{ pausesAfterMs?: number[] }} [options]
 * @returns {Array<{ blockIndex: number, startSegmentIndex: number, endSegmentIndex: number, charCount: number, text: string, type: string, heading: string|null, level: string|null, pauseAfterMs: number }>}
 */
export function planSynthesisBlocksDetailed(segments, maxChars = MAX_TTS_CALL_CHARS, options = {}) {
    const rawList = Array.isArray(segments) ? segments : [segments];
    const normalized = rawList.map((item, idx) => {
        if (typeof item === 'object' && item !== null) {
            const text = prepareSpeechSegment(item.text);
            return {
                text,
                type: item.type || (idx === 0 ? 'lead' : 'section'),
                heading: item.heading || null,
                level: item.level || null,
                pauseAfterMs: typeof item.pauseAfterMs === 'number' ? item.pauseAfterMs : 0
            };
        }
        const text = prepareSpeechSegment(item);
        return {
            text,
            type: idx === 0 ? 'lead' : 'section',
            heading: null,
            level: null,
            pauseAfterMs: options.pausesAfterMs?.[idx] ?? 0
        };
    }).filter((s) => Boolean(s.text));

    if (!normalized.length) return [];

    const limit = Math.max(200, Number(maxChars) || MAX_TTS_CALL_CHARS);
    const blocks = [];

    for (let i = 0; i < normalized.length; i++) {
        const sec = normalized[i];
        if (sec.text.length > limit) {
            const err = new Error('TTS_SECTION_TOO_LARGE');
            err.detail = `Seção editorial [${i}] excede o limite técnico aceito (${sec.text.length} > ${limit} chars). Fatiamento desativado conforme regra editorial.`;
            err.charCount = sec.text.length;
            err.limit = limit;
            err.index = i;
            throw err;
        }
        blocks.push({
            blockIndex: i,
            startSegmentIndex: i,
            endSegmentIndex: i,
            charCount: sec.text.length,
            text: sec.text,
            type: sec.type,
            heading: sec.heading,
            level: sec.level,
            pauseAfterMs: i === normalized.length - 1 ? 0 : sec.pauseAfterMs
        });
    }

    return blocks;
}

/**
 * Retorna os blocos de síntese respeitando estritamente as fronteiras editoriais (1 seção = 1 chamada).
 * Não agrupa títulos diferentes nem fatia seções internamente.
 *
 * @param {string[]|string} segments Segmentos editoriais
 * @param {number} [maxChars] Limite máximo por chamada TTS (padrão MAX_TTS_CALL_CHARS)
 * @returns {string[]} Lista de blocos para síntese independente
 */
export function buildMinimalSynthesisPlan(segments, maxChars = MAX_TTS_CALL_CHARS) {
    return planSynthesisBlocksDetailed(segments, maxChars).map((b) => b.text);
}

function capSegments(segments, maxChars) {
    const out = [];
    let used = 0;
    for (const segment of segments) {
        const text = String(segment || '').trim();
        if (!text) continue;
        const sep = out.length ? 2 : 0;
        if (used + sep >= maxChars) break;
        const room = maxChars - used - sep;
        if (text.length <= room) {
            out.push(text);
            used += sep + text.length;
        } else {
            const cut = text.slice(0, room).trim();
            if (cut) out.push(cut);
            break;
        }
    }
    return out;
}

export function buildSummaryScript(summary) {
    const text = normalizeForSpeech(stripToPlainText(summary).slice(0, MAX_SUMMARY_CHARS));
    return {
        text,
        hash: hashScript(`summary-gemini31|${text}`),
        segments: buildChunkSynthesisPlan([text]),
        sections: [{
            index: 0,
            type: 'summary',
            heading: null,
            level: null,
            text,
            pauseAfterMs: 0
        }]
    };
}

/**
 * @param {{ title?: string, subtitle?: string, content?: string|array }} article
 * @param {{ cap?: boolean }} [options]
 */
export function buildFullScript(article = {}, options = {}) {
    const cap = options.cap !== false;
    const sections = editorialSections(article);
    const rawSegments = sections.map((s) => s.text);
    const capped = cap ? capSegments(rawSegments, MAX_FULL_CHARS) : rawSegments.filter(Boolean);
    const calls = buildChunkSynthesisPlan(capped);
    const text = capped.join('\n\n');
    return {
        text,
        hash: hashScript(`${TTS_PIPELINE_ID}|full|${text}`),
        segments: calls,
        sections: sections.slice(0, calls.length)
    };
}

// ============================================================================
// 6. ROTINAS LEGADAS (USO EXCLUSIVO EM TESTES)
// ============================================================================

/**
 * @deprecated Mantido para compatibilidade com testes legados de fatiamento.
 */
export function splitForTtsDetailed(text, maxChars = MAX_TTS_CALL_CHARS) {
    const source = String(text || '').trim();
    const max = Math.max(200, Number(maxChars) || MAX_TTS_CALL_CHARS);
    if (!source) return { chunks: [], split: false, maxChars: max };
    if (source.length <= max) return { chunks: [source], split: false, maxChars: max };
    return { chunks: splitForTts(source, max), split: true, maxChars: max };
}

/**
 * @deprecated Mantido para compatibilidade com testes legados de fatiamento.
 */
export function splitForTts(text, maxChars = MAX_TTS_CALL_CHARS) {
    const max = Math.max(200, Number(maxChars) || MAX_TTS_CALL_CHARS);
    const source = String(text || '').trim();
    if (!source) return [];
    if (source.length <= max) return [source];

    const chunks = [];
    const paragraphs = source.split(/\n{2,}/);

    const pushWords = (sentence) => {
        let current = '';
        for (const word of sentence.split(/\s+/).filter(Boolean)) {
            const candidate = current ? `${current} ${word}` : word;
            if (candidate.length > max && current) {
                chunks.push(current);
                current = word;
            } else {
                current = candidate;
            }
        }
        if (current) chunks.push(current);
    };

    let current = '';
    for (const raw of paragraphs) {
        const paragraph = raw.replace(/\s+/g, ' ').trim();
        if (!paragraph) continue;
        const sentences = paragraph.match(/[^.!?…]+(?:[.!?…]+["'”’)]*|$)/g) || [paragraph];
        for (const item of sentences) {
            const sentence = item.trim();
            if (!sentence) continue;
            if (sentence.length > max) {
                if (current) {
                    chunks.push(current);
                    current = '';
                }
                pushWords(sentence);
                continue;
            }
            const candidate = current ? `${current} ${sentence}` : sentence;
            if (candidate.length > max && current) {
                chunks.push(current);
                current = sentence;
            } else {
                current = candidate;
            }
        }
        if (current && current.length >= Math.floor(max * 0.7)) {
            chunks.push(current);
            current = '';
        }
    }
    if (current) chunks.push(current);
    return chunks;
}
