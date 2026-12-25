/**
 * Hero class content: 4 starting classes with base stats, ability pools
 * (damage/heal/control/surface/threat tags) and per-skill upgrades.
 * Pure data — ability *rules* stay in core/combat.ts.
 */
import type { AbilityDefinition } from "../core/types.js";

export interface SkillUpgradeDef {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly damageDelta?: number;
  readonly healDelta?: number;
  readonly rangeDelta?: number;
  readonly cooldownDelta?: number;
}

export interface ClassAbilityDef {
  readonly id: string;
  readonly definition: AbilityDefinition;
  readonly tags: readonly string[];
  readonly upgrades: readonly SkillUpgradeDef[];
}

export interface HeroClassDef {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly title: string;
  readonly maxHp: number;
  readonly initiative: number;
  readonly movement: number;
  readonly resourceKind: "mana" | "energy";
  readonly resourceCurrent: number;
  readonly resourceMax: number;
  readonly abilities: readonly ClassAbilityDef[];
}

function ability(
  definition: AbilityDefinition,
  tags: readonly string[],
  upgrades: readonly SkillUpgradeDef[] = [],
): ClassAbilityDef {
  return { id: definition.id, definition, tags, upgrades };
}

export const HERO_CLASSES: Readonly<Record<string, HeroClassDef>> = {
  warrior: {
    id: "warrior",
    name: "Воин",
    icon: "🛡️",
    title: "Танк передней линии: меч, щит и провокации",
    maxHp: 26,
    initiative: 18,
    movement: 5,
    resourceKind: "mana",
    resourceCurrent: 6,
    resourceMax: 10,
    abilities: [
      ability(
        {
          id: "warrior-sword", name: "Удар мечом", actionCost: "action", resourceCost: 0, movementCost: 0,
          cooldownTurns: 0, range: 1, target: "unit", threatAmount: 3, requiresLineOfSight: false,
          effects: [{ type: "damage", amount: 7, damageKind: "physical" }],
        },
        ["damage", "threat"],
        [
          { id: "keen-edge", name: "Острое лезвие", text: "+3 к урону", damageDelta: 3 },
          { id: "heavy-blow", name: "Тяжёлый удар", text: "+2 к урону, +4 угрозы", damageDelta: 2 },
        ],
      ),
      ability(
        {
          id: "warrior-whirlwind", name: "Вихрь клинка", actionCost: "action", resourceCost: 3, movementCost: 0,
          cooldownTurns: 2, range: 0, target: "self", areaRadius: 1, requiresLineOfSight: false,
          effects: [{ type: "damage", amount: 4, damageKind: "physical" }],
        },
        ["damage", "area"],
        [{ id: "wide-arc", name: "Широкая дуга", text: "+2 к урону по площади", damageDelta: 2 }],
      ),
      ability(
        {
          id: "warrior-provoke", name: "Провокация", actionCost: "bonusAction", resourceCost: 2, movementCost: 0,
          cooldownTurns: 2, range: 5, target: "unit", requiresLineOfSight: false,
          effects: [{ type: "threat", amount: 6 }],
        },
        ["threat", "control"],
        [{ id: "loud-voice", name: "Громкий голос", text: "+4 к угрозе (сила эффекта выше)", damageDelta: 4 }],
      ),
      ability(
        {
          id: "warrior-shield", name: "Железная выдержка", actionCost: "bonusAction", resourceCost: 2, movementCost: 0,
          cooldownTurns: 3, range: 0, target: "self", requiresLineOfSight: false,
          effects: [{ type: "applyStatus", statusId: "shield", magnitude: 6, durationTurns: 2 }],
        },
        ["defense", "shield"],
        [{ id: "tower-stance", name: "Стойка башни", text: "Щит крепче на 3", damageDelta: 3 }],
      ),
      ability(
        {
          id: "warrior-bandage", name: "Перевязка", actionCost: "action", resourceCost: 3, movementCost: 0,
          cooldownTurns: 3, range: 0, target: "self", requiresLineOfSight: false,
          effects: [{ type: "heal", amount: 5 }],
        },
        ["heal"],
        [{ id: "field-dressing", name: "Полевая медицина", text: "+3 к исцелению", healDelta: 3 }],
      ),
    ],
  },

  mage: {
    id: "mage",
    name: "Маг",
    icon: "🧙",
    title: "Артиллерия стихий: огонь, лёд и исцеление",
    maxHp: 18,
    initiative: 14,
    movement: 4,
    resourceKind: "mana",
    resourceCurrent: 9,
    resourceMax: 10,
    abilities: [
      ability(
        {
          id: "mage-staff-strike", name: "Удар посохом", actionCost: "action", resourceCost: 0, movementCost: 0,
          cooldownTurns: 0, range: 1, target: "unit", requiresLineOfSight: false,
          effects: [{ type: "damage", amount: 3, damageKind: "physical" }],
        },
        ["damage", "basic"],
        [{ id: "heavy-staff", name: "Тяжёлый посох", text: "+2 к урону базовой атаки", damageDelta: 2 }],
      ),
      ability(
        {
          id: "mage-fireball", name: "Огненный шар", actionCost: "action", resourceCost: 4, movementCost: 0,
          cooldownTurns: 2, range: 6, target: "tile", areaRadius: 1, requiresLineOfSight: true,
          effects: [
            { type: "damage", amount: 6, damageKind: "fire" },
            { type: "applyStatus", statusId: "burning", magnitude: 2, durationTurns: 2 },
            { type: "applySurface", surface: "fire", durationTurns: 2 },
          ],
        },
        ["damage", "area", "surface"],
        [
          { id: "hotter-fire", name: "Жаркое пламя", text: "+3 к урону огнём", damageDelta: 3 },
          { id: "long-range", name: "Дальний каст", text: "+1 к дальности", rangeDelta: 1 },
        ],
      ),
      ability(
        {
          id: "mage-bolt", name: "Дуговой разряд", actionCost: "action", resourceCost: 2, movementCost: 0,
          cooldownTurns: 0, range: 5, target: "unit", requiresLineOfSight: true,
          effects: [{ type: "damage", amount: 4, damageKind: "arcane" }],
        },
        ["damage"],
        [{ id: "charged-bolt", name: "Заряженный разряд", text: "+2 к урону", damageDelta: 2 }],
      ),
      ability(
        {
          id: "mage-frostmend", name: "Ледяное исцеление", actionCost: "action", resourceCost: 3, movementCost: 0,
          cooldownTurns: 2, range: 5, target: "unit", requiresLineOfSight: true,
          effects: [
            { type: "heal", amount: 6 },
            { type: "applyStatus", statusId: "shield", magnitude: 4, durationTurns: 2 },
            { type: "applySurface", surface: "ice", durationTurns: 2 },
          ],
        },
        ["heal", "surface", "shield"],
        [{ id: "deep-freeze", name: "Глубокий мороз", text: "+3 к исцелению", healDelta: 3 }],
      ),
      ability(
        {
          id: "mage-manashield", name: "Магический щит", actionCost: "bonusAction", resourceCost: 2, movementCost: 0,
          cooldownTurns: 2, range: 0, target: "self", requiresLineOfSight: false,
          effects: [{ type: "applyStatus", statusId: "shield", magnitude: 5, durationTurns: 2 }],
        },
        ["defense", "shield"],
        [{ id: "dense-ward", name: "Плотный барьер", text: "Щит крепче на 3", damageDelta: 3 }],
      ),
    ],
  },

  rogue: {
    id: "rogue",
    name: "Разбойник",
    icon: "🗡️",
    title: "Быстрые ноги, яд и кинжалы на дистанции",
    maxHp: 20,
    initiative: 22,
    movement: 6,
    resourceKind: "energy",
    resourceCurrent: 8,
    resourceMax: 10,
    abilities: [
      ability(
        {
          id: "rogue-dagger", name: "Удар кинжалом", actionCost: "action", resourceCost: 0, movementCost: 0,
          cooldownTurns: 0, range: 1, target: "unit", requiresLineOfSight: false,
          effects: [{ type: "damage", amount: 4, damageKind: "physical" }],
        },
        ["damage", "basic"],
        [{ id: "sharp-dagger", name: "Острое лезвие", text: "+2 к урону базовой атаки", damageDelta: 2 }],
      ),
      ability(
        {
          id: "rogue-backstab", name: "Удар в спину", actionCost: "action", resourceCost: 2, movementCost: 0,
          cooldownTurns: 2, range: 1, target: "unit", requiresLineOfSight: false,
          effects: [{ type: "damage", amount: 9, damageKind: "physical" }],
        },
        ["damage"],
        [
          { id: "vital-strike", name: "Удар в небронированное место", text: "+4 к урону", damageDelta: 4 },
          { id: "swift-hands", name: "Быстрые руки", text: "Перезарядка на 1 меньше", cooldownDelta: -1 },
        ],
      ),
      ability(
        {
          id: "rogue-poison", name: "Отравленный клинок", actionCost: "action", resourceCost: 2, movementCost: 0,
          cooldownTurns: 1, range: 1, target: "unit", requiresLineOfSight: false,
          effects: [
            { type: "damage", amount: 3, damageKind: "physical" },
            { type: "applyStatus", statusId: "burning", magnitude: 2, durationTurns: 3 },
          ],
        },
        ["damage", "dot"],
        [{ id: "concentrated-poison", name: "Концентрированный яд", text: "+2 к урону и яду", damageDelta: 2 }],
      ),
      ability(
        {
          id: "rogue-fan", name: "Веер кинжалов", actionCost: "action", resourceCost: 3, movementCost: 0,
          cooldownTurns: 1, range: 5, target: "tile", requiresLineOfSight: true,
          effects: [{ type: "damage", amount: 4, damageKind: "physical" }],
        },
        ["damage", "ranged"],
        [{ id: "extra-knife", name: "Лишний кинжал", text: "+2 к урону", damageDelta: 2 }],
      ),
      ability(
        {
          id: "rogue-smoke", name: "Дымовая завеса", actionCost: "bonusAction", resourceCost: 2, movementCost: 1,
          cooldownTurns: 3, range: 0, target: "self", requiresLineOfSight: false,
          effects: [{ type: "applyStatus", statusId: "shield", magnitude: 4, durationTurns: 2 }],
        },
        ["defense", "shield"],
        [{ id: "thick-smoke", name: "Густой дым", text: "Щит крепче на 3", damageDelta: 3 }],
      ),
    ],
  },

  hunter: {
    id: "hunter",
    name: "Охотник",
    icon: "🏹",
    title: "Дальний бой, ловушки и верный волк",
    maxHp: 22,
    initiative: 16,
    movement: 5,
    resourceKind: "energy",
    resourceCurrent: 8,
    resourceMax: 10,
    abilities: [
      ability(
        {
          id: "hunter-bowshot", name: "Выстрел из лука", actionCost: "action", resourceCost: 0, movementCost: 0,
          cooldownTurns: 0, range: 6, target: "unit", requiresLineOfSight: true,
          effects: [{ type: "damage", amount: 4, damageKind: "physical" }],
        },
        ["damage", "basic", "ranged"],
        [
          { id: "keen-arrows", name: "Острые стрелы", text: "+2 к урону базовой атаки", damageDelta: 2 },
          { id: "far-bow", name: "Дальний лук", text: "+1 к дальности", rangeDelta: 1 },
        ],
      ),
      ability(
        {
          id: "hunter-aimed", name: "Прицельный выстрел", actionCost: "action", resourceCost: 2, movementCost: 0,
          cooldownTurns: 0, range: 6, target: "unit", requiresLineOfSight: true,
          effects: [{ type: "damage", amount: 6, damageKind: "physical" }],
        },
        ["damage", "ranged"],
        [
          { id: "deadeye", name: "Меткий глаз", text: "+3 к урону", damageDelta: 3 },
          { id: "far-shot", name: "Дальний выстрел", text: "+1 к дальности", rangeDelta: 1 },
        ],
      ),
      ability(
        {
          id: "hunter-volley", name: "Залп", actionCost: "action", resourceCost: 4, movementCost: 0,
          cooldownTurns: 2, range: 6, target: "tile", areaRadius: 1, requiresLineOfSight: true,
          effects: [{ type: "damage", amount: 5, damageKind: "physical" }],
        },
        ["damage", "area", "ranged"],
        [{ id: "dense-volley", name: "Плотный залп", text: "+2 к урону", damageDelta: 2 }],
      ),
      ability(
        {
          id: "hunter-trap", name: "Ледяная ловушка", actionCost: "action", resourceCost: 3, movementCost: 0,
          cooldownTurns: 2, range: 4, target: "tile", requiresLineOfSight: false,
          effects: [
            { type: "damage", amount: 2, damageKind: "ice" },
            { type: "applySurface", surface: "ice", durationTurns: 3 },
          ],
        },
        ["damage", "surface", "control"],
        [{ id: "reinforced-trap", name: "Усиленная ловушка", text: "+2 к урону льдом", damageDelta: 2 }],
      ),
      ability(
        {
          id: "hunter-callwolf", name: "Зов волка", actionCost: "bonusAction", resourceCost: 2, movementCost: 0,
          cooldownTurns: 3, range: 5, target: "unit", requiresLineOfSight: false,
          effects: [
            { type: "threat", amount: 8 },
            { type: "applyStatus", statusId: "stun", magnitude: 0, durationTurns: 1 },
          ],
        },
        ["threat", "control"],
        [{ id: "alpha-wolf", name: "Альфа-волк", text: "Угроза волка сильнее (+4 к эффекту угрозы)", damageDelta: 4 }],
      ),
    ],
  },
};

export const HERO_CLASS_IDS = Object.keys(HERO_CLASSES);

/**
 * Mandatory free basic weapon attack per class (cost 0, no cooldown):
 * always available even at 0 resource, learned from level 1, and never
 * offered in the level-up draft's learn column (already known).
 */
export const BASIC_ATTACK_BY_CLASS: Readonly<Record<string, string>> = {
  warrior: "warrior-sword",
  mage: "mage-staff-strike",
  rogue: "rogue-dagger",
  hunter: "hunter-bowshot",
};
