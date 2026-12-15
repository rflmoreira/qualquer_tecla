/**
 * Testes determinísticos de segurança e isolamento do modo candidato (--candidate-dir).
 * Demonstra que o modo candidato nunca altera arquivos oficiais, mock-data.js ou storage.
 *
 * Uso: node test/article-audio-candidate-isolation.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    parseArgs,
    resolveAndValidateCandidateDir,
    processCandidateArticle,
    analyzeAudioCandidate
} from '../scripts/article-audio/cli.mjs';
import {
    CANONICAL_AUDIO_PROFILE,
    pcmToWav,
    floatToPcm,
    processPodcastStudioBuffer
} from '../scripts/article-audio/audio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOCK_PATH = path.join(ROOT, 'assets/js/data/mock-data.js');
const ASSETS_AUDIO = path.join(ROOT, 'assets/audio');
const TMP_TEST_DIR = path.join(ROOT, '.tmp/test-isolation-candidate-' + Date.now());

const SR = 24000;

function makeSpeechHarmonic(seconds, f0 = 180, rms = 0.14) {
    const len = Math.round(seconds * SR);
    const s = new Float64Array(len);
    for (let i = 0; i < len; i++) {
        const t = i / SR;
        const envelope = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
        const tone = Math.sin(2 * Math.PI * f0 * t)
                   + 0.5 * Math.sin(2 * Math.PI * f0 * 2 * t)
                   + 0.25 * Math.sin(2 * Math.PI * f0 * 3 * t);
        s[i] = tone * envelope;
    }
    let sum = 0;
    for (let i = 0; i < len; i++) sum += s[i] * s[i];
    const curRms = Math.sqrt(sum / len) || 1;
    const factor = rms / curRms;
    for (let i = 0; i < len; i++) s[i] *= factor;
    return s;
}

// Sintetizador mock que gera WAV de estúdio válido em memória sem acionar a Gemini API
async function mockSynthesizer(text, options = {}) {
    const duration = text.length > 200 ? 3.0 : 1.5;
    const s = makeSpeechHarmonic(duration, 180, 0.14);
    const rawPcm = floatToPcm(s).pcm;
    const callPcm = { pcm: rawPcm, sampleRate: SR, label: 'mock-call' };
    const reports = [];

    // Processamento por chamada canônico
    const { finalizeCalls } = await import('../scripts/article-audio/audio.mjs');
    const finalized = finalizeCalls([callPcm], options.processCalls || {});
    if (options.reportSink) options.reportSink.push(...finalized.reports);

    // Converte para WAV e passa pela cadeia de estúdio
    const wav = pcmToWav(finalized.pcm, SR);
    const studio = processPodcastStudioBuffer(wav, { targetLufs: -18.0 });
    return studio.wav;
}

let passed = 0;
let total = 0;

async function runTest(name, fn) {
    total++;
    try {
        await fn();
        console.log(`✓  ${name}`);
        passed++;
    } catch (err) {
        console.error(`✗  FALHA: ${name}`);
        console.error(err);
        process.exitCode = 1;
    }
}

async function main() {
    console.log('--- Iniciando testes de isolamento e segurança do modo candidato ---');

    // 1. parseArgs reconhece --candidate-dir
    await runTest('1. parseArgs mapeia corretamente --candidate-dir e preserva outras opções', () => {
        const args = parseArgs(['--slug=artigo-teste', '--candidate-dir=.tmp/candidatos/teste']);
        assert.equal(args.slug, 'artigo-teste');
        assert.equal(args.candidateDir, '.tmp/candidatos/teste');
        assert.equal(args.replaceAll, false);
    });

    // 2. Validação estrita de diretório de saída
    await runTest('2. resolveAndValidateCandidateDir aceita diretórios isolados e rejeita assets/audio e escapes', () => {
        // Diretório válido fora de assets/audio
        const valid = resolveAndValidateCandidateDir('.tmp/candidatos/teste', ROOT);
        assert.equal(valid, path.resolve(ROOT, '.tmp/candidatos/teste'));

        // Rejeita vazio
        assert.throws(() => resolveAndValidateCandidateDir('', ROOT), /TTS_CANDIDATE_DIR_INVALID/);
        assert.throws(() => resolveAndValidateCandidateDir('   ', ROOT), /TTS_CANDIDATE_DIR_INVALID/);

        // Rejeita exatamente assets/audio
        assert.throws(() => resolveAndValidateCandidateDir('assets/audio', ROOT), /TTS_CANDIDATE_DIR_INVALID/);
        assert.throws(() => resolveAndValidateCandidateDir(ASSETS_AUDIO, ROOT), /TTS_CANDIDATE_DIR_INVALID/);

        // Rejeita subdiretórios de assets/audio
        assert.throws(() => resolveAndValidateCandidateDir('assets/audio/articles/pantheon', ROOT), /TTS_CANDIDATE_DIR_INVALID/);

        // Rejeita escapes com '..' apontando para dentro de assets/audio
        assert.throws(() => resolveAndValidateCandidateDir('.tmp/../assets/audio/teste', ROOT), /TTS_CANDIDATE_DIR_INVALID/);
    });

    // 3. Execução em modo candidato gera arquivos isolados sem tocar nos oficiais
    await runTest('3. processCandidateArticle grava estritamente no diretório isolado e deixa oficiais intocados', async () => {
        const candidateDir = path.join(TMP_TEST_DIR, 'artigo-isolado');
        const mockBefore = fs.readFileSync(MOCK_PATH, 'utf8');

        const fakeArticle = {
            slug: 'artigo-isolado-teste',
            title: 'Título do Artigo de Teste de Isolamento',
            subtitle: 'Subtítulo do artigo de teste',
            ai_summary: 'Este é o resumo do artigo de teste utilizado para certificar que o modo candidato não toca em ativos oficiais.',
            content: 'Conteúdo do artigo de teste para demonstrar que o isolamento é estrito e determinístico.'
        };

        const report = await processCandidateArticle(fakeArticle, candidateDir, {
            synthesizer: mockSynthesizer,
            skipSleep: true
        });

        // 1. Arquivos candidatos foram criados no diretório isolado
        assert.ok(fs.existsSync(path.join(candidateDir, 'summary.wav')), 'summary.wav candidato deve existir');
        assert.ok(fs.existsSync(path.join(candidateDir, 'full.wav')), 'full.wav candidato deve existir');
        assert.ok(fs.existsSync(path.join(candidateDir, 'candidate-report.json')), 'candidate-report.json deve existir');

        // 2. Metadados do relatório candidato comprovam isolamento
        assert.equal(report.candidateMode, true);
        assert.equal(report.isolation.officialAssetsModified, false);
        assert.equal(report.isolation.mockDataModified, false);
        assert.equal(report.isolation.storagePromoted, false);

        // 3. Nenhum arquivo oficial em assets/audio/ foi criado ou alterado
        const officialDir = path.join(ASSETS_AUDIO, 'articles', fakeArticle.slug);
        assert.equal(fs.existsSync(officialDir), false, 'Diretório oficial em assets/audio/ não pode ter sido criado');

        // 4. mock-data.js permanece 100% inalterado byte a byte
        const mockAfter = fs.readFileSync(MOCK_PATH, 'utf8');
        assert.equal(mockBefore, mockAfter, 'mock-data.js não pode ser modificado no modo candidato');
    });

    // 4. Falha na síntese deixa ativos oficiais intactos
    await runTest('4. falha intermediária na geração candidata não afeta o repositório', async () => {
        const failDir = path.join(TMP_TEST_DIR, 'artigo-falha');
        const mockBefore = fs.readFileSync(MOCK_PATH, 'utf8');

        const failingSynth = async () => {
            throw new Error('SIMULATED_TTS_API_NETWORK_ERROR');
        };

        const fakeArticle = {
            slug: 'artigo-falha-teste',
            ai_summary: 'Resumo que vai falhar.',
            content: 'Conteúdo.'
        };

        await assert.rejects(
            () => processCandidateArticle(fakeArticle, failDir, { synthesizer: failingSynth, skipSleep: true }),
            /SIMULATED_TTS_API_NETWORK_ERROR/
        );

        // Confirma que mock-data.js e assets/ continuam inalterados
        const mockAfter = fs.readFileSync(MOCK_PATH, 'utf8');
        assert.equal(mockBefore, mockAfter);
        assert.equal(fs.existsSync(path.join(ASSETS_AUDIO, 'articles', fakeArticle.slug)), false);
    });

    // 5. Limpeza de diretórios de teste temporários
    await runTest('5. limpeza pós-teste do diretório temporário isolado', () => {
        try {
            if (fs.existsSync(TMP_TEST_DIR)) {
                fs.rmSync(TMP_TEST_DIR, { recursive: true, force: true });
            }
        } catch (_) {}
        assert.equal(fs.existsSync(TMP_TEST_DIR), false);
    });

    console.log(`\n--- Resumo dos testes de isolamento ---`);
    console.log(`Passaram: ${passed}`);
    console.log(`Falharam: ${total - passed}`);
    if (total !== passed) {
        process.exit(1);
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
