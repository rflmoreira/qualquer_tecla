/**
 * Normalização de datas e horários para fala em português brasileiro.
 * Sem chamada ao Gemini e sem áudio.
 *
 * Uso: node test/article-audio-speech.mjs
 */
import assert from 'node:assert/strict';
import { normalizeForSpeech } from '../scripts/article-audio/speech.mjs';
import { buildFullScript, buildSummaryScript, hashScript, TTS_PIPELINE_ID } from '../scripts/article-audio/speech.mjs';

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

function same(input, expected) {
    assert.equal(normalizeForSpeech(input), expected);
    assert.equal(normalizeForSpeech(normalizeForSpeech(input)), expected);
}

test('horários válidos e formas de uma e duas horas', () => {
    same('14h', 'quatorze horas');
    same('9h', 'nove horas');
    same('09h05', 'nove horas e cinco');
    same('15h15', 'quinze horas e quinze');
    same('16h00', 'dezesseis horas');
    same('01h01', 'uma hora e um');
    same('02h02', 'duas horas e dois');
    same('21H', 'vinte e uma horas');
    same('22h', 'vinte e duas horas');
    same('0h05', 'meia-noite e cinco');
    same('00h05', 'meia-noite e cinco');
    same('0h00', 'meia-noite');
    same('00h00', 'meia-noite');
    same('0h', 'meia-noite');
    same('00h', 'meia-noite');
    same('0h01', 'meia-noite e um');
    same('00h02', 'meia-noite e dois');
    same('0h60', '0h60');
    same('00h60', '00h60');
    same('15H15', 'quinze horas e quinze');
});

test('horários inválidos e dígitos colados permanecem', () => {
    same('24h', '24h');
    same('25h99', '25h99');
    same('12h60', '12h60');
    same('115h15', '115h15');
    same('15h155', '15h155');
    same('Show às 15h15.', 'Show às quinze horas e quinze.');
});

test('datas válidas, bissextos e anos de dois dígitos', () => {
    same('21/10/2026', 'vinte e um de outubro de dois mil e vinte e seis');
    same('05/03/2024', 'cinco de março de dois mil e vinte e quatro');
    same('01/01/2026', 'primeiro de janeiro de dois mil e vinte e seis');
    same('29/02/2024', 'vinte e nove de fevereiro de dois mil e vinte e quatro');
    same('29/02/2000', 'vinte e nove de fevereiro de dois mil');
    same('31/01/2026', 'trinta e um de janeiro de dois mil e vinte e seis');
    same('30/04/2026', 'trinta de abril de dois mil e vinte e seis');
    same('05/03/24', 'cinco de março de dois mil e vinte e quatro');
    same('01/01/00', 'primeiro de janeiro de dois mil');
    same('01/01/49', 'primeiro de janeiro de dois mil e quarenta e nove');
    same('01/01/50', 'primeiro de janeiro de mil novecentos e cinquenta');
    same('31/12/99', 'trinta e um de dezembro de mil novecentos e noventa e nove');
});

test('datas inválidas e o formato AAAA/MM/DD permanecem', () => {
    same('29/02/2023', '29/02/2023');
    same('29/02/1900', '29/02/1900');
    same('31/04/2026', '31/04/2026');
    same('31/11/2026', '31/11/2026');
    same('00/01/2026', '00/01/2026');
    same('2026/10/21', '2026/10/21');
    same('2/1', '2/1');
    same('15/10', '15/10');
});

test('números fora do escopo, texto vazio e idempotência', () => {
    const untouched = 'R$ 10,50 custa 10% de 1.234 e fica em 2º na v1.2.3.';
    same(untouched, untouched);
    same('', '');
    same('Texto sem data nem horário.', 'Texto sem data nem horário.');
    const mixed = 'A sessão de 15h15 do dia 21/10/2026 custa R$ 10,50.';
    const spoken =
        'A sessão de quinze horas e quinze do dia vinte e um de outubro de dois mil e vinte e seis custa R$ 10,50.';
    same(mixed, spoken);
});

test('concordância de horas, minutos, dias e anos', () => {
    const hours = [
        ['1h', 'uma hora'],
        ['2h', 'duas horas'],
        ['3h', 'três horas'],
        ['4h', 'quatro horas'],
        ['5h', 'cinco horas'],
        ['6h', 'seis horas'],
        ['7h', 'sete horas'],
        ['8h', 'oito horas'],
        ['9h', 'nove horas'],
        ['10h', 'dez horas'],
        ['11h', 'onze horas'],
        ['12h', 'doze horas'],
        ['13h', 'treze horas'],
        ['14h', 'quatorze horas'],
        ['15h', 'quinze horas'],
        ['16h', 'dezesseis horas'],
        ['17h', 'dezessete horas'],
        ['18h', 'dezoito horas'],
        ['19h', 'dezenove horas'],
        ['20h', 'vinte horas'],
        ['21h', 'vinte e uma horas'],
        ['22h', 'vinte e duas horas'],
        ['23h', 'vinte e três horas']
    ];
    for (const [input, expected] of hours) same(input, expected);

    same('10h00', 'dez horas');
    same('21h00', 'vinte e uma horas');
    same('23h00', 'vinte e três horas');
    same('10h01', 'dez horas e um');
    same('10h02', 'dez horas e dois');
    same('10h21', 'dez horas e vinte e um');
    same('10h22', 'dez horas e vinte e dois');
    same('10h31', 'dez horas e trinta e um');
    same('10h32', 'dez horas e trinta e dois');
    same('21h21', 'vinte e uma horas e vinte e um');
    same('22h22', 'vinte e duas horas e vinte e dois');
    same('23h32', 'vinte e três horas e trinta e dois');

    same('01/05/2001', 'primeiro de maio de dois mil e um');
    same('02/05/2002', 'dois de maio de dois mil e dois');
    same('21/05/2021', 'vinte e um de maio de dois mil e vinte e um');
    same('22/05/2022', 'vinte e dois de maio de dois mil e vinte e dois');
    same('31/05/2031', 'trinta e um de maio de dois mil e trinta e um');
    same('31/01/2032', 'trinta e um de janeiro de dois mil e trinta e dois');
    same('31/12/1999', 'trinta e um de dezembro de mil novecentos e noventa e nove');
    same('01/01/1900', 'primeiro de janeiro de mil e novecentos');

    same('24h', '24h');
    same('32h', '32h');
    same('21h60', '21h60');
    same('32/01/2026', '32/01/2026');
    same('31/04/2032', '31/04/2032');
    same('29/02/1900', '29/02/1900');
});

test('o roteiro usa o texto falado no hash', () => {
    const script = buildFullScript({
        title: 'Guia',
        subtitle: 'Abre às 16h',
        content: '<p>Antes.</p><h2>Programação</h2><p>Começa às 15h15 em 21/10/2026.</p>'
    });
    assert.equal(script.segments.length, 2);
    assert.ok(script.segments[0].includes('dezesseis horas'));
    assert.equal(script.segments[0].includes('16h'), false);
    assert.ok(script.segments[1].startsWith('Programação'));
    assert.ok(script.segments[1].includes('quinze horas e quinze'));
    assert.ok(script.segments[1].includes('vinte e um de outubro de dois mil e vinte e seis'));
    assert.equal(script.hash, hashScript(`${TTS_PIPELINE_ID}|full|${script.text}`));
    const summary = buildSummaryScript('Resumo às 9h do dia 05/03/2024.');
    assert.equal(
        summary.text,
        'Resumo às nove horas do dia cinco de março de dois mil e vinte e quatro.'
    );
    assert.equal(summary.hash, hashScript(`summary-gemini31|${summary.text}`));
});

test('expansão de 2ª temporada para segunda temporada na fala e preservação de outros termos', () => {
    same('Por que a 2ª temporada muda o jogo', 'Por que a segunda temporada muda o jogo');
    same('A 2a temporada foi confirmada.', 'A segunda temporada foi confirmada.');
    same('assistindo à 2ª TEMPORADA', 'assistindo à segunda temporada');
    // Preservação de ordinais fora do padrão "2ª temporada"
    same('Ficou em 2º lugar na competição.', 'Ficou em 2º lugar na competição.');
    same('Subiu para a 2ª divisão.', 'Subiu para a 2ª divisão.');
    same('R$ 10,50 custa 10% de 1.234.', 'R$ 10,50 custa 10% de 1.234.');
});

test('normalização universal de dois pontos terminativos antes de quebras ou embeds', () => {
    // Caso de trailer ou frases terminadas em dois pontos
    same(
        'O material abaixo resume o tom da série — intimista no começo, expansivo na escala das ideias:',
        'O material abaixo resume o tom da série — intimista no começo, expansivo na escala das ideias.'
    );
    // Casos em outros artigos e parágrafos
    same(
        'Confira os detalhes da programação a seguir:\n\nPrimeiro dia do festival.',
        'Confira os detalhes da programação a seguir.\n\nPrimeiro dia do festival.'
    );
    // Preservação de dois pontos internos (títulos, orações e horas)
    same(
        'Rock in Rio 2026: programação e ingressos',
        'Róque in Rio 2026: programação e ingressos'
    );
    same(
        'Começa às 14h00',
        'Começa às quatorze horas'
    );
});

test('normalização contextual de barras em expressões editoriais com preservação técnica', () => {
    same('Parceria Sony/Marvel Studios', 'Parceria Sony e Marvel Studios');
    same('O filme da Sony/Marvel bateu recordes.', 'O filme da Sony e Marvel bateu recordes.');
    same('Gênero de ação/aventura', 'Gênero de ação e aventura');
    same('Exibição em 16/9 e suporte 24/7.', 'Exibição em 16/9 e suporte 24/7.');
    same('Arquivo em assets/js/article-listen.js.', 'Arquivo em assets/js/article-listen.js.');
    same('Opções e/ou alternativas na rede TCP/IP.', 'Opções e ou alternativas na rede TCP/IP.');
});

let failed = 0;
for (const item of tests) {
    try {
        await item.fn();
        console.log(`ok ${item.name}`);
    } catch (err) {
        failed += 1;
        console.error(`falhou ${item.name}`);
        console.error(err);
    }
}
if (failed) {
    process.exitCode = 1;
} else {
    console.log(`\n${tests.length} testes passaram. Nenhuma chamada Gemini.`);
}
