import powerOn1 from "../assets/audio/tech-tree-power-on-1.m4a?url";
import powerOn2 from "../assets/audio/tech-tree-power-on-2.m4a?url";
import powerOn3 from "../assets/audio/tech-tree-power-on-3.m4a?url";
import powerOff from "../assets/audio/tech-tree-power-off.m4a?url";
import { audioEnvelope, flickerStrength, type AudioEnvelope } from "./audioEnvelope";

interface OpeningClip {
  buffer: AudioBuffer;
  envelope: AudioEnvelope;
}

export class UpgradeTreeAudio {
  private opening?: Promise<OpeningClip | null>[];
  private closing?: Promise<AudioBuffer | null>;
  private lastVariant = -1;
  private generation = 0;
  private voice: { source: AudioBufferSourceNode; gain: GainNode; start: number; envelope?: AudioEnvelope } | null = null;

  constructor(private volume: () => number) {}

  preload(ctx: AudioContext): void {
    this.opening ??= [powerOn1, powerOn2, powerOn3].map(async (url) => {
      const buffer = await this.load(ctx, url);
      return buffer && { buffer, envelope: audioEnvelope(buffer) };
    });
    this.closing ??= this.load(ctx, powerOff);
  }

  open(ctx: AudioContext): void {
    this.stop();
    this.preload(ctx);
    const clips = this.opening!;
    this.lastVariant = this.lastVariant < 0 ? Math.floor(Math.random() * clips.length)
      : (this.lastVariant + 1 + Math.floor(Math.random() * (clips.length - 1))) % clips.length;
    const generation = this.generation;
    const requestedAt = performance.now();
    void clips[this.lastVariant].then((clip) => {
      if (clip && generation === this.generation && performance.now() - requestedAt <= 400) {
        this.play(ctx, clip.buffer, clip.envelope);
      }
    });
  }

  close(ctx: AudioContext): void {
    this.stop();
    this.preload(ctx);
    const generation = this.generation;
    void this.closing!.then((buffer) => {
      if (buffer && generation === this.generation) this.play(ctx, buffer);
    });
  }

  stop(): void {
    this.generation++;
    const voice = this.voice;
    if (!voice) return;
    this.voice = null;
    voice.source.stop();
    voice.source.disconnect();
    voice.gain.disconnect();
  }

  strength(): number {
    const voice = this.voice;
    if (!voice?.envelope) return 0;
    const ctx = voice.source.context as AudioContext;
    // Prefer the speaker's clock to the audio render clock when the browser exposes it.
    const outputTime = ctx.getOutputTimestamp?.().contextTime;
    return flickerStrength(voice.envelope, (outputTime || ctx.currentTime) - voice.start);
  }

  private async load(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
    try {
      const response = await fetch(url);
      return response.ok ? await ctx.decodeAudioData(await response.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }

  private play(ctx: AudioContext, buffer: AudioBuffer, envelope?: AudioEnvelope): void {
    const volume = this.volume();
    if (volume <= 0 || document.hidden || ctx.state !== "running") return;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    gain.gain.value = volume * 0.55;
    source.connect(gain).connect(ctx.destination);
    const start = ctx.currentTime;
    this.voice = { source, gain, start, envelope };
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (this.voice?.source === source) this.voice = null;
    };
    source.start(start);
  }
}
