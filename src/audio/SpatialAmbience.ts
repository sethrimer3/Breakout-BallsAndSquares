/** Lazy, shared positional loop with smoothed pan and gain and no idle voice. */
export class SpatialAmbience {
  private load?: Promise<AudioBuffer | null>;
  private buffer: AudioBuffer | null = null;
  private voice: { source: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode } | null = null;
  private silentAt: number | null = null;

  constructor(
    private url: string,
    private prepare?: (ctx: AudioContext, buffer: AudioBuffer) => AudioBuffer,
  ) {}

  update(ctx: AudioContext, level: number, pan: number): void {
    if (level > 0 && !this.load) {
      this.load = this.decode(ctx).then((buffer) => this.buffer = buffer);
    }
    if (level > 0 && this.buffer && !this.voice) {
      const source = ctx.createBufferSource();
      source.buffer = this.buffer;
      source.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      source.connect(gain).connect(panner).connect(ctx.destination);
      this.voice = { source, gain, pan: panner };
      source.start();
    }
    if (!this.voice) return;
    this.voice.gain.gain.setTargetAtTime(level, ctx.currentTime, 0.12);
    this.voice.pan.pan.setTargetAtTime(pan, ctx.currentTime, 0.12);
    if (level > 0) this.silentAt = null;
    else {
      this.silentAt ??= ctx.currentTime;
      if (ctx.currentTime - this.silentAt > 0.8) this.stop();
    }
  }

  stop(): void {
    const voice = this.voice;
    this.voice = null;
    this.silentAt = null;
    if (!voice) return;
    voice.source.stop();
    voice.source.disconnect();
    voice.gain.disconnect();
    voice.pan.disconnect();
  }

  private async decode(ctx: AudioContext): Promise<AudioBuffer | null> {
    try {
      const response = await fetch(this.url);
      if (!response.ok) throw new Error("Ambience asset could not be loaded");
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
      return this.prepare ? this.prepare(ctx, buffer) : buffer;
    } catch {
      console.warn("BREACH: ambience asset unavailable; other sound effects remain active.", this.url);
      return null;
    }
  }
}
