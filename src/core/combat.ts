/**
 * Deterministic combat core. Pure functions over plain data:
 * no Three.js, no DOM, no Math.random, no Date.now.
 *
 * stepCombat(state, action) -> { nextState, events }
 * - Input state is never mutated.
 * - On rejection nextState is the input state (same reference) and events
 *   contain a *_REJECTED event explaining why.
 * - On success nextState is a deep clone with the change applied.
 */
import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  isAlive,
  type AbilityDefinition,
  type AbilityId,
  type AbilityRejectReason,
  type ActionKind,
  type Arena,
  type CombatAction,
  type CombatEvent,
  type CombatState,
  type MoveRejectReason,
  type Position,
  type StepCombatResult,
  type SurfaceKind,
  type Tile,
  type Unit,
  type UnitId,
} from "./types.js";

// ---------------------------------------------------------------------------
// Construction helpers (used by tests / future data loading)
// ---------------------------------------------------------------------------

export function createArena(
  overrides: ReadonlyMap<string, Partial<Tile>> = new Map(),
): Arena {
  const tiles: Tile[][] = [];
  for (let y = 0; y < ARENA_HEIGHT; y++) {
    const row: Tile[] = [];
    for (let x = 0; x < ARENA_WIDTH; x++) {
      const o = overrides.get(`${x},${y}`);
      row.push({
        x, y,
        surface: o?.surface ?? "none",
        surfaceTurnsLeft: o?.surfaceTurnsLeft ?? 0, // 0 = permanent when surface is set
        blocked: o?.blocked ?? false,
      });
    }
    tiles.push(row);
  }
  return { width: ARENA_WIDTH, height: ARENA_HEIGHT, tiles };
}

/** Initiative desc, unit id asc as a deterministic tie-break. Dead units stay in the order but are skipped. */
export function computeTurnOrder(units: readonly Unit[]): UnitId[] {
  return [...units]
    .sort((a, b) => b.initiative - a.initiative || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((u) => u.id);
}

export function createCombatState(
  arena: Arena,
  units: readonly Unit[],
  abilityDefinitions: readonly AbilityDefinition[] = [],
): CombatState {
  const abilities: Record<AbilityId, AbilityDefinition> = {};
  for (const def of abilityDefinitions) {
    if (abilities[def.id]) throw new Error(`Duplicate ability id: ${def.id}`);
    abilities[def.id] = def;
  }
  const byId: Record<UnitId, Unit> = {};
  for (const u of units) {
    if (byId[u.id]) throw new Error(`Duplicate unit id: ${u.id}`);
    for (const abilityId of u.abilities) {
      if (!abilities[abilityId]) throw new Error(`Unit ${u.id} references unknown ability: ${abilityId}`);
    }
    byId[u.id] = cloneUnit(u);
  }
  const turnOrder = computeTurnOrder(units);
  const outcome = computeCombatOutcome(Object.values(byId));
  const firstAlive =
    outcome === "inProgress" ? turnOrder.find((id) => byId[id] && isAlive(byId[id])) : undefined;
  const turnIndex = firstAlive ? turnOrder.indexOf(firstAlive) : 0;
  const firstUnit = firstAlive ? byId[firstAlive] : undefined;
  if (firstUnit) resetTurnResources(firstUnit);
  return {
    arena: cloneArena(arena),
    abilities,
    units: byId,
    activeUnitId: firstAlive ?? null,
    turnOrder,
    turnIndex,
    round: 1,
    outcome,
  };
}

// ---------------------------------------------------------------------------
// stepCombat
// ---------------------------------------------------------------------------

export function stepCombat(state: CombatState, action: CombatAction): StepCombatResult {
  if (state.outcome !== "inProgress") {
    // Combat is over: every further action is rejected, state untouched.
    switch (action.type) {
      case "MOVE":
        return {
          nextState: state,
          events: [{ type: "UNIT_MOVE_REJECTED", unitId: action.unitId, reason: "combatOver", destination: action.destination }],
        };
      case "USE_ABILITY":
        return {
          nextState: state,
          events: [{
            type: "ABILITY_REJECTED", unitId: action.unitId, abilityId: action.abilityId,
            reason: "combatOver", ...(action.target ? { target: action.target } : {}),
          }],
        };
      case "END_TURN":
        return {
          nextState: state,
          events: [{ type: "TURN_END_REJECTED", unitId: action.unitId, reason: "combatOver" }],
        };
    }
  }
  switch (action.type) {
    case "MOVE":
      return handleMove(state, action);
    case "USE_ABILITY":
      return handleUseAbility(state, action);
    case "END_TURN":
      return handleEndTurn(state, action);
  }
}

/** Outcome from living teams: victory = no living enemies, defeat = no living players, both gone = draw. */
export function computeCombatOutcome(units: Iterable<Unit>): CombatState["outcome"] {
  let playerAlive = false;
  let enemyAlive = false;
  for (const u of units) {
    if (!isAlive(u)) continue;
    if (u.team === "player") playerAlive = true;
    else if (u.team === "enemy") enemyAlive = true;
  }
  if (!playerAlive && !enemyAlive) return "draw";
  if (!enemyAlive) return "victory";
  if (!playerAlive) return "defeat";
  return "inProgress";
}

/**
 * If the cloned next state is terminal, stamps the outcome, clears the
 * active unit and appends COMBAT_ENDED. Returns true when combat ended.
 */
function tryFinishCombat(next: CombatState, events: CombatEvent[], round: number): boolean {
  if (next.outcome !== "inProgress") return true;
  const outcome = computeCombatOutcome(Object.values(next.units));
  if (outcome === "inProgress") return false;
  next.outcome = outcome;
  const ended: CombatState = { ...next, activeUnitId: null };
  Object.assign(next, ended);
  events.push({ type: "COMBAT_ENDED", outcome, round });
  return true;
}

function hasStatus(unit: Unit, statusId: string): boolean {
  return unit.statusEffects.some((s) => s.id === statusId && s.remainingTurns >= 1);
}

/**
 * Single damage pipeline for abilities, surfaces and status ticks:
 * shield absorbs first, HP takes the rest. Emits STATUS_EXPIRED when a
 * shield pool runs out; the caller emits its own damage/death events after.
 */
function dealDamage(
  target: Unit,
  rawAmount: number,
  _killerId: UnitId | null,
  events: CombatEvent[],
): { hpLoss: number; absorbed: number; armorAbsorbed: number; died: boolean } {
  let remaining = rawAmount;
  let absorbed = 0;
  const shield = target.statusEffects.find((s) => s.id === "shield" && s.remainingTurns >= 1 && s.magnitude > 0);
  if (shield) {
    absorbed = Math.min(shield.magnitude, remaining);
    shield.magnitude -= absorbed;
    remaining -= absorbed;
    if (shield.magnitude <= 0) {
      target.statusEffects = target.statusEffects.filter((s) => s !== shield);
      events.push({ type: "STATUS_EXPIRED", unitId: target.id, statusId: "shield" });
    }
  }
  const armorAbsorbed = Math.min(Math.max(0, target.armor), remaining);
  remaining -= armorAbsorbed;
  const hpLoss = Math.min(remaining, target.hp);
  target.hp -= hpLoss;
  return { hpLoss, absorbed, armorAbsorbed, died: target.hp <= 0 };
}

/**
 * Start-of-own-turn status processing: burning/regen ticks, then duration
 * decrement + expiry. Returns whether the unit is stunned this turn
 * (checked before decrementing, so duration N stuns N own turns).
 */
function processStatusTicksAtTurnStart(unit: Unit, events: CombatEvent[]): { stunned: boolean } {
  for (const status of [...unit.statusEffects]) {
    if (!isAlive(unit)) break;
    if (status.id === "burning") {
      const r = dealDamage(unit, status.magnitude, status.sourceId, events);
      events.push({
        type: "STATUS_TICKED", unitId: unit.id, statusId: status.id, effect: "damage",
        amount: r.hpLoss, shieldAbsorbed: r.absorbed, armorAbsorbed: r.armorAbsorbed, targetHpAfter: unit.hp,
      });
      if (r.died) events.push({ type: "UNIT_DIED", unitId: unit.id, killerId: status.sourceId });
    } else if (status.id === "regen") {
      const healed = Math.min(status.magnitude, unit.maxHp - unit.hp);
      unit.hp += healed;
      events.push({
        type: "STATUS_TICKED", unitId: unit.id, statusId: status.id, effect: "heal",
        amount: healed, shieldAbsorbed: 0, armorAbsorbed: 0, targetHpAfter: unit.hp,
      });
    }
  }
  const stunned = isAlive(unit) && hasStatus(unit, "stun");
  const kept: typeof unit.statusEffects = [];
  for (const status of unit.statusEffects) {
    status.remainingTurns -= 1;
    if (status.remainingTurns <= 0) {
      events.push({ type: "STATUS_EXPIRED", unitId: unit.id, statusId: status.id });
    } else {
      kept.push(status);
    }
  }
  unit.statusEffects = kept;
  return { stunned };
}

function handleMove(
  state: CombatState,
  action: Extract<CombatAction, { type: "MOVE" }>,
): StepCombatResult {
  const reject = (reason: MoveRejectReason): StepCombatResult => ({
    nextState: state,
    events: [
      { type: "UNIT_MOVE_REJECTED", unitId: action.unitId, reason, destination: action.destination },
    ],
  });

  const unit = state.units[action.unitId];
  if (!unit) return reject("unitNotFound");
  if (!isAlive(unit)) return reject("unitDead");
  if (state.activeUnitId !== unit.id) return reject("notActiveUnit");
  if (hasStatus(unit, "stun")) return reject("stunned");

  const dest = action.destination;
  if (!inBounds(state.arena, dest)) return reject("destinationOutOfBounds");
  if (tileAt(state.arena, dest)?.blocked) return reject("destinationBlocked");
  if (occupiedByLivingUnit(state, dest, unit.id)) return reject("destinationOccupied");

  // Already there: a free no-op move, still a success.
  if (samePos(unit.pos, dest)) {
    return {
      nextState: state,
      events: [
        {
          type: "UNIT_MOVED", unitId: unit.id, from: unit.pos, to: dest,
          path: [], movementSpent: 0, movementLeft: unit.movementLeft,
        },
      ],
    };
  }

  let path: Position[] | MoveRejectReason;
  path = action.path
    ? validateProvidedPath(state, unit, action.path, dest)
    : (findPath(state, unit.pos, dest, unit.id) ?? "noPath");
  if (typeof path === "string") return reject(path);

  // Ice tiles on the route charge +1 extra movement point each (checked upfront).
  const fullCost =
    path.length +
    path.filter((p) => tileAt(state.arena, p)?.surface === "ice").length;
  if (fullCost > unit.movementLeft) return reject("insufficientMovement");

  const next = cloneState(state);
  const moved = next.units[unit.id];
  if (!moved) return reject("unitNotFound"); // unreachable, keeps types honest
  const from = { ...moved.pos };

  // Walk the path tile by tile: surfaces trigger on every entered tile,
  // and a lethal surface stops the unit on the tile where it died.
  const traversed: Position[] = [];
  const surfaceEvents: CombatEvent[] = [];
  let spent = 0;
  for (const stepTile of path) {
    const surface = tileAt(next.arena, stepTile)?.surface ?? "none";
    const stepCost = 1 + (surface === "ice" ? 1 : 0);
    spent += stepCost;
    moved.movementLeft -= stepCost;
    moved.pos = { ...stepTile };
    traversed.push({ ...stepTile });
    if (surface !== "none") {
      applySurfaceEffect(next, moved, stepTile, surface, "enter", surfaceEvents);
      if (!isAlive(moved)) break;
    }
  }

  const events: CombatEvent[] = [
    {
      type: "UNIT_MOVED", unitId: unit.id, from, to: { ...moved.pos },
      path: traversed, movementSpent: spent, movementLeft: moved.movementLeft,
    },
    ...surfaceEvents,
  ];
  tryFinishCombat(next, events, next.round);
  return { nextState: next, events };
}

/**
 * USE_ABILITY. Range is Manhattan. Reaction abilities may be used by a
 * non-active living unit (spends its reaction); everything else requires
 * the active unit. Threat: any unit-affecting effect adds threat on the
 * affected unit keyed by the caster — actual damage/heal dealt plus the
 * definition's flat threatAmount (threat-only effects add their amount).
 */
function handleUseAbility(
  state: CombatState,
  action: Extract<CombatAction, { type: "USE_ABILITY" }>,
): StepCombatResult {
  const reject = (reason: AbilityRejectReason): StepCombatResult => ({
    nextState: state,
    events: [
      {
        type: "ABILITY_REJECTED", unitId: action.unitId, abilityId: action.abilityId,
        reason, ...(action.target ? { target: action.target } : {}),
      },
    ],
  });

  const caster = state.units[action.unitId];
  if (!caster) return reject("unitNotFound");
  if (!isAlive(caster)) return reject("unitDead");

  const def = state.abilities[action.abilityId];
  if (!def) return reject("abilityNotFound");
  if (!caster.abilities.includes(def.id)) return reject("abilityNotKnown");

  if (hasStatus(caster, "stun")) return reject("stunned");
  const isReaction = def.actionCost === "reaction";
  if (!isReaction && state.activeUnitId !== caster.id) return reject("notActiveUnit");
  const spentReason = economySpentReason(caster, def.actionCost);
  if (spentReason) return reject(spentReason);
  if (def.resourceCost > caster.resource.current) return reject("insufficientResource");
  if ((caster.cooldowns[def.id] ?? 0) > 0) return reject("onCooldown");
  if (def.movementCost > caster.movementLeft) return reject("insufficientMovement");

  const targetPoint: Position | undefined =
    def.target === "self" ? { ...caster.pos } : action.target ? { ...action.target } : undefined;
  if (!targetPoint) return reject("targetMissing");
  if (!inBounds(state.arena, targetPoint)) return reject("targetOutOfBounds");
  if (manhattan(caster.pos, targetPoint) > def.range) return reject("targetOutOfRange");
  if (def.requiresLineOfSight && !hasLineOfSight(state.arena, caster.pos, targetPoint)) {
    return reject("lineOfSightBlocked");
  }
  if (tileAt(state.arena, targetPoint)?.blocked) return reject("targetBlocked");

  let primaryTarget: Unit | undefined;
  if (def.target === "unit") {
    primaryTarget = livingUnitAt(state, targetPoint);
    if (!primaryTarget) return reject("noUnitAtTarget");
  }

  const affected = affectedUnits(state, caster, def, targetPoint, primaryTarget);
  const next = cloneState(state);
  const nextCaster = next.units[caster.id];
  if (!nextCaster) return reject("unitNotFound"); // unreachable guard

  spendAbilityCosts(nextCaster, def);
  if (def.cooldownTurns > 0) {
    nextCaster.cooldowns = { ...nextCaster.cooldowns, [def.id]: def.cooldownTurns };
  }

  const events: CombatEvent[] = [
    { type: "ABILITY_USED", unitId: caster.id, abilityId: def.id, target: targetPoint, actionCost: def.actionCost },
  ];

  for (const effect of def.effects) {
    if (effect.type === "damage") {
      for (const target of affected) {
        const unit = next.units[target.id];
        if (!unit || !isAlive(unit)) continue;
        const r = dealDamage(unit, effect.amount, caster.id, events);
        const threatGenerated = r.hpLoss + r.absorbed + r.armorAbsorbed + (def.threatAmount ?? 0);
        addThreat(unit, caster.id, threatGenerated);
        events.push({
          type: "DAMAGE_DEALT", sourceId: caster.id, targetId: unit.id, amount: r.hpLoss,
          damageKind: effect.damageKind, targetHpAfter: unit.hp, threatGenerated,
          shieldAbsorbed: r.absorbed, armorAbsorbed: r.armorAbsorbed,
        });
        if (r.died) events.push({ type: "UNIT_DIED", unitId: unit.id, killerId: caster.id });
      }
    } else if (effect.type === "applyStatus") {
      if (effect.durationTurns >= 1) {
        for (const target of affected) {
          const unit = next.units[target.id];
          if (!unit || !isAlive(unit)) continue;
          const fresh = {
            id: effect.statusId, remainingTurns: effect.durationTurns,
            magnitude: effect.magnitude, sourceId: caster.id,
          };
          const existing = unit.statusEffects.findIndex((s) => s.id === effect.statusId);
          unit.statusEffects =
            existing >= 0
              ? unit.statusEffects.map((s, i) => (i === existing ? fresh : s))
              : [...unit.statusEffects, fresh];
          events.push({
            type: "STATUS_APPLIED", sourceId: caster.id, targetId: unit.id,
            statusId: effect.statusId, magnitude: effect.magnitude,
            remainingTurns: effect.durationTurns,
          });
        }
      }
    } else if (effect.type === "heal") {
      for (const target of affected) {
        const unit = next.units[target.id];
        if (!unit || !isAlive(unit)) continue;
        const healed = Math.min(effect.amount, unit.maxHp - unit.hp);
        unit.hp += healed;
        const threatGenerated = healed + (def.threatAmount ?? 0);
        addThreat(unit, caster.id, threatGenerated);
        events.push({
          type: "UNIT_HEALED", sourceId: caster.id, targetId: unit.id, amount: healed,
          targetHpAfter: unit.hp, threatGenerated,
        });
      }
    } else if (effect.type === "threat") {
      for (const target of affected) {
        const unit = next.units[target.id];
        if (!unit || !isAlive(unit)) continue;
        const total = addThreat(unit, caster.id, effect.amount);
        events.push({
          type: "THREAT_GENERATED", sourceId: caster.id, targetId: unit.id,
          amount: effect.amount, threatTotal: total,
        });
      }
    } else {
      // applySurface lands on the target point only (area surfaces come later).
      const tile = tileAt(next.arena, targetPoint);
      if (tile && !tile.blocked && effect.surface !== "none") {
        tile.surface = effect.surface;
        tile.surfaceTurnsLeft = effect.durationTurns;
        events.push({
          type: "SURFACE_APPLIED", sourceId: caster.id, position: { ...targetPoint },
          surface: effect.surface, turnsLeft: effect.durationTurns,
        });
      }
    }
  }

  tryFinishCombat(next, events, next.round);
  return { nextState: next, events };
}

function handleEndTurn(
  state: CombatState,
  action: Extract<CombatAction, { type: "END_TURN" }>,
): StepCombatResult {
  const unit = state.units[action.unitId];
  if (!unit) {
    return {
      nextState: state,
      events: [{ type: "TURN_END_REJECTED", unitId: action.unitId, reason: "unitNotFound" }],
    };
  }
  if (state.activeUnitId !== unit.id) {
    return {
      nextState: state,
      events: [{ type: "TURN_END_REJECTED", unitId: action.unitId, reason: "notActiveUnit" }],
    };
  }

  const events: CombatEvent[] = [
    { type: "TURN_ENDED", unitId: unit.id, round: state.round },
  ];

  const next = cloneState(state);
  let searchIndex = state.turnIndex;
  let round = state.round;

  // Advance to the next living unit. A unit that dies to its standing
  // surface at turn start never acts: emit its death + TURN_ENDED and keep advancing.
  for (let attempt = 0; attempt <= next.turnOrder.length; attempt++) {
    const nextId = findNextAliveUnitIdFrom(next, searchIndex);
    if (!nextId) {
      return { nextState: { ...next, activeUnitId: null, turnIndex: searchIndex, round }, events };
    }
    const nextUnit = next.units[nextId];
    if (!nextUnit) return { nextState: state, events }; // unreachable guard

    const nextIndex = next.turnOrder.indexOf(nextId);
    if (nextIndex <= searchIndex) {
      round += 1;
      tickSurfaces(next);
    }
    searchIndex = nextIndex;
    resetTurnResources(nextUnit);

    // Status ticks first (burning/regen), then the standing surface, then stun.
    const { stunned } = processStatusTicksAtTurnStart(nextUnit, events);

    if (isAlive(nextUnit)) {
      const standing = tileAt(next.arena, nextUnit.pos)?.surface ?? "none";
      if (standing === "fire" || standing === "fel") {
        applySurfaceEffect(next, nextUnit, nextUnit.pos, standing, "turnStart", events);
      }
    }

    if (!isAlive(nextUnit)) {
      events.push({ type: "TURN_ENDED", unitId: nextId, round });
      if (tryFinishCombat(next, events, round)) {
        return { nextState: { ...next, activeUnitId: null, turnIndex: searchIndex, round }, events };
      }
      continue;
    }

    if (stunned) {
      events.push({ type: "TURN_SKIPPED", unitId: nextId, reason: "stun" });
      events.push({ type: "TURN_ENDED", unitId: nextId, round });
      continue;
    }

    events.push({ type: "TURN_STARTED", unitId: nextId, round, turnIndex: nextIndex });
    return { nextState: { ...next, activeUnitId: nextId, turnIndex: nextIndex, round }, events };
  }
  return { nextState: { ...next, activeUnitId: null, turnIndex: searchIndex, round }, events };
}

// ---------------------------------------------------------------------------
// Surface effects (deterministic, no source unit — hence UNIT_DIED killerId null)
// ---------------------------------------------------------------------------

const SURFACE_EFFECTS: Record<
  Exclude<SurfaceKind, "none">,
  { readonly damage: number; readonly resourceDrain: number; readonly extraMovementCost: number }
> = {
  fire: { damage: 3, resourceDrain: 0, extraMovementCost: 0 },
  ice: { damage: 0, resourceDrain: 0, extraMovementCost: 1 },
  fel: { damage: 2, resourceDrain: 1, extraMovementCost: 0 },
};

/**
 * Applies one surface trigger to `unit` (inside an already-cloned state) and
 * appends SURFACE_TRIGGERED (+ UNIT_DIED on death) to `events`.
 */
function applySurfaceEffect(
  _state: CombatState,
  unit: Unit,
  position: Position,
  surface: Exclude<SurfaceKind, "none">,
  cause: "enter" | "turnStart",
  events: CombatEvent[],
): void {
  const effect = SURFACE_EFFECTS[surface];
  const r = dealDamage(unit, effect.damage, null, events);
  const resourceDrained = Math.min(effect.resourceDrain, unit.resource.current);
  if (resourceDrained > 0) {
    unit.resource = { ...unit.resource, current: unit.resource.current - resourceDrained };
  }
  events.push({
    type: "SURFACE_TRIGGERED", unitId: unit.id, position: { ...position }, surface, cause,
    damageDealt: r.hpLoss, shieldAbsorbed: r.absorbed, armorAbsorbed: r.armorAbsorbed, resourceDrained, targetHpAfter: unit.hp,
    movementExtraCost: cause === "enter" ? effect.extraMovementCost : 0,
  });
  if (r.died) events.push({ type: "UNIT_DIED", unitId: unit.id, killerId: null });
}

// ---------------------------------------------------------------------------
// Pathfinding / validation
// ---------------------------------------------------------------------------

const DIRS: readonly Position[] = [
  { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 },
];

/** BFS shortest path (4-directional). Excludes `from`, includes `to`. Null when unreachable. */
function findPath(
  state: CombatState,
  from: Position,
  to: Position,
  moverId: UnitId,
): Position[] | null {
  const key = (p: Position) => `${p.x},${p.y}`;
  const cameFrom = new Map<string, Position>();
  const visited = new Set<string>([key(from)]);
  const queue: Position[] = [{ ...from }];

  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) break;
    if (samePos(cur, to)) break;
    for (const d of DIRS) {
      const n = { x: cur.x + d.x, y: cur.y + d.y };
      const k = key(n);
      if (visited.has(k) || !inBounds(state.arena, n)) continue;
      if (tileAt(state.arena, n)?.blocked) continue;
      if (occupiedByLivingUnit(state, n, moverId)) continue;
      visited.add(k);
      cameFrom.set(k, cur);
      queue.push(n);
    }
  }

  if (!visited.has(key(to))) return null;
  const path: Position[] = [];
  let cur: Position = to;
  while (!samePos(cur, from)) {
    path.push(cur);
    const prev = cameFrom.get(key(cur));
    if (!prev) return null;
    cur = prev;
  }
  return path.reverse();
}

function validateProvidedPath(
  state: CombatState,
  unit: Unit,
  path: readonly Position[],
  destination: Position,
): Position[] | MoveRejectReason {
  if (path.length === 0) return "pathDoesNotEndAtDestination";
  let prev = unit.pos;
  for (const step of path) {
    if (!inBounds(state.arena, step)) return "pathOutOfBounds";
    if (Math.abs(step.x - prev.x) + Math.abs(step.y - prev.y) !== 1) return "pathNotContiguous";
    if (tileAt(state.arena, step)?.blocked) return "pathBlocked";
    if (occupiedByLivingUnit(state, step, unit.id)) return "pathOccupied";
    prev = step;
  }
  if (!samePos(prev, destination)) return "pathDoesNotEndAtDestination";
  return path.map((p) => ({ ...p }));
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function economySpentReason(unit: Unit, cost: ActionKind): AbilityRejectReason | null {
  if (cost === "action" && !unit.actionEconomy.actionAvailable) return "actionSpent";
  if (cost === "bonusAction" && !unit.actionEconomy.bonusActionAvailable) return "bonusActionSpent";
  if (cost === "reaction" && !unit.actionEconomy.reactionAvailable) return "reactionSpent";
  return null;
}

function spendAbilityCosts(unit: Unit, def: AbilityDefinition): void {
  if (def.actionCost === "action") unit.actionEconomy = { ...unit.actionEconomy, actionAvailable: false };
  else if (def.actionCost === "bonusAction") unit.actionEconomy = { ...unit.actionEconomy, bonusActionAvailable: false };
  else if (def.actionCost === "reaction") unit.actionEconomy = { ...unit.actionEconomy, reactionAvailable: false };
  if (def.resourceCost > 0) {
    unit.resource = { ...unit.resource, current: unit.resource.current - def.resourceCost };
  }
  unit.movementLeft -= def.movementCost;
}

function addThreat(target: Unit, sourceId: UnitId, amount: number): number {
  const total = (target.threat[sourceId] ?? 0) + amount;
  target.threat = { ...target.threat, [sourceId]: total };
  return total;
}

function manhattan(a: Position, b: Position): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/** Living units within the ability's Manhattan radius of the target point, in turn order (deterministic). */
function affectedUnits(
  state: CombatState,
  _caster: Unit,
  def: AbilityDefinition,
  targetPoint: Position,
  _primary: Unit | undefined,
): Unit[] {
  const radius = def.areaRadius ?? 0;
  const order = new Map(state.turnOrder.map((id, i) => [id, i] as const));
  return Object.values(state.units)
    .filter((u) => isAlive(u) && manhattan(u.pos, targetPoint) <= radius)
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

function livingUnitAt(state: CombatState, pos: Position): Unit | undefined {
  return Object.values(state.units).find((u) => isAlive(u) && samePos(u.pos, pos));
}

/** Integer Bresenham line; intermediate blocked tiles block sight. Endpoints never block. */
function hasLineOfSight(arena: Arena, from: Position, to: Position): boolean {
  let { x, y } = from;
  const dx = Math.abs(to.x - x);
  const dy = Math.abs(to.y - y);
  const sx = x < to.x ? 1 : -1;
  const sy = y < to.y ? 1 : -1;
  let err = dx - dy;
  for (let guard = 0; guard < 64; guard++) {
    if (x === to.x && y === to.y) return true;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
    if (x === to.x && y === to.y) return true;
    if (tileAt(arena, { x, y })?.blocked) return false;
  }
  return true;
}

function findNextAliveUnitIdFrom(state: CombatState, fromIndex: number): UnitId | null {
  const n = state.turnOrder.length;
  if (n === 0) return null;
  for (let step = 1; step <= n; step++) {
    const id = state.turnOrder[(fromIndex + step) % n];
    const u = id ? state.units[id] : undefined;
    if (id && u && isAlive(u)) return id;
  }
  return null;
}

function resetTurnResources(unit: Unit): void {
  unit.movementLeft = unit.movementPerTurn;
  unit.actionEconomy = {
    actionAvailable: true,
    bonusActionAvailable: true,
    reactionAvailable: true,
  };
  // Cooldowns tick down at the start of the owner's own turn.
  const cooldowns: Record<AbilityId, number> = {};
  for (const [id, left] of Object.entries(unit.cooldowns)) {
    if (left > 1) cooldowns[id] = left - 1;
  }
  unit.cooldowns = cooldowns;
}

/** Temporary surfaces tick down when a new round starts; permanent ones (0) never expire. */
function tickSurfaces(state: CombatState): void {
  for (const row of state.arena.tiles) {
    for (const tile of row) {
      if (tile.surfaceTurnsLeft > 0) {
        tile.surfaceTurnsLeft -= 1;
        if (tile.surfaceTurnsLeft === 0) tile.surface = "none";
      }
    }
  }
}

function inBounds(arena: Arena, p: Position): boolean {
  return (
    Number.isInteger(p.x) && Number.isInteger(p.y) &&
    p.x >= 0 && p.y >= 0 && p.x < arena.width && p.y < arena.height
  );
}

function tileAt(arena: Arena, p: Position): Tile | undefined {
  return arena.tiles[p.y]?.[p.x];
}

function samePos(a: Position, b: Position): boolean {
  return a.x === b.x && a.y === b.y;
}

function occupiedByLivingUnit(state: CombatState, pos: Position, ignoreUnitId: UnitId): boolean {
  return Object.values(state.units).some(
    (u) => u.id !== ignoreUnitId && isAlive(u) && samePos(u.pos, pos),
  );
}

function cloneUnit(u: Unit): Unit {
  return {
    ...u,
    pos: { ...u.pos },
    resource: { ...u.resource },
    actionEconomy: { ...u.actionEconomy },
    threat: { ...u.threat },
    cooldowns: { ...u.cooldowns },
    abilities: [...u.abilities],
    statusEffects: u.statusEffects.map((s) => ({ ...s })),
  };
}

function cloneArena(a: Arena): Arena {
  return {
    width: a.width,
    height: a.height,
    tiles: a.tiles.map((row) => row.map((t) => ({ ...t }))),
  };
}

function cloneState(s: CombatState): CombatState {
  const units: Record<UnitId, Unit> = {};
  for (const [id, u] of Object.entries(s.units)) units[id] = cloneUnit(u);
  const abilities: Record<AbilityId, AbilityDefinition> = {};
  for (const [id, def] of Object.entries(s.abilities)) {
    abilities[id] = { ...def, effects: def.effects.map((e) => ({ ...e })) };
  }
  return {
    arena: cloneArena(s.arena),
    abilities,
    units,
    activeUnitId: s.activeUnitId,
    turnOrder: [...s.turnOrder],
    turnIndex: s.turnIndex,
    round: s.round,
    outcome: s.outcome,
  };
}
