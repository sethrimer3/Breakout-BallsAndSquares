import type { SpatialMix } from "./spatialAudio";
import type { CameraSystem } from "../systems/CameraSystem";
import { FKind, type FireSystem } from "../systems/FireSystem";
import type { PixelWorld } from "../world/PixelWorld";

const SILENCE: SpatialMix = { gain: 0, pan: 0 };

/** Independent spatial and size factors; the audio mixer applies their product. */
export function fireAmbienceMix(fire: FireSystem, world: PixelWorld, cam: CameraSystem): SpatialMix {
  if ((fire.count === 0 && fire.burnCount === 0) || cam.viewW <= 0 || cam.viewH <= 0) return SILENCE;
  const camX = cam.x, camY = cam.y, zoom = cam.zoom;
  const invHalfW = 2 / cam.viewW;
  const invHalfH = 2 / cam.viewH;
  let audibleSize = 0;
  let weightedGain = 0;
  let weightedPan = 0;
  const add = (wx: number, wy: number, size: number): void => {
    const nx = (wx - camX) * zoom * invHalfW;
    const ny = (wy - camY) * zoom * invHalfH;
    const ax = nx < 0 ? -nx : nx;
    const ay = ny < 0 ? -ny : ny;
    const gain = 1 - 0.75 * (ax > ay ? ax : ay);
    if (gain <= 0) return;
    const pan = nx < -1 ? -1 : nx > 1 ? 1 : nx;
    audibleSize += size;
    weightedGain += size * gain;
    weightedPan += size * gain * pan;
  };
  const kind = fire.kind, fx = fire.x, fy = fire.y, life = fire.life, maxLife = fire.maxLife, heat = fire.heat;
  for (let i = 0; i < fire.count; i++) {
    if (kind[i] !== FKind.Flame) continue;
    add(fx[i], fy[i], heat[i] * (life[i] / maxLife[i]));
  }
  const subW = world.subWidth, ss = world.subCellSize;
  const burning = fire.burning, burnLeft = fire.burnLeft;
  for (let i = 0; i < fire.burnCount; i++) {
    const si = burning[i];
    const sx = si % subW;
    const sy = (si - sx) / subW;
    const left = burnLeft[i] / 1.6;
    add((sx + 0.5) * ss, (sy + 0.5) * ss, left < 1 ? left : 1);
  }
  if (audibleSize === 0) return SILENCE;
  const attenuation = weightedGain / audibleSize;
  // Screen area shrinks with zoom; small fires get a second, independent damping.
  const sizeDamping = 1 - Math.exp(-audibleSize * zoom * zoom / 40);
  return { gain: attenuation * sizeDamping, pan: weightedGain > 0 ? weightedPan / weightedGain : 0 };
}

export function fireAmbienceLevel(fire: FireSystem, world: PixelWorld, cam: CameraSystem): number {
  return fireAmbienceMix(fire, world, cam).gain;
}
