/**
 * Enemy AI: pure, deterministic, no Three.js/DOM.
 *
 * chooseEnemyAction(state) returns the next CombatAction for the currently
 * active enemy unit (or null when it is not an enemy's turn). Every
 * candidate is validated by dry-running stepCombat, so the AI contains no
 * duplicated combat rules — it only ranks outcomes:
 *
 * 1. Use a damaging/healing ability now (prefer hitting the primary target:
 *    the opponent with the highest threat against this unit).
 * 2. Otherwise MOVE to the reachable tile closest to the primary target.
 * 3. Otherwise END_TURN.
 *
 * Reaction abilities are deliberately not used proactively (kept for
 * future reactive triggers). Ties break by ability list order, then by
 * grid position — fully deterministic for a given state.
 */
import { stepCombat } from "./combat.js";
import {
  isAlive,
  type AbilityDefinition,
  type CombatAction,
  type CombatState,
  type Position,
  type Unit,
} from "./types.js";

function manhattan(a: Position, b: Position): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/** Opponents sorted by threat against `unit` (desc), then turn order. The first is the primary target. */
function opponentsByThreat(state: CombatState, unit: Unit): Unit[] {
  const order = new Map(state.turnOrder.map((id, i) => [id, i] as const));
  return Object.values(state.units)
    .filter((u) => isAlive(u) && u.team !== unit.team)
    .sort((a, b) => {
      const byThreat = (b.threat[unit.id] ?? 0) - (a.threat[unit.id] ?? 0);
      return byThreat !== 0 ? byThreat : (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
    });
}

function livingUnitAt(state: CombatState, pos: Position): Unit | undefined {
  return Object.values(state.units).find((u) => isAlive(u) && u.pos.x === pos.x && u.pos.y === pos.y);
}

interface AbilityCandidate {
  readonly action: CombatAction;
  readonly score: number;
}

function abilityCandidates(state: CombatState, unit: Unit, primary: Unit): AbilityCandidate[] {
  const candidates: AbilityCandidate[] = [];

  for (const abilityId of unit.abilities) {
    const def: AbilityDefinition | undefined = state.abilities[abilityId];
    if (!def || def.actionCost === "reaction") continue;

    const hasDamage = def.effects.some((e) => e.type === "damage");
    const hasHeal = def.effects.some((e) => e.type === "heal");
    const hasThreat = def.effects.some((e) => e.type === "threat");
    const opponents = opponentsByThreat(state, unit);

    // Candidate target points in preference order.
    let targets: Position[] = [];
    if (def.target === "self") {
      if (!hasHeal || unit.hp < unit.maxHp) targets = [{ ...unit.pos }];
    } else if (def.target === "unit") {
      if (hasHeal && !hasDamage) {
        const hurtAllies = Object.values(state.units)
          .filter((u) => isAlive(u) && u.team === unit.team && u.hp < u.maxHp)
          .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp);
        targets = hurtAllies.map((u) => ({ ...u.pos }));
      } else {
        targets = opponents.map((u) => ({ ...u.pos }));
      }
    } else if (hasDamage) {
      targets = opponents.map((u) => ({ ...u.pos }));
    }

    for (const target of targets) {
      const action: CombatAction = { type: "USE_ABILITY", unitId: unit.id, abilityId, target };
      const probe = stepCombat(state, action);
      if (probe.events[0]?.type !== "ABILITY_USED") continue;

      const targetUnit = livingUnitAt(state, target);
      const isPrimary = targetUnit?.id === primary.id;
      const isOpponent = targetUnit !== undefined && targetUnit.team !== unit.team;
      const isAlly = targetUnit !== undefined && targetUnit.team === unit.team;

      let score = 10;
      if (hasDamage && isPrimary) score = 100;
      else if (hasDamage && isOpponent) score = 75;
      else if (hasHeal && isAlly && targetUnit) score = 80 - Math.round((targetUnit.hp / targetUnit.maxHp) * 30);
      else if (hasThreat && isPrimary) score = 40;
      else if (hasDamage) score = 60; // tile cast with no unit on it right now
      candidates.push({ action, score });
      break; // first working target per ability (targets are preference-sorted)
    }
  }
  return candidates;
}

interface MoveCandidate {
  readonly destination: Position;
  readonly distance: number;
  readonly movementLeftAfter: number;
}

/** Reachable tile (by dry-run MOVE) closest to the primary target; deterministic tie-breaks. */
function bestMove(state: CombatState, unit: Unit, primary: Unit): MoveCandidate | null {
  let best: MoveCandidate | null = null;
  for (let y = 0; y < state.arena.height; y++) {
    for (let x = 0; x < state.arena.width; x++) {
      if (x === unit.pos.x && y === unit.pos.y) continue;
      const probe = stepCombat(state, { type: "MOVE", unitId: unit.id, destination: { x, y } });
      const movedEvent = probe.events[0];
      if (movedEvent?.type !== "UNIT_MOVED") continue;
      const movedUnit = probe.nextState.units[unit.id];
      if (!movedUnit || !isAlive(movedUnit)) continue; // never suicide onto a surface on purpose
      const candidate: MoveCandidate = {
        destination: { ...movedEvent.to },
        distance: manhattan(movedEvent.to, primary.pos),
        movementLeftAfter: movedEvent.movementLeft,
      };
      const better =
        !best ||
        candidate.distance < best.distance ||
        (candidate.distance === best.distance &&
          (candidate.movementLeftAfter > best.movementLeftAfter ||
            (candidate.movementLeftAfter === best.movementLeftAfter &&
              (candidate.destination.x < best.destination.x ||
                (candidate.destination.x === best.destination.x &&
                  candidate.destination.y < best.destination.y)))));
      if (better) best = candidate;
    }
  }
  return best;
}

export function chooseEnemyAction(state: CombatState): CombatAction | null {
  if (state.outcome !== "inProgress") return null;
  const activeId = state.activeUnitId;
  const active = activeId ? state.units[activeId] : undefined;
  if (!active || !isAlive(active) || active.team !== "enemy") return null;

  const opponents = opponentsByThreat(state, active);
  const primary = opponents[0];
  if (!primary) return { type: "END_TURN", unitId: active.id };

  const candidates = abilityCandidates(state, active, primary);
  let bestAbility: AbilityCandidate | null = null;
  for (const c of candidates) {
    if (!bestAbility || c.score > bestAbility.score) bestAbility = c;
  }
  // Strong plays (hit/heal now) beat repositioning.
  if (bestAbility && bestAbility.score >= 70) return bestAbility.action;

  const move = bestMove(state, active, primary);
  if (move && move.distance < manhattan(active.pos, primary.pos)) {
    return { type: "MOVE", unitId: active.id, destination: move.destination };
  }

  if (bestAbility) return bestAbility.action;
  return { type: "END_TURN", unitId: active.id };
}
