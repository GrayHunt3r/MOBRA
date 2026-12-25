/**
 * Tests for dungeon generation, loot rolls, progression drafts and quests.
 * Run: npm run test:core (runs combat.test.ts, then this file).
 */
import assert from "node:assert/strict";
import { generateDungeonRun, type DungeonTemplate } from "./dungeon.js";
import { generateChestLoot, rollForItem, type LootItemDef } from "./loot.js";
import {
  applyLevelUpChoice,
  awardExperience,
  buyItem,
  createHero,
  equipItemWithPool,
  generateLevelUpDraft,
  getDerivedStats,
  restHeroes,
  sellItem,
  usePotion,
  xpToNextLevel,
  type HeroClassLike,
} from "./progression.js";
import {
  acceptQuest,
  claimQuest,
  recordBossClear,
  recordItemPickup,
  recordKills,
  recordRoomCleared,
  type QuestDef,
  type QuestState,
} from "./quests.js";
import { createMemoryStorage, createSaveStore, createDefaultMeta } from "./save.js";

const TEMPLATE: DungeonTemplate = {
  id: "goblin-mines",
  name: "Гоблинские штольни",
  roomsByDifficulty: { 1: 3, 2: 4, 3: 4 },
  rewardMultiplierByDifficulty: { 1: 1, 2: 1.5, 3: 2.2 },
};

const WARRIOR_LIKE: HeroClassLike = {
  id: "warrior",
  name: "Воин",
  maxHp: 26,
  initiative: 18,
  movement: 5,
  resourceMax: 10,
  abilities: [
    { id: "a1", upgrades: [{ id: "a1-up1" }, { id: "a1-up2" }] },
    { id: "a2", upgrades: [{ id: "a2-up1" }] },
    { id: "a3", upgrades: [] },
    { id: "a4", upgrades: [{ id: "a4-up1" }] },
  ],
};

const ITEMS: LootItemDef[] = [
  { id: "blade", name: "Клинок", icon: "🗡️", slot: "weapon", rarity: "common", price: 60, effect: { type: "damageBonus", amount: 2 } },
  { id: "flame", name: "Пламя", icon: "🔥", slot: "weapon", rarity: "rare", price: 140, effect: { type: "damageBonus", amount: 3, damageKind: "fire" } },
  { id: "plate", name: "Доспех", icon: "🛡️", slot: "armor", rarity: "epic", price: 300, effect: { type: "armor", amount: 4 } },
  { id: "fang", name: "Клык волка", icon: "🦷", slot: "accessory", rarity: "common", price: 0, effect: { type: "damageBonus", amount: 1 }, questOnly: true },
];
const ITEM_BY_ID = new Map(ITEMS.map((i) => [i.id, i] as const));

// --- Dungeon generation -----------------------------------------------------

{
  for (const difficulty of [1, 2, 3] as const) {
    const run = generateDungeonRun("grayhunt3r-seed", TEMPLATE, difficulty);
    assert.equal(run.rooms.length, TEMPLATE.roomsByDifficulty[difficulty] + 1, `difficulty ${difficulty} room count`);
    assert.equal(run.rooms[0]?.kind, "combat");
    assert.equal(run.rooms[run.rooms.length - 1]?.kind, "boss");
    assert.ok(run.rooms.some((r) => r.kind === "elite"), "elite room present");
    assert.equal(run.difficulty, difficulty);
    assert.equal(run.templateId, "goblin-mines");
    for (const room of run.rooms) {
      assert.equal(room.arena.width, 10);
      assert.equal(room.arena.height, 10);
      for (const spawn of room.playerSpawns) {
        const tile = room.arena.tiles[spawn.y]?.[spawn.x];
        assert.ok(tile && !tile.blocked, `player spawn clear in ${room.id}`);
      }
      const seen = new Set<string>();
      room.enemySpawns.forEach((spawn, i) => {
        const tile = room.arena.tiles[spawn.y]?.[spawn.x];
        assert.ok(tile && !tile.blocked, `enemy spawn clear in ${room.id}`);
        assert.ok(spawn.x >= 7, "enemies spawn on the far side");
        seen.add(`${spawn.x},${spawn.y}`);
        assert.ok(room.enemyKinds[i], "enemy kind aligned with spawn");
      });
      assert.equal(seen.size, room.enemySpawns.length, "enemy spawns distinct");
      if (room.kind === "shrine") assert.equal(room.enemyKinds.length, 0);
      if (room.kind === "boss") assert.ok(room.enemyKinds.includes("boss"));
      if (room.kind === "elite") assert.ok(room.enemyKinds.includes("brute"));
    }
  }

  const again = generateDungeonRun("grayhunt3r-seed", TEMPLATE, 2);
  const run = generateDungeonRun("grayhunt3r-seed", TEMPLATE, 2);
  assert.deepEqual(
    again.rooms.map((r) => `${r.kind}:${r.enemyKinds.join(",")}:${r.arena.tiles.flat().filter((t) => t.blocked).length}`),
    run.rooms.map((r) => `${r.kind}:${r.enemyKinds.join(",")}:${r.arena.tiles.flat().filter((t) => t.blocked).length}`),
    "same seed + template + difficulty reproduces the run",
  );
  console.log("ok: dungeon generation (structure, spawns, determinism, difficulties)");
}

// --- Loot chest + rolls -----------------------------------------------------

{
  const chest = generateChestLoot(4242, ITEMS, { count: 2, difficulty: 1 });
  assert.equal(chest.length, 2);
  assert.equal(new Set(chest.map((i) => i.id)).size, 2, "chest items distinct");
  assert.ok(chest.every((i) => i.id !== "fang"), "quest items excluded by default");
  const withQuest = generateChestLoot(4242, ITEMS, { count: 4, includeQuestItems: true });
  assert.equal(withQuest.length, 4);

  const roll = rollForItem(99, "blade", "hero-1");
  assert.ok(roll >= 1 && roll <= 100);
  assert.equal(rollForItem(99, "blade", "hero-1"), roll, "same (seed,item,hero) rolls the same");
  assert.deepEqual(generateChestLoot(4242, ITEMS, { count: 2 }).map((i) => i.id), chest.map((i) => i.id));
  console.log("ok: chest loot is seeded/distinct, rolls are deterministic 1..100");
}

// --- Progression: xp, drafts, gear, potions, market -------------------------

{
  let hero = createHero("p1", "hero-1", "Артём", WARRIOR_LIKE);
  assert.equal(hero.ownerId, "p1");
  assert.deepEqual(hero.learnedSkills, ["a1", "a2"], "starts with two starter skills");

  const awarded = awardExperience(hero, xpToNextLevel(1) + 10);
  hero = awarded.hero;
  assert.equal(awarded.leveledUp, true);
  assert.equal(hero.level, 2);
  assert.equal(hero.xp, 10);
  assert.equal(hero.bonuses.maxHp, 3);
  assert.equal(hero.bonuses.damage, 1);

  // Draft: 2 unlearned skills exist (a3, a4) -> filled with a stat option; upgrades from a1/a2.
  const draft = generateLevelUpDraft(777, hero, WARRIOR_LIKE);
  assert.equal(draft.learn.length, 3);
  assert.equal(draft.upgrade.length, 3);
  assert.ok(draft.learn.some((o) => o.kind === "stat"), "short learn pool is topped up with stats");
  assert.ok(draft.upgrade.every((o) => o.kind === "upgrade" || o.kind === "stat"));

  const learnChoice = draft.learn.find((o) => o.kind === "learn");
  assert.ok(learnChoice?.kind === "learn");
  hero = applyLevelUpChoice(hero, learnChoice);
  assert.ok(hero.learnedSkills.includes(learnChoice.abilityId));

  const upgradeChoice = draft.upgrade.find((o) => o.kind === "upgrade");
  assert.ok(upgradeChoice?.kind === "upgrade");
  hero = applyLevelUpChoice(hero, upgradeChoice);
  assert.ok((hero.skillUpgrades[upgradeChoice.abilityId] ?? []).includes(upgradeChoice.upgradeId));

  const statChoice = draft.learn.find((o) => o.kind === "stat");
  assert.ok(statChoice?.kind === "stat");
  const before = hero.bonuses.damage;
  hero = applyLevelUpChoice(hero, statChoice);
  if (statChoice.stat === "attack") assert.equal(hero.bonuses.damage, before + statChoice.amount);
  console.log("ok: XP/level-up and the learn+upgrade draft (with stat fallbacks)");
}

{
  let hero = createHero("p1", "hero-1", "Артём", WARRIOR_LIKE);
  const blade = ITEMS.find((i) => i.id === "blade") as LootItemDef;
  const flame = ITEMS.find((i) => i.id === "flame") as LootItemDef;
  const equipped = equipItemWithPool(hero, blade, ITEM_BY_ID);
  hero = equipped.hero;
  assert.deepEqual(hero.equipment, ["blade"]);
  // Same slot replaces: flame displaces blade back to the stash.
  const swapped = equipItemWithPool(hero, flame, ITEM_BY_ID);
  assert.equal(swapped.displacedId, "blade");
  hero = swapped.hero;
  assert.deepEqual(hero.equipment, ["flame"]);

  const stats = getDerivedStats(hero, WARRIOR_LIKE, ITEM_BY_ID);
  assert.equal(stats.elementalDamage["fire"], 3);
  assert.equal(stats.damageBonus, 0, "flame bonus is elemental-only, generic damage stays 0 on a fresh hero");

  const potion: LootItemDef = { id: "pot", name: "Зелье", icon: "🧪", slot: "potion", rarity: "common", price: 30, effect: { type: "potionHeal", amount: 15 } };
  hero = { ...hero, currentHp: 5 };
  const healed = usePotion(hero, potion, 26);
  assert.equal(healed.currentHp, 20);

  const wallet = { gold: 100, stash: [] as string[] };
  const bought = buyItem(wallet, blade);
  assert.equal(bought?.gold, 40);
  assert.deepEqual(bought?.stash, ["blade"]);
  assert.equal(buyItem({ gold: 10, stash: [] }, blade), null, "cannot buy what you cannot afford");
  const sold = bought ? sellItem(bought, blade) : null;
  assert.equal(sold?.gold, 70, "sell price is half (floor)");
  assert.equal(sellItem(wallet, blade), null, "cannot sell what is not in the stash");
  console.log("ok: equipment slots, potion healing, derived stats, market buy/sell");
}

{
  const hero = { ...createHero("p1", "hero-1", "Артём", WARRIOR_LIKE), currentHp: 0 };
  const rested = restHeroes([hero], () => 26);
  assert.ok((rested[0]?.currentHp ?? 0) > 0, "fallen hero revives on rest");
  console.log("ok: rest revives the fallen");
}

// --- Quests -----------------------------------------------------------------

{
  const defs: QuestDef[] = [
    { id: "kill5", title: "Зачистка", description: "", goal: { type: "kill", targetKind: "goblin", count: 5 }, reward: { gold: 60 } },
    { id: "fangs", title: "Клыки", description: "", goal: { type: "collect", itemId: "wolf-fang", count: 3 }, reward: { gold: 90 } },
    { id: "boss", title: "Босс", description: "", goal: { type: "boss", templateId: "goblin-mines" }, reward: { gold: 150 } },
  ];
  let quests: QuestState[] = defs.map((d) => ({ id: d.id, status: "available", progress: 0 }));
  quests = acceptQuest(quests, "kill5");
  quests = acceptQuest(quests, "fangs");
  quests = acceptQuest(quests, "boss");
  assert.ok(quests.every((q) => q.status === "active"));

  quests = recordKills(quests, defs, ["goblin", "goblin", "brute"]);
  assert.equal(quests.find((q) => q.id === "kill5")?.progress, 2, "only matching goblin kinds count");
  quests = recordKills(quests, defs, ["goblin", "goblin", "goblin"]);
  assert.equal(quests.find((q) => q.id === "kill5")?.status, "ready");

  quests = recordItemPickup(quests, defs, "wolf-fang");
  quests = recordItemPickup(quests, defs, "wolf-fang");
  assert.equal(quests.find((q) => q.id === "fangs")?.progress, 2);
  assert.equal(quests.find((q) => q.id === "fangs")?.status, "active");

  quests = recordBossClear(quests, defs, "goblin-mines");
  assert.equal(quests.find((q) => q.id === "boss")?.status, "ready");

  quests = claimQuest(quests, "kill5");
  assert.equal(quests.find((q) => q.id === "kill5")?.status, "done");
  const claimAgain = claimQuest(quests, "fangs");
  assert.equal(claimAgain.find((q) => q.id === "fangs")?.status, "active", "cannot claim an unfinished quest");
  console.log("ok: quest accept/progress/ready/claim state machine");
}

// --- Save store -------------------------------------------------------------

{
  const storage = createMemoryStorage();
  const store = createSaveStore(storage);
  assert.equal(store.loadRun(), null);
  assert.deepEqual(store.loadMeta().heroes, []);

  const meta = createDefaultMeta();
  meta.heroes = [createHero("p1", "hero-1", "Артём", WARRIOR_LIKE)];
  meta.stash = ["blade"];
  meta.gold = 300;
  store.saveMeta(meta);
  assert.equal(store.loadMeta().gold, 300);
  assert.equal(store.loadMeta().heroes[0]?.name, "Артём");

  store.saveRun({
    saveVersion: 1, seed: 42, seedInput: "42", templateId: "goblin-mines",
    difficulty: 2, partyIds: ["hero-1"], nextRoomIndex: 2, completedRoomIds: ["room-0", "room-1"],
  });
  assert.equal(store.loadRun()?.difficulty, 2);

  storage.setItem("mobra-meta-v1", "{broken");
  assert.equal(store.loadMeta().gold, 250, "corrupt meta falls back to defaults");
  storage.setItem("mobra-run-v1", JSON.stringify({ saveVersion: 99 }));
  assert.equal(store.loadRun(), null, "wrong save version loads as no run");
  store.clearRun();
  assert.equal(store.loadRun(), null);
  console.log("ok: meta/run persistence round-trips, corrupt data is safe");
}

// --- Basic weapon attacks (free, always available) + no passive regen ------

import { createArena, createCombatState, stepCombat } from "./combat.js";
import { BASIC_ATTACK_BY_CLASS, HERO_CLASSES } from "../data/classes.js";
import type { Unit } from "./types.js";

function mkUnit(partial: Partial<Unit> & Pick<Unit, "id" | "team" | "pos" | "initiative">): Unit {
  return {
    name: partial.id,
    maxHp: 20,
    hp: 20,
    armor: 0,
    resource: { kind: "mana", current: 5, max: 10 },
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

{
  for (const classId of ["warrior", "mage", "rogue", "hunter"] as const) {
    const cls = HERO_CLASSES[classId];
    assert.ok(cls, `class ${classId} exists`);
    const basicId = BASIC_ATTACK_BY_CLASS[classId] as string;
    const entry = cls.abilities.find((a) => a.id === basicId);
    assert.ok(entry, `${classId} has a basic attack (${basicId})`);
    const def = entry.definition;
    assert.equal(def.resourceCost, 0, `${classId} basic attack is free`);
    assert.equal(def.actionCost, "action");
    assert.equal(def.cooldownTurns, 0, `${classId} basic attack has no cooldown`);

    // Starter kit includes the basic attack, and the level-up draft never offers it as "new".
    const hero = createHero("p1", "hero-1", "Тест", cls);
    assert.equal(hero.learnedSkills[0], basicId, `${classId} starts with its basic attack`);
    const draft = generateLevelUpDraft(31337, hero, cls);
    assert.ok(
      draft.learn.every((o) => !(o.kind === "learn" && o.abilityId === basicId)),
      `${classId} basic attack does not occupy a draft learn slot`,
    );

    // At 0 resource the basic attack still lands (melee adjacent / hunter at range 3).
    const heroUnit = mkUnit({
      id: "hero", team: "player", pos: { x: 1, y: 1 }, initiative: 20,
      resource: { kind: cls.resourceKind, current: 0, max: cls.resourceMax },
      abilities: [basicId],
    });
    const enemyPos = classId === "hunter" ? { x: 4, y: 1 } : { x: 2, y: 1 };
    const enemy = mkUnit({ id: "goblin-0", team: "enemy", pos: enemyPos, initiative: 10 });
    const s = createCombatState(createArena(), [heroUnit, enemy], [def]);
    assert.equal(s.activeUnitId, "hero");
    const hit = stepCombat(s, { type: "USE_ABILITY", unitId: "hero", abilityId: basicId, target: enemyPos });
    const dmg = hit.events.find((e) => e.type === "DAMAGE_DEALT");
    assert.ok(dmg?.type === "DAMAGE_DEALT" && dmg.amount > 0, `${classId} basic attack hits at 0 resource`);
    assert.equal(hit.nextState.units["hero"]?.resource.current, 0, "basic attack spends nothing");
  }

  // No passive resource regeneration in combat: a full round leaves resource untouched.
  const knight = mkUnit({
    id: "knight", team: "player", pos: { x: 1, y: 1 }, initiative: 20,
    resource: { kind: "mana", current: 3, max: 10 },
  });
  const goblin = mkUnit({ id: "goblin", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10 });
  let s = createCombatState(createArena(), [knight, goblin], []);
  s = stepCombat(s, { type: "END_TURN", unitId: "knight" }).nextState;
  s = stepCombat(s, { type: "END_TURN", unitId: "goblin" }).nextState;
  assert.equal(s.activeUnitId, "knight");
  assert.equal(s.units["knight"]?.resource.current, 3, "resource does NOT passively regenerate between turns");
  console.log("ok: free basic attacks for all 4 classes at 0 resource; no passive regen");
}

console.log("\nAll dungeon/progression tests passed.");
