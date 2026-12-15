/**
 * test/article-audio-podcast-studio-profile.mjs
 *
 * Testes isolados de compatibilidade, especificação e contratos do perfil canônico único podcast-studio.
 * Comprova a eliminação de concorrência e a preservação de compatibilidade com metadados legados.
 *
 * Uso: node test/article-audio-podcast-studio-profile.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    CANONICAL_AUDIO_PROFILE,
    CANONICAL_AUDIO_PIPELINE,
    FULL_PROCESSING_PROFILE,
    FULL_PROCESSING_PIPELINE,
    PODCAST_STUDIO_PROFILE,
    PODCAST_STUDIO_PIPELINE,
    SUPPORTED_PROCESSING_PROFILES,
    SUPPORTED_PROCESSING_PIPELINES,
    PROFILE_PIPELINE_MAP,
    PODCAST_STUDIO_CHAIN_SPEC,
    hasFfmpegAvailable,
    publicationProcessing,
    explicitCallProcessing,
    validateFullWav,
    verifyFullPublication,
    extractInlineAudio,
    measureCallAudio,
    resolveEffectiveFullProfile
} from '../scripts/article-audio/audio.mjs';

function test(name, fn) {
    try {
        fn();
        console.log(`ok ${name}`);
    } catch (err) {
        console.error(`not ok ${name}`);
        throw err;
    }
}

console.log('--- Iniciando testes do perfil canônico único podcast-studio ---');

// 1. Constantes e Perfil Canônico Único
test('1. Constantes e catálogo expõem o perfil canônico único podcast-studio', () => {
    assert.equal(CANONICAL_AUDIO_PROFILE, 'podcast-studio');
    assert.equal(CANONICAL_AUDIO_PIPELINE, 'podcast-studio');
    assert.equal(FULL_PROCESSING_PROFILE, 'podcast-studio');
    assert.equal(FULL_PROCESSING_PIPELINE, 'podcast-studio');
    assert.equal(PODCAST_STUDIO_PROFILE, 'podcast-studio');
    assert.equal(PODCAST_STUDIO_PIPELINE, 'podcast-studio');
    assert.deepEqual([...SUPPORTED_PROCESSING_PROFILES], ['podcast-studio']);
    assert.deepEqual([...SUPPORTED_PROCESSING_PIPELINES], ['podcast-studio']);
    assert.equal(PROFILE_PIPELINE_MAP['podcast-studio'], 'podcast-studio');
});

// 2. Unificação de Processamento sem Concorrência
test('2. publicationProcessing utiliza estritamente o perfil canônico para full e summary', () => {
    // Leitura completa usa o perfil canônico único
    const defaultFull = publicationProcessing('full');
    assert.equal(defaultFull.sibilanceProfile, 'podcast-studio');
    assert.equal(defaultFull.profile, 'podcast-studio');
    assert.equal(defaultFull.pipeline, 'podcast-studio');
    assert.equal(defaultFull.kind, 'full');

    // Resumo usa exatamente o mesmo pipeline canônico
    const defaultSummary = publicationProcessing('summary');
    assert.equal(defaultSummary.sibilanceProfile, 'podcast-studio');
    assert.equal(defaultSummary.profile, 'podcast-studio');
    assert.equal(defaultSummary.pipeline, 'podcast-studio');
    assert.equal(defaultSummary.kind, 'summary');
});

// 3. Rejeição de Tipo Desconhecido
test('3. publicationProcessing rejeita tipos de áudio inválidos', () => {
    assert.throws(() => publicationProcessing('tipo-invalido'), /TTS_KIND_UNKNOWN/);
    assert.equal(explicitCallProcessing(false), null);
    assert.deepEqual(explicitCallProcessing(true), {
        sibilanceProfile: 'podcast-studio',
        profile: 'podcast-studio',
        pipeline: 'podcast-studio'
    });
});

// 4. Especificação dos Estágios da Cadeia Canônica (Warp Code + Nivelador Vocal Transparente)
test('4. PODCAST_STUDIO_CHAIN_SPEC contém os estágios do Warp Code na ordem exata', () => {
    const spec = PODCAST_STUDIO_CHAIN_SPEC;
    assert.equal(spec.id, 'podcast-studio');
    assert.equal(spec.pipeline, 'podcast-studio');
    assert.equal(spec.stages.length, 10);
    assert.match(spec.stages[0].filter, /highpass=f=80:p=2/);
    assert.match(spec.stages[1].filter, /afftdn=nr=4:nf=-54:tn=1:gs=30:bm=1.0/);
    assert.match(spec.stages[2].filter, /equalizer=f=160:t=q:w=1.1:g=0.6/);
    assert.match(spec.stages[3].filter, /equalizer=f=320:t=q:w=1.4:g=-0.4/);
    assert.match(spec.stages[4].filter, /equalizer=f=3500:t=q:w=1.2:g=-0.5/);
    assert.match(spec.stages[5].filter, /equalizer=f=6500:t=q:w=1.2:g=-0.5/);
    assert.match(spec.stages[6].filter, /deesser=i=0.36:m=0.50:f=0.56:s=o/);
    assert.match(spec.stages[7].filter, /acompressor=threshold=-21dB:ratio=1.75:attack=24:release=220:knee=4:makeup=1/);
    assert.match(spec.stages[8].filter, /cleanAudioPauses/);
    assert.match(spec.stages[9].filter, /alimiter=limit=0.86099:attack=5:release=50:asc=true:level=false/);
});

// 5. Disponibilidade do Ambiente FFmpeg
test('5. hasFfmpegAvailable detecta corretamente a presença do utilitário no CLI', () => {
    const available = hasFfmpegAvailable();
    assert.equal(typeof available, 'boolean');
    assert.equal(available, true, 'FFmpeg deve estar disponível no ambiente de teste/CLI');
});

// 6. Contratos de Validação (validateFullWav)
test('6. validateFullWav valida conformidade e emite certificado canônico', () => {
    const sampleRate = 24000;
    const samples = 24000 * 2;
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) {
        const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6335);
        pcm.writeInt16LE(val, i * 2);
    }
    const wavHeader = Buffer.alloc(44);
    wavHeader.write('RIFF', 0);
    wavHeader.writeUInt32LE(36 + pcm.length, 4);
    wavHeader.write('WAVEfmt ', 8);
    wavHeader.writeUInt32LE(16, 16);
    wavHeader.writeUInt16LE(1, 20);
    wavHeader.writeUInt16LE(1, 22);
    wavHeader.writeUInt32LE(sampleRate, 24);
    wavHeader.writeUInt32LE(sampleRate * 2, 28);
    wavHeader.writeUInt16LE(2, 32);
    wavHeader.writeUInt16LE(16, 34);
    wavHeader.write('data', 36);
    wavHeader.writeUInt32LE(pcm.length, 40);
    const mockWav = Buffer.concat([wavHeader, pcm]);

    const mockReport = {
        deesser: { applied: true, id: 'podcast-studio', passes: 1 },
        gainReason: 'OK',
        after: { reliable: true, integratedLufs: -18.0, truePeakDbtp: -1.2 },
        limiterExcessive: false,
        clippedSamples: 0
    };

    const validated = validateFullWav(mockWav, [mockReport]);
    assert.equal(validated.profile, 'podcast-studio');
    assert.equal(validated.pipeline, 'podcast-studio');
});

// 7. Contratos de Verificação e Compatibilidade de Leitura (verifyFullPublication)
test('7. verifyFullPublication valida o canônico e preserva leitura de metadados legados', () => {
    const sampleRate = 24000;
    const samples = 24000 * 2;
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) {
        const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6335);
        pcm.writeInt16LE(val, i * 2);
    }
    const wavHeader = Buffer.alloc(44);
    wavHeader.write('RIFF', 0);
    wavHeader.writeUInt32LE(36 + pcm.length, 4);
    wavHeader.write('WAVEfmt ', 8);
    wavHeader.writeUInt32LE(16, 16);
    wavHeader.writeUInt16LE(1, 20);
    wavHeader.writeUInt16LE(1, 22);
    wavHeader.writeUInt32LE(sampleRate, 24);
    wavHeader.writeUInt32LE(sampleRate * 2, 28);
    wavHeader.writeUInt16LE(2, 32);
    wavHeader.writeUInt16LE(16, 34);
    wavHeader.write('data', 36);
    wavHeader.writeUInt32LE(pcm.length, 40);
    const mockWav = Buffer.concat([wavHeader, pcm]);
    const mockSha = createHash('sha256').update(mockWav).digest('hex');
    const measured = measureCallAudio(pcm, sampleRate);

    // Meta canônico único
    const metaPodcastStudio = {
        hash: 'test-hash-123',
        kind: 'full',
        processingProfile: 'podcast-studio',
        processingPipeline: 'podcast-studio',
        integratedLufs: measured.integratedLufs,
        truePeakDbtp: measured.truePeakDbtp,
        wavSha256: mockSha,
        generatedAt: '2026-10-27T12:00:00.000Z'
    };
    const verdictStudio = verifyFullPublication(metaPodcastStudio, mockWav, 'test-hash-123');
    assert.equal(verdictStudio.ok, true);
    assert.equal(verdictStudio.certificate.profile, 'podcast-studio');

    // Leitura retrocompatível de publicação prévia de Warp Code (podcast-dplus3)
    const metaLegacyPodcast = {
        hash: 'test-hash-123',
        kind: 'full',
        processingProfile: 'podcast-dplus3',
        processingPipeline: 'podcast-dplus3-v1',
        integratedLufs: measured.integratedLufs,
        truePeakDbtp: measured.truePeakDbtp,
        wavSha256: mockSha,
        generatedAt: '2026-10-22T12:00:00.000Z'
    };
    const verdictLegacy = verifyFullPublication(metaLegacyPodcast, mockWav, 'test-hash-123');
    assert.equal(verdictLegacy.ok, true);
    assert.equal(verdictLegacy.certificate.profile, 'podcast-dplus3');

    // Leitura retrocompatível de matérias legadas (dinamico-forte)
    const metaLegacyDinamico = {
        hash: 'test-hash-123',
        kind: 'full',
        processingProfile: 'dinamico-forte',
        processingPipeline: 'dinamico-forte-v1',
        integratedLufs: measured.integratedLufs,
        truePeakDbtp: measured.truePeakDbtp,
        wavSha256: mockSha,
        generatedAt: '2026-10-21T12:00:00.000Z'
    };
    const verdictDinamico = verifyFullPublication(metaLegacyDinamico, mockWav, 'test-hash-123');
    assert.equal(verdictDinamico.ok, true);
});

// 8. Proteção contra Invasão de Trailer C2PA em extractInlineAudio
test('8. extractInlineAudio delimita estritamente o chunk data ignorando metadados anexados', () => {
    const sampleRate = 24000;
    const pcmSamples = 480;
    const pcm = Buffer.alloc(pcmSamples * 2, 0x12);
    const c2paTrailer = Buffer.alloc(6074, 0xAA);

    const wavHeader = Buffer.alloc(44);
    wavHeader.write('RIFF', 0);
    wavHeader.writeUInt32LE(36 + pcm.length + c2paTrailer.length, 4);
    wavHeader.write('WAVEfmt ', 8);
    wavHeader.writeUInt32LE(16, 16);
    wavHeader.writeUInt16LE(1, 20);
    wavHeader.writeUInt16LE(1, 22);
    wavHeader.writeUInt32LE(sampleRate, 24);
    wavHeader.writeUInt32LE(sampleRate * 2, 28);
    wavHeader.writeUInt16LE(2, 32);
    wavHeader.writeUInt16LE(16, 34);
    wavHeader.write('data', 36);
    wavHeader.writeUInt32LE(pcm.length, 40);

    const contaminatedWav = Buffer.concat([wavHeader, pcm, c2paTrailer]);
    const extracted = extractInlineAudio(contaminatedWav);

    assert.equal(extracted.pcm.length, pcm.length);
    assert.equal(Buffer.compare(extracted.pcm, pcm), 0, 'PCM extraído deve ser estritamente o chunk data');
});

// 9. Resolução de Perfil Canônico Único na Geração
test('9. resolveEffectiveFullProfile sempre retorna o perfil canônico único podcast-studio', () => {
    assert.equal(resolveEffectiveFullProfile({ profile: 'qualquer' }), 'podcast-studio');
    assert.equal(resolveEffectiveFullProfile({}, { audio_full_profile: 'dinamico-forte' }), 'podcast-studio');
    assert.equal(resolveEffectiveFullProfile({}, {}), 'podcast-studio');
});

console.log('\nTodos os 9 testes unitários do perfil canônico único podcast-studio passaram com sucesso!');
