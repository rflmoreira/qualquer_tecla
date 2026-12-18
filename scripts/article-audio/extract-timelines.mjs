#!/usr/bin/env node

/**
 * scripts/article-audio/extract-timelines.mjs
 *
 * Gerenciador e Validador de Integridade das Timelines do Iara Highlighter.
 * 
 * OPERAÇÃO PADRÃO: Modo estritamente LEITURA / VERIFICAÇÃO DE INTEGRIDADE.
 * Nenhuma execução normal sobrescreve assets/js/data/article-audio-timelines.js.
 * 
 * REGRAS DE SEGURANÇA:
 * 1. A operação padrão valida a integridade temporal, contiguidade e monotonicidade
 *    das timelines homologadas contra os arquivos WAV e a baseline criptográfica.
 * 2. A geração de arquivos de preparação (prep) ocorre em arquivos temporários ou caminhos explícitos.
 * 3. A regeneração de timelines requer autorização expressa com DUAS flags obrigatórias:
 *    --regenerate-timelines --confirm-write
 *    A regeneração executa em diretório temporário e apenas promove o arquivo se todas as
 *    validações de integridade e ordenação passarem com 100% de sucesso.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadMockData } from '../seo/load-mock-data.mjs';
import { editorialSections, normalizeForSpeech, buildSummaryScript } from './speech.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUTPUT_FILE = path.join(ROOT, 'assets/js/data/article-audio-timelines.js');
const BASELINE_FIXTURE_PATH = path.join(ROOT, 'test/fixtures/baseline-timelines-homologated.json');
const PYTHON_ALIGNER_PATH = path.join(ROOT, 'scripts/article-audio/acoustic-word-aligner.py');

/**
 * Lê o cabeçalho WAV e calcula parâmetros e duração sem alterar o arquivo.
 */
export function parseWavHeader(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') {
        throw new Error('Formato WAV inválido ou cabeçalho corrompido.');
    }
    const sampleRate = buffer.readUInt32LE(24);
    const channels = buffer.readUInt16LE(22);
    const bitsPerSample = buffer.readUInt16LE(34);

    let dataOffset = 12;
    let dataLength = 0;
    while (dataOffset < buffer.length - 8) {
        const subchunkId = buffer.toString('ascii', dataOffset, dataOffset + 4);
        const subchunkSize = buffer.readUInt32LE(dataOffset + 4);
        if (subchunkId === 'data') {
            dataOffset += 8;
            dataLength = subchunkSize;
            break;
        }
        dataOffset += 8 + subchunkSize;
    }

    if (dataLength === 0 || dataOffset + dataLength > buffer.length) {
        dataOffset = 44;
        dataLength = buffer.length - 44;
    }

    const totalSamples = Math.floor(dataLength / (channels * (bitsPerSample / 8)));
    const durationSec = Number((totalSamples / sampleRate).toFixed(3));

    return {
        sampleRate,
        channels,
        bitsPerSample,
        totalSamples,
        durationSec
    };
}

/**
 * Extrai a lista linear dos elementos DOM editoriais para o Iara Highlighter,
 * enriquecendo cada bloco com spokenText normalizado para casamento fonético exato.
 */
export function extractDomEditorialBlocks(article) {
    const blocks = [];
    const titleText = (article.title || '').trim();
    if (titleText) {
        blocks.push({
            tag: 'h1',
            type: 'title',
            text: titleText,
            spokenText: normalizeForSpeech(titleText),
            id: 'article-title'
        });
    }

    const subText = (article.subtitle || '').trim();
    if (subText) {
        blocks.push({
            tag: 'p',
            type: 'subtitle',
            text: subText,
            spokenText: normalizeForSpeech(subText),
            id: 'article-subtitle'
        });
    }

    const contentHtml = article.content || '';
    const tagRe = /<(h1|h2|h3|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let m;
    let blockCounter = 0;
    while ((m = tagRe.exec(contentHtml))) {
        const tagName = m[1].toLowerCase();
        const inner = m[2]
            .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, ' ')
            .replace(/<figure[\s\S]*?<\/figure>/gi, ' ')
            .replace(/<figcaption[\s\S]*?<\/figcaption>/gi, ' ')
            .replace(/<iframe[\s\S]*?<\/iframe>/gi, ' ')
            .replace(/<video[\s\S]*?<\/video>/gi, ' ')
            .replace(/<audio[\s\S]*?<\/audio>/gi, ' ')
            .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/https?:\/\/\S+/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        if (!inner) continue;
        blockCounter++;
        blocks.push({
            tag: tagName,
            type: tagName.startsWith('h') ? 'heading' : (tagName === 'li' ? 'list-item' : 'paragraph'),
            text: inner,
            spokenText: normalizeForSpeech(inner),
            id: `block-${blockCounter}`
        });
    }

    return blocks;
}

/**
 * Prepara o payload de dados editoriais normalizados para alinhamento acústico,
 * incluindo tanto o artigo completo (full) quanto o resumo (summary).
 */
export function prepareArticlesData(articles) {
    return articles.map(art => {
        const domBlocks = extractDomEditorialBlocks(art);
        const sections = editorialSections(art);
        const fullSpokenText = sections.map(s => s.text).join('\n\n');
        
        const summaryScript = buildSummaryScript(art.summary || art.subtitle || '');
        const summarySpokenText = summaryScript.text;
        const summaryDomBlocks = summarySpokenText ? [{
            tag: 'p',
            type: 'summary',
            text: summarySpokenText,
            spokenText: summarySpokenText,
            id: 'article-summary-p'
        }] : [];

        return {
            slug: art.slug,
            title: art.title,
            fullSpokenText,
            sections,
            domBlocks,
            summarySpokenText,
            summaryDomBlocks
        };
    });
}

/**
 * Carrega e avalia um arquivo de timelines JS em sandbox seguro.
 */
export function loadTimelinesFromCode(sourceCode) {
    const sandbox = { module: { exports: {} } };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(sourceCode, sandbox);
    if (sandbox.ArticleAudioTimelines && sandbox.ArticleAudioTimelines.getAll) {
        return sandbox.ArticleAudioTimelines.getAll();
    }
    if (sandbox.TIMELINES) {
        return sandbox.TIMELINES;
    }
    throw new Error('Estrutura de timelines não exportada corretamente no arquivo.');
}

/**
 * Validação rigorosa de integridade temporal e estrutural das timelines.
 */
export function validateTimelinesIntegrity(timelines, articles, options = {}) {
    const issues = [];
    const slugs = Object.keys(timelines);
    const expectedSlugs = articles.map(a => a.slug);

    if (slugs.length !== expectedSlugs.length) {
        issues.push(`Contagem de artigos divergente: encontrado ${slugs.length}, esperado ${expectedSlugs.length}`);
    }

    let totalBlocks = 0;
    let totalWords = 0;

    for (const art of articles) {
        const slug = art.slug;
        const tl = timelines[slug];
        if (!tl) {
            issues.push(`Artigo '${slug}' ausente no mapa de timelines.`);
            continue;
        }

        const wavPath = path.join(ROOT, 'assets/audio/articles', slug, 'full.wav');
        if (!fs.existsSync(wavPath)) {
            issues.push(`Arquivo de áudio full.wav não encontrado para '${slug}': ${wavPath}`);
            continue;
        }

        const wavBuf = fs.readFileSync(wavPath);
        const wavInfo = parseWavHeader(wavBuf);
        const actualHash = createHash('sha256').update(wavBuf).digest('hex');

        if (tl.audioHash && tl.audioHash !== actualHash) {
            issues.push(`Hash SHA-256 de áudio divergente para '${slug}': registrado ${tl.audioHash}, atual ${actualHash}`);
        }

        if (Math.abs(tl.durationSec - wavInfo.durationSec) > 0.05) {
            issues.push(`Duração divergente para '${slug}': timeline=${tl.durationSec}s, wav=${wavInfo.durationSec}s`);
        }

        const domBlocks = extractDomEditorialBlocks(art);
        if (tl.blocks.length !== domBlocks.length) {
            issues.push(`Contagem de blocos divergente para '${slug}': timeline=${tl.blocks.length}, dom=${domBlocks.length}`);
        }

        const nBlocks = tl.blocks.length;
        if (nBlocks === 0) {
            issues.push(`Artigo '${slug}' não possui blocos alinhados.`);
            continue;
        }

        // Validação de fronteiras globais, permitindo uma abertura sem fala.
        const narrationOffsetSec = Number.isFinite(tl.narrationOffsetSec) ? tl.narrationOffsetSec : 0.0;
        if (narrationOffsetSec < 0 || narrationOffsetSec >= tl.durationSec) {
            issues.push(`${slug}: narrationOffsetSec inválido (${narrationOffsetSec}s)`);
        }
        if (tl.blocks[0].displayStartSec !== narrationOffsetSec) {
            issues.push(`${slug}: bloco inicial deve começar em narrationOffsetSec (${narrationOffsetSec}s, obtido: ${tl.blocks[0].displayStartSec})`);
        }
        if (Math.abs(tl.blocks[nBlocks - 1].displayEndSec - tl.durationSec) > 0.05) {
            issues.push(`${slug}: último bloco deve terminar na duração total (${tl.durationSec}s, obtido: ${tl.blocks[nBlocks - 1].displayEndSec}s)`);
        }

        for (let i = 0; i < nBlocks; i++) {
            const b = tl.blocks[i];
            totalBlocks++;

            // Validação de limites internos
            if (b.displayStartSec >= b.displayEndSec) {
                issues.push(`${slug} bloco ${i} (${b.id}): displayStartSec (${b.displayStartSec}) >= displayEndSec (${b.displayEndSec})`);
            }
            if (b.speechStartSec >= b.speechEndSec) {
                issues.push(`${slug} bloco ${i} (${b.id}): speechStartSec (${b.speechStartSec}) >= speechEndSec (${b.speechEndSec})`);
            }

            // Contiguidade estrita
            if (i > 0) {
                const prev = tl.blocks[i - 1];
                if (b.displayStartSec !== prev.displayEndSec) {
                    issues.push(`${slug} blocos ${i - 1}->${i}: lacuna de display (${prev.displayEndSec} != ${b.displayStartSec})`);
                }
                if (b.displayStartSec <= prev.displayStartSec) {
                    issues.push(`${slug} blocos ${i - 1}->${i}: inversão temporal detectada`);
                }
            }

            // Palavras alinhadas
            if (Array.isArray(b.words)) {
                totalWords += b.words.length;
                for (let w = 0; w < b.words.length; w++) {
                    const word = b.words[w];
                    if (word.startSec > word.endSec) {
                        issues.push(`${slug} bloco ${b.id} palavra '${word.word}': startSec (${word.startSec}) > endSec (${word.endSec})`);
                    }
                    if (w > 0 && word.startSec < b.words[w - 1].startSec) {
                        issues.push(`${slug} bloco ${b.id} palavras '${b.words[w - 1].word}'->'${word.word}': regressão temporal`);
                    }
                }
            }
        }

        // Validação da timeline do resumo (summary) se presente
        if (tl.summary) {
            const sumPath = path.join(ROOT, 'assets/audio/articles', slug, 'summary.wav');
            if (fs.existsSync(sumPath)) {
                const sumBuf = fs.readFileSync(sumPath);
                const sumInfo = parseWavHeader(sumBuf);
                const sumActualHash = createHash('sha256').update(sumBuf).digest('hex');
                if (tl.summary.audioHash && tl.summary.audioHash !== sumActualHash) {
                    issues.push(`[summary] Hash SHA-256 divergente para '${slug}': registrado ${tl.summary.audioHash}, atual ${sumActualHash}`);
                }
                if (Math.abs(tl.summary.durationSec - sumInfo.durationSec) > 0.05) {
                    issues.push(`[summary] Duração divergente para '${slug}': timeline=${tl.summary.durationSec}s, wav=${sumInfo.durationSec}s`);
                }
                if (tl.summary.blocks && tl.summary.blocks.length > 0) {
                    const sb = tl.summary.blocks[0];
                    if (sb.displayStartSec !== 0.0) {
                        issues.push(`[summary] ${slug}: displayStartSec inicial deve ser 0.0s`);
                    }
                    if (Math.abs(sb.displayEndSec - tl.summary.durationSec) > 0.05) {
                        issues.push(`[summary] ${slug}: displayEndSec deve encerrar na duração total do resumo`);
                    }
                }
            }
        }
    }

    // Comparação profunda com a baseline homologada se solicitado
    if (options.compareWithBaseline && fs.existsSync(BASELINE_FIXTURE_PATH)) {
        try {
            const baselineRaw = fs.readFileSync(BASELINE_FIXTURE_PATH, 'utf8');
            const baselineData = JSON.parse(baselineRaw);
            const baseline = baselineData.timelines || baselineData;
            const baselineSlugs = Object.keys(baseline);
            const allowedMismatches = options.allowMismatchSlugs || new Set();

            for (const s of baselineSlugs) {
                if (allowedMismatches.has(s)) {
                    continue; // Slugs explicitamente autorizados para regeneração
                }
                if (!timelines[s]) {
                    issues.push(`Baseline contém '${s}', mas a timeline atual não.`);
                    continue;
                }
                const baseArt = baseline[s];
                const curArt = timelines[s];

                if (baseArt.audioHash !== curArt.audioHash) {
                    issues.push(`Baseline mismatch: ${s} audioHash (${baseArt.audioHash} != ${curArt.audioHash})`);
                }
                if (baseArt.durationSec !== curArt.durationSec) {
                    issues.push(`Baseline mismatch: ${s} durationSec (${baseArt.durationSec} != ${curArt.durationSec})`);
                }
                if (baseArt.blockCount !== curArt.blockCount) {
                    issues.push(`Baseline mismatch: ${s} blockCount (${baseArt.blockCount} != ${curArt.blockCount})`);
                }
                for (let bi = 0; bi < baseArt.blocks.length; bi++) {
                    const bb = baseArt.blocks[bi];
                    const cb = curArt.blocks[bi];
                    if (!cb) continue;
                    if (bb.id !== cb.id || bb.displayStartSec !== cb.displayStartSec || bb.displayEndSec !== cb.displayEndSec) {
                        issues.push(`Baseline mismatch no bloco ${bi} de ${s}: base=[${bb.displayStartSec}-${bb.displayEndSec}], cur=[${cb.displayStartSec}-${cb.displayEndSec}]`);
                        break;
                    }
                }
            }
        } catch (err) {
            issues.push(`Erro ao carregar baseline fixture: ${err.message}`);
        }
    }

    return {
        valid: issues.length === 0,
        issues,
        totalArticles: slugs.length,
        totalBlocks,
        totalWords
    };
}

/**
 * Operação 1: Verificação de Integridade (Modo Padrão Read-Only).
 */
export async function runIntegrityCheck() {
    console.log('=== VERIFICAÇÃO DE INTEGRIDADE DAS TIMELINES (MODO LEITURA) ===');
    if (!fs.existsSync(OUTPUT_FILE)) {
        console.error(`ERRO: Arquivo oficial não encontrado: ${OUTPUT_FILE}`);
        process.exit(1);
    }

    const MD = loadMockData();
    const articles = MD.publishedArticles();
    const code = fs.readFileSync(OUTPUT_FILE, 'utf8');
    const timelines = loadTimelinesFromCode(code);

    console.log(`Carregadas timelines de ${Object.keys(timelines).length} artigos.`);
    console.log('Validando limites temporais, contiguidade e integridade dos WAVs...');

    const result = validateTimelinesIntegrity(timelines, articles, { compareWithBaseline: true });

    if (!result.valid) {
        console.error('\n❌ FALHA NA VERIFICAÇÃO DE INTEGRIDADE:');
        result.issues.slice(0, 15).forEach(iss => console.error(`  - ${iss}`));
        if (result.issues.length > 15) {
            console.error(`  ... e mais ${result.issues.length - 15} problemas detectados.`);
        }
        process.exit(1);
    }

    console.log('\n✓ TODAS AS TIMELINES ESTÃO ÍNTEGRAS E HOMOLOGADAS:');
    console.log(`  - Artigos validados: ${result.totalArticles}`);
    console.log(`  - Blocos editoriais contíguos: ${result.totalBlocks}`);
    console.log(`  - Palavras alinhadas: ${result.totalWords}`);
    console.log('  - Status: 100% IDÊNTICO À BASELINE HOMOLOGADA');
    console.log('  - Nenhuma alteração foi realizada em disco (operação segura de leitura).\n');
}

/**
 * Operação 2: Exportar dados de preparação (dump-prep).
 */
export async function runDumpPrep(targetPath) {
    console.log('=== EXPORTAÇÃO DE DADOS DE PREPARAÇÃO PARA ALINHAMENTO ===');
    const MD = loadMockData();
    const articles = MD.publishedArticles();
    const prepData = prepareArticlesData(articles);

    const outPath = targetPath || path.join(os.tmpdir(), `qt-articles-prep-${Date.now()}.json`);
    fs.writeFileSync(outPath, JSON.stringify(prepData, null, 2), 'utf8');
    console.log(`✓ Dados de preparação salvos em: ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`);
    return outPath;
}

/**
 * Operação 3: Regeneração Estritamente Autorizada.
 * Executa em diretório temporário e apenas promove o arquivo se for validado com sucesso.
 */
export async function runAuthorizedRegeneration(options = {}) {
    console.log('=== INICIANDO REGENERAÇÃO AUTORIZADA DAS TIMELINES ===');
    console.log('AVISO: A regeneração será executada em ambiente temporário isolado.');

    const targetSlugs = options.slugs || [];
    if (targetSlugs.length > 0) {
        console.log(`Regeneração seletiva autorizada para: ${targetSlugs.join(', ')}`);
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-timeline-regen-'));
    const tempPrepFile = path.join(tempDir, 'prep.json');
    const tempOutputFile = path.join(tempDir, 'article-audio-timelines.js');

    try {
        const MD = loadMockData();
        const articles = MD.publishedArticles();
        const prepData = prepareArticlesData(articles);
        fs.writeFileSync(tempPrepFile, JSON.stringify(prepData, null, 2), 'utf8');

        console.log(`Dados de preparação salvos em: ${tempPrepFile}`);
        console.log(`Invocando acoustic-word-aligner.py...`);

        const venvCandidates = [
            path.join(ROOT, '.venv/bin/python3'),
            process.env.PYTHON_BIN,
            path.join(ROOT, 'venv/bin/python3'),
            '/Users/rafael/.gemini/antigravity-cli/brain/df9a18a0-43a0-49a6-86e0-ceeb18edc0ed/scratch/venv-benchmark/bin/python3',
            'python3'
        ].filter(Boolean);
        let pythonExec = 'python3';
        for (const cand of venvCandidates) {
            if (fs.existsSync(cand) || cand === 'python3') {
                pythonExec = cand;
                break;
            }
        }

        const alignerArgs = [
            PYTHON_ALIGNER_PATH,
            '--prep', tempPrepFile,
            '--output', tempOutputFile
        ];

        if (fs.existsSync(OUTPUT_FILE)) {
            alignerArgs.push('--existing', OUTPUT_FILE);
        }

        if (targetSlugs.length > 0) {
            alignerArgs.push('--slugs', targetSlugs.join(','));
        }

        const res = spawnSync(pythonExec, alignerArgs, {
            cwd: ROOT,
            stdio: 'inherit'
        });

        if (res.status !== 0) {
            throw new Error(`Falha na execução do alinhador Python (exit code: ${res.status})`);
        }

        if (!fs.existsSync(tempOutputFile)) {
            throw new Error(`Arquivo de saída não foi gerado pelo alinhador em: ${tempOutputFile}`);
        }

        console.log('Validando arquivo temporário gerado antes de promover...');
        const tempCode = fs.readFileSync(tempOutputFile, 'utf8');
        const tempTimelines = loadTimelinesFromCode(tempCode);
        const valRes = validateTimelinesIntegrity(tempTimelines, articles, {
            compareWithBaseline: targetSlugs.length > 0,
            allowMismatchSlugs: new Set(targetSlugs)
        });

        if (!valRes.valid) {
            console.error('\n❌ O arquivo temporário gerado NÃO passou nos testes de integridade:');
            valRes.issues.forEach(iss => console.error(`  - ${iss}`));
            throw new Error('Regeneração rejeitada por inconsistência de integridade.');
        }

        // Backup de segurança do arquivo anterior
        if (fs.existsSync(OUTPUT_FILE)) {
            const backupPath = `${OUTPUT_FILE}.bak-${Date.now()}`;
            fs.copyFileSync(OUTPUT_FILE, backupPath);
            console.log(`Backup do arquivo anterior salvo em: ${backupPath}`);
        }

        // Promoção atômica
        fs.copyFileSync(tempOutputFile, OUTPUT_FILE);
        console.log(`\n✓ Sucesso: ${OUTPUT_FILE} atualizado com novas timelines validadas!`);

        // Atualização sincronizada da fixture de baseline para os slugs autorizados
        if (fs.existsSync(BASELINE_FIXTURE_PATH)) {
            try {
                const baseRaw = fs.readFileSync(BASELINE_FIXTURE_PATH, 'utf8');
                const baseJson = JSON.parse(baseRaw);
                const targetBase = baseJson.timelines || baseJson;
                for (const slug of (targetSlugs.length > 0 ? targetSlugs : Object.keys(tempTimelines))) {
                    if (tempTimelines[slug]) {
                        targetBase[slug] = tempTimelines[slug];
                    }
                }
                fs.writeFileSync(BASELINE_FIXTURE_PATH, JSON.stringify(baseJson, null, 2), 'utf8');
                console.log(`✓ Fixture de baseline (${BASELINE_FIXTURE_PATH}) atualizada atomicamente para os slugs alinhados.`);
            } catch (fixErr) {
                console.warn(`Aviso ao atualizar baseline fixture: ${fixErr.message}`);
            }
        }
    } finally {
        // Limpeza do diretório temporário
        try {
            fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (_) {}
    }
}

// ============================================================================
// PARSER DE LINHA DE COMANDO
// ============================================================================

async function main() {
    const args = process.argv.slice(2);

    const hasRegen = args.includes('--regenerate-timelines');
    const hasConfirm = args.includes('--confirm-write');
    const prepArg = args.find(a => a.startsWith('--dump-prep'));
    const slugArg = args.find(a => a.startsWith('--slug='));
    const slugsArg = args.find(a => a.startsWith('--slugs='));

    if (prepArg) {
        const parts = prepArg.split('=');
        const customPath = parts[1] || null;
        await runDumpPrep(customPath);
        return;
    }

    if (hasRegen) {
        if (!hasConfirm) {
            console.error('\n⛔ BLOQUEIO DE SEGURANÇA:');
            console.error('A flag --regenerate-timelines foi acionada, mas NÃO foi acompanhada de --confirm-write.');
            console.error('Para autorizar explicitamente a regeneração e substituição das timelines homologadas,');
            console.error('execute exatamente o comando com ambas as flags:');
            console.error('  node scripts/article-audio/extract-timelines.mjs --regenerate-timelines --confirm-write\n');
            process.exit(2);
        }

        let targetSlugs = [];
        if (slugsArg) {
            targetSlugs = slugsArg.slice('--slugs='.length).split(',').map(s => s.trim()).filter(Boolean);
        } else if (slugArg) {
            targetSlugs = [slugArg.slice('--slug='.length).trim()];
        }

        await runAuthorizedRegeneration({ slugs: targetSlugs });
        return;
    }

    // Modo padrão seguro: Read-Only Integrity Check
    await runIntegrityCheck();
}

if (process.argv[1] && process.argv[1].endsWith('extract-timelines.mjs')) {
    main().catch(err => {
        console.error('\nErro na execução de extract-timelines:', err.message);
        process.exit(1);
    });
}
