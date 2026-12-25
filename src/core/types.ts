/**
 * Core combat types. Pure data only: no Three.js, no DOM imports allowed here.
 *
 * Treat every CombatState as immutable from the outside: stepCombat() never
 * mutates its input, it returns a cloned next state on success.
 */

export const ARENA_WIDTH = 10;
export const ARENA_HEIGHT = 10;

export type UnitId = string;
export type AbilityId = string;
export type StatusEffectId = string;
export type Team = "player" | "enemy" | "neutral";

/** Grid position. (0,0) is the top-left corner, x grows right, y grows down. */
export interface Position {
  readonly x: number;
  readonly y: number;
}

export type SurfaceKind = "none" | "fire" | "ice" | "fel";

export interface Tile {
  readonly x: number;
  readonly y: number;
  surface: SurfaceKind;
  /**
   * Turns left for a temporary surface. 0 with a surface set means permanent
   * (demo patches). Ticks down when a new round starts.
   */
  surfaceTurnsLeft: number;
  /** Wall / obstacle. A blocked tile can never be entered. impassable = blocked. */
  readonly blocked: boolean;
}

/** 10x10 arena. tiles[y][x] */
export interface Arena {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly (readonly Tile[])[];
}

export interface ResourcePool {
  readonly kind: "mana" | "energy" | "rage";
  readonly current: number;
  readonly max: number;
}

/** Action economy for one turn. Reset when the unit's turn starts. */
export interface ActionEconomy {
  actionAvailable: boolean;
  bonusActionAvailable: boolean;
  reactionAvailable: boolean;
}

/**
 * A status instance on a unit. Known ids interpreted by core:
 * - `shield`: magnitude = remaining absorb pool (damage is soaked first)
 * - `burning`: magnitude = damage taken at the start of the owner's turn
 * - `regen`: magnitude = HP healed at the start of the owner's turn
 * - `stun`: the owner's turn is skipped while remainingTurns >= 1 at turn start
 * Durations decrement at the start of the owner's own turn; 0 = expired.
 * Reapplying the same id refreshes magnitude and duration.
 */
export interface StatusEffect {
  readonly id: StatusEffectId;
  remainingTurns: number;
  magnitude: number;
  readonly sourceId: UnitId | null;
}

export type CombatOutcome = "inProgress" | "victory" | "defeat" | "draw";

export interface Unit {
  readonly id: UnitId;
  readonly name: string;
  readonly team: Team;
  pos: Position;

  hp: number;
  readonly maxHp: number;
  /** Flat damage soaked after shield, before HP (from gear/class bonuses). */
  armor: number;
  resource: ResourcePool;

  /** Movement budget per turn and what's left right now (1 tile = 1 point in step 1). */
  readonly movementPerTurn: number;
  movementLeft: number;

  /** Higher initiative acts first; ties break by unit id (deterministic). */
  readonly initiative: number;

  actionEconomy: ActionEconomy;

  /**
   * Threat (agro) *against this unit*, keyed by the threatening unit's id:
   * threat[sourceUnitId] = how much that source wants to target this unit.
   * The living enemy with the highest value is the usual primary target.
   */
  threat: Record<UnitId, number>;

  /** Remaining cooldown per ability id, in this unit's turns. Ticks at turn start. */
  cooldowns: Record<AbilityId, number>;

  readonly abilities: readonly AbilityId[];
  statusEffects: StatusEffect[];
}

export function isAlive(unit: Unit): boolean {
  return unit.hp > 0;
}

// ---------------------------------------------------------------------------
// Abilities
// ---------------------------------------------------------------------------

export type ActionKind = "action" | "bonusAction" | "reaction" | "free";
export type DamageKind = "physical" | "fire" | "ice" | "fel" | "arcane" | "healing";

export type AbilityEffect =
  | { readonly type: "damage"; readonly amount: number; readonly damageKind: DamageKind }
  | { readonly type: "heal"; readonly amount: number }
  | { readonly type: "threat"; readonly amount: number }
  | { readonly type: "applyStatus"; readonly statusId: StatusEffectId; readonly magnitude: number; readonly durationTurns: number }
  | { readonly type: "applySurface"; readonly surface: SurfaceKind; readonly durationTurns: number };

export type AbilityTargetKind = "unit" | "tile" | "self";

export interface AbilityDefinition {
  readonly id: AbilityId;
  readonly name: string;
  readonly actionCost: ActionKind;
  readonly resourceCost: number;
  readonly movementCost: number;
  readonly cooldownTurns: number;
  /** Max Manhattan distance (caster -> target point) in tiles. */
  readonly range: number;
  /** Who/what the target point must be: a living unit, any tile, or the caster. */
  readonly target: AbilityTargetKind;
  /** Manhattan radius around the target point for unit-affecting effects. Default 0 = only the target. */
  readonly areaRadius?: number;
  /** Extra flat threat added to the target on top of damage/heal actually dealt. */
  readonly threatAmount?: number;
  readonly requiresLineOfSight: boolean;
  readonly effects: readonly AbilityEffect[];
}

// ---------------------------------------------------------------------------
// Actions and events: the only way to change combat state
// ---------------------------------------------------------------------------

/**
 * MOVE: `path`, when given, is the full tile-by-tile route excluding the
 * unit's current tile and ending at `destination`. Without it, core finds
 * the shortest 4-directional path itself.
 */
export type CombatAction =
  | {
      readonly type: "MOVE";
      readonly unitId: UnitId;
      readonly destination: Position;
      readonly path?: readonly Position[];
    }
  | {
      readonly type: "USE_ABILITY";
      readonly unitId: UnitId;
      readonly abilityId: AbilityId;
      /** Target tile (unit abilities: the tile a living unit stands on). Optional for self abilities. */
      readonly target?: Position;
    }
  | { readonly type: "END_TURN"; readonly unitId: UnitId };

export type MoveRejectReason =
  | "combatOver"
  | "stunned"
  | "unitNotFound"
  | "unitDead"
  | "notActiveUnit"
  | "destinationOutOfBounds"
  | "destinationBlocked"
  | "destinationOccupied"
  | "noPath"
  | "pathOutOfBounds"
  | "pathBlocked"
  | "pathOccupied"
  | "pathNotContiguous"
  | "pathDoesNotEndAtDestination"
  | "insufficientMovement";

export type TurnRejectReason = "combatOver" | "unitNotFound" | "notActiveUnit";

export type AbilityRejectReason =
  | "combatOver"
  | "stunned"
  | "unitNotFound"
  | "unitDead"
  | "notActiveUnit"
  | "abilityNotFound"
  | "abilityNotKnown"
  | "actionSpent"
  | "bonusActionSpent"
  | "reactionSpent"
  | "insufficientResource"
  | "onCooldown"
  | "insufficientMovement"
  | "targetMissing"
  | "targetOutOfBounds"
  | "targetBlocked"
  | "noUnitAtTarget"
  | "targetOutOfRange"
  | "lineOfSightBlocked";

export type CombatEvent =
  | {
      readonly type: "UNIT_MOVED";
      readonly unitId: UnitId;
      readonly from: Position;
      readonly to: Position;
      readonly path: readonly Position[];
      readonly movementSpent: number;
      readonly movementLeft: number;
    }
  | {
      readonly type: "UNIT_MOVE_REJECTED";
      readonly unitId: UnitId;
      readonly reason: MoveRejectReason;
      readonly destination: Position;
    }
  | {
      readonly type: "ABILITY_USED";
      readonly unitId: UnitId;
      readonly abilityId: AbilityId;
      readonly target: Position;
      readonly actionCost: ActionKind;
    }
  | {
      readonly type: "DAMAGE_DEALT";
      readonly sourceId: UnitId;
      readonly targetId: UnitId;
      readonly amount: number;
      readonly damageKind: DamageKind;
      readonly targetHpAfter: number;
      readonly threatGenerated: number;
      /** Damage soaked by a shield status before reaching HP. */
      readonly shieldAbsorbed: number;
      /** Damage soaked by armor after the shield. */
      readonly armorAbsorbed: number;
    }
  | {
      readonly type: "UNIT_HEALED";
      readonly sourceId: UnitId;
      readonly targetId: UnitId;
      readonly amount: number;
      readonly targetHpAfter: number;
      readonly threatGenerated: number;
    }
  | {
      readonly type: "THREAT_GENERATED";
      readonly sourceId: UnitId;
      readonly targetId: UnitId;
      readonly amount: number;
      readonly threatTotal: number;
    }
  | {
      readonly type: "SURFACE_APPLIED";
      readonly sourceId: UnitId;
      readonly position: Position;
      readonly surface: Exclude<SurfaceKind, "none">;
      readonly turnsLeft: number;
    }
  | {
      readonly type: "SURFACE_TRIGGERED";
      readonly unitId: UnitId;
      readonly position: Position;
      readonly surface: Exclude<SurfaceKind, "none">;
      readonly cause: "enter" | "turnStart";
      readonly damageDealt: number;
      readonly shieldAbsorbed: number;
      readonly armorAbsorbed: number;
      readonly resourceDrained: number;
      readonly targetHpAfter: number;
      /** Extra movement points this surface charged (ice, on enter only; 0 otherwise). */
      readonly movementExtraCost: number;
    }
  | {
      readonly type: "STATUS_APPLIED";
      readonly sourceId: UnitId;
      readonly targetId: UnitId;
      readonly statusId: StatusEffectId;
      readonly magnitude: number;
      readonly remainingTurns: number;
    }
  | {
      readonly type: "STATUS_TICKED";
      readonly unitId: UnitId;
      readonly statusId: StatusEffectId;
      readonly effect: "damage" | "heal";
      readonly amount: number;
      readonly shieldAbsorbed: number;
      readonly armorAbsorbed: number;
      readonly targetHpAfter: number;
    }
  | {
      readonly type: "STATUS_EXPIRED";
      readonly unitId: UnitId;
      readonly statusId: StatusEffectId;
    }
  | { readonly type: "TURN_SKIPPED"; readonly unitId: UnitId; readonly reason: "stun" }
  | {
      readonly type: "COMBAT_ENDED";
      readonly outcome: Exclude<CombatOutcome, "inProgress">;
      readonly round: number;
    }
  | { readonly type: "UNIT_DIED"; readonly unitId: UnitId; readonly killerId: UnitId | null }
  | {
      readonly type: "ABILITY_REJECTED";
      readonly unitId: UnitId;
      readonly abilityId: AbilityId;
      readonly reason: AbilityRejectReason;
      readonly target?: Position;
    }
  | { readonly type: "TURN_ENDED"; readonly unitId: UnitId; readonly round: number }
  | {
      readonly type: "TURN_STARTED";
      readonly unitId: UnitId;
      readonly round: number;
      readonly turnIndex: number;
    }
  | {
      readonly type: "TURN_END_REJECTED";
      readonly unitId: UnitId;
      readonly reason: TurnRejectReason;
    };

export interface CombatState {
  readonly arena: Arena;
  /** Ability definition book, keyed by ability id. Part of state so stepCombat stays pure. */
  readonly abilities: Readonly<Record<AbilityId, AbilityDefinition>>;
  readonly units: Readonly<Record<UnitId, Unit>>;
  /** Acting unit, or null when nobody alive can act. */
  readonly activeUnitId: UnitId | null;
  /** Initiative order, computed once at creation. */
  readonly turnOrder: readonly UnitId[];
  /** Index of activeUnitId inside turnOrder (0 when activeUnitId is null). */
  readonly turnIndex: number;
  readonly round: number;
  /** Terminal once set: victory = enemy team extinct, defeat = player team extinct, draw = both. */
  outcome: CombatOutcome;
}

export interface StepCombatResult {
  readonly nextState: CombatState;
  readonly events: readonly CombatEvent[];
}
