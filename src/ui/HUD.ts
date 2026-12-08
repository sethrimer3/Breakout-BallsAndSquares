import { INFILTRATE_CHECKPOINTS, nextInfiltrateMilestone } from "../world/InfiltrateMilestones";
import { exoticMatterIcon } from "./exoticMatterIcon";
import type { IndicatorRect } from "../rendering/SoldierIndicatorLayout";
import { deploymentLegend } from "./deploymentStatus";
import { formatSpeedrunTime } from "../core/SpeedrunTimer";
import { essenceIcon } from "./essenceIcon";
import { damageRange, GROWTH, TERRAIN } from "../config";
import type { Game } from "../Game";
import { sprite, UI_COLORS, type SpriteName } from "./pixelArt";

function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Pixel-art DOM HUD. Every readout lives in one top-left "helmet display"
 * panel: area and run clock in its header, loot and squad counters, the
 * squad's stat line (tap the header to fold it away) and the Blight meter.
 * Help and controls text lives in Settings > Help.
 */
export class HUD {
  readonly root: HTMLDivElement;
  private fields: Record<string, HTMLSpanElement> = {};
  private boxes: Record<string, HTMLDivElement> = {};
  private statsEl: HTMLDivElement;
  private launchBtn: HTMLButtonElement;
  private launchCountEl: HTMLSpanElement;
  private deploymentGuide: HTMLDivElement;
  private growthMeterEl: HTMLDivElement;
  private growthFillEl: HTMLDivElement;
  /** Animated overlay riding on the fill while in overdrive. */
  private growthSurgeEl: HTMLDivElement;
  private wasOverdrive = false;
  private growthRateEl: HTMLSpanElement;
  private growthStageEl: HTMLSpanElement;
  private panelEl: HTMLDivElement;
  private panelHead: HTMLButtonElement;
  private panelExpanded: boolean;
  private touchBar: HTMLDivElement;
  private followBtn: HTMLButtonElement;
  private tacticalBar: HTMLDivElement;
  private autoMoveCheck: HTMLInputElement;
  private lineBtn: HTMLButtonElement;
  private triangleBtn: HTMLButtonElement;
  private abilityBar: HTMLDivElement;
  private abilityBtns = new Map<number, {
    btn: HTMLButtonElement;
    fgPath: SVGPathElement | null;
    valEl: HTMLElement | null;
    lastOffset: string;
    lastVal: string;
    lastTitle: string;
  }>();
  private lastUpdate = 0;
  private lastStatsHtml = "";
  private lastGrowthClass = "";
  private lastGrowthFill = "";
  private lastGrowthSurge = "";
  private lastGrowthRate = "";
  private lastGrowthStage = "";
  private lastFieldText: Record<string, string> = {};
  private lastLaunchCount = "";
  /** Updated only after HUD layout/viewport changes, never queried during canvas drawing. */
  readonly soldierIndicatorLayout: {left:number;right:number;top:number;bottom:number;obstacles:IndicatorRect[]} = {left:20,right:Infinity,top:20,bottom:Infinity,obstacles:[]};

  constructor(parent: HTMLElement, private game: Game) {
    this.root = document.createElement("div");
    this.root.className = "hud";
    this.deploymentGuide = document.createElement("div");
    this.deploymentGuide.className = "deployment-guide hidden";
    this.deploymentGuide.innerHTML = `<div class="deployment-guide-title">DEPLOYMENT ZONES</div><div class="deployment-legend">${deploymentLegend(false)}</div><div class="deployment-guide-note">Choose clear ground in an open zone.</div>`;
    this.panelEl = document.createElement("div");
    this.panelEl.className = "hud-panel";
    this.panelHead = document.createElement("button");
    this.panelHead.className = "hp-head";
    this.panelHead.title = "Show / hide squad stats";
    this.panelHead.innerHTML = `<span class="hp-sig" aria-hidden="true"></span>`;
    const headFields = document.createElement("span");
    headFields.className = "hp-head-fields";
    const caret = document.createElement("span");
    caret.className = "hp-caret";
    caret.setAttribute("aria-hidden", "true");
    this.panelHead.append(headFields, caret);
    const bar = document.createElement("div");
    bar.className = "hp-res";
    const headKeys = new Set(["area", "time", "speedrun"]);
    const items: [string, string, SpriteName, string][] = [
      ["area", "AREA", "mapGrid", UI_COLORS.neutral],
      ["time", "TIME", "clock", UI_COLORS.neutral],
      ["speedrun", "SPEEDRUN", "clock", UI_COLORS.soldier],
      ["pixels", "PIXELS", "pixelBits", UI_COLORS.neutral],
      ["currency", "GOLD", "gold", UI_COLORS.gold],
      ["crystals", "CRYS", "crystal", UI_COLORS.crystal],
      ["greenCrystals", "GREEN", "crystal", UI_COLORS.greenCrystal],
      ["biomass", "BIOMASS", "crystal", "#7fe39a"],
      ["exotic", "EXOTIC", "gold", "#ff90c9"],
      ["essence", "ESSENCE", "gold", UI_COLORS.essence],
      ["bank", "BANK", "gold", UI_COLORS.gold],
      ["depth", "DEPTH", "depth", UI_COLORS.neutral],
      ["milestone", "NEXT VAULT", "gold", UI_COLORS.gold],
      ["soldiers", "SOLDIERS", "soldier", UI_COLORS.soldier],
    ];
    for (const [key, label, icon, color] of items) {
      const box = document.createElement("div");
      box.className = `hud-item hud-${key}`;
      if (key === "milestone") box.classList.add("hidden");
      const l = document.createElement("span");
      l.className = "hud-label";
      l.innerHTML = key === "exotic" ? `${exoticMatterIcon()} ${label}` : key === "essence" ? `${essenceIcon(1)} ${label}` : `${sprite(icon, { color })} ${label}`;
      const v = document.createElement("span");
      v.className = "hud-value";
      if (key === "exotic") box.title = "Exotic Matter";
      box.append(l, v);
      if (headKeys.has(key)) {
        // Header readouts are bare values; the icon carries the meaning.
        box.className = `hp-hv hud-${key}`;
        l.innerHTML = sprite(icon, { color, scale: 1 });
        box.title = key === "area" ? "World · Zone tier" : key === "speedrun" ? "Total active run time" : label;
        headFields.append(box);
      } else bar.append(box);
      this.fields[key] = v;
      this.boxes[key] = box;
    }

    this.launchBtn = document.createElement("button");
    this.launchBtn.className = "hud-launch-btn";
    this.launchBtn.title = "Open the portal at the landing spot";
    this.launchBtn.innerHTML =
      `<span class="launch-count"></span>` +
      sprite("soldier", { color: UI_COLORS.soldier, scale: 3 }) +
      `<span class="launch-lbl">DEPLOY</span>`;
    this.launchCountEl = this.launchBtn.querySelector(".launch-count") as HTMLSpanElement;
    this.launchBtn.addEventListener("click", () => this.game.deployAtLandingSpot());

    // On-screen stand-ins for keyboard shortcuts, shown on touch screens only (see CSS).
    this.touchBar = document.createElement("div");
    this.touchBar.className = "hud-touch";
    const pauseBtn = document.createElement("button");
    pauseBtn.className = "hud-touch-btn";
    pauseBtn.title = "Pause / Menu";
    pauseBtn.innerHTML = sprite("pause", { color: UI_COLORS.white, scale: 3 });
    pauseBtn.addEventListener("click", () => this.game.togglePauseMenu(true));
    this.followBtn = document.createElement("button");
    this.followBtn.className = "hud-touch-btn";
    this.followBtn.title = "Follow soldiers (tap again to cycle in order)";
    this.followBtn.innerHTML = sprite("follow", { color: UI_COLORS.soldier, scale: 3 });
    this.followBtn.addEventListener("click", () => {
      if (!this.game.autoMove) {
        this.game.cycleCommander();
      } else {
        const cam = this.game.camera;
        if (cam.following) cam.cycleTarget(this.game.soldiers);
        else cam.resumeAuto();
      }
      this.update(this.game, performance.now(), true);
    });
    this.touchBar.append(pauseBtn, this.followBtn);

    this.tacticalBar = document.createElement("div");
    this.tacticalBar.className = "hud-tactical-bar";
    this.tacticalBar.innerHTML = `
      <label class="hud-check-label" title="Toggle autonomous soldier movement vs manual commander control">
        <input type="checkbox" class="hud-automove" ${this.game.autoMove ? "checked" : ""} />
        <span class="hud-check-custom"></span>
        <span class="hud-check-text">AUTO MOVE</span>
      </label>
      <div class="hud-formations">
        <button class="hud-form-btn hud-form-line hidden" title="Line Formation (Hotkey: 1) — soldiers follow in a line">
          ${sprite("formationLine", { color: UI_COLORS.soldier, scale: 1 })}
          <span>LINE</span>
        </button>
        <button class="hud-form-btn hud-form-triangle hidden" title="Triangle Formation (Hotkey: 2) — soldiers form a wedge">
          ${sprite("formationTriangle", { color: UI_COLORS.soldier, scale: 1 })}
          <span>TRI</span>
        </button>
      </div>
    `;

    this.autoMoveCheck = this.tacticalBar.querySelector(".hud-automove") as HTMLInputElement;
    this.autoMoveCheck.addEventListener("change", () => {
      this.game.setAutoMove(this.autoMoveCheck.checked);
      this.autoMoveCheck.blur();
      this.update(this.game, performance.now(), true);
    });

    this.lineBtn = this.tacticalBar.querySelector(".hud-form-line") as HTMLButtonElement;
    this.lineBtn.addEventListener("click", () => {
      this.game.toggleFormation("line");
      this.update(this.game, performance.now(), true);
    });

    this.triangleBtn = this.tacticalBar.querySelector(".hud-form-triangle") as HTMLButtonElement;
    this.triangleBtn.addEventListener("click", () => {
      this.game.toggleFormation("triangle");
      this.update(this.game, performance.now(), true);
    });

    this.statsEl = document.createElement("div");
    this.statsEl.className = "hud-stats";

    // Dramatic bottom-middle Growth Rate Meter.
    this.growthMeterEl = document.createElement("div");
    this.growthMeterEl.className = "growth-meter stage-dormant";
    this.growthMeterEl.innerHTML = `
      <div class="gm-header">
        <span class="gm-title">${sprite("warn", { color: UI_COLORS.warn, scale: 1 })}<span class="gm-word"> BLIGHT</span></span>
        <span class="gm-stage">DORMANT</span>
        <span class="gm-rate">0.0 /s</span>
      </div>
      <div class="gm-track">
        <div class="gm-fill"></div>
        <div class="gm-surge"></div>
      </div>
    `;
    this.growthFillEl = this.growthMeterEl.querySelector(".gm-fill") as HTMLDivElement;
    this.growthSurgeEl = this.growthMeterEl.querySelector(".gm-surge") as HTMLDivElement;
    this.growthRateEl = this.growthMeterEl.querySelector(".gm-rate") as HTMLSpanElement;
    this.growthStageEl = this.growthMeterEl.querySelector(".gm-stage") as HTMLSpanElement;

    this.panelExpanded = window.innerWidth > 700 && window.innerHeight > 500;
    this.panelEl.classList.toggle("collapsed", !this.panelExpanded);
    this.panelHead.setAttribute("aria-expanded", String(this.panelExpanded));
    this.panelHead.addEventListener("click", () => {
      this.panelExpanded = !this.panelExpanded;
      this.panelEl.classList.toggle("collapsed", !this.panelExpanded);
      this.panelHead.setAttribute("aria-expanded", String(this.panelExpanded));
      this.panelHead.blur();
    });
    this.panelEl.append(this.panelHead, bar, this.statsEl, this.growthMeterEl);
    this.abilityBar = document.createElement("div");
    this.abilityBar.className = "hud-abilities hidden";

    const topStack = document.createElement("div");
    topStack.className = "hud-top-stack";
    topStack.append(this.panelEl, this.deploymentGuide);
    this.root.append(
      topStack,
      this.tacticalBar,
      this.launchBtn,
      this.touchBar,
      this.abilityBar,
    );
    parent.append(this.root);
    const obstacles=[this.panelEl,this.tacticalBar,this.launchBtn,this.touchBar,this.abilityBar,this.deploymentGuide];
    const refresh=()=>{
      const visible: IndicatorRect[]=[];
      for(const element of obstacles){const r=element.getBoundingClientRect();if(r.width>0&&r.height>0)visible.push({x:r.left,y:r.top,width:r.width,height:r.height});}
      const abilities=this.abilityBar.getBoundingClientRect();
      const safe=parent.getBoundingClientRect();
      this.soldierIndicatorLayout.left=safe.left+20;
      this.soldierIndicatorLayout.right=safe.right-20;
      // The panel sits in a corner, so it is an obstacle rather than a band across the screen.
      this.soldierIndicatorLayout.top=safe.top+20;
      this.soldierIndicatorLayout.bottom=Math.min(safe.bottom-20,abilities.height?abilities.top-20:Infinity);
      this.soldierIndicatorLayout.obstacles=visible;
    };
    if(typeof ResizeObserver!=="undefined"){
      const observer=new ResizeObserver(refresh);
      for(const element of [parent,...obstacles])observer.observe(element);
    }
    requestAnimationFrame(refresh);
    window.addEventListener("resize",()=>requestAnimationFrame(refresh));
  }

  private setField(key: string, value: string): void {
    if (this.lastFieldText[key] === value) return;
    this.lastFieldText[key] = value;
    this.fields[key].textContent = value;
  }

  /**
   * Infiltrate: the meter shows how close the Blight wall is behind the squad
   * and how fast it is coming. There is no portal, so the launch button hides.
   */
  private updateWallMeter(game: Game): void {
    this.launchBtn.classList.add("hidden");
    const inf = game.infiltrate!;
    const cs = game.world.cellSize;
    let back = Infinity;
    for (const s of game.soldiers) if (s.alive) back = Math.min(back, inf.along(s.x, s.y) / cs);
    const gap = Number.isFinite(back) ? Math.max(0, back - inf.meanFront()) : 0;
    const danger = Math.max(0, Math.min(1, 1 - gap / 30));
    const grace = Math.max(0, game.stats.blightGraceSeconds - game.runStats.time);
    const fillW = `${(danger * 100).toFixed(1)}%`;
    if (fillW !== this.lastGrowthFill) { this.growthFillEl.style.width = fillW; this.lastGrowthFill = fillW; }
    if (this.lastGrowthSurge !== "0%") { this.growthSurgeEl.style.width = "0%"; this.lastGrowthSurge = "0%"; }
    let stageClass = "stage-creeping", stageLabel = `WALL ${Math.round(gap)}m BEHIND`;
    if (grace > 0) { stageClass = "stage-dormant"; stageLabel = `GRACE ${grace.toFixed(0)}S`; }
    else if (danger > 0.8) { stageClass = "stage-critical"; stageLabel = "WALL CLOSING IN!"; }
    else if (danger > 0.5) stageClass = "stage-surging";
    const rateText = `${game.wallSpeed.toFixed(1)} /S`;
    if (rateText !== this.lastGrowthRate) { this.growthRateEl.textContent = rateText; this.lastGrowthRate = rateText; }
    const growthClass = `growth-meter ${stageClass}`;
    if (growthClass !== this.lastGrowthClass) {
      this.growthMeterEl.className = growthClass;
      this.lastGrowthClass = growthClass;
    }
    if (stageLabel !== this.lastGrowthStage) { this.growthStageEl.textContent = stageLabel; this.lastGrowthStage = stageLabel; }
  }

  /** Escape: the Blight growth-rate meter, filling toward OVERDRIVE. */
  private updateGrowthMeter(game: Game): void {
    const s = game.runStats;

    // Dramatic Growth Rate meter update. It fills toward OVERDRIVE, then empties
    // and refills with the walls' own replication rate under a surge effect.
    const rate = game.growthRate;
    const graceRem = game.growth.graceRemaining(s.time);
    const overdrive = game.growth.overdrive;
    const logNorm = (v: number, max: number): number =>
      v <= 0 ? 0 : Math.min(1, Math.log(1 + v * 1.8) / Math.log(1 + max * 1.8));
    const norm = overdrive ? logNorm(game.growth.wallRate, GROWTH.maxRate) : logNorm(rate, GROWTH.overdriveRate);
    const fillW = `${(norm * 100).toFixed(1)}%`;
    const surgeW = overdrive ? fillW : "0%";
    if (fillW !== this.lastGrowthFill) { this.growthFillEl.style.width = fillW; this.lastGrowthFill = fillW; }
    if (surgeW !== this.lastGrowthSurge) { this.growthSurgeEl.style.width = surgeW; this.lastGrowthSurge = surgeW; }

    let stageClass = "stage-dormant";
    let stageLabel = "DORMANT";
    let rateText = "0.0 /S";
    if (overdrive) {
      stageClass = "stage-overdrive";
      stageLabel = "OVERDRIVE!!!";
      rateText = `WALLS ${game.growth.wallRate.toFixed(1)} /S`;
    } else if (rate <= 0) {
      stageClass = "stage-dormant";
      stageLabel = graceRem > 0 ? `GRACE ${graceRem.toFixed(0)}S` : "DORMANT";
      rateText = "0.0 /S";
    } else if (rate < 3) {
      stageClass = "stage-creeping";
      stageLabel = "CREEPING";
      rateText = `${rate.toFixed(1)} /S`;
    } else if (rate < 18) {
      stageClass = "stage-surging";
      stageLabel = "SURGING!";
      rateText = `${rate.toFixed(1)} /S`;
    } else {
      stageClass = "stage-critical";
      stageLabel = "CRITICAL!!";
      rateText = `${rate.toFixed(1)} /S`;
    }
    if (rateText !== this.lastGrowthRate) { this.growthRateEl.textContent = rateText; this.lastGrowthRate = rateText; }
    if (overdrive && !this.wasOverdrive) {
      // Restart the burst animation each time overdrive begins.
      this.growthMeterEl.classList.remove("od-burst");
      void this.growthMeterEl.offsetWidth;
      this.lastGrowthClass = "";
    }
    this.wasOverdrive = overdrive;
    const growthClass = `growth-meter ${stageClass}${overdrive ? " od-burst" : ""}`;
    if (growthClass !== this.lastGrowthClass) {
      this.growthMeterEl.className = growthClass;
      this.lastGrowthClass = growthClass;
    }
    if (stageLabel !== this.lastGrowthStage) { this.growthStageEl.textContent = stageLabel; this.lastGrowthStage = stageLabel; }
  }

  update(game: Game, now: number, force = false): void {
    if (!force && now - this.lastUpdate < 80) return;
    this.lastUpdate = now;
    this.deploymentGuide.classList.toggle("hidden", !game.canPlaceSoldier() || !!game.infiltrate);
    const s = game.runStats;
    let alive = 0;
    for (let i = 0; i < game.soldiers.length; i++) if (game.soldiers[i].alive) alive++;
    this.setField("time", fmtTime(s.time));
    const showSpeedrun = game.save.data.speedrun.enabled;
    this.boxes.speedrun.classList.toggle("hidden", !showSpeedrun);
    if (showSpeedrun) this.setField("speedrun", formatSpeedrunTime(game.save.data.speedrun.elapsedMs));
    this.setField("pixels", s.pixelsDestroyed.toLocaleString());
    this.setField("currency", s.currency.toLocaleString());

    const totalCrystals = game.crystals + s.crystals;
    const focus = game.getCommander();
    const wx = focus?.x ?? game.world.roomCenterX, wy = focus?.y ?? game.world.roomCenterY;
    const tierHere = game.world.fillTierAt(Math.floor(wx / game.world.cellSize), Math.floor(wy / game.world.cellSize));
    this.setField("area", game.infiltrate ? `INFILTRATE · Z${tierHere}` : `W${game.labDef.id} · Z${tierHere}`);
    const showCrystals = totalCrystals > 0 || s.maxDepth >= TERRAIN.zone2Depth || game.bests.depth >= TERRAIN.zone2Depth;
    this.boxes.crystals.classList.toggle("hidden", !showCrystals);
    if (showCrystals) this.setField("crystals", `${s.crystals} (${game.crystals})`);

    const showGreen = game.greenCrystals + s.greenCrystals > 0 || s.maxDepth >= TERRAIN.zone3Depth || game.bests.depth >= TERRAIN.zone3Depth;
    this.boxes.greenCrystals.classList.toggle("hidden", !showGreen);
    if (showGreen) this.setField("greenCrystals", `${s.greenCrystals} (${game.greenCrystals})`);
    const showEssence = game.essence + s.essence > 0;
    this.boxes.essence.classList.toggle("hidden", !showEssence);
    if (showEssence) this.setField("essence", `${s.essence} (${game.essence})`);
    const showBiomass = game.biomass + s.biomass > 0;
    this.boxes.biomass.classList.toggle("hidden", !showBiomass);
    if (showBiomass) this.setField("biomass", `${s.biomass} (${game.biomass})`);
    const showExotic = game.save.data.exoticMatter !== 0;
    this.boxes.exotic.classList.toggle("hidden", !showExotic);
    if (showExotic) this.setField("exotic", String(game.save.data.exoticMatter));

    this.setField("bank", game.bank.toLocaleString());
    this.setField("depth", `${s.maxDepth}`);
    const inf = game.infiltrate;
    this.boxes.milestone.classList.toggle("hidden", !inf);
    if (inf) {
      const next = nextInfiltrateMilestone(inf.leadDistance, game.save.data.infiltrateClaims);
      const access = next && INFILTRATE_CHECKPOINTS.find((cp) => cp.id === next.id);
      const cells = next ? `${Math.ceil(next.distance - inf.leadDistance)} CELLS` : "—";
      this.setField("milestone", access ? `T${access.tier} DOOR · ${cells}` : cells);
    }
    this.setField("soldiers", `${alive} / +${game.reserves}`);

    const hideGrowth = game.labDef.framework && !game.infiltrate;
    const growthDisplay = hideGrowth ? "none" : "";
    if (this.growthMeterEl.style.display !== growthDisplay) this.growthMeterEl.style.display = growthDisplay;
    if (game.infiltrate) this.updateWallMeter(game);
    else if (!game.labDef.framework) this.updateGrowthMeter(game);

    // Reserve launch button on the right side.
    if (game.reserves > 0 && game.canDeploy && !game.runOver && !game.infiltrate) {
      this.launchBtn.classList.remove("hidden");
      const countText = `${game.reserves}`;
      if (countText !== this.lastLaunchCount) {
        this.launchCountEl.textContent = countText;
        this.lastLaunchCount = countText;
      }
    } else {
      this.launchBtn.classList.add("hidden");
    }

    this.followBtn.classList.toggle("active", game.camera.following);
    // Infiltrate has no manual movement, formations or free camera (yet).
    this.tacticalBar.classList.toggle("hidden", !!game.infiltrate);
    this.followBtn.classList.toggle("hidden", !!game.infiltrate);

    this.autoMoveCheck.checked = game.autoMove;
    const hasLine = game.upgrades.levelOf("formation_line") > 0;
    const hasTriangle = game.upgrades.levelOf("formation_triangle") > 0;
    this.lineBtn.classList.toggle("hidden", !hasLine);
    this.triangleBtn.classList.toggle("hidden", !hasTriangle);
    this.lineBtn.classList.toggle("active", game.activeFormation === "line");
    this.triangleBtn.classList.toggle("active", game.activeFormation === "triangle");

    const st = game.stats;
    let statsHtml =
      `<div><b>SPD</b> ${st.speed.toFixed(0)}</div>` +
      `<div><b>ROF</b> ${st.fireRate.toFixed(2)}/s</div>` +
      `<div><b>DMG</b> ${damageRange(st.damage)}</div>` +
      `<div><b>DROP</b> ${(st.dropChance * 100).toFixed(0)}%</div>` +
      `<div><b>MAG</b> ${st.magnetRange.toFixed(0)}</div>` +
      `<div><b>MAX</b> ${st.maxSoldiers}</div>`;

    const grenadier = game.soldiers.find((x) => x.alive && x.secondary === "grenade");
    if (grenadier) {
      const rate = (grenadier.mods?.energyPerBlock ?? 0.1).toFixed(1);
      statsHtml += `<div class="hp-wide hp-nade"><b>NADE</b> ${grenadier.secondaryEnergy.toFixed(1)}/${st.grenadeBlocksRequired} (+${rate}/b)</div>`;
    }
    const turretier = game.soldiers.find((x) => x.alive && x.secondary === "turret");
    if (turretier) {
      const rate = (turretier.mods?.energyPerBlock ?? 0.1).toFixed(1);
      statsHtml += `<div class="hp-wide hp-turret"><b>TURRET</b> ${turretier.secondaryEnergy.toFixed(1)}/${st.turretEnergyRequired} (+${rate}/b)</div>`;
    }
    if (statsHtml !== this.lastStatsHtml) {
      this.statsEl.innerHTML = statsHtml;
      this.lastStatsHtml = statsHtml;
    }

    // Ability buttons at the bottom of the screen
    const equipped = game.soldiers.filter((x) => x.alive && x.secondary);
    if (equipped.length === 0 || game.runOver) {
      this.abilityBar.classList.add("hidden");
    } else {
      this.abilityBar.classList.remove("hidden");
      const currentIds = new Set(equipped.map((x) => x.id));

      for (const [id, entry] of this.abilityBtns) {
        if (!currentIds.has(id)) {
          entry.btn.remove();
          this.abilityBtns.delete(id);
        }
      }

      for (const soldier of equipped) {
        const req = game.getSecondaryEnergyRequired(soldier.secondary);
        let entry = this.abilityBtns.get(soldier.id);
        if (!entry) {
          const btn = document.createElement("button");
          btn.className = "hud-ability-btn";
          btn.dataset.soldierId = String(soldier.id);
          btn.innerHTML = `
            <svg class="ability-outline-svg" viewBox="0 0 48 48">
              <path class="ability-outline-bg" d="M 24 1 L 39 1 L 47 9 L 47 39 L 39 47 L 9 47 L 1 39 L 1 9 L 9 1 Z" />
              <path class="ability-outline-fg" d="M 24 1 L 39 1 L 47 9 L 47 39 L 39 47 L 9 47 L 1 39 L 1 9 L 9 1 Z" />
            </svg>
            <div class="ability-icon-wrap">${sprite(soldier.secondary!, { color: UI_COLORS.crystal, scale: 2 })}</div>
            <div class="ability-badge">S${soldier.slotIndex + 1}</div>
            <div class="ability-val"></div>
          `;
          btn.addEventListener("click", () => {
            game.activateSecondary(soldier);
            this.update(game, performance.now(), true);
          });
          this.abilityBar.append(btn);
          const fgPath = btn.querySelector(".ability-outline-fg") as SVGPathElement | null;
          if (fgPath) fgPath.style.strokeDasharray = "165.25";
          entry = {
            btn,
            fgPath,
            valEl: btn.querySelector(".ability-val") as HTMLElement | null,
            lastOffset: "",
            lastVal: "",
            lastTitle: "",
          };
          this.abilityBtns.set(soldier.id, entry);
        }

        const pct = Math.max(0, Math.min(1, soldier.secondaryEnergy / req));
        const isReady = pct >= 1;
        entry.btn.classList.toggle("ready", isReady);
        entry.btn.classList.toggle("not-ready", !isReady);
        const title = isReady
          ? `Secondary Ready: Tap to activate (Hotkey: G)`
          : `Secondary Charging: ${soldier.secondaryEnergy.toFixed(1)} / ${req} Energy`;
        if (title !== entry.lastTitle) {
          entry.btn.title = title;
          entry.lastTitle = title;
        }

        if (entry.fgPath) {
          const offset = `${(165.25 * (1 - pct)).toFixed(2)}`;
          if (offset !== entry.lastOffset) {
            entry.fgPath.style.strokeDashoffset = offset;
            entry.lastOffset = offset;
          }
        }
        if (entry.valEl) {
          const val = isReady ? "READY" : `${Math.floor(soldier.secondaryEnergy)}/${req}`;
          if (val !== entry.lastVal) {
            entry.valEl.textContent = val;
            entry.lastVal = val;
          }
        }
      }
    }
  }
}
