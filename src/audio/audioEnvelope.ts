const FRAME_SECONDS = 0.012;

export interface AudioEnvelope {
  levels: Float32Array;
  secondsPerFrame: number;
}

/** Scan the original channels so short electrical clicks survive visual sampling. */
export function audioEnvelope(buffer: AudioBuffer): AudioEnvelope {
  const step = Math.max(1, Math.round(buffer.sampleRate * FRAME_SECONDS));
  const levels = new Float32Array(Math.ceil(buffer.length / step));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    for (let i = 0; i < samples.length; i += step) {
      let peak = 0;
      for (let j = i; j < Math.min(i + step, samples.length); j++) peak = Math.max(peak, Math.abs(samples[j]));
      levels[i / step] = Math.max(levels[i / step], peak);
    }
  }
  return { levels, secondsPerFrame: step / buffer.sampleRate };
}

export function flickerStrength(envelope: AudioEnvelope, elapsed: number): number {
  if (elapsed < 0) return 0;
  const at = elapsed / envelope.secondsPerFrame;
  const frame = Math.floor(at);
  const a = envelope.levels[frame] ?? 0;
  const b = envelope.levels[frame + 1] ?? 0;
  const amplitude = Math.max(a + (b - a) * (at - frame),
    (envelope.levels[frame - 1] ?? 0) * 0.75, (envelope.levels[frame - 2] ?? 0) * 0.45);
  // Keep the quieter ticks legible and leave the nearly silent tail steady.
  return Math.min(1, Math.log1p(Math.max(0, amplitude - 0.006) * 38) / Math.log1p(0.8 * 38));
}
