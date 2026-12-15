import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-ffmpeg-buf-'));
const FAKE_BIN = path.join(WORK_DIR, 'fake-bin');
fs.mkdirSync(FAKE_BIN, { recursive: true });

const FAKE_FFMPEG_SRC = `#!/usr/bin/env node
import fs from 'node:fs';

const mode = process.env.FAKE_FFMPEG_MODE || 'small';
const args = process.argv.slice(2);
const outFile = args[args.length - 1];

if (args.includes('-version')) {
    process.stdout.write('ffmpeg version 9.0.2-fake\\n');
    process.exit(0);
}

if (mode === 'error') {
    process.stderr.write('Simulated FFmpeg failure\\n');
    process.exit(2);
}

if (mode === 'malformed') {
    process.stderr.write('ffmpeg version fake\\nno loudness summary here\\n');
    process.exit(0);
}

if (mode === 'over_16mb') {
    const chunk = Buffer.from('frame=100 size=N/A time=00:00:10.00 bitrate=N/A speed=1.0x ebur128 verbose line\\n'.repeat(2000));
    try {
        for (let i = 0; i < 130; i++) {
            fs.writeSync(2, chunk);
        }
    } catch (_) {
        /* EPIPE esperado quando parent aborta por ENOBUFS */
    }
    process.exit(0);
}

function writeSyncAll(fd, buf) {
    let offset = 0;
    while (offset < buf.length) {
        const n = fs.writeSync(fd, buf, offset, buf.length - offset);
        offset += n;
    }
}

if (mode === 'over_1mb') {
    const line = '[Parsed_ebur128_1 @ 0x1] t: 10.0 M: -18.0 S: -18.0 I: -18.0 LUFS LRA: 4.0 LU\\n';
    const block = Buffer.from(line.repeat(200));
    for (let i = 0; i < 150; i++) writeSyncAll(2, block);
}

if (args.includes('null') || outFile === '-') {
    fs.writeSync(2, '  Integrated loudness:\\n    I:         -16.4 LUFS\\n    Threshold: -26.4 LUFS\\n  Loudness range:\\n    LRA:         4.2 LU\\n    LRA low:   -19.1 LUFS\\n    LRA high:  -14.9 LUFS\\n  True peak:\\n    Peak:       -1.2 dBFS\\n');
    process.exit(0);
}

if (outFile && outFile !== '-') {
    const sampleRate = 24000;
    const numSamples = 48000;
    const buf = Buffer.alloc(44 + numSamples * 2);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + numSamples * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(numSamples * 2, 40);
    for (let i = 0; i < numSamples; i++) {
        const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000);
        buf.writeInt16LE(val, 44 + i * 2);
    }
    fs.writeFileSync(outFile, buf);
}
process.exit(0);
`;

const fakeFfmpegPath = path.join(FAKE_BIN, 'ffmpeg');
fs.writeFileSync(fakeFfmpegPath, FAKE_FFMPEG_SRC);
fs.chmodSync(fakeFfmpegPath, 0o755);

const wavIn = path.join(WORK_DIR, 'in.wav');
const wavOut = path.join(WORK_DIR, 'out.wav');
{
    const sampleRate = 24000;
    const numSamples = 48000;
    const buf = Buffer.alloc(44 + numSamples * 2);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + numSamples * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(numSamples * 2, 40);
    for (let i = 0; i < numSamples; i++) {
        const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000);
        buf.writeInt16LE(val, 44 + i * 2);
    }
    fs.writeFileSync(wavIn, buf);
}

const audioModUrl = pathToFileURL(path.join(ROOT, 'scripts/article-audio/audio.mjs')).href;
const cliModUrl = pathToFileURL(path.join(ROOT, 'scripts/article-audio/cli.mjs')).href;

function runWorkerFull(mode, pathPrefix = FAKE_BIN) {
    const code = `
        import { processPodcastStudioWav } from ${JSON.stringify(audioModUrl)};
        import { analyzeAudioCandidate } from ${JSON.stringify(cliModUrl)};
        const cliRes = analyzeAudioCandidate(${JSON.stringify(wavIn)});
        let audioRes = null;
        let audioErr = null;
        try {
            audioRes = processPodcastStudioWav({ inputPath: ${JSON.stringify(wavIn)}, outputPath: ${JSON.stringify(wavOut)} });
        } catch (err) {
            audioErr = { message: err.message, code: err.code || null, detail: err.detail || null };
        }
        process.stdout.write('RESULT_JSON:' + JSON.stringify({ cliRes, audioRes, audioErr }) + '\\n');
    `;
    const env = {
        ...process.env,
        FAKE_FFMPEG_MODE: mode,
        PATH: pathPrefix ? `${pathPrefix}:${process.env.PATH}` : '/nonexistent-dir-xyz'
    };
    const scriptFile = path.join(WORK_DIR, `worker-${mode}-${pathPrefix ? 'fake' : 'nobin'}.mjs`);
    fs.writeFileSync(scriptFile, code);
    const res = spawnSync(process.execPath, [scriptFile], {
        cwd: WORK_DIR,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
    });
    if (res.error) throw res.error;
    if (res.status !== 0) {
        throw new Error(`Worker exited ${res.status}: ${res.stderr || res.stdout}`);
    }
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    const marker = (res.stdout || '').split('\n').find((l) => l.startsWith('RESULT_JSON:'));
    assert.ok(marker, `Marcador RESULT_JSON ausente: ${combined}`);
    return { output: combined, data: JSON.parse(marker.slice('RESULT_JSON:'.length)) };
}

try {
    // 1. Saída pequena válida
    {
        const r = runWorkerFull('small');
        assert.equal(r.data.cliRes.ffmpegMetrics.integratedLufs, -16.4);
        assert.equal(r.data.audioErr, null);
        assert.equal(r.data.audioRes.measuredLufs, -16.4);
    }

    // 2. Saída > 1 MB (2.2 MB) -> deve passar com maxBuffer 16 MiB
    {
        const r = runWorkerFull('over_1mb');
        assert.equal(r.data.cliRes.ffmpegMetrics.integratedLufs, -16.4, 'cli.mjs deve suportar saída ebur128 > 1 MB');
        assert.equal(r.data.audioErr, null, 'audio.mjs deve suportar saída ebur128 > 1 MB');
        assert.equal(r.data.audioRes.measuredLufs, -16.4);
    }

    // 3. Erro do processo (exit 2) -> cli avisa e audio lança erro de exit code
    {
        const r = runWorkerFull('error');
        assert.equal(r.data.cliRes.ffmpegMetrics, null);
        assert.match(r.output, /Aviso ao extrair métricas ebur128 via FFmpeg/, 'cli.mjs deve logar aviso explícito em erro');
        assert.match(r.data.audioErr.message, /TTS_LOUDNESS_MEASUREMENT_FAILED \(exit 2\)/);
    }

    // 4. Processo inexistente (PATH sem ffmpeg)
    {
        const r = runWorkerFull('small', '');
        assert.equal(r.data.cliRes.ffmpegMetrics, null);
        assert.equal(r.data.audioErr.message, 'TTS_FFMPEG_UNAVAILABLE');
    }

    // 5. Saída malformada (exit 0 sem Integrated loudness)
    {
        const r = runWorkerFull('malformed');
        assert.equal(r.data.cliRes.ffmpegMetrics.integratedLufs, null);
        assert.equal(r.data.audioErr.message, 'TTS_LOUDNESS_MEASUREMENT_FAILED');
    }

    // 6. Falha de buffer (> 16 MiB -> ENOBUFS explícito)
    {
        const r = runWorkerFull('over_16mb');
        assert.equal(r.data.cliRes.ffmpegMetrics, null);
        assert.match(r.output, /FFMPEG_ENOBUFS|ENOBUFS/, 'cli.mjs deve avisar explicitamente sobre ENOBUFS');
        assert.equal(r.data.audioErr.code, 'TTS_FFMPEG_BUFFER_OVERFLOW');
    }

    console.log('✓ F-06 + F-09.3 FFmpeg maxBuffer 16 MiB e tratamento de erros (6 cenários): APROVADO');
} finally {
    fs.rmSync(WORK_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
