/**
 * Three.js presentation for a CombatState. Read-only towards core:
 * - builds the arena/units from plain state data,
 * - reports tile clicks to the caller (which dispatches through stepCombat),
 * - plays UNIT_MOVED events as little hopping toy figurines.
 * No combat rules live here.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { isAlive, type CombatEvent, type CombatState, type Position, type SurfaceKind, type Unit, type UnitId } from "../core/types.js";

const TILE_TOP = 0.24;
const STEP_SECONDS = 0.17;

const SURFACE_STYLE: Record<Exclude<SurfaceKind, "none">, { color: number; emissive: number; emissiveIntensity: number; opacity: number }> = {
  fire: { color: 0xf4842c, emissive: 0xff6a00, emissiveIntensity: 0.85, opacity: 0.92 },
  ice: { color: 0x8fdcf2, emissive: 0x3fb6dd, emissiveIntensity: 0.35, opacity: 0.82 },
  fel: { color: 0xa04de0, emissive: 0x7b2bd6, emissiveIntensity: 0.7, opacity: 0.9 },
};

const TEAM_STYLE = {
  player: { body: 0x4f7dd1, accent: 0xffd166, trim: 0x3a5fa8 },
  enemy: { body: 0x6aa84f, accent: 0xd1604f, trim: 0x4c7a38 },
  neutral: { body: 0x9a958c, accent: 0xcac2b2, trim: 0x787268 },
} as const;

type MoveEvent = Extract<CombatEvent, { type: "UNIT_MOVED" }>;
type AbilityUsedEvent = Extract<CombatEvent, { type: "ABILITY_USED" }>;
type DamageEvent = Extract<CombatEvent, { type: "DAMAGE_DEALT" }>;
type HealEvent = Extract<CombatEvent, { type: "UNIT_HEALED" }>;
type ThreatEvent = Extract<CombatEvent, { type: "THREAT_GENERATED" }>;
type SurfaceEvent = Extract<CombatEvent, { type: "SURFACE_APPLIED" }>;
type SurfaceTriggeredEvent = Extract<CombatEvent, { type: "SURFACE_TRIGGERED" }>;
type StatusAppliedEvent = Extract<CombatEvent, { type: "STATUS_APPLIED" }>;
type StatusTickedEvent = Extract<CombatEvent, { type: "STATUS_TICKED" }>;

const STATUS_COLORS: Record<string, number> = {
  shield: 0x57c8ff,
  burning: 0xff7b2c,
  stun: 0xffd93c,
  regen: 0x7fe08a,
};

interface UnitVisual {
  overhead: THREE.Group;
  hpFill: THREE.Mesh;
  dots: THREE.Mesh[];
}

interface GolemModel {
  readonly mixer: THREE.AnimationMixer;
  readonly actions: ReadonlyMap<string, THREE.AnimationAction>;
}

/** Articulated figurine rig: pivots animated by idle/run/attack/hit code. */
interface UnitRig {
  readonly hips: THREE.Group;
  readonly head: THREE.Group;
  readonly armL: THREE.Group;
  readonly armR: THREE.Group;
  readonly legL: THREE.Group;
  readonly legR: THREE.Group;
  readonly weaponArm: THREE.Group;
  readonly armLBase: number;
  readonly armRBase: number;
  readonly phase: number;
  busyUntil: number;
}
type DeathEvent = Extract<CombatEvent, { type: "UNIT_DIED" }>;

interface Tween {
  update(dt: number): boolean; // true = finished
}

function mat(color: number, opts: Partial<THREE.MeshStandardMaterialParameters> = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.0, ...opts });
}

export type FloatKind = "dmg" | "heal" | "shield" | "stun" | "taunt" | "dot" | "info";

let floatStylesInjected = false;
function ensureFloatStyles(): void {
  if (floatStylesInjected) return;
  floatStylesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
    .float-layer { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 5; }
    .float-text {
      position: absolute; transform: translate(-50%, -50%);
      font-family: "Segoe UI", system-ui, sans-serif; font-weight: 900;
      text-shadow: 0 2px 0 rgba(0,0,0,0.55), 0 0 10px rgba(0,0,0,0.35);
      animation: float-rise 0.95s ease-out forwards; white-space: nowrap;
    }
    .float-text.ft-dmg { color: #ff7a5c; font-size: 21px; }
    .float-text.ft-dot { color: #ffb37a; font-size: 16px; }
    .float-text.ft-heal { color: #8fe88f; font-size: 19px; }
    .float-text.ft-shield { color: #8fd3ff; font-size: 15px; }
    .float-text.ft-stun { color: #ffe27a; font-size: 16px; }
    .float-text.ft-taunt { color: #ffd98a; font-size: 14px; }
    .float-text.ft-info { color: #eadfc4; font-size: 13px; }
    @keyframes float-rise {
      0% { opacity: 0; transform: translate(-50%, -30%) scale(0.7); }
      18% { opacity: 1; transform: translate(-50%, -60%) scale(1.15); }
      100% { opacity: 0; transform: translate(-50%, -190%) scale(1); }
    }`;
  document.head.append(style);
}

export class BattleScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly container: HTMLElement;
  private readonly unitMeshes = new Map<UnitId, THREE.Group>();
  private readonly unitVisuals = new Map<UnitId, UnitVisual>();
  private readonly unitRigs = new Map<UnitId, UnitRig>();
  private readonly golemModels = new Map<UnitId, GolemModel>();
  private static golemLoadPromise: Promise<GLTF> | null = null;
  private readonly clickables: THREE.Object3D[] = [];
  private readonly surfaceMats: { mat: THREE.MeshStandardMaterial; base: number; phase: number }[] = [];
  private readonly tweens = new Set<Tween>();
  private readonly clock = new THREE.Clock();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly hoverBox: THREE.Group;
  private readonly hoverUnitRing: THREE.Mesh;
  private hoveredUnitId: UnitId | null = null;
  private speedMultiplier = 1;
  private readonly hoverFillMat = new THREE.MeshBasicMaterial({ color: 0xffdf6b, transparent: true, opacity: 0.16, depthWrite: false });
  private readonly hoverEdgeMat = new THREE.MeshBasicMaterial({ color: 0xffdf6b, transparent: true, opacity: 0.95, depthWrite: false });
  private readonly torchFlames: THREE.Mesh[] = [];
  private readonly cameraBasePos = new THREE.Vector3(14, 15.5, 14);
  private readonly cameraTargetPos = new THREE.Vector3(-0.9, 0, 1.3);
  private readonly floatLayer: HTMLDivElement;
  private readonly particles: { mesh: THREE.Mesh; vel: THREE.Vector3; age: number; life: number; size: number; gravity: number; opacity: number }[] = [];
  private readonly projectiles: { group: THREE.Group; core: THREE.Mesh; halo: THREE.Mesh; light: THREE.PointLight }[] = [];
  private readonly rings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }[] = [];
  private readonly activeRing: THREE.Mesh;
  private tileClickHandler: ((pos: Position) => void) | null = null;
  private hoverTileHandler: ((pos: Position | null, clientX: number, clientY: number) => void) | null = null;
  private lastHoverKey: string | null = null;
  private hoverValid: boolean | null = null;
  private boardGroup: THREE.Group | null = null;
  private readonly surfaceGroups = new Map<string, THREE.Group>();
  private readonly surfaceSigs = new Map<string, string>();
  private arenaWidth = 10;
  private arenaHeight = 10;
  private readonly reachablePool: THREE.Group[] = [];
  private readonly targetPool: THREE.Group[] = [];
  private readonly reachableFillMat = new THREE.MeshBasicMaterial({ color: 0x2fd67f, transparent: true, opacity: 0.1, depthWrite: false });
  private readonly reachableEdgeMat = new THREE.MeshBasicMaterial({ color: 0x2fd67f, transparent: true, opacity: 0.95, depthWrite: false });
  private readonly targetValidFillMat = new THREE.MeshBasicMaterial({ color: 0xff9d4d, transparent: true, opacity: 0.18, depthWrite: false });
  private readonly targetValidEdgeMat = new THREE.MeshBasicMaterial({ color: 0xff9d4d, transparent: true, opacity: 0.95, depthWrite: false });
  private readonly targetInvalidFillMat = new THREE.MeshBasicMaterial({ color: 0xe05c4d, transparent: true, opacity: 0.12, depthWrite: false });
  private readonly targetInvalidEdgeMat = new THREE.MeshBasicMaterial({ color: 0xe05c4d, transparent: true, opacity: 0.9, depthWrite: false });
  private inputEnabled = true;
  private raf = 0;
  private disposed = false;
  private readonly viewHeight = 12.6;

  constructor(container: HTMLElement, state: CombatState) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    container.append(this.renderer.domElement);
    ensureFloatStyles();
    this.floatLayer = document.createElement("div");
    this.floatLayer.className = "float-layer";
    container.append(this.floatLayer);

    this.scene.background = BattleScene.makeSkyTexture();
    this.scene.fog = new THREE.Fog(0xd8e8d0, 38, 75);

    const aspect = container.clientWidth / Math.max(1, container.clientHeight);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 120);
    this.fitCamera(aspect);
    // Isometric direction, tilted from above: azimuth 45°, elevation ~44°.
    // Target is offset screen-left a touch so the board clears the HUD panel.
    this.camera.position.copy(this.cameraBasePos);
    this.camera.lookAt(this.cameraTargetPos);

    this.buildLights();
    this.buildArena(state);
    for (const unit of Object.values(state.units)) this.unitMeshes.set(unit.id, this.buildUnit(unit));

    this.hoverBox = BattleScene.makeFrameGroup(this.hoverFillMat, this.hoverEdgeMat);
    this.hoverBox.position.y = TILE_TOP + 0.06;
    this.hoverBox.visible = false;
    this.scene.add(this.hoverBox);

    this.activeRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.44, 0.05, 10, 40),
      mat(0xffcf4d, { emissive: 0xffb020, emissiveIntensity: 0.55, roughness: 0.4 }),
    );
    this.activeRing.rotation.x = Math.PI / 2;
    this.scene.add(this.activeRing);

    this.hoverUnitRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.46, 0.045, 10, 40),
      mat(0xe05c4d, { emissive: 0xc22e1d, emissiveIntensity: 0.8, roughness: 0.4 }),
    );
    this.hoverUnitRing.rotation.x = Math.PI / 2;
    this.hoverUnitRing.visible = false;
    this.scene.add(this.hoverUnitRing);

    this.sync(state);
    this.resize();
    window.addEventListener("resize", this.onResize);
    this.renderer.domElement.addEventListener("pointermove", this.onPointerMove);
    this.renderer.domElement.addEventListener("click", this.onClick);
    this.loop();
  }

  onTileClick(handler: (pos: Position) => void): void {
    this.tileClickHandler = handler;
  }

  /** Notified when the hovered tile changes (null = pointer left the board). */
  onHoverTile(handler: (pos: Position | null, clientX: number, clientY: number) => void): void {
    this.hoverTileHandler = handler;
  }

  /** Red ring under the hovered unit (enemy inspection highlight). */
  setHoveredUnit(unitId: UnitId | null): void {
    this.hoveredUnitId = unitId;
    const mesh = unitId ? this.unitMeshes.get(unitId) : undefined;
    this.hoverUnitRing.visible = Boolean(mesh);
    if (mesh) this.hoverUnitRing.position.set(mesh.position.x, TILE_TOP + 0.06, mesh.position.z);
  }

  /** Quick-select pop for squad portraits. */
  focusUnit(unitId: UnitId): Promise<void> {
    const mesh = this.unitMeshes.get(unitId);
    if (!mesh) return Promise.resolve();
    return this.pulse(mesh, 0.4, 0.22, 0.18);
  }

  /** Scales all tweens/particles (game-speed control). */
  setSpeedMultiplier(multiplier: number): void {
    this.speedMultiplier = Math.max(0.5, Math.min(4, multiplier));
  }

  /** Tint the hover frame green/red once the caller dry-runs an ability on it. */
  setHoverValid(valid: boolean | null): void {
    this.hoverValid = valid;
    const color = valid === null ? 0xffdf6b : valid ? 0x7fe08a : 0xe05c4d;
    this.hoverEdgeMat.color.setHex(color);
    this.hoverFillMat.color.setHex(color);
  }

  /** Highlight tiles the caller computed as reachable (rules live in core/main, not here). */
  setReachableTiles(positions: readonly Position[] | null): void {
    const list = positions ?? [];
    list.forEach((pos, i) => {
      const frame = this.poolFrame(this.reachablePool, i);
      BattleScene.applyFrameMats(frame, this.reachableFillMat, this.reachableEdgeMat);
      const w = this.gridToWorld(pos);
      frame.position.set(w.x, TILE_TOP + 0.09, w.z);
      frame.visible = true;
    });
    for (let i = list.length; i < this.reachablePool.length; i++) {
      const frame = this.reachablePool[i];
      if (frame) frame.visible = false;
    }
  }

  /** Manhattan-diamond preview around a hovered target. Radius 0 = single tile. */
  setTargetPreview(center: Position | null, radius: number, valid: boolean): void {
    if (!center) {
      for (const mesh of this.targetPool) mesh.visible = false;
      this.setHoverValid(null);
      return;
    }
    const fillMat = valid ? this.targetValidFillMat : this.targetInvalidFillMat;
    const edgeMat = valid ? this.targetValidEdgeMat : this.targetInvalidEdgeMat;
    let i = 0;
    for (let y = 0; y < this.arenaHeight; y++) {
      for (let x = 0; x < this.arenaWidth; x++) {
        if (Math.abs(x - center.x) + Math.abs(y - center.y) > radius) continue;
        const frame = this.poolFrame(this.targetPool, i);
        BattleScene.applyFrameMats(frame, fillMat, edgeMat);
        const w = this.gridToWorld({ x, y });
        frame.position.set(w.x, TILE_TOP + 0.13, w.z);
        frame.visible = true;
        i++;
      }
    }
    for (let j = i; j < this.targetPool.length; j++) {
      const frame = this.targetPool[j];
      if (frame) frame.visible = false;
    }
    this.setHoverValid(valid);
  }

  private poolFrame(pool: THREE.Group[], index: number): THREE.Group {
    let frame = pool[index];
    if (!frame) {
      frame = BattleScene.makeFrameGroup(this.reachableFillMat, this.reachableEdgeMat);
      pool[index] = frame;
      this.scene.add(frame);
    }
    return frame;
  }

  /** A tile outline: faint fill + four bright edge bars (contour, not a carpet). */
  private static makeFrameGroup(fillMat: THREE.Material, edgeMat: THREE.Material): THREE.Group {
    const group = new THREE.Group();
    const fill = new THREE.Mesh(new RoundedBoxGeometry(0.9, 0.05, 0.9, 2, 0.04), fillMat);
    fill.renderOrder = 2;
    fill.userData.part = "fill";
    group.add(fill);
    const longGeo = new THREE.BoxGeometry(0.92, 0.07, 0.1);
    const shortGeo = new THREE.BoxGeometry(0.1, 0.07, 0.92);
    for (const [geo, x, z] of [
      [longGeo, 0, -0.41], [longGeo, 0, 0.41], [shortGeo, -0.41, 0], [shortGeo, 0.41, 0],
    ] as const) {
      const bar = new THREE.Mesh(geo, edgeMat);
      bar.position.set(x, 0.01, z);
      bar.renderOrder = 3;
      bar.userData.part = "edge";
      group.add(bar);
    }
    return group;
  }

  private static applyFrameMats(frame: THREE.Group, fillMat: THREE.Material, edgeMat: THREE.Material): void {
    frame.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.material = child.userData.part === "fill" ? fillMat : edgeMat;
      }
    });
  }

  /** Vertical canvas gradient sky (dusk slate -> teal horizon) instead of a flat fill. */
  private static makeSkyTexture(): THREE.Texture {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0, "#a8d8f0");
      grad.addColorStop(0.45, "#cfe9d8");
      grad.addColorStop(0.75, "#eef3d0");
      grad.addColorStop(1, "#d9e6b8");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 4, 256);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  setInputEnabled(enabled: boolean): void {
    this.inputEnabled = enabled;
    this.renderer.domElement.style.cursor = enabled ? "pointer" : "default";
    if (!enabled) this.hoverBox.visible = false;
  }

  /** Rebuild surface overlays whose tile surface changed (applied or expired). */
  syncSurfaces(arena: CombatState["arena"]): void {
    for (const row of arena.tiles) {
      for (const tile of row) {
        const k = `${tile.x},${tile.y}`;
        if (this.surfaceSigs.get(k) === tile.surface) continue;
        const old = this.surfaceGroups.get(k);
        if (old) {
          this.boardGroup?.remove(old);
          old.traverse((child) => {
            if (child instanceof THREE.Mesh) child.geometry.dispose();
          });
          this.surfaceGroups.delete(k);
        }
        this.surfaceSigs.set(k, tile.surface);
        if (tile.surface !== "none") this.addSurfaceTile(tile.x, tile.y, tile.surface);
      }
    }
  }

  /** Instantly place every figurine at its logical position. */
  sync(state: CombatState): void {
    this.syncSurfaces(state.arena);
    for (const unit of Object.values(state.units)) {
      let mesh = this.unitMeshes.get(unit.id);
      if (!mesh) {
        mesh = this.buildUnit(unit);
        this.unitMeshes.set(unit.id, mesh);
      }
      const w = this.gridToWorld(unit.pos);
      mesh.position.set(w.x, TILE_TOP, w.z);
      // Fallen units stay on the board, tipped over; the living stand upright.
      mesh.rotation.x = isAlive(unit) ? 0 : -Math.PI / 2;
      const rig = this.unitRigs.get(unit.id);
      if (rig && isAlive(unit)) this.resetRigPose(rig);
      mesh.visible = true;
      mesh.traverse((child) => {
        child.userData.tilePos = { x: unit.pos.x, y: unit.pos.y };
      });
      this.syncOverhead(unit);
    }
    if (this.hoveredUnitId) this.setHoveredUnit(this.hoveredUnitId);
    const activeId = state.activeUnitId;
    const active = activeId ? state.units[activeId] : undefined;
    this.activeRing.visible = Boolean(active && isAlive(active));
    if (active) {
      const w = this.gridToWorld(active.pos);
      this.activeRing.position.set(w.x, TILE_TOP + 0.05, w.z);
    }
  }

  /** Animate a successful move along event.path (which excludes the start tile). */
  playMove(event: MoveEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.unitId);
    if (!mesh || event.path.length === 0) return Promise.resolve();
    const walkedModel = this.playModelClip(event.unitId, ["walk"], 0.12);

    const waypoints = [event.from, ...event.path].map((p) => {
      const w = this.gridToWorld(p);
      return new THREE.Vector3(w.x, TILE_TOP, w.z);
    });
    const total = STEP_SECONDS * (waypoints.length - 1);

    const rig = this.unitRigs.get(event.unitId);
    if (rig) rig.busyUntil = this.clock.elapsedTime + total + 0.1;
    return new Promise<void>((resolve) => {
      let elapsed = 0;
      let prevSeg = 0;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          const seg = Math.min(waypoints.length - 2, Math.floor(elapsed / STEP_SECONDS));
          if (rig) {
            // Run cycle: opposite limb swing + forward lean + bob.
            const swing = Math.sin(elapsed * 13);
            rig.legL.rotation.x = swing * 0.75;
            rig.legR.rotation.x = -swing * 0.75;
            rig.armL.rotation.x = rig.armLBase - swing * 0.5;
            rig.armR.rotation.x = rig.armRBase + swing * 0.5;
            rig.hips.rotation.x = 0.16;
            rig.hips.position.y = 0.3 + Math.abs(Math.sin(elapsed * 13)) * 0.045;
          }
          const a = waypoints[seg];
          const b = waypoints[seg + 1];
          if (!a || !b) return true;
          const local = THREE.MathUtils.clamp((elapsed - seg * STEP_SECONDS) / STEP_SECONDS, 0, 1);
          const eased = local * local * (3 - 2 * local);
          mesh.position.lerpVectors(a, b, eased);
          mesh.position.y = TILE_TOP + Math.sin(local * Math.PI) * 0.22; // toy hop
          const vis = this.unitVisuals.get(event.unitId);
          if (vis) vis.overhead.position.set(mesh.position.x, mesh.position.y + 1.35, mesh.position.z);
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          if (dx !== 0 || dz !== 0) mesh.rotation.y = Math.atan2(dx, dz);
          if (seg > prevSeg) {
            prevSeg = seg;
            const land = waypoints[seg];
            if (land) this.spawnDust(land);
          }
          if (elapsed >= total) {
            const last = waypoints[waypoints.length - 1];
            if (last) {
              mesh.position.copy(last);
              this.spawnDust(last);
            }
            if (rig) this.resetRigPose(rig);
            if (walkedModel) this.playModelClip(event.unitId, ["idle"], 0.15);
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });
  }

  /**
   * Caster turns to the target, then by range:
   * - ranged + elemental-looking ability: a glowing projectile arcs to the target,
   *   impact burst + shockwave ring on arrival;
   * - melee: a quick lunge toward the target and back;
   * - self: a pop.
   */
  async playAbility(event: AbilityUsedEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.unitId);
    if (!mesh) return;
    const from = new THREE.Vector3(mesh.position.x, TILE_TOP, mesh.position.z);
    const toW = this.gridToWorld(event.target);
    const dx = toW.x - from.x;
    const dz = toW.z - from.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.01) mesh.rotation.y = Math.atan2(dx, dz);

    void this.pulse(mesh, 0.28, 0.16, 0.14); // caster pop, overlaps the flight
    if (!this.playModelClip(event.unitId, ["attack"], 0.08)) this.swingWeaponArm(event.unitId);

    const projectileColor = BattleScene.projectileColorFor(event.abilityId);
    if (projectileColor !== null && dist > 1.4) {
      await this.flyProjectile(from, toW, projectileColor, Math.min(2.6, 1.1 + dist * 0.22));
      return;
    }
    if (dist > 0.05 && dist <= 1.6) {
      await this.lunge(mesh, dx / dist, dz / dist);
    }
  }

  /** Weapon-arm swing: raise back, chop forward, settle — plus a hip twist. */
  private swingWeaponArm(unitId: UnitId): void {
    const rig = this.unitRigs.get(unitId);
    if (!rig) return;
    rig.busyUntil = this.clock.elapsedTime + 0.4;
    const arm = rig.weaponArm;
    const base = arm === rig.armL ? rig.armLBase : rig.armRBase;
    let elapsed = 0;
    const tween: Tween = {
      update: (dt: number): boolean => {
        elapsed += dt;
        const t = Math.min(1, elapsed / 0.34);
        // Raise (-2.3) in the first 40%, chop through to +0.7 by 75%, settle.
        const raise = Math.min(1, t / 0.4);
        const chop = t <= 0.4 ? 0 : Math.min(1, (t - 0.4) / 0.35);
        const easedChop = chop * chop * (3 - 2 * chop);
        arm.rotation.x = base - 2.3 * raise * (1 - easedChop) + 0.85 * easedChop;
        rig.hips.rotation.y = Math.sin(t * Math.PI) * 0.28;
        if (t >= 1) {
          arm.rotation.x = base;
          rig.hips.rotation.y = 0;
          return true;
        }
        return false;
      },
    };
    this.tweens.add(tween);
  }

  /** Cosmetic projectile tint by ability id (presentation only). */
  private static projectileColorFor(abilityId: string): number | null {
    if (abilityId.includes("fire")) return 0xff8a2a;
    if (abilityId.includes("fel")) return 0xb46ae8;
    if (abilityId.includes("arcane") || abilityId.includes("bolt")) return 0x6ad9ff;
    if (abilityId.includes("frost") || abilityId.includes("ice")) return 0xaee6ff;
    if (abilityId.includes("rock")) return 0xc2a878;
    return null;
  }

  private async flyProjectile(from: THREE.Vector3, toW: { x: number; z: number }, color: number, ringScale: number): Promise<void> {
    const proj = this.acquireProjectile(color);
    const start = from.clone();
    start.y = TILE_TOP + 0.95;
    const end = new THREE.Vector3(toW.x, TILE_TOP + 0.55, toW.z);
    const dist = start.distanceTo(end);
    const duration = 0.26 + dist * 0.045;
    proj.group.visible = true;
    proj.group.position.copy(start);

    await new Promise<void>((resolve) => {
      let elapsed = 0;
      let trailTimer = 0;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          trailTimer += dt;
          const t = Math.min(1, elapsed / duration);
          proj.group.position.lerpVectors(start, end, t);
          proj.group.position.y += Math.sin(t * Math.PI) * 1.05;
          if (trailTimer > 0.035) {
            trailTimer = 0;
            this.spawnBurst(proj.group.position.clone(), {
              count: 1, color, speed: 0.12, up: 0.1, life: 0.3, size: 0.09, gravity: -0.2, opacity: 0.7,
            });
          }
          if (t >= 1) {
            proj.group.visible = false;
            proj.light.intensity = 0;
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });

    this.spawnBurst(end, { count: 14, color, speed: 1.9, up: 1.6, life: 0.5, size: 0.09, gravity: 2.6, opacity: 0.95 });
    this.spawnRing(end, color, ringScale);
    if (dist >= 3) this.shakeCamera(0.15, 0.06);
  }

  private async lunge(mesh: THREE.Object3D, dirX: number, dirZ: number): Promise<void> {
    const baseX = mesh.position.x;
    const baseZ = mesh.position.z;
    await new Promise<void>((resolve) => {
      let elapsed = 0;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          const t = Math.min(1, elapsed / 0.24);
          const k = Math.sin(t * Math.PI) * 0.24;
          mesh.position.x = baseX + dirX * k;
          mesh.position.z = baseZ + dirZ * k;
          if (t >= 1) {
            mesh.position.x = baseX;
            mesh.position.z = baseZ;
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });
  }

  /**
   * Hit reaction: recoil away from the source + white-red flash + jitter.
   * Strong hits (amount >= 6) add a shockwave ring and a micro camera shake.
   */
  playDamage(event: DamageEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.targetId);
    if (!mesh) return Promise.resolve();
    const baseX = mesh.position.x;
    const baseZ = mesh.position.z;

    let recoilX = 0;
    let recoilZ = 0;
    const source = this.unitMeshes.get(event.sourceId);
    if (source) {
      const dx = baseX - source.position.x;
      const dz = baseZ - source.position.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.01) {
        recoilX = (dx / len) * 0.2;
        recoilZ = (dz / len) * 0.2;
      }
    }

    const hitRig0 = this.unitRigs.get(event.targetId);
    if (hitRig0) hitRig0.busyUntil = this.clock.elapsedTime + 0.35;
    const flashed: { mat: THREE.MeshStandardMaterial; emissive: number; intensity: number }[] = [];
    mesh.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
        const m = child.material;
        flashed.push({ mat: m, emissive: m.emissive.getHex(), intensity: m.emissiveIntensity });
      }
    });

    if (event.amount >= 5) {
      this.spawnRing(new THREE.Vector3(baseX, TILE_TOP + 0.1, baseZ), 0xffa53c, 1.7);
    }
    if (event.amount >= 6) this.shakeCamera(0.16, 0.07);

    return new Promise<void>((resolve) => {
      let elapsed = 0;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          const t = Math.min(1, elapsed / 0.3);
          const decay = 1 - t;
          mesh.position.x = baseX + recoilX * decay + Math.sin(elapsed * 42) * 0.045 * decay;
          mesh.position.z = baseZ + recoilZ * decay + Math.cos(elapsed * 37) * 0.04 * decay;
          const glow = 0.85 * decay;
          for (const f of flashed) {
            f.mat.emissive.setHex(0xff3524);
            f.mat.emissiveIntensity = glow;
          }
          const hitRig = this.unitRigs.get(event.targetId);
          if (hitRig) {
            hitRig.head.rotation.x = -0.45 * decay;
            hitRig.armL.rotation.z = 0.5 * decay;
            hitRig.armR.rotation.z = -0.5 * decay;
          }
          if (t >= 1) {
            mesh.position.x = baseX;
            mesh.position.z = baseZ;
            const doneRig = this.unitRigs.get(event.targetId);
            if (doneRig) {
              doneRig.head.rotation.x = 0;
              doneRig.armL.rotation.z = 0;
              doneRig.armR.rotation.z = 0;
            }
            for (const f of flashed) {
              f.mat.emissive.setHex(f.emissive);
              f.mat.emissiveIntensity = f.intensity;
            }
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });
  }

  playHeal(event: HealEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.targetId);
    if (!mesh) return Promise.resolve();
    return this.pulse(mesh, 0.34, 0.2, 0.12);
  }

  /** Surface hit the unit: shake for fire/fel damage, a small slip-pop for ice. */
  playSurfaceTriggered(event: SurfaceTriggeredEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.unitId);
    if (!mesh) return Promise.resolve();
    return event.damageDealt > 0
      ? this.shake(mesh, 0.3)
      : this.pulse(mesh, 0.22, 0.08, 0.05);
  }

  playStatusApplied(event: StatusAppliedEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.targetId);
    if (!mesh) return Promise.resolve();
    return this.pulse(mesh, 0.25, 0.1, 0.1);
  }

  playStatusTicked(event: StatusTickedEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.unitId);
    if (!mesh) return Promise.resolve();
    return event.effect === "damage" ? this.shake(mesh, 0.3) : this.pulse(mesh, 0.3, 0.14, 0.1);
  }

  playThreat(event: ThreatEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.targetId);
    if (!mesh) return Promise.resolve();
    return this.pulse(mesh, 0.2, 0.1, 0);
  }

  /** Pop the surface group in (caller syncs surfaces from state first). */
  playSurfaceApplied(event: SurfaceEvent): Promise<void> {
    const group = this.surfaceGroups.get(`${event.position.x},${event.position.y}`);
    if (!group) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let elapsed = 0;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          const t = Math.min(1, elapsed / 0.3);
          const s = 0.55 + 0.45 * (1 - (1 - t) * (1 - t));
          group.scale.set(s, 1, s);
          if (t >= 1) {
            group.scale.set(1, 1, 1);
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });
  }

  /** Tip the figurine over with a burst of debris; sync() keeps it fallen. */
  playDeath(event: DeathEvent): Promise<void> {
    const mesh = this.unitMeshes.get(event.unitId);
    if (!mesh) return Promise.resolve();
    this.spawnBurst(
      new THREE.Vector3(mesh.position.x, TILE_TOP + 0.6, mesh.position.z),
      { count: 16, color: 0xe8e2d0, speed: 1.5, up: 2.2, life: 0.6, size: 0.1, gravity: 2.8, opacity: 0.95 },
    );
    return new Promise<void>((resolve) => {
      let elapsed = 0;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          const t = Math.min(1, elapsed / 0.45);
          mesh.rotation.x = -Math.PI / 2 * t * t;
          if (t >= 1) {
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });
  }

  private pulse(mesh: THREE.Object3D, duration: number, hop: number, grow: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let elapsed = 0;
      const baseY = mesh.position.y;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          const t = Math.min(1, elapsed / duration);
          const wave = Math.sin(t * Math.PI);
          mesh.position.y = baseY + wave * hop;
          const s = 1 + wave * grow;
          mesh.scale.set(s, s, s);
          if (t >= 1) {
            mesh.position.y = baseY;
            mesh.scale.set(1, 1, 1);
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });
  }

  private shake(mesh: THREE.Object3D, duration: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let elapsed = 0;
      const baseX = mesh.position.x;
      const baseZ = mesh.position.z;
      const tween: Tween = {
        update: (dt: number): boolean => {
          elapsed += dt;
          const t = Math.min(1, elapsed / duration);
          const decay = 1 - t;
          mesh.position.x = baseX + Math.sin(elapsed * 42) * 0.06 * decay;
          mesh.position.z = baseZ + Math.cos(elapsed * 37) * 0.05 * decay;
          if (t >= 1) {
            mesh.position.x = baseX;
            mesh.position.z = baseZ;
            resolve();
            return true;
          }
          return false;
        },
      };
      this.tweens.add(tween);
    });
  }

  // -------------------------------------------------------------------------
  // Juice helpers: particles, projectiles, shockwaves, camera shake, floats
  // -------------------------------------------------------------------------

  private spawnDust(at: THREE.Vector3): void {
    this.spawnBurst(at.clone().setY(TILE_TOP + 0.06), {
      count: 3, color: 0xd8c9a3, speed: 0.4, up: 0.45, life: 0.45, size: 0.11, gravity: -0.15, opacity: 0.5,
    });
  }

  private spawnBurst(
    origin: THREE.Vector3,
    opts: { count: number; color: number; speed: number; up: number; life: number; size: number; gravity: number; opacity: number },
  ): void {
    for (let i = 0; i < opts.count; i++) {
      let p = this.particles.find((x) => x.age >= x.life);
      if (!p) {
        const m = new THREE.Mesh(
          new THREE.SphereGeometry(1, 10, 8),
          new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }),
        );
        m.renderOrder = 4;
        this.scene.add(m);
        p = { mesh: m, vel: new THREE.Vector3(), age: 1, life: 0, size: 0.1, gravity: 0, opacity: 1 };
        this.particles.push(p);
      }
      const angle = Math.random() * Math.PI * 2;
      const speed = opts.speed * (0.35 + Math.random() * 0.75);
      p.vel.set(Math.cos(angle) * speed, opts.up * (0.4 + Math.random() * 0.8), Math.sin(angle) * speed);
      p.mesh.position.copy(origin);
      p.mesh.position.x += (Math.random() - 0.5) * 0.15;
      p.mesh.position.z += (Math.random() - 0.5) * 0.15;
      p.age = 0;
      p.life = opts.life * (0.7 + Math.random() * 0.6);
      p.size = opts.size * (0.7 + Math.random() * 0.7);
      p.gravity = opts.gravity;
      p.opacity = opts.opacity;
      const m = p.mesh.material as THREE.MeshBasicMaterial;
      m.color.setHex(opts.color);
      m.opacity = opts.opacity;
      p.mesh.scale.setScalar(p.size);
      p.mesh.visible = true;
    }
  }

  private updateParticles(dt: number): void {
    for (const p of this.particles) {
      if (p.age >= p.life) {
        if (p.mesh.visible) p.mesh.visible = false;
        continue;
      }
      p.age += dt;
      const t = Math.min(1, p.age / p.life);
      p.vel.y -= p.gravity * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - 1.6 * dt));
      p.mesh.position.addScaledVector(p.vel, dt);
      const s = p.size * (1 - t * 0.55);
      p.mesh.scale.setScalar(Math.max(0.001, s));
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = p.opacity * (1 - t);
    }
  }

  private acquireProjectile(color: number): { group: THREE.Group; core: THREE.Mesh; halo: THREE.Mesh; light: THREE.PointLight } {
    let proj = this.projectiles.find((x) => !x.group.visible);
    if (!proj) {
      const group = new THREE.Group();
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), new THREE.MeshBasicMaterial({ color }));
      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 14, 10),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false }),
      );
      const light = new THREE.PointLight(color, 6, 7, 2);
      group.add(core, halo, light);
      group.visible = false;
      this.scene.add(group);
      proj = { group, core, halo, light };
      this.projectiles.push(proj);
    }
    (proj.core.material as THREE.MeshBasicMaterial).color.setHex(color);
    (proj.halo.material as THREE.MeshBasicMaterial).color.setHex(color);
    proj.light.color.setHex(color);
    proj.light.intensity = 6;
    return proj;
  }

  private spawnRing(at: THREE.Vector3, color: number, maxScale: number): void {
    let ring = this.rings.find((r) => !r.mesh.visible);
    if (!ring) {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
      const mesh = new THREE.Mesh(new THREE.RingGeometry(0.82, 1.0, 40), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.scene.add(mesh);
      ring = { mesh, mat };
      this.rings.push(ring);
    }
    const m = ring.mesh;
    const material = ring.mat;
    material.color.setHex(color);
    m.position.set(at.x, TILE_TOP + 0.07, at.z);
    m.visible = true;
    let elapsed = 0;
    const tween: Tween = {
      update: (dt: number): boolean => {
        elapsed += dt;
        const t = Math.min(1, elapsed / 0.4);
        const eased = 1 - (1 - t) * (1 - t);
        const s = 0.3 + eased * (maxScale - 0.3);
        m.scale.set(s, s, s);
        material.opacity = 0.85 * (1 - t);
        if (t >= 1) {
          m.visible = false;
          return true;
        }
        return false;
      },
    };
    this.tweens.add(tween);
  }

  /** Micro camera shake (120-180 ms), always restoring the exact base pose. */
  private shakeCamera(duration = 0.15, amp = 0.06): void {
    let elapsed = 0;
    const tween: Tween = {
      update: (dt: number): boolean => {
        elapsed += dt;
        const t = Math.min(1, elapsed / duration);
        const decay = 1 - t;
        this.camera.position.set(
          this.cameraBasePos.x + Math.sin(elapsed * 71) * amp * decay,
          this.cameraBasePos.y + Math.cos(elapsed * 83) * amp * 0.7 * decay,
          this.cameraBasePos.z + Math.sin(elapsed * 59) * amp * decay,
        );
        this.camera.lookAt(this.cameraTargetPos);
        if (t >= 1) {
          this.camera.position.copy(this.cameraBasePos);
          this.camera.lookAt(this.cameraTargetPos);
          return true;
        }
        return false;
      },
    };
    this.tweens.add(tween);
  }

  /** Floating combat text over a unit (rise + fade, CSS-driven). */
  floatOnUnit(unitId: UnitId, text: string, kind: FloatKind): void {
    const mesh = this.unitMeshes.get(unitId);
    if (!mesh) return;
    this.spawnFloat(new THREE.Vector3(mesh.position.x, TILE_TOP + 1.55, mesh.position.z), text, kind);
  }

  private spawnFloat(world: THREE.Vector3, text: string, kind: FloatKind): void {
    const v = world.clone().project(this.camera);
    if (v.z > 1) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const el = document.createElement("div");
    el.className = `float-text ft-${kind}`;
    el.textContent = text;
    el.style.left = `${((v.x * 0.5 + 0.5) * w).toFixed(1)}px`;
    el.style.top = `${((-v.y * 0.5 + 0.5) * h).toFixed(1)}px`;
    this.floatLayer.append(el);
    window.setTimeout(() => el.remove(), 1000);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.onResize);
    this.renderer.domElement.removeEventListener("pointermove", this.onPointerMove);
    this.renderer.domElement.removeEventListener("click", this.onClick);
    this.scene.traverse((child) => {
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.floatLayer.remove();
  }

  // -------------------------------------------------------------------------

  private fitCamera(aspect: number): void {
    // Fit the whole diamond board: width is the constraint on narrow screens.
    const h = Math.max(this.viewHeight + 2.2, 21.5 / Math.max(0.6, aspect)) / 2;
    this.camera.left = -h * aspect;
    this.camera.right = h * aspect;
    this.camera.top = h;
    this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
  }

  private onResize = (): void => this.resize();

  private resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.fitCamera(w / Math.max(1, h));
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta()) * this.speedMultiplier;
    const t = this.clock.elapsedTime;

    for (const tween of [...this.tweens]) {
      if (tween.update(dt)) this.tweens.delete(tween);
    }
    this.updateIdleRigs(t);
    for (const model of this.golemModels.values()) model.mixer.update(dt);
    // Gentle life: pulsing active ring and breathing surface glow.
    if (this.activeRing.visible) {
      const s = 1 + Math.sin(t * 3.2) * 0.07;
      this.activeRing.scale.set(s, s, 1);
    }
    for (const s of this.surfaceMats) {
      s.mat.emissiveIntensity = s.base * (1 + 0.22 * Math.sin(t * 2.6 + s.phase));
    }
    // Reachable-frame breathing glow + hover-frame pulse (soft, not a carpet).
    const glow = Math.sin(t * 3.2);
    this.reachableEdgeMat.opacity = 0.8 + glow * 0.18;
    this.reachableFillMat.opacity = 0.09 + glow * 0.035;
    if (this.hoverBox.visible) {
      const s = 1 + Math.sin(t * 7) * 0.03;
      this.hoverBox.scale.set(s, 1, s);
    }
    this.torchFlames.forEach((flame, i) => {
      const f = 1 + Math.sin(t * 9 + i * 1.7) * 0.16;
      flame.scale.set(f, 1 + Math.sin(t * 12 + i * 2.3) * 0.22, f);
    });
    this.updateParticles(dt);
    this.renderer.render(this.scene, this.camera);
  };

  private resetRigPose(rig: UnitRig): void {
    rig.hips.position.y = 0.3;
    rig.hips.rotation.set(0, 0, 0);
    rig.head.rotation.set(0, 0, 0);
    rig.armL.rotation.set(rig.armLBase, 0, 0);
    rig.armR.rotation.set(rig.armRBase, 0, 0);
    rig.legL.rotation.set(0, 0, 0);
    rig.legR.rotation.set(0, 0, 0);
  }

  /** Idle breathing/sway for standing figurines; skipped while an action tween owns the rig. */
  private updateIdleRigs(t: number): void {
    for (const [unitId, rig] of this.unitRigs) {
      if (t < rig.busyUntil) continue;
      const mesh = this.unitMeshes.get(unitId);
      if (!mesh || mesh.rotation.x !== 0) continue; // fallen units rest
      const ph = t * 2.1 + rig.phase;
      rig.hips.position.y = 0.3 + Math.sin(ph * 2) * 0.012;
      rig.hips.rotation.x = Math.sin(ph) * 0.035;
      rig.head.rotation.y = Math.sin(ph * 0.7) * 0.14;
      rig.head.rotation.x = Math.sin(ph * 1.3) * 0.04;
      rig.armL.rotation.x = rig.armLBase + Math.sin(ph) * 0.07;
      rig.armR.rotation.x = rig.armRBase - Math.sin(ph) * 0.07;
      rig.legL.rotation.x = Math.sin(ph) * 0.03;
      rig.legR.rotation.x = -Math.sin(ph) * 0.03;
    }
  }

  private buildLights(): void {
    const hemi = new THREE.HemisphereLight(0xffffff, 0x9dbb8a, 1.0);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffe3b0, 2.2);
    sun.position.set(8, 16, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -10;
    sun.shadow.camera.right = 10;
    sun.shadow.camera.top = 10;
    sun.shadow.camera.bottom = -10;
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 40;
    sun.shadow.bias = -0.0004;
    sun.shadow.radius = 6;
    this.scene.add(sun);

    const fill = new THREE.DirectionalLight(0xbfe0ff, 0.45);
    fill.position.set(-9, 8, -6);
    this.scene.add(fill);
  }

  private gridToWorld(pos: Position): { x: number; z: number } {
    return { x: pos.x - 4.5, z: pos.y - 4.5 };
  }

  /** Stone curb rails just outside the tile field, with ball finials at the corners. */
  private buildBorderRails(board: THREE.Group): void {
    const stone = mat(0x8b98a8, { roughness: 0.9 });
    const stoneTop = mat(0xaab8c8, { roughness: 0.9 });
    const half = 5.22;
    const len = 11.3;
    for (const [x, z, rotY] of [
      [0, -half, 0], [0, half, 0], [-half, 0, Math.PI / 2], [half, 0, Math.PI / 2],
    ] as const) {
      const rail = new THREE.Mesh(new RoundedBoxGeometry(len, 0.16, 0.3, 2, 0.06), stone);
      rail.position.set(x, 0.1, z);
      rail.rotation.y = rotY;
      rail.castShadow = true;
      rail.receiveShadow = true;
      board.add(rail);
      const cap = new THREE.Mesh(new RoundedBoxGeometry(len, 0.07, 0.36, 2, 0.03), stoneTop);
      cap.position.set(x, 0.2, z);
      cap.rotation.y = rotY;
      cap.receiveShadow = true;
      board.add(cap);
    }
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const ball = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), stoneTop);
        ball.position.set(sx * half, 0.24, sz * half);
        ball.castShadow = true;
        board.add(ball);
      }
    }
  }

  /**
   * Decor ring on the lower plinth around the board: torches, columns,
   * rubble, bushes, fel crystals. Deterministic layout (seeded), varied
   * scales. Purely scenic — never added to the clickable set.
   */
  private buildPerimeterDecor(board: THREE.Group): void {
    let seed = 1337;
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const topY = -0.07; // top face of the lower stone plinth
    const ring = 6.35;

    // Corner torches with real point lights (the dusk glow).
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        this.addTorch(board, sx * ring, sz * ring, topY, 1.25, true);
      }
    }

    const slots: { x: number; z: number }[] = [];
    for (let i = -4; i <= 4; i++) {
      if (i === 0) continue;
      const v = i * 1.55;
      slots.push({ x: v, z: -ring }, { x: v, z: ring }, { x: -ring, z: v }, { x: ring, z: v });
    }

    for (const slot of slots) {
      const kind = rand();
      const s = 0.8 + rand() * 0.5;
      if (kind < 0.12) this.addTorch(board, slot.x, slot.z, topY, s, false);
      else if (kind < 0.24) this.addLantern(board, slot.x, slot.z, topY, s);
      else if (kind < 0.42) this.addTree(board, slot.x, slot.z, topY, s, rand);
      else if (kind < 0.58) this.addColumn(board, slot.x, slot.z, topY, s, rand());
      else if (kind < 0.7) this.addCrates(board, slot.x, slot.z, topY, s, rand);
      else if (kind < 0.82) this.addRubble(board, slot.x, slot.z, topY, s, rand);
      else if (kind < 0.94) this.addBush(board, slot.x, slot.z, topY, s, rand);
      else this.addCrystal(board, slot.x, slot.z, topY, s, rand);
    }

    // Inner ring of small bushes on the soil rim, just outside the rails.
    for (let i = -2; i <= 2; i++) {
      if (i === 0) continue;
      const v = i * 2.3;
      this.addBush(board, v, -5.62, 0.03, 0.55, rand);
      this.addBush(board, v, 5.62, 0.03, 0.55, rand);
      this.addBush(board, -5.62, v, 0.03, 0.55, rand);
      this.addBush(board, 5.62, v, 0.03, 0.55, rand);
    }
  }

  private addTree(board: THREE.Group, x: number, z: number, topY: number, s: number, rand: () => number): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.07 * s, 0.11 * s, 0.55 * s, 8), mat(0x7a5230, { roughness: 1 }));
    trunk.position.y = 0.27 * s;
    trunk.castShadow = true;
    g.add(trunk);
    const greens = [0x5d9a45, 0x6fae52, 0x4e8a3d];
    const puffs: readonly (readonly [number, number, number, number])[] = [
      [0, 0.78, 0, 0.34], [-0.22, 0.62, 0.08, 0.24], [0.2, 0.66, -0.1, 0.26],
    ];
    puffs.forEach(([dx, dy, dz, r], i) => {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(r * s, 14, 10), mat(greens[i % greens.length] ?? 0x5d9a45, { roughness: 1 }));
      puff.scale.y = 0.85;
      puff.position.set(dx * s, dy * s, dz * s);
      puff.castShadow = true;
      puff.receiveShadow = true;
      g.add(puff);
    });
    void rand;
    board.add(g);
  }

  private addLantern(board: THREE.Group, x: number, z: number, topY: number, s: number): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const iron = mat(0x3d3d44, { metalness: 0.4, roughness: 0.6 });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.8 * s, 8), iron);
    post.position.y = 0.4 * s;
    post.castShadow = true;
    g.add(post);
    const lamp = new THREE.Mesh(
      new THREE.BoxGeometry(0.17 * s, 0.2 * s, 0.17 * s),
      mat(0xffd98a, { emissive: 0xffb84d, emissiveIntensity: 1.4, roughness: 0.4 }),
    );
    lamp.position.y = 0.92 * s;
    g.add(lamp);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.16 * s, 0.12 * s, 4), iron);
    cap.position.y = 1.08 * s;
    cap.rotation.y = Math.PI / 4;
    cap.castShadow = true;
    g.add(cap);
    this.torchFlames.push(lamp);
    board.add(g);
  }

  private addCrates(board: THREE.Group, x: number, z: number, topY: number, s: number, rand: () => number): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const wood = mat(0xb0824f, { roughness: 0.95 });
    const woodDark = mat(0x8a653c, { roughness: 0.95 });
    const crate1 = new THREE.Mesh(new RoundedBoxGeometry(0.44 * s, 0.4 * s, 0.44 * s, 2, 0.04), wood);
    crate1.position.y = 0.2 * s;
    crate1.rotation.y = rand() * 0.6;
    crate1.castShadow = true;
    crate1.receiveShadow = true;
    g.add(crate1);
    const crate2 = new THREE.Mesh(new RoundedBoxGeometry(0.34 * s, 0.32 * s, 0.34 * s, 2, 0.04), woodDark);
    crate2.position.set(0.14 * s, 0.55 * s, 0.05 * s);
    crate2.rotation.y = rand() * 0.8;
    crate2.castShadow = true;
    g.add(crate2);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * s, 0.19 * s, 0.42 * s, 12), woodDark);
    barrel.position.set(-0.34 * s, 0.21 * s, 0.12 * s);
    barrel.castShadow = true;
    g.add(barrel);
    board.add(g);
  }

  private addTorch(board: THREE.Group, x: number, z: number, topY: number, s: number, withLight: boolean): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.055, 0.85 * s, 8), mat(0x5d4630, { roughness: 0.95 }));
    pole.position.y = 0.42 * s;
    pole.castShadow = true;
    g.add(pole);
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.06, 0.12 * s, 10), mat(0x3d3d44, { metalness: 0.4, roughness: 0.6 }));
    cup.position.y = 0.88 * s;
    g.add(cup);
    const flameOuter = new THREE.Mesh(
      new THREE.ConeGeometry(0.11 * s, 0.34 * s, 10),
      mat(0xff8a2a, { emissive: 0xff7300, emissiveIntensity: 1.6, roughness: 0.5 }),
    );
    flameOuter.position.y = 1.1 * s;
    g.add(flameOuter);
    const flameInner = new THREE.Mesh(
      new THREE.ConeGeometry(0.055 * s, 0.2 * s, 8),
      mat(0xffd98a, { emissive: 0xffc94d, emissiveIntensity: 1.8, roughness: 0.5 }),
    );
    flameInner.position.y = 1.08 * s;
    g.add(flameInner);
    this.torchFlames.push(flameOuter, flameInner);
    if (withLight) {
      const light = new THREE.PointLight(0xff9a3c, 7, 9, 2);
      light.position.y = 1.15 * s;
      g.add(light);
    }
    board.add(g);
  }

  private addColumn(board: THREE.Group, x: number, z: number, topY: number, s: number, broken: number): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const stone = mat(0x9aa5b1, { roughness: 0.9 });
    const baseBox = new THREE.Mesh(new RoundedBoxGeometry(0.36 * s, 0.12 * s, 0.36 * s, 2, 0.04), stone);
    baseBox.position.y = 0.06 * s;
    baseBox.castShadow = true;
    baseBox.receiveShadow = true;
    g.add(baseBox);
    const shaftH = (broken < 0.35 ? 0.45 : 0.95) * s;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.13 * s, 0.15 * s, shaftH, 12), stone);
    shaft.position.y = 0.12 * s + shaftH / 2;
    shaft.castShadow = true;
    g.add(shaft);
    if (broken >= 0.35) {
      const cap = new THREE.Mesh(new RoundedBoxGeometry(0.38 * s, 0.12 * s, 0.38 * s, 2, 0.04), stone);
      cap.position.y = 0.12 * s + shaftH + 0.06 * s;
      cap.castShadow = true;
      g.add(cap);
    }
    board.add(g);
  }

  private addRubble(board: THREE.Group, x: number, z: number, topY: number, s: number, rand: () => number): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const rockM = mat(0x7d8894, { roughness: 0.95 });
    const rockM2 = mat(0x68737f, { roughness: 0.95 });
    for (let i = 0; i < 3; i++) {
      const r = (0.13 + rand() * 0.12) * s;
      const chunk = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), i % 2 ? rockM : rockM2);
      chunk.position.set((rand() - 0.5) * 0.35 * s, r * 0.7, (rand() - 0.5) * 0.35 * s);
      chunk.rotation.set(rand() * 3, rand() * 3, rand() * 3);
      chunk.castShadow = true;
      chunk.receiveShadow = true;
      g.add(chunk);
    }
    board.add(g);
  }

  private addBush(board: THREE.Group, x: number, z: number, topY: number, s: number, rand: () => number): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const greens = [0x4e7a3d, 0x5d8f47, 0x6fa355];
    for (let i = 0; i < 3; i++) {
      const r = (0.2 + rand() * 0.12) * s;
      const puff = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), mat(greens[i % greens.length] ?? 0x4e7a3d, { roughness: 1 }));
      puff.scale.y = 0.78;
      puff.position.set((rand() - 0.5) * 0.3 * s, r * 0.75, (rand() - 0.5) * 0.3 * s);
      puff.castShadow = true;
      puff.receiveShadow = true;
      g.add(puff);
    }
    board.add(g);
  }

  private addCrystal(board: THREE.Group, x: number, z: number, topY: number, s: number, rand: () => number): void {
    const g = new THREE.Group();
    g.position.set(x, topY, z);
    const felM = mat(0xa04de0, { emissive: 0x7b2bd6, emissiveIntensity: 0.8, roughness: 0.35 });
    const moteM = mat(0x7de08a, { emissive: 0x3fae4d, emissiveIntensity: 0.7, roughness: 0.4 });
    for (let i = 0; i < 3; i++) {
      const h = (0.25 + rand() * 0.3) * s;
      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.1 * s, 0), i === 0 ? felM : moteM);
      crystal.scale.y = h / 0.2;
      crystal.position.set((rand() - 0.5) * 0.3 * s, h * 0.55, (rand() - 0.5) * 0.3 * s);
      crystal.rotation.set((rand() - 0.5) * 0.7, rand() * 3, (rand() - 0.5) * 0.7);
      crystal.castShadow = true;
      g.add(crystal);
    }
    board.add(g);
  }

  private buildArena(state: CombatState): void {
    const { arena } = state;
    this.arenaWidth = arena.width;
    this.arenaHeight = arena.height;
    const board = new THREE.Group();
    this.boardGroup = board;
    this.scene.add(board);

    // Distant ground far below the diorama (soft shadow catcher, fog fades it).
    const ground = new THREE.Mesh(new THREE.CircleGeometry(34, 40), mat(0x7fae62, { roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.82;
    board.add(ground);

    // Layered plinth: dark stone slab below, soil layer the tiles sit on.
    const lower = new THREE.Mesh(
      new RoundedBoxGeometry(arena.width + 3.6, 0.7, arena.height + 3.6, 4, 0.26),
      mat(0x93a3b5, { roughness: 0.95 }),
    );
    lower.position.y = -0.42;
    lower.receiveShadow = true;
    lower.castShadow = true;
    board.add(lower);

    const base = new THREE.Mesh(
      new RoundedBoxGeometry(arena.width + 1.9, 0.5, arena.height + 1.9, 4, 0.2),
      mat(0xc49a6c, { roughness: 0.95 }),
    );
    base.position.y = -0.22; // top at 0.03, just under the tiles
    base.receiveShadow = true;
    board.add(base);

    this.buildBorderRails(board);
    this.buildPerimeterDecor(board);

    const tileGeo = new RoundedBoxGeometry(0.94, TILE_TOP, 0.94, 3, 0.07);
    const lightMat = mat(0xf4e8c8, { roughness: 0.95 });
    const darkMat = mat(0x8fbc72, { roughness: 0.95 });
    const pebbleMat = mat(0xcbb98a, { roughness: 1 });
    const rockMat = mat(0x93a5b8, { roughness: 0.9 });
    const rockTopMat = mat(0xb4c2d0, { roughness: 0.9 });
    const rockGeo = new RoundedBoxGeometry(0.82, 0.88, 0.82, 3, 0.18);
    const blobGeo = new THREE.SphereGeometry(0.3, 20, 14);
    const pebbleGeo = new THREE.SphereGeometry(0.07, 8, 6);
    // Deterministic per-tile variation (height jitter + occasional pebbles)
    // so the field reads as textured slabs, not a flat printed grid.
    let tileSeed = 20261;
    const tileRand = (): number => {
      tileSeed = (tileSeed * 1103515245 + 12345) % 2147483648;
      return tileSeed / 2147483648;
    };
    for (const row of arena.tiles) {
      for (const tile of row) {
        const w = this.gridToWorld(tile);
        const clickPos: Position = { x: tile.x, y: tile.y };

        const ground = new THREE.Mesh(tileGeo, (tile.x + tile.y) % 2 === 0 ? lightMat : darkMat);
        const hVar = 0.94 + tileRand() * 0.12;
        ground.scale.y = hVar;
        ground.position.set(w.x, (TILE_TOP * hVar) / 2, w.z);
        ground.receiveShadow = true;
        ground.userData.tilePos = clickPos;
        board.add(ground);
        this.clickables.push(ground);
        if (!tile.blocked && tileRand() < 0.2) {
          const pebble = new THREE.Mesh(pebbleGeo, pebbleMat);
          pebble.scale.set(1, 0.55, 0.8);
          pebble.position.set(w.x + (tileRand() - 0.5) * 0.55, TILE_TOP * hVar + 0.02, w.z + (tileRand() - 0.5) * 0.55);
          pebble.receiveShadow = true;
          board.add(pebble);
        }

        if (tile.blocked) {
          const rock = new THREE.Mesh(rockGeo, rockMat);
          rock.position.set(w.x, TILE_TOP + 0.44, w.z);
          rock.castShadow = true;
          rock.receiveShadow = true;
          rock.userData.tilePos = clickPos;
          board.add(rock);
          this.clickables.push(rock);

          const blob = new THREE.Mesh(blobGeo, rockTopMat);
          blob.scale.set(1.15, 0.55, 1.15);
          blob.position.set(w.x - 0.08, TILE_TOP + 0.92, w.z + 0.05);
          blob.castShadow = true;
          blob.userData.tilePos = clickPos;
          board.add(blob);
          this.clickables.push(blob);
          continue;
        }

        if (tile.surface !== "none") this.addSurfaceTile(tile.x, tile.y, tile.surface);
      }
    }
  }

  /** One surface tile overlay + decor, in a group local to the tile (so it can pop-scale). */
  private addSurfaceTile(gx: number, gy: number, surface: Exclude<SurfaceKind, "none">): void {
    if (!this.boardGroup) return;
    const group = new THREE.Group();
    const w = this.gridToWorld({ x: gx, y: gy });
    group.position.set(w.x, 0, w.z);

    const style = SURFACE_STYLE[surface];
    const surfaceMat = mat(style.color, {
      emissive: style.emissive,
      emissiveIntensity: style.emissiveIntensity,
      transparent: true,
      opacity: style.opacity,
      roughness: 0.45,
    });
    this.surfaceMats.push({ mat: surfaceMat, base: style.emissiveIntensity, phase: gx * 1.7 + gy });
    const overlay = new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.07, 0.8, 2, 0.03), surfaceMat);
    overlay.position.y = TILE_TOP + 0.035;
    overlay.receiveShadow = true;
    group.add(overlay);
    this.addSurfaceDecor(group, surface, gx, gy);
    this.boardGroup.add(group);
    const k = `${gx},${gy}`;
    this.surfaceGroups.set(k, group);
    this.surfaceSigs.set(k, surface);
  }

  private addSurfaceDecor(parent: THREE.Group, surface: Exclude<SurfaceKind, "none">, gx: number, gy: number): void {
    const topY = TILE_TOP + 0.09;
    if (surface === "fire") {
      const flame = mat(0xffa53c, { emissive: 0xff7b00, emissiveIntensity: 1.1, roughness: 0.5 });
      const core = mat(0xffe08a, { emissive: 0xffc94d, emissiveIntensity: 1.2, roughness: 0.5 });
      for (const [dx, dz, s] of [[-0.16, 0.08, 1], [0.14, -0.1, 0.75], [0.02, 0.18, 0.6]] as const) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.11 * s, 0.34 * s, 10), s === 1 ? flame : core);
        cone.position.set(dx, topY + 0.16 * s, dz);
        cone.castShadow = true;
        parent.add(cone);
      }
    } else if (surface === "ice") {
      const iceMat = mat(0xd8f4ff, { emissive: 0x7fd4f2, emissiveIntensity: 0.35, transparent: true, opacity: 0.9, roughness: 0.25 });
      for (const [dx, dz, s, tilt] of [[-0.15, 0.05, 1, 0.25], [0.12, -0.08, 0.7, -0.35], [0.2, 0.16, 0.5, 0.1]] as const) {
        const crystal = new THREE.Mesh(new THREE.ConeGeometry(0.09 * s, 0.36 * s, 4), iceMat);
        crystal.position.set(dx, topY + 0.15 * s, dz);
        crystal.rotation.set(tilt, gx + gy, tilt * 0.6);
        crystal.castShadow = true;
        parent.add(crystal);
      }
    } else {
      // fel: eerie purple-green motes
      const felMat = mat(0xb46ae8, { emissive: 0x8a2be2, emissiveIntensity: 0.9, roughness: 0.4 });
      const moteMat = mat(0x7de08a, { emissive: 0x3fae4d, emissiveIntensity: 0.8, roughness: 0.4 });
      for (const [dx, dz, s] of [[-0.18, 0.12, 1], [0.17, -0.06, 0.7], [0.0, -0.2, 0.55]] as const) {
        const orb = new THREE.Mesh(new THREE.SphereGeometry(0.09 * s, 14, 10), s === 1 ? felMat : moteMat);
        orb.scale.y = 0.65;
        orb.position.set(dx, topY + 0.05, dz);
        parent.add(orb);
      }
    }
  }

  private buildUnit(unit: Unit): THREE.Group {
    const style = TEAM_STYLE[unit.team];
    const group = new THREE.Group();

    // Cosmetic role from the unit's kit (presentation only, no rules):
    // a player with a fireball spell reads as a mage, sword users as knights.
    const isMage =
      unit.team === "player" && unit.abilities.some((a) => a.includes("fireball") || a.includes("arcane-bolt"));
    const isKnight =
      unit.team === "player" && !isMage && unit.abilities.some((a) => a.includes("sword-strike"));

    const steel = mat(0xc8ced8, { metalness: 0.45, roughness: 0.38 });
    const steelDark = mat(0x8e99a8, { metalness: 0.45, roughness: 0.45 });
    const gold = mat(style.accent, { metalness: 0.35, roughness: 0.45 });
    const leather = mat(0x7a5230, { roughness: 0.9 });
    const skinMat = mat(unit.team === "enemy" ? 0xbfe3a1 : 0xf6d7b0, { roughness: 0.7 });

    const put = (parent: THREE.Object3D, mesh: THREE.Mesh, x = 0, y = 0, z = 0): THREE.Mesh => {
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      parent.add(mesh);
      return mesh;
    };

    // Plinth base with a team-color rim — reads instantly at iso distance.
    put(group, new THREE.Mesh(new THREE.CylinderGeometry(0.37, 0.42, 0.09, 24), mat(style.trim, { roughness: 0.7 })), 0, 0.045);
    put(group, new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.33, 0.045, 24), mat(style.accent, { roughness: 0.55 })), 0, 0.1);

    // --- Legs on hip pivots (swing while running) ---
    const legMat = isMage ? mat(0x4a3f8f, { roughness: 0.9 }) : unit.team === "enemy" ? mat(0x6d4a26, { roughness: 0.9 }) : mat(0x54627a, { roughness: 0.9 });
    const makeLeg = (side: 1 | -1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.11, 0.3, 0);
      group.add(pivot);
      put(pivot, new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.16, 4, 10), legMat), 0, -0.14);
      put(pivot, new THREE.Mesh(new RoundedBoxGeometry(0.11, 0.07, 0.19, 2, 0.03), leather), 0, -0.27, 0.04);
      return pivot;
    };
    const legL = makeLeg(-1);
    const legR = makeLeg(1);

    // --- Hips/body pivot (breathing bob + lean) ---
    const hips = new THREE.Group();
    hips.position.y = 0.3;
    group.add(hips);

    if (isMage) {
      const robe = mat(0x6553c4, { roughness: 0.8 });
      put(hips, new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.66, 20), robe), 0, 0.02);
      put(hips, new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.2, 6, 16), robe), 0, 0.3);
      const belt = put(hips, new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.035, 8, 24), gold), 0, 0.12);
      belt.rotation.x = Math.PI / 2;
    } else {
      const bodyMat = mat(isKnight ? 0x4a6db8 : style.body, { roughness: 0.65 });
      put(hips, new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.22, 6, 16), bodyMat), 0, 0.22);
      if (unit.team === "enemy") {
        const belly = put(hips, new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), mat(0xa9cf8a, { roughness: 0.8 })), 0, 0.14, 0.1);
        belly.scale.set(1, 1.1, 0.7);
        const loin = put(hips, new THREE.Mesh(new THREE.ConeGeometry(0.23, 0.2, 14), leather), 0, -0.02);
        loin.rotation.x = Math.PI;
      }
      if (isKnight) {
        put(hips, new THREE.Mesh(new RoundedBoxGeometry(0.36, 0.32, 0.14, 2, 0.05), steel), 0, 0.26, 0.16);
        const trim = put(hips, new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.05, 0.02), gold), 0, 0.38, 0.24);
        trim.castShadow = false;
        const cape = put(hips, new THREE.Mesh(new RoundedBoxGeometry(0.36, 0.55, 0.045, 2, 0.02), mat(0x8c2f22, { roughness: 0.95 })), 0, 0.16, -0.2);
        cape.rotation.x = 0.14;
      }
      const belt = put(
        hips,
        new THREE.Mesh(new THREE.TorusGeometry(isKnight ? 0.23 : 0.21, 0.04, 8, 24), isKnight ? gold : leather),
        0, 0.02,
      );
      belt.rotation.x = Math.PI / 2;
    }

    // --- Arms on shoulder pivots ---
    const makeArm = (side: 1 | -1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.27, 0.36, 0);
      hips.add(pivot);
      const sleeveMat = isMage ? mat(0x6553c4, { roughness: 0.8 }) : mat(isKnight ? 0x4a6db8 : style.body, { roughness: 0.65 });
      put(pivot, new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.18, 4, 10), unit.team === "enemy" && !isMage ? mat(0x8fbf6f, { roughness: 0.7 }) : sleeveMat), 0, -0.15);
      put(pivot, new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), skinMat), 0, -0.3);
      return pivot;
    };
    const armL = makeArm(-1);
    const armR = makeArm(1);

    // Pauldrons ride on the shoulder pivots.
    if (isKnight) {
      for (const side of [-1, 1]) {
        const pivot = side < 0 ? armL : armR;
        const pauldron = put(pivot, new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), steel), 0, 0.02);
        pauldron.scale.set(1, 0.75, 1);
        put(pivot, new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), gold), 0, 0.06, 0.1);
      }
    } else if (unit.team === "enemy") {
      const pauldron = put(armL, new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), leather), 0, 0.02);
      pauldron.scale.set(1, 0.75, 1);
    } else if (isMage) {
      for (const pivot of [armL, armR]) {
        put(pivot, new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), mat(0x6553c4, { roughness: 0.8 })), 0, 0.02);
      }
    }

    // --- Head pivot (look-around + hit snap) ---
    const headG = new THREE.Group();
    headG.position.set(0, 0.5, 0);
    hips.add(headG);
    put(headG, new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 14), skinMat), 0, 0.12);
    const eyeGeo = new THREE.SphereGeometry(0.032, 8, 6);
    const eyeMat = mat(0x2b2b26, { roughness: 0.4 });
    for (const dx of [-0.08, 0.08]) {
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(dx, 0.14, 0.2);
      headG.add(eye);
    }

    if (isKnight) {
      put(headG, new THREE.Mesh(new THREE.SphereGeometry(0.235, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), steel), 0, 0.16);
      put(headG, new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.27, 0.05, 20), steelDark), 0, 0.18);
      put(headG, new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.13, 0.03), steelDark), 0, 0.1, 0.22);
      const plume = put(headG, new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.24, 10), mat(0xd14436, { roughness: 0.8 })), 0, 0.42, -0.04);
      plume.rotation.x = -0.45;
    } else if (isMage) {
      const robe = mat(0x6553c4, { roughness: 0.8 });
      put(headG, new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.045, 20), robe), 0, 0.26);
      const hat = put(headG, new THREE.Mesh(new THREE.ConeGeometry(0.21, 0.5, 16), robe), 0.04, 0.5);
      hat.rotation.z = 0.16;
      put(headG, new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), gold), 0.15, 0.74);
      const beard = put(headG, new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.26, 10), mat(0xf2eee2, { roughness: 1 })), 0, -0.02, 0.16);
      beard.rotation.x = Math.PI + 0.25;
    } else if (unit.team === "enemy") {
      const earMat = mat(0x8fbf6f, { roughness: 0.7 });
      for (const side of [-1, 1]) {
        const ear = put(headG, new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.34, 8), earMat), side * 0.27, 0.22);
        ear.rotation.z = side * -1.25;
      }
      const nose = put(headG, new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.15, 8), mat(0xa9cf8a, { roughness: 0.7 })), 0, 0.08, 0.25);
      nose.rotation.x = Math.PI / 2;
      const brow = put(headG, new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.045, 0.03), mat(0x3d5228, { roughness: 0.9 })), 0, 0.2, 0.19);
      brow.rotation.x = -0.25;
      const helm = put(
        headG,
        new THREE.Mesh(new THREE.SphereGeometry(0.23, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat(0x8a6a4a, { metalness: 0.35, roughness: 0.6 })),
        -0.03, 0.18,
      );
      helm.scale.set(1, 0.8, 1);
    } else {
      const hood = put(headG, new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.32, 16), mat(style.accent, { roughness: 0.9 })), 0, 0.26);
      hood.rotation.x = 0.12;
    }

    // --- Weapons ride in the hands (arm pivots) ---
    let weaponArm: THREE.Group = armR;
    let armLBase = 0;
    let armRBase = -0.15;
    if (isKnight) {
      const sword = new THREE.Group();
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.46, 0.018), mat(0xe2e9f2, { metalness: 0.55, roughness: 0.28 }));
      blade.position.y = 0.3;
      const guard = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.05, 0.05), gold);
      guard.position.y = 0.06;
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.12, 8), leather);
      sword.add(blade, guard, grip);
      sword.position.set(0, -0.32, 0.05);
      sword.rotation.x = 0.5;
      sword.traverse((c) => { c.castShadow = true; });
      armR.add(sword);

      const shield = new THREE.Group();
      const plate = new THREE.Mesh(new RoundedBoxGeometry(0.32, 0.44, 0.055, 2, 0.05), mat(style.body, { metalness: 0.3, roughness: 0.5 }));
      const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 14), gold);
      boss.rotation.x = Math.PI / 2;
      boss.position.z = 0.05;
      shield.add(plate, boss);
      shield.position.set(-0.05, -0.2, 0.12);
      shield.rotation.set(-0.12, 0.35, 0.08);
      shield.traverse((c) => { c.castShadow = true; });
      armL.add(shield);
    } else if (isMage) {
      const staff = new THREE.Group();
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.95, 8), mat(0x6e4a2c, { roughness: 0.85 }));
      shaft.position.y = 0.3;
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 14, 10),
        mat(0x7fd8ff, { emissive: 0x35b6f2, emissiveIntensity: 1.1, roughness: 0.3 }),
      );
      orb.position.y = 0.84;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.022, 8, 20), gold);
      ring.position.y = 0.84;
      ring.rotation.x = Math.PI / 2.4;
      staff.add(shaft, orb, ring);
      staff.position.set(0, -0.32, 0.05);
      staff.rotation.x = 0.15;
      staff.traverse((c) => { c.castShadow = true; });
      armR.add(staff);
    } else if (unit.team === "enemy") {
      weaponArm = armL;
      armLBase = -0.1;
      armRBase = -0.2;
      const spear = new THREE.Group();
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.85, 8), mat(0x9a6b43, { roughness: 0.8 }));
      shaft.position.y = 0.28;
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.22, 8), mat(0xd7dde6, { metalness: 0.5, roughness: 0.3 }));
      tip.position.y = 0.78;
      const wrap = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.018, 6, 12), mat(0xd14436, { roughness: 0.8 }));
      wrap.rotation.x = Math.PI / 2;
      wrap.position.y = 0.62;
      spear.add(shaft, tip, wrap);
      spear.position.set(0, -0.32, 0.04);
      spear.rotation.x = 0.25;
      spear.traverse((c) => { c.castShadow = true; });
      armL.add(spear);
      put(armR, new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.015), mat(0xb9c2cc, { metalness: 0.5, roughness: 0.35 })), 0, -0.38, 0.08).rotation.z = 2.6;
    }

    armL.rotation.x = armLBase;
    armR.rotation.x = armRBase;

    const phase = [...unit.id].reduce((sum, ch) => sum + ch.charCodeAt(0) * 1.37, 0);
    this.unitRigs.set(unit.id, {
      hips, head: headG, armL, armR, legL, legR, weaponArm, armLBase, armRBase, phase, busyUntil: 0,
    });

    group.traverse((child) => {
      child.userData.tilePos = { x: unit.pos.x, y: unit.pos.y };
      this.clickables.push(child);
    });
    this.scene.add(group);
    if (unit.id === "stone-golem") this.attachGolemModel(unit.id, group);
    this.buildOverhead(unit);
    return group;
  }

  /**
   * Loads the skinned Stone Golem GLB (cached across scenes), normalizes it
   * to a boss height, hides the procedural figurine, and registers its
   * animation mixer. On load failure the procedural golem stays visible.
   */
  private attachGolemModel(unitId: UnitId, group: THREE.Group): void {
    if (!BattleScene.golemLoadPromise) {
      const url = `${import.meta.env.BASE_URL}Stone_Golem.glb`;
      BattleScene.golemLoadPromise = new GLTFLoader().loadAsync(url);
    }
    void BattleScene.golemLoadPromise
      .then((gltf) => {
        const root = gltf.scene;
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const scale = size.y > 0 ? 1.95 / size.y : 1;
        root.scale.setScalar(scale);
        root.rotation.y = Math.PI; // model authored facing -Z; turn its front to the camera side
        root.position.set(-center.x * scale, -box.min.y * scale + 0.02, -center.z * scale);
        root.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            child.frustumCulled = false; // skinned bounds can cull the model wrongly
          }
        });
        // Hide the procedural figurine parts (the GLB replaces them).
        // NOTE: traverse() includes the group itself — never hide the group.
        const procedural: THREE.Object3D[] = [];
        group.traverse((child) => procedural.push(child));
        for (const child of procedural) {
          if (child !== group) child.visible = false;
        }
        group.add(root);

        const mixer = new THREE.AnimationMixer(root);
        const actions = new Map<string, THREE.AnimationAction>();
        for (const clip of gltf.animations) {
          actions.set(clip.name.toLowerCase(), mixer.clipAction(clip));
        }
        const idle = actions.get("idle");
        if (idle) {
          idle.setLoop(THREE.LoopRepeat, Infinity);
          idle.play();
        }
        const attack = actions.get("attack");
        if (attack) {
          attack.setLoop(THREE.LoopOnce, 1);
          attack.clampWhenFinished = true;
          mixer.addEventListener("finished", (e) => {
            if (e.action === attack && idle) {
              attack.fadeOut(0.15);
              idle.reset().fadeIn(0.15).play();
            }
          });
        }
        this.golemModels.set(unitId, { mixer, actions });
      })
      .catch((err: unknown) => {
        console.warn("Stone_Golem.glb failed to load, using procedural figurine:", err);
      });
  }

  /** Crossfades the golem model to a clip whose lowercase name contains a key. */
  private playModelClip(unitId: UnitId, keys: readonly string[], fade = 0.12): boolean {
    const model = this.golemModels.get(unitId);
    if (!model) return false;
    let next: THREE.AnimationAction | undefined;
    for (const key of keys) {
      next = model.actions.get(key);
      if (next) break;
    }
    if (!next) return false;
    for (const act of model.actions.values()) {
      if (act !== next && act.isRunning()) act.fadeOut(fade);
    }
    next.reset().fadeIn(fade).play();
    return true;
  }

  /** Screen-aligned HP bar + status dots floating above a figurine (fixed camera). */
  private buildOverhead(unit: Unit): void {
    const overhead = new THREE.Group();
    overhead.rotation.y = Math.PI / 4; // local +X -> camera-right for the fixed iso camera

    const bg = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.11, 0.02), mat(0x3a3f35, { roughness: 0.9 }));
    overhead.add(bg);

    const fillGeo = new THREE.BoxGeometry(0.64, 0.07, 0.03);
    fillGeo.translate(0.32, 0, 0); // origin at the left edge, so scale.x shrinks leftwards
    const fillColor = unit.team === "player" ? 0x58cc7a : unit.team === "enemy" ? 0xe05c4d : 0xb8b2a4;
    const hpFill = new THREE.Mesh(fillGeo, mat(fillColor, { roughness: 0.6, emissive: fillColor, emissiveIntensity: 0.25 }));
    hpFill.position.set(-0.32, 0, 0.012);
    overhead.add(hpFill);

    const dots: THREE.Mesh[] = [];
    for (let i = 0; i < 4; i++) {
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.055, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.7, roughness: 0.4 }),
      );
      dot.position.set(-0.24 + i * 0.16, 0.17, 0);
      dot.visible = false;
      overhead.add(dot);
      dots.push(dot);
    }

    overhead.position.set(0, TILE_TOP + 1.35, 0);
    this.scene.add(overhead);
    this.unitVisuals.set(unit.id, { overhead, hpFill, dots });
  }

  private syncOverhead(unit: Unit): void {
    const vis = this.unitVisuals.get(unit.id);
    const mesh = this.unitMeshes.get(unit.id);
    if (!vis || !mesh) return;
    const alive = isAlive(unit);
    vis.overhead.visible = alive;
    if (!alive) return;
    vis.overhead.position.set(mesh.position.x, TILE_TOP + 1.35, mesh.position.z);
    const frac = Math.max(0, Math.min(1, unit.hp / Math.max(1, unit.maxHp)));
    vis.hpFill.scale.x = Math.max(0.001, frac);
    vis.dots.forEach((dot, i) => {
      const status = unit.statusEffects[i];
      dot.visible = Boolean(status);
      if (!status) return;
      const color = STATUS_COLORS[status.id] ?? 0xcccccc;
      const m = dot.material as THREE.MeshStandardMaterial;
      m.color.setHex(color);
      m.emissive.setHex(color);
      const s = status.magnitude > 0 ? Math.min(1.4, 0.75 + status.magnitude * 0.05) : 1;
      dot.scale.set(s, s, s);
    });
  }

  // -------------------------------------------------------------------------

  private pickTile(event: PointerEvent): Position | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.clickables, false);
    for (const hit of hits) {
      const pos = hit.object.userData.tilePos as Position | undefined;
      if (pos) return { x: pos.x, y: pos.y };
    }
    return null;
  }

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.inputEnabled) return;
    const pos = this.pickTile(event);
    if (pos) {
      const w = this.gridToWorld(pos);
      this.hoverBox.position.set(w.x, TILE_TOP + 0.06, w.z);
      this.hoverBox.visible = true;
    } else {
      this.hoverBox.visible = false;
    }
    const k = pos ? `${pos.x},${pos.y}` : null;
    if (k !== this.lastHoverKey) {
      this.lastHoverKey = k;
      this.hoverTileHandler?.(pos, event.clientX, event.clientY);
    }
  };

  private onClick = (event: PointerEvent): void => {
    if (!this.inputEnabled) return;
    const pos = this.pickTile(event);
    if (pos) this.tileClickHandler?.(pos);
  };
}
