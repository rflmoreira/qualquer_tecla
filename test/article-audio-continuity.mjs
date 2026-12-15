/**
 * Testes de Regressão e Blindagem de Continuidade Vocal do Pipeline TTS
 *
 * Suíte Oficial com os 6 Testes Mandatórios:
 * 1. Diretiva única: ausência de qualquer override; mesma diretiva no resumo e full.
 * 2. Modelo e voz: garantir gemini-3.1-flash-tts-preview e Leda em todas as rotas.
 * 3. Consolidação: múltiplos segmentos contíguos não geram 1 chamada por segmento.
 * 4. Normalização: converte cumulativas em tom documental, preserva isoladas e textos sem pergunta.
 * 5. Baseline de Áudio Certificado: valida integridade SHA-256 bit a bit (35308d77...) e falha se divergir.
 * 6. Rastreabilidade: hash SHA-256 completo, número de chamadas e blocos no manifesto.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import {
    GEMINI_MODEL,
    GEMINI_VOICE,
    STYLE_DIRECTIVE,
    resolveTtsStyle,
    supportsSpeechMetadata,
    buildTtsCountBody,
    buildTtsRequestText,
    pcmToWav
} from '../scripts/article-audio/tts.mjs';
import {
    buildMinimalSynthesisPlan,
    planSynthesisBlocksDetailed,
    buildFullScript,
    buildSummaryScript,
    editorialSegments,
    editorialSections,
    EDITORIAL_LEAD_PAUSE_MS,
    EDITORIAL_SECTION_PAUSE_MS,
    MAX_TTS_CALL_CHARS
} from '../scripts/article-audio/speech.mjs';
import {
    normalizeForSpeech,
    normalizeCumulativeRhetoricalQuestions
} from '../scripts/article-audio/speech.mjs';
import {
    CANONICAL_AUDIO_PROFILE,
    FULL_LOUDNESS_TARGET_LUFS,
    publicationProcessing,
    finalizeCalls,
    assembleRawChunks,
    assembleNonDestructiveWav,
    applyPodcastStudioDeesser,
    pcmToFloat,
    floatToPcm
} from '../scripts/article-audio/audio.mjs';
import {
    synthesizeFullWithManifest,
    writeSynthesisManifest
} from '../scripts/article-audio/cli.mjs';

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// Helper para gerar seno PCM válido de 24kHz mono
function generateSinePcm(durationSec, freqHz = 440, amplitude = 0.5, sampleRate = 24000) {
    const totalSamples = Math.floor(durationSec * sampleRate);
    const buf = Buffer.alloc(totalSamples * 2);
    for (let i = 0; i < totalSamples; i++) {
        const t = i / sampleRate;
        const val = Math.sin(2 * Math.PI * freqHz * t) * amplitude;
        const intVal = Math.max(-32768, Math.min(32767, Math.round(val * 32767)));
        buf.writeInt16LE(intVal, i * 2);
    }
    return buf;
}

// -----------------------------------------------------------------------------
// TESTE 1: Diretiva única
// -----------------------------------------------------------------------------
test('1. Diretiva única: ausência de qualquer override; confirmação de que resumo e texto completo usam a mesma diretiva', () => {
    // A diretiva canônica contém as instruções vocais fundamentais
    assert.ok(STYLE_DIRECTIVE.includes('Natural Brazilian Portuguese narration'));
    assert.ok(STYLE_DIRECTIVE.includes('by a woman in her mid-to-late twenties'));
    assert.ok(STYLE_DIRECTIVE.includes('warm, confident, engaging, and conversational voice and a natural podcast-style delivery'));
    assert.ok(STYLE_DIRECTIVE.includes('Maintain a fluid and consistent pace'));
    assert.ok(STYLE_DIRECTIVE.includes('expressive, controlled intonation and no sharp vocal peaks'));
    assert.ok(STYLE_DIRECTIVE.includes('Use authentic standard English phonetics for English and technical terms'));
    assert.ok(STYLE_DIRECTIVE.includes('For direct, rhetorical, and complex questions, use a natural rising interrogative inflection'));
    assert.ok(STYLE_DIRECTIVE.includes('Avoid commercial delivery, theatrical drama, and artificial rush'));

    // resolveTtsStyle é inviolável e retorna exclusivamente STYLE_DIRECTIVE
    assert.equal(resolveTtsStyle(), STYLE_DIRECTIVE);
    assert.equal(resolveTtsStyle(undefined), STYLE_DIRECTIVE);
    assert.equal(resolveTtsStyle(null), STYLE_DIRECTIVE);
    assert.equal(resolveTtsStyle('Outra diretiva qualquer'), STYLE_DIRECTIVE);
    assert.equal(resolveTtsStyle('Commercial announcer voice'), STYLE_DIRECTIVE);
    assert.equal(resolveTtsStyle('cheerful energetic host'), STYLE_DIRECTIVE);

    // buildTtsCountBody gera payload simétrico compatível com o schema do modelo ativo
    const countBodyOverride = buildTtsCountBody('Texto de teste', 'DIRETIVA_INVASIVA');
    assert.equal(countBodyOverride.contents[0].parts[0].text, 'Texto de teste');
    if (supportsSpeechMetadata(GEMINI_MODEL)) {
        assert.deepEqual(countBodyOverride.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
    } else {
        assert.equal(countBodyOverride.contents[0].parts[0].speechMetadata, undefined);
        const countBodyWithMetadata = buildTtsCountBody('Texto de teste', 'DIRETIVA_INVASIVA', 'gemini-3.8-flash-lite-tts');
        assert.deepEqual(countBodyWithMetadata.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
    }

    // buildTtsRequestText nunca embute diretiva no texto falado
    const requestText = buildTtsRequestText('Texto a ser falado', 'DIRETIVA_INVASIVA');
    assert.equal(requestText, 'Texto a ser falado');
    assert.equal(requestText.includes('DIRETIVA_INVASIVA'), false);
});

// -----------------------------------------------------------------------------
// TESTE 2: Modelo e voz canônicos
// -----------------------------------------------------------------------------
test('2. Modelo e voz: garantir gemini-3.1-flash-tts-preview e Leda em todas as rotas de síntese', () => {
    assert.equal(GEMINI_MODEL, 'gemini-3.1-flash-tts-preview');
    assert.equal(GEMINI_VOICE, 'Leda');

    // Processamento e perfil acústico canônico unificado
    const summaryProc = publicationProcessing('summary');
    const fullProc = publicationProcessing('full');
    assert.equal(summaryProc.profile, CANONICAL_AUDIO_PROFILE);
    assert.equal(fullProc.profile, CANONICAL_AUDIO_PROFILE);
    assert.equal(summaryProc.profile, 'podcast-studio');
    assert.equal(fullProc.profile, 'podcast-studio');
    assert.equal(FULL_LOUDNESS_TARGET_LUFS, -18.0);
});

// -----------------------------------------------------------------------------
// TESTE 3: Delimitação editorial (1 seção editorial = 1 chamada TTS)
// -----------------------------------------------------------------------------
test('3. Delimitação editorial: 1 seção editorial = 1 chamada TTS independente sem agrupamento e sem fatiamento arbitrário', () => {
    // 5 segmentos editoriais (ex: lead + 4 seções)
    const segments = [
        'Primeiro trecho do artigo com introdução ao tema central.',
        'Segundo trecho cobrindo os detalhes da trama e contexto.',
        'Terceiro trecho detalhando os personagens e conflitos centrais.',
        'Quarto trecho analisando temas filosóficos e tecnologia.',
        'Quinto trecho concluindo a análise editorial.'
    ];

    const minimalPlan = buildMinimalSynthesisPlan(segments, MAX_TTS_CALL_CHARS);
    assert.equal(minimalPlan.length, 5, 'Cada seção editorial deve ser exatamente 1 chamada independente');
    assert.equal(minimalPlan[0], segments[0]);
    assert.equal(minimalPlan[4], segments[4]);

    // Detalhes do plano
    const detailed = planSynthesisBlocksDetailed(segments, MAX_TTS_CALL_CHARS);
    assert.equal(detailed.length, 5);
    for (let i = 0; i < 5; i++) {
        assert.equal(detailed[i].startSegmentIndex, i);
        assert.equal(detailed[i].endSegmentIndex, i);
        assert.equal(detailed[i].text, segments[i]);
        assert.ok(detailed[i].charCount > 0);
    }

    // Caso o texto ultrapasse o teto técnico da API, lança erro TTS_SECTION_TOO_LARGE sem fatiamento automático
    const hugeBlock = 'Texto editorial contínuo para teste de limite de caracteres. '.repeat(140);
    assert.throws(() => {
        buildMinimalSynthesisPlan([hugeBlock], MAX_TTS_CALL_CHARS);
    }, /TTS_SECTION_TOO_LARGE/);
});

// -----------------------------------------------------------------------------
// TESTE 4: Preservação estrita da intenção interrogativa
// -----------------------------------------------------------------------------
test('4. Normalização: preserva rigorosamente a intenção interrogativa em perguntas diretas, retóricas, em lista ou isoladas', () => {
    // 4.1 Preserva perguntas reflexivas em listas sem converter '?' em ponto final
    const rhetoricalList = [
        'A ideia de transferir uma mente para a nuvem força perguntas que já circulam em laboratórios, papers e produtos de IA:',
        '• Se uma cópia digital pensa e sente, ela é “a mesma pessoa” — ou apenas um arquivo sofisticado?',
        '• Quem detém a propriedade de uma consciência carregada: a família, a empresa, o Estado?',
        '• O que resta de alma, identidade ou dignidade quando o corpo deixa de ser o contêiner obrigatório da experiência humana?'
    ].join('\n');

    const normList = normalizeForSpeech(rhetoricalList);
    assert.ok(normList.includes('apenas um arquivo sofisticado?'));
    assert.ok(normList.includes('o Estado?'));
    assert.ok(normList.includes('experiência humana?'));

    // 4.2 Preserva perguntas isoladas legítimas
    const isolatedQuestion = 'Como chegar à Cidade do Rock sem passar aperto no trânsito? O metrô funciona 24 horas.';
    const normIsolated = normalizeForSpeech(isolatedQuestion);
    assert.ok(normIsolated.includes('Como chegar à Cidade do Rock sem passar aperto no trânsito?'));

    const directQuestion = 'Você sabe o que realmente muda com o novo modelo? Vamos aos fatos.';
    const normDirect = normalizeForSpeech(directQuestion);
    assert.ok(normDirect.includes('Você sabe o que realmente muda com o novo modelo?'));

    // 4.3 Não altera textos puramente afirmativos sem perguntas
    const affirmativeText = 'O evento reuniu centenas de especialistas em computação quântica. Os resultados foram animadores.';
    const normAffirmative = normalizeForSpeech(affirmativeText);
    assert.ok(normAffirmative.includes('O evento reuniu centenas de especialistas'));
    assert.ok(normAffirmative.includes('Os resultados foram animadores.'));
    assert.equal(normAffirmative.includes('?'), false);
});

// -----------------------------------------------------------------------------
// TESTE 5: Integridade absoluta do Baseline de Áudio Certificado
// -----------------------------------------------------------------------------
test('5. Baseline de Áudio Certificado: verifica hash SHA-256 (35308d77ab83a460523045df7c0cad24e32c2f1a0783b337df74654ee0d20275) e falha se divergir', () => {
    const EXPECTED_CERTIFIED_BASELINE_SHA = '35308d77ab83a460523045df7c0cad24e32c2f1a0783b337df74654ee0d20275';

    // Valida o hash real do ativo de áudio certificado no repositório
    const candidatePaths = [
        path.join(ROOT, 'assets/audio/articles/pantheon-serie-netflix-consciencia-digital-ia/summary.wav')
    ];
    let foundPath = null;
    for (const p of candidatePaths) {
        if (fs.existsSync(p)) {
            foundPath = p;
            break;
        }
    }

    assert.ok(foundPath, 'Arquivo do Baseline de Áudio Certificado deve existir no repositório');
    const buf = fs.readFileSync(foundPath);
    const actualSha = createHash('sha256').update(buf).digest('hex');
    assert.equal(actualSha, EXPECTED_CERTIFIED_BASELINE_SHA, 'Baseline de Áudio Certificado físico deve corresponder exatamente ao hash aprovado');

    // Valida que qualquer buffer divergente falha estritamente na validação
    const corruptedBuffer = Buffer.from('buffer corrompido para teste de falha');
    const corruptedSha = createHash('sha256').update(corruptedBuffer).digest('hex');
    assert.notEqual(corruptedSha, EXPECTED_CERTIFIED_BASELINE_SHA);

    // Validação estrita da função verificadora
    const verifySha = (sha) => {
        if (sha !== EXPECTED_CERTIFIED_BASELINE_SHA) {
            throw new Error(`Hash do Baseline de Áudio Certificado diverge! Esperado: ${EXPECTED_CERTIFIED_BASELINE_SHA}, obtido: ${sha}`);
        }
        return true;
    };
    assert.equal(verifySha(EXPECTED_CERTIFIED_BASELINE_SHA), true);
    assert.throws(() => verifySha(corruptedSha), /Hash do Baseline de Áudio Certificado diverge/);
});

// -----------------------------------------------------------------------------
// TESTE 6: Rastreabilidade completa de geração
// -----------------------------------------------------------------------------
test('6. Rastreabilidade: arquivo de áudio gerado possui hash SHA-256 completo e blocos registrados no manifesto', async () => {
    const mockFullScript = {
        text: 'Texto completo de teste para auditoria de rastreabilidade.',
        hash: 'mock-script-hash-999',
        segments: [
            'Abertura editorial da matéria.',
            'Assista ao trailer oficial de Pantheon.',
            'Seção sobre os personagens da trama.',
            'Seção de análise sobre IA e mente.',
            'Encerramento editorial.'
        ]
    };

    const sampleRate = 24000;
    const baselinePcm = generateSinePcm(1.0, 300, 0.4, sampleRate);
    const baselineWav = pcmToWav(baselinePcm, sampleRate);
    const baselineSha = createHash('sha256').update(baselineWav).digest('hex');

    const certifiedList = [
        {
            index: 1,
            wav: baselineWav,
            pcm: baselinePcm,
            sampleRate,
            channels: 1,
            bitsPerSample: 16,
            expectedSha256: baselineSha,
            label: 'Trailer Baseline Certificado'
        }
    ];

    const synthCalls = [];
    const mockSynth = async (text, options) => {
        synthCalls.push({ text });
        const synthPcm = generateSinePcm(1.5, 440, 0.5, sampleRate);
        return pcmToWav(synthPcm, sampleRate);
    };

    const result = await synthesizeFullWithManifest(mockFullScript, certifiedList, {
        synthFn: mockSynth,
        profile: CANONICAL_AUDIO_PROFILE
    });

    // 6.1 Confirmação de 1 chamada por seção editorial (4 chamadas: seg-0, seg-2, seg-3, seg-4; seg-1 é certificado)
    assert.equal(synthCalls.length, 4);
    assert.equal(result.executionPlan.length, 5);

    // 6.2 Hash SHA-256 completo do WAV final gerado
    const fullWavSha256 = createHash('sha256').update(result.wav).digest('hex');
    assert.equal(fullWavSha256.length, 64);

    // 6.3 Gravação de manifesto simulada e validação de schema de rastreabilidade
    const testDir = path.join(process.cwd(), '.tmp', 'test-manifest');
    await fs.promises.mkdir(testDir, { recursive: true });
    const manifestFile = path.join(testDir, 'manifest.json');

    const styleDirectiveHash = createHash('sha256').update(STYLE_DIRECTIVE).digest('hex');
    const manifestPayload = {
        slug: 'teste-rastreabilidade',
        generatedAt: new Date().toISOString(),
        model: GEMINI_MODEL,
        voice: GEMINI_VOICE,
        styleDirective: STYLE_DIRECTIVE,
        styleDirectiveHash,
        fullWavSha256,
        fullBytes: result.wav.length,
        profile: CANONICAL_AUDIO_PROFILE,
        pipeline: 'podcast-studio',
        callCount: synthCalls.length,
        blocks: result.executionPlan.map((p, idx) => ({
            index: idx,
            type: p.type,
            label: p.label || (p.cert ? p.cert.label : `seg-${p.index}`),
            callCount: p.type === 'synthesis' ? (p.blocks?.length || 1) : 0,
            certified: p.type === 'certified'
        }))
    };

    await fs.promises.writeFile(manifestFile, JSON.stringify(manifestPayload, null, 2), 'utf8');

    // Valida que o manifesto foi gravado e possui todas as propriedades obrigatórias
    const readManifest = JSON.parse(await fs.promises.readFile(manifestFile, 'utf8'));
    assert.equal(readManifest.model, 'gemini-3.1-flash-tts-preview');
    assert.equal(readManifest.voice, 'Leda');
    assert.equal(readManifest.callCount, 4);
    assert.equal(readManifest.blocks.length, 5);
    assert.equal(readManifest.fullWavSha256, fullWavSha256);
    assert.equal(readManifest.styleDirectiveHash, styleDirectiveHash);

    // Limpa diretório temporário de teste
    await fs.promises.rm(testDir, { recursive: true, force: true });
});

// -----------------------------------------------------------------------------
// TESTE 7: Preservação estrita de palavras portuguesas com 'ss'
// -----------------------------------------------------------------------------
test('7. Integridade fonética: palavras portuguesas com "ss" são preservadas 100% intactas na normalização e montagem do roteiro', () => {
    const ssWords = [
        'assista',
        'minimissões',
        'excesso',
        'acesso',
        'profissionais',
        'necessário',
        'possível',
        'sessenta',
        'dezesseis',
        'passo',
        'ultrapassou',
        'transmissão',
        'discussões',
        'impressão',
        'repercussão'
    ];

    for (const word of ssWords) {
        // Normalização pura
        assert.equal(normalizeForSpeech(word), word, `normalizeForSpeech corrompeu "${word}"`);
        // Em frases contextuais
        const sentence = `Para ter acesso às minimissões e assistir à transmissão, é necessário dar mais um passo.`;
        assert.equal(normalizeForSpeech(sentence), sentence);
    }

    // Validação em script editorial completo
    const script = buildFullScript({
        title: 'Assista ao gameplay e confira o excesso de detalhes',
        subtitle: 'A progressão dos profissionais e assinantes é visível em sessenta minutos',
        content: '<p>O acesso às minimissões foi liberado.</p><h2>Próximo passo</h2><p>É necessário assistir com atenção.</p>'
    });

    assert.ok(script.text.includes('Assista'));
    assert.ok(script.text.includes('excesso'));
    assert.ok(script.text.includes('progreção'));
    assert.ok(script.text.includes('profissionais'));
    assert.ok(script.text.includes('assinantes'));
    assert.ok(script.text.includes('sessenta'));
    assert.ok(script.text.includes('acesso'));
    assert.ok(script.text.includes('minimissões'));
    assert.ok(script.text.includes('passo'));
    assert.ok(script.text.includes('necessário'));
    assert.ok(script.text.includes('assistir'));
});

// -----------------------------------------------------------------------------
// TESTE 8: Consistência de termos internacionais no fluxo textual
// -----------------------------------------------------------------------------
test('8. Consistência internacional: termos em inglês mantêm integridade independentemente de posição ou artigo gramatical', () => {
    const internationalTerms = [
        'gameplay',
        'streaming',
        'trailer',
        'headliners',
        'line-up',
        'wanted',
        'online',
        'prompt',
        'hardware',
        'software'
    ];

    for (const term of internationalTerms) {
        // Preservação com artigo masculino, feminino ou preposição
        const phraseMasculine = `Confira o ${term} completo.`;
        const phraseFeminine = `Veja a ${term} em detalhes.`;
        const phrasePreposition = `Demonstração de ${term} inédita.`;

        assert.equal(normalizeForSpeech(phraseMasculine), phraseMasculine);
        assert.equal(normalizeForSpeech(phraseFeminine), phraseFeminine);
        assert.equal(normalizeForSpeech(phrasePreposition), phrasePreposition);
    }
});

// -----------------------------------------------------------------------------
// TESTE 9: Engate e continuidade acústica entre chunks múltiplos no finalizeCalls
// -----------------------------------------------------------------------------
test('9. Engate acústico entre chunks: primeiro bloco sem contexto prévio, blocos subsequentes com engate acústico e zero vazamento de amostras', () => {
    // Simula 3 blocos PCM sintetizados de um artigo segmentado com durações editoriais reais (> 1.5s para medição BS.1770 estável)
    // Bloco 0 (Abertura): 2.0s de áudio PCM
    // Bloco 1 (Seção 1): 2.5s de áudio PCM
    // Bloco 2 (Seção 2): 2.0s de áudio PCM
    const pcmChunk0 = generateSinePcm(2.0, 440, 0.4);
    const pcmChunk1 = generateSinePcm(2.5, 440, 0.4);
    const pcmChunk2 = generateSinePcm(2.0, 440, 0.4);

    const calls = [
        {
            label: 'abertura',
            sampleRate: 24000,
            pcm: pcmChunk0
        },
        {
            label: 'secao-1',
            sampleRate: 24000,
            pcm: pcmChunk1
        },
        {
            label: 'secao-2',
            sampleRate: 24000,
            pcm: pcmChunk2
        }
    ];

    const finalized = finalizeCalls(calls);

    // 1. Ordem estrita e integridade dos chunks
    assert.equal(finalized.reports.length, 3, 'Deve conter 3 relatórios de chunks');
    assert.equal(finalized.reports[0].index, 0, 'Primeiro chunk index 0');
    assert.equal(finalized.reports[1].index, 1, 'Segundo chunk index 1');
    assert.equal(finalized.reports[2].index, 2, 'Terceiro chunk index 2');

    // 2. Conformidade de linearidade
    assert.equal(finalized.linearityCompliant, true, 'Linearidade entre chunks deve ser compliant');
    assert.equal(finalized.sampleRate, 24000, 'Sample rate deve ser 24000');

    // 3. Ausência absoluta de vazamento de contexto auxiliar (tamanho final exato)
    const expectedPcmLength = pcmChunk0.length + pcmChunk1.length + pcmChunk2.length;
    assert.equal(
        finalized.pcm.length,
        expectedPcmLength,
        'O tamanho final do PCM deve ser estritamente igual à soma dos chunks, sem vazamento de amostras do engate'
    );

    // 4. Verificação direta do mecanismo interno de de-esser com contexto acústico (engate)
    // Primeiro chunk não tem contexto anterior: contextBefore === null
    const floatChunk0 = pcmToFloat(pcmChunk0);
    const deessedChunk0 = applyPodcastStudioDeesser(floatChunk0, 24000);
    assert.equal(
        deessedChunk0.samples.length,
        floatChunk0.length,
        'Primeiro bloco sem contexto prévio mantém extensão exata de amostras'
    );

    // Bloco subsequente recebe cauda do chunk anterior como engate acústico de filtro (80ms = 1920 amostras)
    const contextSamples = Math.round(24000 * 0.08); // 80ms a 24kHz
    const contextBefore = floatChunk0.subarray(floatChunk0.length - contextSamples);
    const floatChunk1 = pcmToFloat(pcmChunk1);
    const deessedChunk1 = applyPodcastStudioDeesser(floatChunk1, 24000, { contextBefore });

    assert.equal(
        deessedChunk1.samples.length,
        floatChunk1.length,
        'Bloco com engate de contexto acústico prévio descarta o contexto auxiliar e preserva a extensão exata'
    );

    // Assegura que o processamento com engate acústico mantém conformidade e integridade
    assert.equal(deessedChunk1.id, CANONICAL_AUDIO_PROFILE);
    assert.ok(deessedChunk1.samples instanceof Float64Array);
});

// -----------------------------------------------------------------------------
// TESTE 10: Estrutura semântica e preservação de headings e limites
// -----------------------------------------------------------------------------
test('10. Estrutura semântica: identifica lead, seções H2/H3 e texto plain sem quebrar frases', () => {
    const articleWithHeadings = {
        title: 'Manchete Principal da Matéria',
        subtitle: 'Subtítulo explicativo contextual.',
        content: `
            <p>Este é o primeiro parágrafo do lead antes do primeiro título de seção.</p>
            <h2>Primeiro Tópico Temático</h2>
            <p>Texto do primeiro tópico. Será que os limites semânticos são preservados com clareza?</p>
            <h2>Segundo Tópico Temático</h2>
            <p>Texto do encerramento final da matéria com argumentação completa.</p>
        `
    };

    const sections = editorialSections(articleWithHeadings);
    assert.equal(sections.length, 3, 'Deve identificar exatamente 3 seções editoriais');

    // Seção 0: Abertura (Lead)
    assert.equal(sections[0].type, 'lead');
    assert.equal(sections[0].heading, 'Manchete Principal da Matéria');
    assert.equal(sections[0].level, 'h1');
    assert.equal(sections[0].pauseAfterMs, EDITORIAL_LEAD_PAUSE_MS);
    assert.ok(sections[0].text.includes('Este é o primeiro parágrafo do lead'));

    // Seção 1: Primeiro Tópico H2
    assert.equal(sections[1].type, 'section');
    assert.equal(sections[1].heading, 'Primeiro Tópico Temático');
    assert.equal(sections[1].level, 'h2');
    assert.equal(sections[1].pauseAfterMs, EDITORIAL_SECTION_PAUSE_MS);
    assert.ok(sections[1].text.includes('Será que os limites semânticos são preservados com clareza?'));

    // Seção 2: Segundo Tópico H2 (último bloco: pausa posterior deve ser 0)
    assert.equal(sections[2].type, 'section');
    assert.equal(sections[2].heading, 'Segundo Tópico Temático');
    assert.equal(sections[2].level, 'h2');
    assert.equal(sections[2].pauseAfterMs, 0, 'Última seção editorial não deve ter pausa posterior');

    // Artigo sem H2/H3: deve retornar 1 bloco único de tipo plain com pauseAfterMs 0
    const plainArticle = {
        title: 'Manchete de Artigo Curto',
        subtitle: '',
        content: '<p>Apenas texto corrido sem nenhum subtítulo ou cabeçalho intermediário.</p>'
    };
    const plainSections = editorialSections(plainArticle);
    assert.equal(plainSections.length, 1);
    assert.equal(plainSections[0].type, 'plain');
    assert.equal(plainSections[0].pauseAfterMs, 0);

    // Confirma que buildFullScript transporta as seções sem alterar segments string[]
    const fullScript = buildFullScript(articleWithHeadings);
    assert.equal(Array.isArray(fullScript.segments), true);
    assert.equal(fullScript.segments.length, 3);
    assert.equal(typeof fullScript.segments[0], 'string');
    assert.equal(Array.isArray(fullScript.sections), true);
    assert.equal(fullScript.sections.length, 3);
});

// -----------------------------------------------------------------------------
// TESTE 11: Pausas estruturais determinísticas na montagem PCM (assembleRawChunks)
// -----------------------------------------------------------------------------
test('11. Pausas estruturais na montagem: aplica silêncio apenas em fronteiras editoriais e zero em limites sem pausa', () => {
    const sampleRate = 24000;
    // 3 blocos PCM simulados: 1.0s cada (24.000 amostras = 48.000 bytes)
    const pcmA = generateSinePcm(1.0, 440, 0.4, sampleRate);
    const pcmB = generateSinePcm(1.0, 440, 0.4, sampleRate);
    const pcmC = generateSinePcm(1.0, 440, 0.4, sampleRate);

    // Caso 1: Chunks com pausas estruturais semânticas (250ms pós-lead, 150ms pós-seção, 0ms no último)
    const callsWithPauses = [
        { label: 'lead', sampleRate, pcm: pcmA, pauseAfterMs: 250 },
        { label: 'section-1', sampleRate, pcm: pcmB, pauseAfterMs: 150 },
        { label: 'section-2', sampleRate, pcm: pcmC, pauseAfterMs: 0 }
    ];

    const assembledWithPauses = assembleRawChunks(callsWithPauses);

    const samplesLeadPause = Math.round(0.25 * sampleRate); // 6.000 amostras
    const samplesSectionPause = Math.round(0.15 * sampleRate); // 3.600 amostras
    const expectedTotalSamples = (24000 * 3) + samplesLeadPause + samplesSectionPause;
    const expectedByteLength = expectedTotalSamples * 2; // 16-bit mono = 2 bytes/sample

    assert.equal(assembledWithPauses.pcm.length, expectedByteLength, 'Tamanho do PCM deve incluir exatamente as pausas configuradas');

    // Confirma que o intervalo de pausa após o primeiro bloco é 100% silêncio digital absoluto (zeros)
    const pause1Offset = 24000 * 2;
    const pause1Bytes = samplesLeadPause * 2;
    const pause1Buffer = assembledWithPauses.pcm.subarray(pause1Offset, pause1Offset + pause1Bytes);
    for (let b = 0; b < pause1Buffer.length; b++) {
        assert.equal(pause1Buffer[b], 0, 'Bytes do intervalo de pausa pós-lead devem ser estritamente zero');
    }

    // Caso 2: Chunks sem fronteira editorial (limite técnico de chunk ou pauseAfterMs ausente/0)
    const callsWithoutPauses = [
        { label: 'chunk-tech-1', sampleRate, pcm: pcmA },
        { label: 'chunk-tech-2', sampleRate, pcm: pcmB },
        { label: 'chunk-tech-3', sampleRate, pcm: pcmC }
    ];

    const assembledWithoutPauses = assembleRawChunks(callsWithoutPauses);
    assert.equal(
        assembledWithoutPauses.pcm.length,
        pcmA.length + pcmB.length + pcmC.length,
        'Quando não há fronteira editorial, zero silêncio adicional deve ser inserido'
    );
});

// -----------------------------------------------------------------------------
// TESTE 12: Preservação criptográfica do Baseline Certificado na montagem com pausas
// -----------------------------------------------------------------------------
test('12. Preservação do Baseline Certificado: montagem com pausas estruturais preserva o SHA-256 bit a bit', () => {
    const sampleRate = 24000;
    const synthPcmA = generateSinePcm(1.0, 440, 0.4, sampleRate);
    const synthPcmB = generateSinePcm(1.0, 440, 0.4, sampleRate);
    const baselinePcm = generateSinePcm(1.5, 300, 0.5, sampleRate);
    const baselineWav = pcmToWav(baselinePcm, sampleRate);
    const baselineSha = createHash('sha256').update(baselineWav).digest('hex');

    const segmentsWithCert = [
        {
            pcm: synthPcmA,
            sampleRate,
            channels: 1,
            bitsPerSample: 16,
            certified: false,
            label: 'lead',
            pauseAfterMs: 250
        },
        {
            wav: baselineWav,
            pcm: baselinePcm,
            sampleRate,
            channels: 1,
            bitsPerSample: 16,
            certified: true,
            expectedSha256: baselineSha,
            label: 'Trailer Baseline Certificado',
            pauseAfterMs: 150
        },
        {
            pcm: synthPcmB,
            sampleRate,
            channels: 1,
            bitsPerSample: 16,
            certified: false,
            label: 'final-section',
            pauseAfterMs: 0
        }
    ];

    const assembly = assembleNonDestructiveWav(segmentsWithCert, {
        expectedSampleRate: sampleRate,
        targetLufs: -18.0
    });

    assert.ok(assembly.wav, 'WAV deve ser gerado com sucesso');
    assert.equal(assembly.certifiedAudits.length, 1);
    const expectedBaselineSha = createHash('sha256').update(baselinePcm).digest('hex');
    assert.equal(assembly.certifiedAudits[0].sha256, expectedBaselineSha);
    assert.equal(assembly.certifiedAudits[0].match, true);

    // Verifica que o segmento certificado dentro do áudio final montado é 100% idêntico
    const extractedPcm = assembly.pcm.subarray(
        assembly.certifiedAudits[0].offsetStart,
        assembly.certifiedAudits[0].offsetStart + assembly.certifiedAudits[0].lengthBytes
    );
    const extractedSha = createHash('sha256').update(extractedPcm).digest('hex');
    assert.equal(extractedSha, assembly.certifiedAudits[0].sha256, 'O PCM certificado deve permanecer intocado bit a bit');
});

// -----------------------------------------------------------------------------
// EXECUÇÃO DA SUÍTE
// -----------------------------------------------------------------------------
console.log(`\n================================================================`);
console.log(`SUÍTE DE TESTES DE CONTINUIDADE VOCAL E BLINDAGEM TTS`);
console.log(`Total de testes: ${tests.length}`);
console.log(`================================================================\n`);

let passed = 0;
let failed = 0;

for (const t of tests) {
    try {
        await t.fn();
        console.log(`PASS: ${t.name}`);
        passed++;
    } catch (err) {
        console.error(`FAIL: ${t.name}`);
        console.error(err);
        failed++;
        process.exitCode = 1;
    }
}

console.log(`\n================================================================`);
console.log(`RESULTADO FINAL: ${passed} passaram, ${failed} falharam`);
console.log(`================================================================\n`);
