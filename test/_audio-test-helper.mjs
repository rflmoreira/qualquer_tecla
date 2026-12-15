/**
 * Helper compartilhado para testes determinísticos de áudio.
 * Centraliza funções utilitárias repetidas em múltiplos arquivos de teste.
 */
import { createHash } from 'node:crypto';

export const SR = 24000;

export function sha256(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

export function sinePcm(seconds = 2.2, frequency = 440, amplitude = 0.95, sampleRate = SR) {
    const n = Math.round(seconds * sampleRate);
    const pcm = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i += 1) {
        const v = Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude * 32767);
        pcm.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
    }
    return pcm;
}

export function sineSamples(n, frequency, amplitude = 0.95, phase = 0, sampleRate = SR) {
    const samples = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
        samples[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate + phase) * amplitude;
    }
    return samples;
}

export function floatToPcmBuffer(samples) {
    const pcm = Buffer.alloc(samples.length * 2);
    for (let i = 0; i < samples.length; i += 1) {
        const v = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
        pcm.writeInt16LE(v, i * 2);
    }
    return pcm;
}
