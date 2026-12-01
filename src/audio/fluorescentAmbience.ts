import { CAMERA } from "../config";
import { visibleRoomLightIndices } from "../rendering/RoomLightIndex";
import type { CameraSystem } from "../systems/CameraSystem";
import { LIGHT_KIND, roomLightPosition, type PixelWorld } from "../world/PixelWorld";
import { spatialMix, type SpatialMix } from "./spatialAudio";

const SILENCE: SpatialMix = { gain: 0, pan: 0 };

/** Share one quiet voice between nearby fluorescent tubes, weighted by their position. */
export function fluorescentAmbienceMix(world: PixelWorld, camera: CameraSystem): SpatialMix {
  const zoom = Math.max(0, Math.min(1, (camera.zoom - CAMERA.defaultZoom) / 2));
  if (zoom === 0 || camera.viewW <= 0 || camera.viewH <= 0) return SILENCE;
  const reach = 6 * world.cellSize;
  let loudest = 0;
  let total = 0;
  let pan = 0;
  for (const index of visibleRoomLightIndices(world, camera)) {
    const light = world.roomLights[index];
    if (light.destroyed || light.kind === LIGHT_KIND.wash || light.kind === LIGHT_KIND.blight) continue;
    const { x, y } = roomLightPosition(light, world.cellSize);
    const dist2 = (camera.x - x) ** 2 + (camera.y - y) ** 2;
    if (dist2 >= reach * reach) continue;
    const spatial = spatialMix(camera, x, y);
    const gain = (1 - Math.sqrt(dist2) / reach) * spatial.gain;
    loudest = Math.max(loudest, gain);
    total += gain;
    pan += gain * spatial.pan;
  }
  return total > 0 ? { gain: zoom * loudest, pan: pan / total } : SILENCE;
}

/** Put the overlap into the buffer so the native loop can run without timers or a seam. */
export function crossfadedLoop(ctx: AudioContext, buffer: AudioBuffer, seconds: number): AudioBuffer {
  const overlap = Math.min(Math.floor(buffer.length / 3), Math.round(seconds * buffer.sampleRate));
  if (overlap < 2) return buffer;
  const length = buffer.length - overlap;
  const result = ctx.createBuffer(buffer.numberOfChannels, length, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = result.getChannelData(c);
    dst.set(src.subarray(overlap));
    for (let i = 0; i < overlap; i++) {
      const t = i / (overlap - 1);
      const weight = t * t * (3 - 2 * t);
      const at = length - overlap + i;
      dst[at] = dst[at] * (1 - weight) + src[i] * weight;
    }
  }
  return result;
}
