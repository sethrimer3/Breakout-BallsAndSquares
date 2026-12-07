import type { Game } from "../Game";
import { essenceIcon } from "./essenceIcon";
import { sprite, UI_COLORS } from "./pixelArt";

/** One-line summary of the current control mode, shown atop the Help tab (the game is always paused there). */
export function helpStatus(game: Game): string {
  if (game.infiltrate) return "INFILTRATE — the squad marches and shoots on its own. Tap to focus fire.";
  if (!game.autoMove) {
    const cmdr = game.getCommander();
    return cmdr
      ? `MANUAL COMMANDER #${cmdr.slotIndex + 1} ACTIVE — WASD to move, aim & click to shoot`
      : "MANUAL CONTROL — All soldiers defeated";
  }
  if (game.reserves > 0 && game.canDeploy) return `Click / tap to open the portal — all ${game.reserves} operators come through`;
  if (game.portal) return "Portal open — operators coming through";
  if (game.reserves > 0) return "Cannot deploy";
  return "Soldiers autonomous";
}

/** How-to-play and controls text (Settings > Help). Touch-only and mouse/key-only rows are switched by CSS. */
export function helpHtml(status: string): string {
  const esc = status.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `
    <div class="help-title">HOW TO PLAY &amp; CONTROLS</div>
    ${status ? `<div class="help-status">${esc}</div>` : ""}
    <div class="help-list">
      <div class="help-mouse"><b>WASD / ARROWS</b> Move commander (when Auto Move is OFF)</div>
      <div class="help-mouse"><b>MOUSE + CLICK</b> Aim &amp; shoot (or enable "Always shoot" in Gameplay)</div>
      <div class="help-mouse"><b>CLICK</b> Place soldier (in reserve)</div>
      <div class="help-mouse"><b>PRESS &amp; DRAG</b> Pull back to aim arrow; release to launch</div>
      <div class="help-mouse"><b>RIGHT DRAG / WHEEL</b> Pan camera around &amp; zoom in/out</div>
      <div class="help-mouse"><b>G / TAP ABILITY</b> Activate ready secondary ability (Sticky Grenade)</div>
      <div class="help-mouse"><b>ESC</b> Pause menu</div>
      <div class="help-touch"><b>DUAL STICKS</b> Left stick to move, right stick to aim &amp; fire (Auto Move OFF)</div>
      <div class="help-touch"><b>TAP ABILITY BUTTON</b> Activate ready secondary ability (bottom of screen)</div>
      <div class="help-touch"><b>TAP</b> Place soldier (in reserve)</div>
      <div class="help-touch"><b>DRAG &amp; RELEASE</b> Pull back to aim arrow; release to launch</div>
      <div class="help-touch"><b>TWO-FINGER PINCH/DRAG</b> Pan camera around &amp; zoom in/out</div>
      <div class="help-touch"><b>${sprite("follow", { color: UI_COLORS.soldier, scale: 1 })} BUTTON</b> Follow soldier #1, tap again to cycle in order</div>
      <div class="help-touch"><b>${sprite("pause", { color: UI_COLORS.white, scale: 1 })} BUTTON</b> Pause, restart, upgrades &amp; settings</div>
      <div><b>HELMET HUD</b> Top-left readout: area, run time, loot this run (banked total in brackets), squad and the Blight meter. Tap its header to show or hide squad stats.</div>
      <div><b>CURRENCIES</b> Each world's terrain drops its own currency: the Lab gold ${sprite("gold", { color: UI_COLORS.gold, scale: 1 })}, the Blighted Wards orange crystals ${sprite("crystal", { color: UI_COLORS.crystal, scale: 1 })}, the forest green crystals ${sprite("crystal", { color: UI_COLORS.greenCrystal, scale: 1 })}, the city and the ship Blight Essence ${essenceIcon(1)}. Deeper tiers drop bigger stacks. Blight Cores leave essence everywhere and forest groves give biomass ◆; enemy essence rewards are fixed. Soldiers must touch pickups to collect!</div>
      <div class="help-keys"><b>1 / 2</b> Toggle Line / Triangle formation</div>
      <div class="help-keys"><b>F / TAB</b> Follow / Cycle soldiers in order (#1, #2, ...)</div>
      <div class="help-keys"><b>U</b> Open Upgrade Matrix</div>
      <div class="help-keys"><b>SPACE / ESC</b> Pause / Menu (&amp; Settings ${sprite("gear", { color: UI_COLORS.soldier, scale: 1 })})</div>
      <div class="help-keys"><b>R</b> Quick restart run</div>
    </div>`;
}
