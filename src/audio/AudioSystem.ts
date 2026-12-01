import { GOO_AUDIO, synthesizeGoo, type GooSound } from "./gooAudio";
import type { CameraSystem } from "../systems/CameraSystem";
import { spatialMix } from "./spatialAudio";
import type { SaveManager } from "../progression/SaveManager";
import fireCrackleUrl from "../assets/audio/fire-crackle.mp3?url";
import fluorescentUrl from "../assets/audio/fluorescent-flicker-loop.mp3?url";
import { crossfadedLoop } from "./fluorescentAmbience";
import { SpatialAmbience } from "./SpatialAmbience";
import { UpgradeTreeAudio } from "./UpgradeTreeAudio";

/**
 * Procedural effects and sampled menu and ambience cues.
 * AudioContext is lazily created on the first user gesture and throttled per
 * sound category so high fire rates never saturate the mixer.
 */
export class AudioSystem {
  private ctx: AudioContext | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastShotAt = 0;
  private lastImpactAt = 0;
  private lastRicochetAt = -Infinity;
  private lastDestroyAt = 0;
  private lastPickupAt = 0;
  private lastGlassAt = 0;
  private lastFlameAt = 0;
  private gooVoices = 0;
  private electronicVoices = 0;
  private electronicAt = { drone: -Infinity, prism: -Infinity };
  private readonly lastGooAt: Record<GooSound, number> = { launch: -Infinity, stick: -Infinity, release: -Infinity, burst: -Infinity };
  private readonly fireAmbience = new SpatialAmbience(fireCrackleUrl);
  private readonly fluorescentAmbience = new SpatialAmbience(fluorescentUrl, (ctx, buffer) => crossfadedLoop(ctx, buffer, 0.65));
  private readonly upgradeTreeAudio = new UpgradeTreeAudio(() => this.volume);
  private hasGesture = false;
  private camera: CameraSystem | null = null;

  constructor(private save: SaveManager) {
    if (typeof window === "undefined") return;
    const unlock = (): void => {
      this.hasGesture = true;
      const ctx = this.ensure();
      if (ctx) this.upgradeTreeAudio.preload(ctx);
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stopSampledAudio();
    });
  }

  setCamera(camera: CameraSystem): void { this.camera = camera; }

  private audible(x?: number, y?: number): boolean {
    return !this.camera || x === undefined || y === undefined || spatialMix(this.camera, x, y).gain > 0;
  }

  private output(ctx: AudioContext, x?: number, y?: number): AudioNode {
    if (!this.camera || x === undefined || y === undefined) return ctx.destination;
    const mix = spatialMix(this.camera, x, y);
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    gain.gain.value = mix.gain;
    pan.pan.value = mix.pan;
    gain.connect(pan).connect(ctx.destination);
    return gain;
  }

  get muted(): boolean {
    return this.save.data.settings.muted;
  }

  toggleMute(): boolean {
    this.save.data.settings.muted = !this.save.data.settings.muted;
    this.save.save();
    if (this.muted) this.stopSampledAudio();
    else this.ensure();
    return this.save.data.settings.muted;
  }

  private get volume(): number {
    return this.muted ? 0 : this.save.data.settings.volume;
  }

  /** One loop for all fires, capped at 8% before master volume. */
  updateFireAmbience(level: number, pan = 0): void {
    this.updateAmbience(this.fireAmbience, Math.min(1, level) * 0.08, pan);
  }

  /** Quiet ambience for nearby lab fixtures. */
  updateFluorescentAmbience(level: number, pan = 0): void {
    this.updateAmbience(this.fluorescentAmbience, Math.min(1, level) * 0.022, pan);
  }

  private updateAmbience(ambience: SpatialAmbience, level: number, pan: number): void {
    const target = this.hasGesture && !document.hidden ? Math.max(0, level) * this.volume : 0;
    const ctx = target > 0 ? this.ensure() : this.ctx;
    if (ctx) ambience.update(ctx, target, Math.max(-1, Math.min(1, pan)));
  }

  playUpgradeTreeOpen(): void {
    if (!this.hasGesture || this.volume <= 0) return;
    const ctx = this.ensure();
    if (ctx) this.upgradeTreeAudio.open(ctx);
  }

  playUpgradeTreeClose(): void {
    const ctx = this.hasGesture && this.volume > 0 ? this.ensure() : null;
    if (ctx) this.upgradeTreeAudio.close(ctx);
    else this.upgradeTreeAudio.stop();
  }

  get upgradeTreeFlicker(): number {
    return this.volume > 0 ? this.upgradeTreeAudio.strength() : 0;
  }

  private stopSampledAudio(): void {
    this.fireAmbience.stop();
    this.fluorescentAmbience.stop();
    this.upgradeTreeAudio.stop();
  }

  private ensure(): AudioContext | null {
    if (this.muted) return null;
    if (typeof window === "undefined") return null;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AC();
        const len = Math.floor(this.ctx.sampleRate * 0.25);
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private vol(scale: number): number {
    return Math.max(0.0001, this.save.data.settings.volume * scale);
  }

  /** Spatial wet cues share a six-voice cap, with separate event throttles. */
  playGoo(kind: GooSound, x: number, y: number): void {
    if (!this.hasGesture || this.muted || this.save.data.settings.volume <= 0 || !this.audible(x, y)) return;
    const now = performance.now();
    if (this.gooVoices >= GOO_AUDIO.maxVoices || now - this.lastGooAt[kind] < GOO_AUDIO.throttleMs[kind]) return;
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const mix = this.camera ? spatialMix(this.camera, x, y) : { gain: 1, pan: 0 };
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    gain.gain.value = mix.gain * this.save.data.settings.volume;
    pan.pan.value = mix.pan;
    gain.connect(pan).connect(ctx.destination);
    this.lastGooAt[kind] = now;
    this.gooVoices++;
    synthesizeGoo(ctx, this.noiseBuf, gain, kind, () => {
      this.gooVoices--;
      gain.disconnect();
      pan.disconnect();
    });
  }

  playDrone(x: number, y: number): void { this.playElectronic("drone", x, y); }
  playPrism(x: number, y: number): void { this.playElectronic("prism", x, y); }
  private playElectronic(kind: "drone" | "prism", x: number, y: number): void {
    if (!this.hasGesture || this.muted || this.save.data.settings.volume <= 0 || !this.audible(x,y) || this.electronicVoices >= 4) return;
    const now = performance.now();
    if (now-this.electronicAt[kind] < 80) return;
    const ctx=this.ensure(); if(!ctx)return;
    this.electronicAt[kind]=now;this.electronicVoices++;
    const mix=this.camera?spatialMix(this.camera,x,y):{gain:1,pan:0};
    const gain=ctx.createGain();const pan=ctx.createStereoPanner();const osc=ctx.createOscillator();
    const t=ctx.currentTime;osc.type=kind==="drone"?"triangle":"sine";
    osc.frequency.setValueAtTime(kind==="drone"?680:1250,t);
    osc.frequency.exponentialRampToValueAtTime(kind==="drone"?1100:340,t+0.09);
    gain.gain.setValueAtTime(Math.max(0.0001,mix.gain*this.save.data.settings.volume*0.045),t);
    gain.gain.exponentialRampToValueAtTime(0.0001,t+0.09);pan.pan.value=mix.pan;
    osc.connect(gain).connect(pan).connect(ctx.destination);
    osc.onended=()=>{osc.disconnect();gain.disconnect();pan.disconnect();this.electronicVoices--;};
    osc.start(t);osc.stop(t+0.1);
  }

  /** Crisp pistol crack: filtered noise burst + short punchy pitch drop. */
  playShot(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastShotAt < 28) return;
    this.lastShotAt = now;
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1600 + Math.random() * 450, t);
    filter.Q.value = 1.4;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(this.vol(0.18), t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    src.connect(filter).connect(gain).connect(output);
    src.start(t);
    src.stop(t + 0.06);

    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(320, t);
    osc.frequency.exponentialRampToValueAtTime(75, t + 0.045);
    const og = ctx.createGain();
    og.gain.setValueAtTime(this.vol(0.14), t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(og).connect(output);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  /** Flamethrower: a soft, low roar of filtered noise, overlapping into a steady hiss. */
  playFlame(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastFlameAt < 70) return;
    this.lastFlameAt = now;
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.6 + Math.random() * 0.15;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(900 + Math.random() * 300, t);
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(this.vol(0.11), t + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    src.connect(filter).connect(gain).connect(output);
    src.start(t);
    src.stop(t + 0.17);
  }

  /** Sharp blade slice / whoosh. */
  playSlash(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastShotAt < 28) return;
    this.lastShotAt = now;
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(2600 + Math.random() * 400, t);
    filter.frequency.exponentialRampToValueAtTime(700, t + 0.07);
    filter.Q.value = 3.2;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(this.vol(0.2), t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    src.connect(filter).connect(gain).connect(output);
    src.start(t);
    src.stop(t + 0.075);
  }

  /** Subtle tick when a bullet damages a pixel without destroying it. */
  playImpact(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastImpactAt < 35) return;
    this.lastImpactAt = now;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(520 + Math.random() * 180, t);
    osc.frequency.exponentialRampToValueAtTime(160, t + 0.03);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.07), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.032);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 0.035);
  }

  /** Short metallic bankshot ping; the global throttle bounds pellet volleys. */
  playRicochet(x: number, y: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastRicochetAt < 40) return;
    this.lastRicochetAt = now;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(2300, t);
    osc.frequency.exponentialRampToValueAtTime(900, t + 0.045);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.055), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  /** Low, satisfying pop when a terrain pixel shatters. */
  playDestroy(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastDestroyAt < 24) return;
    this.lastDestroyAt = now;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(210 + Math.random() * 70, t);
    osc.frequency.exponentialRampToValueAtTime(58, t + 0.065);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.14), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 0.075);
  }

  /** Descending sweep when a soldier is crushed by replicating terrain. */
  playSoldierDeath(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(480, t);
    osc.frequency.exponentialRampToValueAtTime(65, t + 0.28);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.22), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 0.32);
  }

  /** Bright high-pitched coin ping when a soldier collects a golden square. */
  playPickup(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastPickupAt < 38) return;
    this.lastPickupAt = now;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    const base = 980 + Math.random() * 180;
    osc.frequency.setValueAtTime(base, t);
    osc.frequency.exponentialRampToValueAtTime(base * 1.35, t + 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.09), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  /** Bright two-tone chime on upgrade purchase. */
  playPurchase(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const notes = [523.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      const start = t + idx * 0.06;
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(this.vol(0.18), start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
      osc.connect(g).connect(output);
      osc.start(start);
      osc.stop(start + 0.15);
    });
  }

  /** Crisp high-tech radar ping when placing a tactical marker. */
  playMarkerPing(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1046.5, t);
    osc.frequency.exponentialRampToValueAtTime(1318.5, t + 0.08);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.14), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 0.13);
  }

  /**
   * Distinctive airlock unseal sound: high-tech electronic chime/tone release,
   * sweeping pneumatic decompression whoosh, and a heavy hydraulic release thud.
   */
  playDoorOpen(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;

    // 1. Electronic access chime / resonant tone (ascending two-tone beep: 523Hz C5 -> 659Hz E5)
    const chime1 = ctx.createOscillator();
    chime1.type = "sine";
    chime1.frequency.setValueAtTime(523.25, t);
    const cg1 = ctx.createGain();
    cg1.gain.setValueAtTime(this.vol(0.08), t);
    cg1.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    chime1.connect(cg1).connect(output);
    chime1.start(t);
    chime1.stop(t + 0.13);

    const chime2 = ctx.createOscillator();
    chime2.type = "sine";
    chime2.frequency.setValueAtTime(659.25, t + 0.08);
    const cg2 = ctx.createGain();
    cg2.gain.setValueAtTime(this.vol(0.09), t + 0.08);
    cg2.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    chime2.connect(cg2).connect(output);
    chime2.start(t + 0.08);
    chime2.stop(t + 0.25);

    // 2. High-pressure pneumatic seal release whoosh (sweeping lowpass-filtered noise)
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(600, t);
    filter.frequency.exponentialRampToValueAtTime(2800, t + 0.16);
    filter.frequency.exponentialRampToValueAtTime(800, t + 0.35);
    filter.Q.value = 1.2;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(this.vol(0.001), t);
    gain.gain.exponentialRampToValueAtTime(this.vol(0.15), t + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
    src.connect(filter).connect(gain).connect(output);
    src.start(t);
    src.stop(t + 0.4);

    // 3. Mechanical clunk & hydraulic servo thud (dual punch)
    const clunk = ctx.createOscillator();
    clunk.type = "square";
    clunk.frequency.setValueAtTime(160, t + 0.04);
    clunk.frequency.exponentialRampToValueAtTime(60, t + 0.16);
    const clunkGain = ctx.createGain();
    clunkGain.gain.setValueAtTime(this.vol(0.07), t + 0.04);
    clunkGain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    clunk.connect(clunkGain).connect(output);
    clunk.start(t + 0.04);
    clunk.stop(t + 0.19);

    const thud = ctx.createOscillator();
    thud.type = "triangle";
    thud.frequency.setValueAtTime(95, t + 0.1);
    thud.frequency.exponentialRampToValueAtTime(40, t + 0.32);
    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(this.vol(0.12), t + 0.1);
    thudGain.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
    thud.connect(thudGain).connect(output);
    thud.start(t + 0.1);
    thud.stop(t + 0.35);
  }

  /** Bright tinkle of a glass pane bursting (throttled, so a chain sounds like a cascade). */
  playGlassShatter(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const now = performance.now();
    if (now - this.lastGlassAt < 30) return;
    this.lastGlassAt = now;
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.setValueAtTime(3800 + Math.random() * 1600, t);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(this.vol(0.1), t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    src.connect(filter).connect(gain).connect(output);
    src.start(t);
    src.stop(t + 0.1);

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(2600 + Math.random() * 1400, t);
    const og = ctx.createGain();
    og.gain.setValueAtTime(this.vol(0.04), t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(og).connect(output);
    osc.start(t);
    osc.stop(t + 0.13);
  }

  /** Rising two-step chirp as a dormant sentry boots up. */
  playSentryWake(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    [440, 880].forEach((freq, idx) => {
      const start = t + idx * 0.07;
      const osc = ctx.createOscillator();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, start);
      const g = ctx.createGain();
      g.gain.setValueAtTime(this.vol(0.05), start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.06);
      osc.connect(g).connect(output);
      osc.start(start);
      osc.stop(start + 0.07);
    });
  }

  /** Falling sawtooth wail as the Blight goes into overdrive. */
  playOverdrive(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(55, t + 0.9);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.09), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.0);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 1.05);
  }

  /** Wet pop of a Blight flower launching a spore, or a creature lunging. */
  playSpore(x?: number, y?: number): void {
    if (!this.audible(x, y)) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const output = this.output(ctx, x, y);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(180 + Math.random() * 60, t);
    osc.frequency.exponentialRampToValueAtTime(420, t + 0.08);
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.vol(0.05), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    osc.connect(g).connect(output);
    osc.start(t);
    osc.stop(t + 0.11);
  }
}
