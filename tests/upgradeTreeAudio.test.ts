import { expect, it } from "vitest";
import { audioEnvelope, flickerStrength } from "../src/audio/audioEnvelope";
import { crossfadedLoop, fluorescentAmbienceMix } from "../src/audio/fluorescentAmbience";
import { CameraSystem } from "../src/systems/CameraSystem";
import { LIGHT_KIND, PixelWorld, type RoomLight } from "../src/world/PixelWorld";

function buffer(channels: Float32Array[], sampleRate = 1_000): AudioBuffer {
  return { getChannelData: (c: number) => channels[c], numberOfChannels: channels.length,
    length: channels[0].length, sampleRate } as AudioBuffer;
}

it("maps short clicks in either channel to stronger dimming and releases into silence", () => {
  const left = new Float32Array(120);
  const right = new Float32Array(120);
  left[20] = 0.2;
  right[73] = -0.7;
  const envelope = audioEnvelope(buffer([left, right]));
  expect(flickerStrength(envelope, -1)).toBe(0);
  expect(flickerStrength(envelope, 0.012)).toBeGreaterThan(0);
  expect(flickerStrength(envelope, 0.072)).toBeGreaterThan(flickerStrength(envelope, 0.012));
  expect(flickerStrength(envelope, 0.2)).toBe(0);
});

it("overlaps the end into the beginning without an abrupt restart in either channel", () => {
  const channel = Float32Array.from({ length: 12 }, (_, i) => i);
  const ctx = { createBuffer: (count: number, length: number, rate: number) =>
    buffer(Array.from({ length: count }, () => new Float32Array(length)), rate) } as AudioContext;
  const loop = crossfadedLoop(ctx, buffer([channel, channel.map((x) => -x)]), 0.004);
  expect(loop.length).toBe(8);
  for (let c = 0; c < 2; c++) {
    const samples = loop.getChannelData(c);
    expect(Math.abs(samples[0] - samples[loop.length - 1])).toBe(1);
    expect(Math.abs(samples[loop.length - 2])).toBeLessThan(6);
  }
});

it("uses nearby physical lab lights only while zoomed in and pans with the camera", () => {
  const world = new PixelWorld({ width: 32, height: 32, cellSize: 8, roomSize: 4 });
  const camera = new CameraSystem(world);
  camera.setViewport(320, 300);
  camera.x = 83;
  camera.y = 84;
  const light: RoomLight = {
    kind: LIGHT_KIND.flicker, x0: 12, x1: 12, y0: 10, y1: 10,
    cx0: 11, cx1: 14, cy0: 9, cy1: 14, phase: 0,
  };
  world.roomLights = [light];
  expect(fluorescentAmbienceMix(world, camera).gain).toBe(0);

  camera.zoom = 5;
  const right = fluorescentAmbienceMix(world, camera);
  expect(right.gain).toBeGreaterThan(0);
  expect(right.pan).toBeGreaterThan(0);
  camera.x = 117;
  expect(fluorescentAmbienceMix(world, camera).pan).toBeLessThan(0);

  light.destroyed = true;
  expect(fluorescentAmbienceMix(world, camera).gain).toBe(0);
  world.roomLights = [{ ...light, kind: LIGHT_KIND.wash, destroyed: false }];
  expect(fluorescentAmbienceMix(world, camera).gain).toBe(0);
  world.roomLights = [light];
  light.destroyed = false;
  camera.x = 180;
  expect(fluorescentAmbienceMix(world, camera).gain).toBe(0);
});
