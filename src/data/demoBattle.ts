/**
 * Demo battle scenario (static data only). Combat rules stay in core;
 * this file just describes an arena, units and ability definitions.
 */
import { createArena, createCombatState } from "../core/combat.js";
import type { AbilityDefinition, CombatState, Team, Unit } from "../core/types.js";

function unit(partial: Pick<Unit, "id" | "name" | "pos" | "initiative"> & Partial<Unit> & { team: Team }): Unit {
  return {
    maxHp: 24,
    hp: 24,
    resource: { kind: "mana", current: 6, max: 10 },
    movementPerTurn: 5,
    movementLeft: 5,
    actionEconomy: { actionAvailable: true, bonusActionAvailable: true, reactionAvailable: true },
    threat: {},
    cooldowns: {},
    abilities: [],
    statusEffects: [],
    ...partial,
  };
}

const key = (x: number, y: number) => `${x},${y}`;

export const ABILITY_DEFINITIONS: readonly AbilityDefinition[] = [
  // Knight — melee damage with tank threat, bonus-action taunt, self heal.
  {
    id: "sword-strike", name: "Удар мечом", actionCost: "action", resourceCost: 0, movementCost: 0,
    cooldownTurns: 0, range: 1, target: "unit", threatAmount: 3, requiresLineOfSight: false,
    effects: [{ type: "damage", amount: 7, damageKind: "physical" }],
  },
  {
    id: "provoke", name: "Провокация", actionCost: "bonusAction", resourceCost: 2, movementCost: 0,
    cooldownTurns: 2, range: 5, target: "unit", requiresLineOfSight: false,
    effects: [{ type: "threat", amount: 6 }],
  },
  {
    id: "bandage", name: "Перевязка", actionCost: "action", resourceCost: 3, movementCost: 0,
    cooldownTurns: 3, range: 0, target: "self", requiresLineOfSight: false,
    effects: [{ type: "heal", amount: 5 }],
  },
  {
    id: "shield-wall", name: "Железная выдержка", actionCost: "bonusAction", resourceCost: 2, movementCost: 0,
    cooldownTurns: 3, range: 0, target: "self", requiresLineOfSight: false,
    effects: [{ type: "applyStatus", statusId: "shield", magnitude: 6, durationTurns: 2 }],
  },
  // Mage — area fireball that paints fire, cheap bolt, ice heal that paints ice.
  {
    id: "fireball", name: "Огненный шар", actionCost: "action", resourceCost: 4, movementCost: 0,
    cooldownTurns: 2, range: 6, target: "tile", areaRadius: 1, requiresLineOfSight: true,
    effects: [
      { type: "damage", amount: 6, damageKind: "fire" },
      { type: "applyStatus", statusId: "burning", magnitude: 2, durationTurns: 2 },
      { type: "applySurface", surface: "fire", durationTurns: 2 },
    ],
  },
  {
    id: "arcane-bolt", name: "Дуговой разряд", actionCost: "action", resourceCost: 2, movementCost: 0,
    cooldownTurns: 0, range: 5, target: "unit", requiresLineOfSight: true,
    effects: [{ type: "damage", amount: 4, damageKind: "arcane" }],
  },
  {
    id: "frost-mend", name: "Ледяное исцеление", actionCost: "action", resourceCost: 3, movementCost: 0,
    cooldownTurns: 2, range: 5, target: "unit", requiresLineOfSight: true,
    effects: [
      { type: "heal", amount: 6 },
      { type: "applyStatus", statusId: "shield", magnitude: 4, durationTurns: 2 },
      { type: "applySurface", surface: "ice", durationTurns: 2 },
    ],
  },
  // Goblins — crude stab, fel paint shot, off-turn reaction shriek.
  {
    id: "crude-stab", name: "Тычок", actionCost: "action", resourceCost: 0, movementCost: 0,
    cooldownTurns: 0, range: 1, target: "unit", requiresLineOfSight: false,
    effects: [{ type: "damage", amount: 4, damageKind: "physical" }],
  },
  {
    id: "fel-spit", name: "Плевок скверны", actionCost: "action", resourceCost: 2, movementCost: 0,
    cooldownTurns: 2, range: 4, target: "tile", requiresLineOfSight: false,
    effects: [
      { type: "damage", amount: 3, damageKind: "fel" },
      { type: "applySurface", surface: "fel", durationTurns: 2 },
    ],
  },
  {
    id: "goblin-shriek", name: "Визг", actionCost: "reaction", resourceCost: 0, movementCost: 0,
    cooldownTurns: 1, range: 3, target: "unit", requiresLineOfSight: false,
    effects: [
      { type: "threat", amount: 3 },
      { type: "applyStatus", statusId: "stun", magnitude: 0, durationTurns: 1 },
    ],
  },
];

const KNIGHT_ABILITIES = ["sword-strike", "provoke", "bandage", "shield-wall"] as const;
const MAGE_ABILITIES = ["fireball", "arcane-bolt", "frost-mend"] as const;
const GOBLIN_ABILITIES = ["crude-stab", "fel-spit", "goblin-shriek"] as const;

export function createDemoCombatState(): CombatState {
  const overrides = new Map<string, Partial<{ blocked: boolean; surface: "none" | "fire" | "ice" | "fel" }>>();

  // Readable obstacles (walls / rocks) — blocked tiles from core's point of view.
  for (const [x, y] of [[4, 4], [5, 4], [4, 5], [3, 2], [7, 7]] as const) {
    overrides.set(key(x, y), { blocked: true });
  }
  // Permanent surface patches (surfaceTurnsLeft 0 = permanent).
  for (const [x, y] of [[6, 2], [7, 2], [7, 3]] as const) overrides.set(key(x, y), { surface: "fire" });
  for (const [x, y] of [[2, 6], [3, 6], [3, 7]] as const) overrides.set(key(x, y), { surface: "ice" });
  for (const [x, y] of [[7, 6], [8, 6], [8, 7]] as const) overrides.set(key(x, y), { surface: "fel" });

  const arena = createArena(overrides);
  const units: Unit[] = [
    unit({
      id: "knight", name: "Рыцарь", team: "player", pos: { x: 1, y: 1 }, initiative: 20,
      movementPerTurn: 5, movementLeft: 5, abilities: [...KNIGHT_ABILITIES],
      resource: { kind: "mana", current: 6, max: 10 },
    }),
    unit({
      id: "mage", name: "Маг", team: "player", pos: { x: 1, y: 4 }, initiative: 14,
      movementPerTurn: 4, movementLeft: 4, maxHp: 18, hp: 18, abilities: [...MAGE_ABILITIES],
      resource: { kind: "mana", current: 9, max: 10 },
    }),
    unit({
      id: "goblin-a", name: "Гоблин", team: "enemy", pos: { x: 8, y: 1 }, initiative: 12,
      movementPerTurn: 5, movementLeft: 5, maxHp: 16, hp: 16, abilities: [...GOBLIN_ABILITIES],
      resource: { kind: "energy", current: 5, max: 8 },
    }),
    unit({
      id: "goblin-b", name: "Гоблин-душитель", team: "enemy", pos: { x: 8, y: 8 }, initiative: 8,
      movementPerTurn: 4, movementLeft: 4, maxHp: 22, hp: 22, abilities: [...GOBLIN_ABILITIES],
      resource: { kind: "energy", current: 5, max: 8 },
    }),
  ];
  return createCombatState(arena, units, ABILITY_DEFINITIONS);
}
