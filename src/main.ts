/**
 * Composition root: owns the CombatState, routes every intent (player and
 * enemy AI) through stepCombat(), then lets render/ui react to events.
 *
 * Reachable-tile highlighting is a dry-run: for the current (immutable)
 * state reference we probe MOVE for every tile through stepCombat and
 * cache the answer until the state reference changes. Hover targeting
 * likewise dry-runs USE_ABILITY. No movement/ability rules live here.
 * Enemy turns run automatically: core/ai.ts picks each action, main feeds
 * it through stepCombat with a short pause between actions.
 */
import type {
  AbilityId,
  AbilityRejectReason,
  CombatEvent,
  CombatState,
  MoveRejectReason,
  Position,
} from "./core/types.js";
import { stepCombat } from "./core/combat.js";
import { chooseEnemyAction } from "./core/ai.js";
import { createDemoCombatState } from "./data/demoBattle.js";
import { BattleScene } from "./render/scene.js";
import { createHud } from "./ui/hud.js";
import { sfx, type SfxName } from "./audio/sfx.js";

const MOVE_REASON_TEXT: Record<MoveRejectReason, string> = {
  combatOver: "Бой окончен.",
  stunned: "Юнит оглушён и не может действовать.",
  unitNotFound: "Юнит не найден.",
  unitDead: "Юнит уже мёртв.",
  notActiveUnit: "Сейчас ходит другой юнит.",
  destinationOutOfBounds: "Клетка за пределами арены.",
  destinationBlocked: "Клетка занята препятствием.",
  destinationOccupied: "Клетка занята юнитом.",
  noPath: "Нет пути к этой клетке.",
  pathOutOfBounds: "Путь выходит за арену.",
  pathBlocked: "Путь упирается в препятствие.",
  pathOccupied: "Путь занят юнитами.",
  pathNotContiguous: "Некорректный путь.",
  pathDoesNotEndAtDestination: "Путь не ведёт в выбранную клетку.",
  insufficientMovement: "Не хватает очков движения.",
};

const ABILITY_REASON_TEXT: Record<AbilityRejectReason, string> = {
  combatOver: "Бой окончен.",
  stunned: "Юнит оглушён и не может действовать.",
  unitNotFound: "Юнит не найден.",
  unitDead: "Юнит уже мёртв.",
  notActiveUnit: "Сейчас ходит другой юнит.",
  abilityNotFound: "Способность не найдена.",
  abilityNotKnown: "Этой способности у юнита нет.",
  actionSpent: "Действие уже использовано.",
  bonusActionSpent: "Бонусное действие уже использовано.",
  reactionSpent: "Реакция уже использована.",
  insufficientResource: "Не хватает ресурса.",
  onCooldown: "Способность ещё перезаряжается.",
  insufficientMovement: "Не хватает очков движения.",
  targetMissing: "Не выбрана цель.",
  targetOutOfBounds: "Цель за пределами арены.",
  targetBlocked: "Цель перекрыта препятствием.",
  noUnitAtTarget: "В этой клетке нет юнита.",
  targetOutOfRange: "Цель вне радиуса действия.",
  lineOfSightBlocked: "Нет прямой видимости до цели.",
};

const ENEMY_STEP_PAUSE_MS = 450;

const container = document.getElementById("app");
if (!container) throw new Error("#app element is missing");

let state: CombatState = createDemoCombatState();
let busy = false;
let enemyRunning = false;
/** Incremented on restart: a stale enemy loop sees the mismatch and stops. */
let enemyToken = 0;
let selectedAbilityId: AbilityId | null = null;
let speedMultiplier = 1;
let metaRewarded = false;

const scene = new BattleScene(container, state);
const hud = createHud(document.body, {
  onEndTurn: () => void dispatchEndTurn(),
  onSelectAbility: (id) => selectAbility(id),
  onRestart: () => restartBattle(),
  onToggleMute: () => {
    sfx.unlock();
    const next = !sfx.isMuted;
    sfx.setMuted(next);
    if (!next) sfx.play("click");
    return next;
  },
  onSpeedChange: (multiplier) => {
    speedMultiplier = multiplier;
    scene.setSpeedMultiplier(multiplier);
    sfx.play("click");
  },
  onFocusUnit: (unitId) => {
    sfx.play("click");
    void scene.focusUnit(unitId);
  },
  onMoveMode: () => selectAbility(null),
  onAbilityShortcut: () => {
    const activeId = state.activeUnitId;
    const active = activeId ? state.units[activeId] : undefined;
    if (!active || busy) return;
    const usable = active.abilities.find((id) => {
      const def = state.abilities[id];
      if (!def) return false;
      const spent =
        (def.actionCost === "action" && !active.actionEconomy.actionAvailable) ||
        (def.actionCost === "bonusAction" && !active.actionEconomy.bonusActionAvailable) ||
        (def.actionCost === "reaction" && !active.actionEconomy.reactionAvailable);
      return !spent && def.resourceCost <= active.resource.current && (active.cooldowns[id] ?? 0) === 0;
    });
    if (usable) selectAbility(usable);
    else hud.update(state, "Нет доступных сейчас способностей", selectedAbilityId);
  },
});
hud.setMuted(sfx.isMuted);

// Browsers allow audio only after a user gesture: unlock on first interactions.
window.addEventListener("pointerdown", () => sfx.unlock());
window.addEventListener("keydown", () => sfx.unlock());

function restartBattle(): void {
  sfx.play("click");
  enemyToken++; // stop any in-flight enemy loop at its next checkpoint
  enemyRunning = false;
  metaRewarded = false;
  selectedAbilityId = null;
  state = createDemoCombatState();
  scene.sync(state);
  setBusy(false);
  hud.update(state, "", null);
  refreshHighlights();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Reachable tiles: dry-run MOVE probes, cached per immutable state ref ---
let reachableCache: { state: CombatState; tiles: Position[] } | null = null;

function reachableTiles(): Position[] {
  if (reachableCache?.state === state) return reachableCache.tiles;
  const tiles: Position[] = [];
  const activeId = state.activeUnitId;
  const active = activeId ? state.units[activeId] : undefined;
  if (active) {
    for (let y = 0; y < state.arena.height; y++) {
      for (let x = 0; x < state.arena.width; x++) {
        if (x === active.pos.x && y === active.pos.y) continue;
        const probe = stepCombat(state, { type: "MOVE", unitId: active.id, destination: { x, y } });
        if (probe.events[0]?.type === "UNIT_MOVED") tiles.push({ x, y });
      }
    }
  }
  reachableCache = { state, tiles };
  return tiles;
}

function selectedDef() {
  return selectedAbilityId ? state.abilities[selectedAbilityId] : undefined;
}

/** Push current move/ability highlights into the renderer. */
function refreshHighlights(): void {
  if (busy) return;
  if (selectedAbilityId) {
    scene.setReachableTiles(null);
    scene.setTargetPreview(null, 0, true);
  } else {
    scene.setReachableTiles(reachableTiles());
  }
}

function selectAbility(id: AbilityId | null): void {
  if (busy) return;
  sfx.play("click");
  selectedAbilityId = id;
  hud.update(state, "", selectedAbilityId);
  refreshHighlights();
}

function setBusy(next: boolean): void {
  busy = next;
  scene.setInputEnabled(!next);
  hud.setBusy(next);
  if (next) {
    scene.setReachableTiles(null);
    scene.setTargetPreview(null, 0, true);
    scene.setHoveredUnit(null);
    hud.hideUnitTooltip();
  }
}

const STATUS_FLOAT_LABEL: Record<string, { text: string; kind: "shield" | "stun" | "dot" | "heal" }> = {
  shield: { text: "Щит", kind: "shield" },
  burning: { text: "Горение", kind: "dot" },
  stun: { text: "Стан!", kind: "stun" },
  regen: { text: "Реген", kind: "heal" },
};

function surfaceSound(surface: string): SfxName {
  return surface === "fire" ? "surfaceFire" : surface === "fel" ? "surfaceFel" : "surfaceIce";
}

/** Cast sound by ability shape: melee swing vs elemental projectile whoosh. */
function castSound(event: Extract<CombatEvent, { type: "ABILITY_USED" }>): SfxName | null {
  const def = state.abilities[event.abilityId];
  const caster = state.units[event.unitId];
  if (!def || !caster) return null;
  const dist = Math.abs(event.target.x - caster.pos.x) + Math.abs(event.target.y - caster.pos.y);
  const damage = def.effects.find((e) => e.type === "damage");
  if (!damage || damage.type !== "damage") return dist <= 1 ? "swing" : null;
  if (dist <= 1) return "swing";
  return damage.damageKind === "fel" ? "castFel" : "castFire";
}

/** Play every event from one stepCombat result; returns a HUD message + whether an ability fired. */
async function playEvents(events: readonly CombatEvent[]): Promise<{ message: string; usedAbility: boolean }> {
  let message = "";
  let usedAbility = false;
  for (const event of events) {
    switch (event.type) {
      case "UNIT_MOVED":
        sfx.play("step");
        await scene.playMove(event);
        break;
      case "ABILITY_USED": {
        usedAbility = true;
        const cast = castSound(event);
        if (cast) sfx.play(cast);
        await scene.playAbility(event);
        break;
      }
      case "DAMAGE_DEALT":
        sfx.play(event.damageKind === "fire" || event.damageKind === "fel" ? "explosion" : "hit");
        await scene.playDamage(event);
        if (event.amount > 0) scene.floatOnUnit(event.targetId, `-${event.amount}`, "dmg");
        else if (event.shieldAbsorbed > 0) scene.floatOnUnit(event.targetId, "Щит", "shield");
        break;
      case "UNIT_HEALED":
        sfx.play("heal");
        await scene.playHeal(event);
        if (event.amount > 0) scene.floatOnUnit(event.targetId, `+${event.amount}`, "heal");
        break;
      case "THREAT_GENERATED":
        sfx.play("taunt");
        await scene.playThreat(event);
        scene.floatOnUnit(event.targetId, "Провокация", "taunt");
        break;
      case "SURFACE_APPLIED":
        sfx.play(surfaceSound(event.surface));
        scene.syncSurfaces(state.arena);
        await scene.playSurfaceApplied(event);
        break;
      case "SURFACE_TRIGGERED":
        sfx.play(surfaceSound(event.surface));
        await scene.playSurfaceTriggered(event);
        if (event.damageDealt > 0) scene.floatOnUnit(event.unitId, `-${event.damageDealt}`, "dot");
        break;
      case "STATUS_APPLIED": {
        const label = STATUS_FLOAT_LABEL[event.statusId];
        sfx.play(
          event.statusId === "shield" ? "shield" : event.statusId === "stun" ? "stun" : event.statusId === "regen" ? "heal" : "surfaceFire",
        );
        await scene.playStatusApplied(event);
        if (label) scene.floatOnUnit(event.targetId, label.text, label.kind);
        break;
      }
      case "STATUS_TICKED":
        sfx.play("tick");
        await scene.playStatusTicked(event);
        if (event.amount > 0) {
          scene.floatOnUnit(
            event.unitId,
            event.effect === "heal" ? `+${event.amount}` : `-${event.amount}`,
            event.effect === "heal" ? "heal" : "dot",
          );
        }
        break;
      case "UNIT_DIED":
        sfx.play("death");
        await scene.playDeath(event);
        break;
      case "COMBAT_ENDED":
        sfx.play(event.outcome === "victory" ? "victory" : "defeat");
        if (event.outcome === "victory" && !metaRewarded) {
          metaRewarded = true;
          hud.addMetaRewards(50, 5);
        }
        break;
      case "UNIT_MOVE_REJECTED":
        sfx.play("rejected");
        message = MOVE_REASON_TEXT[event.reason];
        break;
      case "ABILITY_REJECTED":
        sfx.play("rejected");
        message = ABILITY_REASON_TEXT[event.reason];
        break;
      default:
        break;
    }
  }
  return { message, usedAbility };
}

/** After a player action settles, hand over to the enemy AI loop if it is an enemy turn. */
function maybeStartEnemyTurn(): void {
  if (busy || enemyRunning) return;
  const activeId = state.activeUnitId;
  const active = activeId ? state.units[activeId] : undefined;
  if (active?.team === "enemy") void runEnemyTurns();
}

async function runEnemyTurns(): Promise<void> {
  const token = enemyToken;
  enemyRunning = true;
  setBusy(true);
  try {
    for (let guard = 0; guard < 32; guard++) {
      if (token !== enemyToken || state.outcome !== "inProgress") break;
      const activeId = state.activeUnitId;
      const active = activeId ? state.units[activeId] : undefined;
      if (!active || active.team !== "enemy") break;

      const action = chooseEnemyAction(state);
      if (!action) break;
      const result = stepCombat(state, action);
      state = result.nextState;

      const { message } = await playEvents(result.events);
      if (token !== enemyToken) break; // restarted mid-animation
      scene.sync(state);

      let hudMessage = message;
      if (!hudMessage) {
        const used = result.events.find((e) => e.type === "ABILITY_USED");
        const abilityName = used?.type === "ABILITY_USED" ? state.abilities[used.abilityId]?.name : undefined;
        hudMessage = abilityName
          ? `${active.name}: ${abilityName}`
          : `Ход врага: ${state.units[state.activeUnitId ?? ""]?.name ?? active.name}`;
      }
      hud.update(state, hudMessage, selectedAbilityId);

      // No break on END_TURN: the loop top re-checks the active unit, so a
      // following enemy (next in initiative) keeps acting in the same run.
      await delay(ENEMY_STEP_PAUSE_MS / speedMultiplier);
    }
  } finally {
    if (token === enemyToken) {
      enemyRunning = false;
      setBusy(false);
      hud.update(state, "", selectedAbilityId);
      refreshHighlights();
      maybeStartEnemyTurn();
    }
  }
}

async function dispatchMove(destination: Position): Promise<void> {
  const activeId = state.activeUnitId;
  if (busy || !activeId || state.outcome !== "inProgress") return;
  sfx.play("click");
  setBusy(true);
  const result = stepCombat(state, { type: "MOVE", unitId: activeId, destination });
  state = result.nextState;

  const { message } = await playEvents(result.events);
  scene.sync(state);
  hud.update(state, message, selectedAbilityId);
  setBusy(false);
  maybeStartEnemyTurn();
  refreshHighlights();
}

async function dispatchAbility(target: Position): Promise<void> {
  const activeId = state.activeUnitId;
  const abilityId = selectedAbilityId;
  if (busy || !activeId || !abilityId || state.outcome !== "inProgress") return;
  setBusy(true);
  const result = stepCombat(state, { type: "USE_ABILITY", unitId: activeId, abilityId, target });
  state = result.nextState;

  const { message, usedAbility } = await playEvents(result.events);
  if (usedAbility) selectedAbilityId = null;
  scene.sync(state);
  hud.update(state, message, selectedAbilityId);
  setBusy(false);
  maybeStartEnemyTurn();
  refreshHighlights();
}

async function dispatchEndTurn(): Promise<void> {
  const activeId = state.activeUnitId;
  if (busy || !activeId || state.outcome !== "inProgress") return;
  sfx.play("click");
  setBusy(true);
  selectedAbilityId = null;
  const result = stepCombat(state, { type: "END_TURN", unitId: activeId });
  state = result.nextState;

  await playEvents(result.events); // e.g. a unit burning at its turn start
  scene.sync(state);
  hud.update(state, "", null);
  setBusy(false);
  maybeStartEnemyTurn();
  refreshHighlights();
}

scene.onTileClick((pos) => {
  if (selectedAbilityId) void dispatchAbility(pos);
  else void dispatchMove(pos);
});

scene.onHoverTile((pos, clientX, clientY) => {
  if (pos && !busy) sfx.play("hover");
  if (busy || !pos) {
    scene.setHoveredUnit(null);
    hud.hideUnitTooltip();
    scene.setTargetPreview(null, 0, true);
    return;
  }
  // Enemy/ally inspection: red ring + tooltip with HP/threat/statuses.
  const hovered = Object.values(state.units).find(
    (u) => u.hp > 0 && u.pos.x === pos.x && u.pos.y === pos.y,
  );
  scene.setHoveredUnit(hovered?.id ?? null);
  if (hovered) hud.showUnitTooltip(hovered, state, clientX, clientY);
  else hud.hideUnitTooltip();

  if (!selectedAbilityId) {
    scene.setTargetPreview(null, 0, true);
    return;
  }
  const def = selectedDef();
  const activeId = state.activeUnitId;
  if (!def || !activeId) return;
  // Dry-run the ability on this tile: validity comes from core, not render.
  const probe = stepCombat(state, { type: "USE_ABILITY", unitId: activeId, abilityId: selectedAbilityId, target: pos });
  const valid = probe.events[0]?.type === "ABILITY_USED";
  const active = state.units[activeId];
  const center = def.target === "self" && active ? active.pos : pos;
  scene.setTargetPreview(center, def.areaRadius ?? 0, valid);
});

scene.setInputEnabled(true);
hud.update(state);
refreshHighlights();
maybeStartEnemyTurn();
