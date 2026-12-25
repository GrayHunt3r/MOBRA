/**
 * Hero progression: creation (with ownerId, reserved for future co-op),
 * XP/level-ups, the level-up draft (3 new skills + 3 upgrades, filled with
 * base stat boosts when pools run dry), equipment effects, potions, market
 * buy/sell, and between-room rest. Pure functions over plain data: class
 * and item definitions are passed in structurally, nothing is imported
 * from the data layer, and randomness comes only from rng.ts.
 */
import type { LootItemDef } from "./loot.js";
import { createRng, shuffled, type Rng } from "./rng.js";
import type { StatusEffectId, UnitId } from "./types.js";

export interface PendingStatus {
  readonly statusId: StatusEffectId;
  readonly magnitude: number;
  readonly durationTurns: number;
}

/** Permanent stat boosts from level-ups and draft stat picks. */
export interface HeroBonuses {
  damage: number;
  armor: number;
  maxHp: number;
  resourceMax: number;
}

/** One persistent hero. `ownerId` reserves the shape for future co-op seats. */
export interface HeroState {
  readonly id: UnitId;
  readonly ownerId: string;
  readonly classId: string;
  readonly name: string;
  level: number;
  xp: number;
  /** HP carried between battles (0 = fallen; revived by rest/tavern). */
  currentHp: number;
  /** Equipped item definition ids (one per weapon/armor/accessory slot). */
  equipment: string[];
  readonly learnedSkills: string[];
  readonly skillUpgrades: Readonly<Record<string, readonly string[]>>;
  bonuses: HeroBonuses;
  pendingStatuses: PendingStatus[];
}

/** Minimal structural shape of a class definition (data layer satisfies it). */
export interface HeroClassLike {
  readonly id: string;
  readonly name: string;
  readonly maxHp: number;
  readonly initiative: number;
  readonly movement: number;
  readonly resourceMax: number;
  readonly abilities: readonly {
    readonly id: string;
    readonly upgrades: readonly { readonly id: string }[];
  }[];
}

export const STARTER_SKILLS = 2;

export function createHero(
  ownerId: string,
  heroId: string,
  name: string,
  classDef: HeroClassLike,
): HeroState {
  return {
    id: heroId,
    ownerId,
    classId: classDef.id,
    name,
    level: 1,
    xp: 0,
    currentHp: classDef.maxHp,
    equipment: [],
    learnedSkills: classDef.abilities.slice(0, STARTER_SKILLS).map((a) => a.id),
    skillUpgrades: {},
    bonuses: { damage: 0, armor: 0, maxHp: 0, resourceMax: 0 },
    pendingStatuses: [],
  };
}

export function xpToNextLevel(level: number): number {
  return 60 + (level - 1) * 40;
}

/** Awards XP to one hero; each level grants +3 max HP, +1 damage and a +10 mend. */
export function awardExperience(hero: HeroState, amount: number): { hero: HeroState; leveledUp: boolean } {
  const next: HeroState = { ...hero, xp: hero.xp + amount, bonuses: { ...hero.bonuses } };
  let leveledUp = false;
  while (next.xp >= xpToNextLevel(next.level)) {
    next.xp -= xpToNextLevel(next.level);
    next.level += 1;
    next.bonuses = { ...next.bonuses, maxHp: next.bonuses.maxHp + 3, damage: next.bonuses.damage + 1 };
    leveledUp = true;
  }
  return { hero: next, leveledUp };
}

export type DraftOption =
  | { readonly kind: "learn"; readonly abilityId: string }
  | { readonly kind: "upgrade"; readonly abilityId: string; readonly upgradeId: string }
  | { readonly kind: "stat"; readonly stat: "attack" | "defense" | "hpMana"; readonly amount: number };

export interface LevelUpDraft {
  readonly learn: readonly DraftOption[];
  readonly upgrade: readonly DraftOption[];
}

const STAT_FILL: readonly DraftOption[] = [
  { kind: "stat", stat: "attack", amount: 2 },
  { kind: "stat", stat: "defense", amount: 2 },
  { kind: "stat", stat: "hpMana", amount: 6 },
];

function fillWithStats(rng: Rng, options: DraftOption[], count: number): DraftOption[] {
  const fillers = shuffled(rng, STAT_FILL);
  let i = 0;
  while (options.length < count) {
    const filler = fillers[i % fillers.length];
    if (filler) options.push({ ...filler });
    i++;
  }
  return options.slice(0, count);
}

/**
 * The level-up draft for one hero: 3 learnable skills (unlearned class
 * abilities) + 3 upgrades (for learned skills), each column topped up
 * with base stat boosts (Атака / Защита / HP+Мана) when its pool runs dry.
 */
export function generateLevelUpDraft(seed: number, hero: HeroState, classDef: HeroClassLike): LevelUpDraft {
  const rng = createRng(seed >>> 0);

  const learnPool = classDef.abilities.filter((a) => !hero.learnedSkills.includes(a.id));
  const learn: DraftOption[] = shuffled(rng, learnPool)
    .slice(0, 3)
    .map((a) => ({ kind: "learn" as const, abilityId: a.id }));

  const upgradePool: { abilityId: string; upgradeId: string }[] = [];
  for (const abilityId of hero.learnedSkills) {
    const def = classDef.abilities.find((a) => a.id === abilityId);
    if (!def) continue;
    const taken = hero.skillUpgrades[abilityId] ?? [];
    for (const up of def.upgrades) {
      if (!taken.includes(up.id)) upgradePool.push({ abilityId, upgradeId: up.id });
    }
  }
  const upgrade: DraftOption[] = shuffled(rng, upgradePool)
    .slice(0, 3)
    .map((u) => ({ kind: "upgrade" as const, abilityId: u.abilityId, upgradeId: u.upgradeId }));

  return {
    learn: fillWithStats(rng, learn, 3),
    upgrade: fillWithStats(rng, upgrade, 3),
  };
}

/** Applies one draft pick. Returns a NEW hero. */
export function applyLevelUpChoice(hero: HeroState, choice: DraftOption): HeroState {
  switch (choice.kind) {
    case "learn":
      return hero.learnedSkills.includes(choice.abilityId)
        ? { ...hero }
        : { ...hero, learnedSkills: [...hero.learnedSkills, choice.abilityId] };
    case "upgrade": {
      const taken = hero.skillUpgrades[choice.abilityId] ?? [];
      if (taken.includes(choice.upgradeId)) return { ...hero };
      return {
        ...hero,
        skillUpgrades: { ...hero.skillUpgrades, [choice.abilityId]: [...taken, choice.upgradeId] },
      };
    }
    case "stat": {
      const bonuses: HeroBonuses =
        choice.stat === "attack"
          ? { ...hero.bonuses, damage: hero.bonuses.damage + choice.amount }
          : choice.stat === "defense"
            ? { ...hero.bonuses, armor: hero.bonuses.armor + choice.amount }
            : { ...hero.bonuses, maxHp: hero.bonuses.maxHp + choice.amount, resourceMax: hero.bonuses.resourceMax + 4 };
      return {
        ...hero,
        bonuses,
        currentHp: Math.min(hero.currentHp + (choice.stat === "hpMana" ? choice.amount : 0), hero.currentHp + (choice.stat === "hpMana" ? choice.amount : 0)),
      };
    }
  }
}

export interface DerivedStats {
  readonly maxHp: number;
  readonly armor: number;
  readonly damageBonus: number;
  /** Extra damage per damage kind (from elemental items). */
  readonly elementalDamage: Readonly<Partial<Record<string, number>>>;
  readonly healPower: number;
  readonly movementBonus: number;
  readonly initiativeBonus: number;
  readonly resourceMaxBonus: number;
}

/** Effective stats of a hero: class base + level bonuses + equipped items. */
export function getDerivedStats(
  hero: HeroState,
  classDef: HeroClassLike,
  itemById: ReadonlyMap<string, LootItemDef>,
): DerivedStats {
  let armor = hero.bonuses.armor;
  let damageBonus = hero.bonuses.damage;
  let healPower = 0;
  let maxHpBonus = hero.bonuses.maxHp;
  let movementBonus = 0;
  let initiativeBonus = 0;
  let resourceMaxBonus = hero.bonuses.resourceMax;
  const elementalDamage: Record<string, number> = {};

  for (const itemId of hero.equipment) {
    const item = itemById.get(itemId);
    if (!item) continue;
    const e = item.effect;
    switch (e.type) {
      case "damageBonus":
        if (e.damageKind) elementalDamage[e.damageKind] = (elementalDamage[e.damageKind] ?? 0) + e.amount;
        else damageBonus += e.amount;
        break;
      case "healPower":
        healPower += e.amount;
        break;
      case "armor":
        armor += e.amount;
        break;
      case "maxHp":
        maxHpBonus += e.amount;
        break;
      case "movement":
        movementBonus += e.amount;
        break;
      case "initiative":
        initiativeBonus += e.amount;
        break;
      case "resourceMax":
        resourceMaxBonus += e.amount;
        break;
      default:
        break;
    }
  }

  return {
    maxHp: classDef.maxHp + maxHpBonus,
    armor,
    damageBonus,
    elementalDamage,
    healPower,
    movementBonus,
    initiativeBonus,
    resourceMaxBonus,
  };
}

/** Equips with slot bookkeeping using the item pool (displaced item returns to stash). */
export function equipItemWithPool(
  hero: HeroState,
  item: LootItemDef,
  itemById: ReadonlyMap<string, LootItemDef>,
): { hero: HeroState; displacedId: string | null } {
  if (item.slot === "potion") return { hero: { ...hero }, displacedId: null };
  const displacedId = hero.equipment.find((id) => itemById.get(id)?.slot === item.slot) ?? null;
  const pendingStatuses =
    item.effect.type === "pendingStatus"
      ? [
          ...hero.pendingStatuses,
          { statusId: item.effect.statusId, magnitude: item.effect.magnitude, durationTurns: item.effect.durationTurns },
        ]
      : hero.pendingStatuses;
  return {
    hero: {
      ...hero,
      equipment: [...hero.equipment.filter((id) => id !== displacedId && id !== item.id), item.id],
      pendingStatuses,
    },
    displacedId,
  };
}

export function unequipItem(hero: HeroState, itemId: string): HeroState {
  return { ...hero, equipment: hero.equipment.filter((id) => id !== itemId) };
}

/** Drinks a potion: heals up to maxHp. Returns the new hero. */
export function usePotion(hero: HeroState, item: LootItemDef, maxHp: number): HeroState {
  if (item.effect.type !== "potionHeal") return { ...hero };
  return { ...hero, currentHp: Math.min(maxHp, hero.currentHp + item.effect.amount) };
}

/** Rest between rooms: fallen revive at 30% max, living regain 25% of missing HP. */
export function restHeroes(heroes: readonly HeroState[], maxHpOf: (hero: HeroState) => number): HeroState[] {
  return heroes.map((hero) => {
    const max = maxHpOf(hero);
    const base = hero.currentHp <= 0 ? Math.ceil(max * 0.3) : hero.currentHp;
    return { ...hero, currentHp: Math.min(max, base + Math.ceil((max - base) * 0.25)) };
  });
}

export interface Wallet {
  readonly gold: number;
  readonly stash: readonly string[];
}

/** Buys an item from the market into the stash. Null when gold is short. */
export function buyItem(wallet: Wallet, item: LootItemDef): Wallet | null {
  if (wallet.gold < item.price) return null;
  return { gold: wallet.gold - item.price, stash: [...wallet.stash, item.id] };
}

/** Sells one stash item for half its price (floor). Null when not in the stash. */
export function sellItem(wallet: Wallet, item: LootItemDef): Wallet | null {
  const idx = wallet.stash.indexOf(item.id);
  if (idx < 0) return null;
  const stash = [...wallet.stash];
  stash.splice(idx, 1);
  return { gold: wallet.gold + Math.floor(item.price / 2), stash };
}
