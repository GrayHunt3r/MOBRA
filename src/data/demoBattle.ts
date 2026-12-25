/**
 * Demo battle scenario + dungeon-room battle builder (static data only).
 * Combat rules stay in core; this file describes units, abilities and how
 * persistent heroes/enemies become a CombatState for a generated room.
 */
import { createArena, createCombatState } from "../core/combat.js";
import type { RoomPlan } from "../core/dungeon.js";
import { getDerivedStats, type HeroState } from "../core/progression.js";
import type { LootItemDef } from "../core/loot.js";
import type { AbilityDefinition, CombatState, Team, Unit } from "../core/types.js";
import { HERO_CLASSES, type HeroClassDef } from "./classes.js";

function unit(partial: Pick<Unit, "id" | "name" | "pos" | "initiative"> & Partial<Unit> & { team: Team }): Unit {
  return {
    maxHp: 24,
    hp: 24,
    armor: 0,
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
  // Stone Golem (GLB test boss) — heavy melee slam, thrown rock, roar.
  {
    id: "golem-slam", name: "Каменный удар", actionCost: "action", resourceCost: 0, movementCost: 0,
    cooldownTurns: 1, range: 1, target: "unit", threatAmount: 5, requiresLineOfSight: false,
    effects: [{ type: "damage", amount: 10, damageKind: "physical" }],
  },
  {
    id: "golem-rock-throw", name: "Бросок камня", actionCost: "action", resourceCost: 4, movementCost: 0,
    cooldownTurns: 2, range: 5, target: "tile", areaRadius: 1, requiresLineOfSight: true,
    effects: [{ type: "damage", amount: 7, damageKind: "physical" }],
  },
  {
    id: "golem-roar", name: "Рёв голема", actionCost: "bonusAction", resourceCost: 2, movementCost: 0,
    cooldownTurns: 3, range: 4, target: "unit", requiresLineOfSight: false,
    effects: [
      { type: "threat", amount: 8 },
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

// ---------------------------------------------------------------------------
// Dungeon rooms: persistent heroes + scaled enemies -> CombatState
// ---------------------------------------------------------------------------

interface EnemyTemplate {
  readonly maxHp: number;
  readonly initiative: number;
  readonly movement: number;
  readonly resource: { kind: "mana" | "energy"; current: number; max: number };
  readonly damageBonus: number;
  readonly name: string;
}

const GOLEM_ABILITIES = ["golem-slam", "golem-rock-throw", "golem-roar"] as const;

const ENEMY_TEMPLATES: Record<string, EnemyTemplate> = {
  goblin: { maxHp: 16, initiative: 12, movement: 5, resource: { kind: "energy", current: 5, max: 8 }, damageBonus: 0, name: "Гоблин" },
  brute: { maxHp: 28, initiative: 10, movement: 4, resource: { kind: "energy", current: 5, max: 8 }, damageBonus: 2, name: "Громила" },
  boss: { maxHp: 42, initiative: 16, movement: 5, resource: { kind: "energy", current: 8, max: 10 }, damageBonus: 3, name: "Вождь гоблинов" },
  "stone-golem": { maxHp: 65, initiative: 16, movement: 3, resource: { kind: "energy", current: 8, max: 10 }, damageBonus: 2, name: "Каменный голем" },
};

/** Clones class ability definitions for one hero: learned skills + upgrades + item/bonus scaling. */
function heroAbilityIds(
  hero: HeroState,
  classDef: HeroClassDef,
  derived: ReturnType<typeof getDerivedStats>,
  book: Map<string, AbilityDefinition>,
): string[] {
  return hero.learnedSkills.map((skillId) => {
    const entry = classDef.abilities.find((a) => a.id === skillId);
    if (!entry) throw new Error(`Unknown skill ${skillId} for class ${classDef.id}`);
    const id = `${hero.id}__${skillId}`;
    if (!book.has(id)) {
      const taken = hero.skillUpgrades[skillId] ?? [];
      const upgrades = taken
        .map((uid) => entry.upgrades.find((u) => u.id === uid))
        .filter((u): u is NonNullable<typeof u> => Boolean(u));
      const damageDelta = upgrades.reduce((sum, u) => sum + (u.damageDelta ?? 0), 0);
      const healDelta = upgrades.reduce((sum, u) => sum + (u.healDelta ?? 0), 0);
      const rangeDelta = upgrades.reduce((sum, u) => sum + (u.rangeDelta ?? 0), 0);
      const cooldownDelta = upgrades.reduce((sum, u) => sum + (u.cooldownDelta ?? 0), 0);
      const base = entry.definition;
      book.set(id, {
        ...base,
        id,
        range: Math.max(0, base.range + rangeDelta),
        cooldownTurns: Math.max(0, base.cooldownTurns + cooldownDelta),
        effects: base.effects.map((e) => {
          if (e.type === "damage") {
            const elemental = derived.elementalDamage[e.damageKind] ?? 0;
            return { ...e, amount: Math.max(0, e.amount + derived.damageBonus + elemental + damageDelta) };
          }
          if (e.type === "heal") return { ...e, amount: Math.max(0, e.amount + derived.healPower + healDelta) };
          if (e.type === "threat") return { ...e, amount: e.amount + damageDelta };
          if (e.type === "applyStatus") return { ...e, magnitude: e.magnitude + damageDelta };
          return e;
        }),
      });
    }
    return id;
  });
}

/** Enemy ability ids scaled by template + room level (shared per kind). */
function enemyAbilityIds(kind: string, damageBonus: number, book: Map<string, AbilityDefinition>): string[] {
  const templateIds: readonly string[] = kind === "stone-golem" ? GOLEM_ABILITIES : GOBLIN_ABILITIES;
  return templateIds.map((templateId) => {
    const base = ABILITY_DEFINITIONS.find((d) => d.id === templateId);
    if (!base) throw new Error(`Unknown enemy ability template: ${templateId}`);
    if (damageBonus === 0) {
      book.set(base.id, base);
      return base.id;
    }
    const id = `${kind}__${templateId}`;
    if (!book.has(id)) {
      book.set(id, {
        ...base,
        id,
        effects: base.effects.map((e) => (e.type === "damage" ? { ...e, amount: e.amount + damageBonus } : e)),
      });
    }
    return id;
  });
}

/**
 * Builds a playable CombatState for one dungeon room. Heroes keep their
 * persistent HP/level/gear; enemies scale with the room's enemy level.
 * Pending item statuses on heroes apply once at battle start.
 */
export function createRoomCombatState(
  room: RoomPlan,
  heroes: readonly HeroState[],
  itemById: ReadonlyMap<string, LootItemDef>,
  classById: ReadonlyMap<string, HeroClassDef> = new Map(Object.entries(HERO_CLASSES)),
): CombatState {
  const book = new Map<string, AbilityDefinition>();
  const units: Unit[] = [];

  heroes.forEach((hero, i) => {
    const classDef = classById.get(hero.classId);
    if (!classDef) throw new Error(`Unknown hero class: ${hero.classId}`);
    const derived = getDerivedStats(hero, classDef, itemById);
    const spawn = room.playerSpawns[i] ?? { x: 1, y: 1 + i * 2 };
    const hp = hero.currentHp <= 0
      ? Math.ceil(derived.maxHp * 0.3)
      : Math.max(1, Math.min(derived.maxHp, hero.currentHp));
    const resourceMax = classDef.resourceMax + derived.resourceMaxBonus;
    units.push(unit({
      id: hero.id,
      name: hero.name,
      team: "player",
      pos: spawn,
      initiative: classDef.initiative + derived.initiativeBonus,
      maxHp: derived.maxHp,
      hp,
      armor: derived.armor,
      movementPerTurn: classDef.movement + derived.movementBonus,
      movementLeft: classDef.movement + derived.movementBonus,
      resource: { kind: classDef.resourceKind, current: Math.min(resourceMax, classDef.resourceCurrent), max: resourceMax },
      abilities: heroAbilityIds(hero, classDef, derived, book),
      statusEffects: hero.pendingStatuses.map((s) => ({
        id: s.statusId, remainingTurns: s.durationTurns, magnitude: s.magnitude, sourceId: null,
      })),
    }));
  });

  room.enemyKinds.forEach((kind, i) => {
    const template = ENEMY_TEMPLATES[kind] ?? ENEMY_TEMPLATES["goblin"];
    const spawn = room.enemySpawns[i];
    if (!template || !spawn) return;
    const levelBonus = Math.max(0, room.enemyLevel - 1);
    const maxHp = Math.round(template.maxHp * (1 + 0.3 * levelBonus));
    units.push(unit({
      id: kind === "stone-golem" ? "stone-golem" : `${kind}-${i}`,
      name: template.name,
      team: "enemy",
      pos: spawn,
      initiative: template.initiative,
      maxHp,
      hp: maxHp,
      movementPerTurn: template.movement,
      movementLeft: template.movement,
      resource: { ...template.resource },
      abilities: enemyAbilityIds(kind, template.damageBonus + levelBonus, book),
    }));
  });

  return createCombatState(room.arena, units, [...book.values()]);
}

/** Standalone test battle against the Stone Golem GLB boss (from the tavern). */
export function createStoneGolemBattle(
  heroes: readonly HeroState[],
  itemById: ReadonlyMap<string, LootItemDef>,
  classById: ReadonlyMap<string, HeroClassDef> = new Map(Object.entries(HERO_CLASSES)),
): CombatState {
  const demo = createDemoCombatState();
  const room: RoomPlan = {
    id: "golem-test",
    index: 0,
    kind: "boss",
    enemyLevel: 2,
    rewardMultiplier: 1,
    arena: demo.arena,
    playerSpawns: [
      { x: 1, y: 1 },
      { x: 1, y: 4 },
    ],
    enemySpawns: [{ x: 8, y: 4 }],
    enemyKinds: ["stone-golem"],
    xpReward: 80,
  };
  return createRoomCombatState(room, heroes, itemById, classById);
}
