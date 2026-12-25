/**
 * Composition root: owns the run/meta state, routes every intent (player
 * and enemy AI) through stepCombat(), then lets render/ui react to events.
 *
 * Game flow: create 2 heroes -> tavern (dungeon/heroes/market/quests) ->
 * run map -> room combat -> chest roll -> level-up draft -> next room ...
 * -> boss -> back to tavern. Progress persists via src/core/save.ts
 * (localStorage injected here, keeping core DOM-free).
 *
 * Reachable-tile highlighting is a dry-run: for the current (immutable)
 * state reference we probe MOVE for every tile through stepCombat and
 * cache the answer until the state reference changes. Hover targeting
 * likewise dry-runs USE_ABILITY. No movement/ability rules live here.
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
import { generateDungeonRun, type Difficulty, type DungeonRun } from "./core/dungeon.js";
import { generateChestLoot, type LootItemDef } from "./core/loot.js";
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
  type DraftOption,
  type HeroState,
} from "./core/progression.js";
import {
  acceptQuest,
  claimQuest,
  recordBossClear,
  recordItemPickup,
  recordKills,
  recordRoomCleared,
} from "./core/quests.js";
import { createSaveStore, type MetaSave, type RunSave } from "./core/save.js";
import { createRoomCombatState, createDemoCombatState, createStoneGolemBattle } from "./data/demoBattle.js";
import { BASIC_ATTACK_BY_CLASS, HERO_CLASSES } from "./data/classes.js";
import { ITEM_BY_ID, SHOP_ITEMS } from "./data/items.js";
import { GOBLIN_MINES, QUEST_POOL } from "./data/dungeonContent.js";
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
  actionSpent: "Действие уже используется.",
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
const appContainer: HTMLElement = container;

// --- Persistent state (meta + active run) -----------------------------------
const saveStore = createSaveStore(window.localStorage);
let meta: MetaSave = saveStore.loadMeta();
// Migration: heroes saved before basic attacks existed learn theirs now.
{
  let migrated = false;
  meta = {
    ...meta,
    heroes: meta.heroes.map((h) => {
      const basic = BASIC_ATTACK_BY_CLASS[h.classId];
      if (basic && !h.learnedSkills.includes(basic)) {
        migrated = true;
        return { ...h, learnedSkills: [basic, ...h.learnedSkills] };
      }
      return h;
    }),
  };
  if (migrated) saveStore.saveMeta(meta);
}
let runSave: RunSave | null = saveStore.loadRun();
let run: DungeonRun | null = null;

type GameMode = "create" | "tavern" | "map" | "combat" | "chest" | "loot" | "shrine" | "levelup";
let mode: GameMode = "create";
function isLootMode(): boolean {
  return mode === "loot";
}
function isPostCombatScreen(): boolean {
  return mode === "loot" || mode === "shrine" || mode === "levelup";
}
let pendingChest: LootItemDef[] = [];
let pendingChestKind: "combat" | "shrine" = "combat";
let bossClearedPending = false;
let leveledQueue: string[] = [];
let afterLevelReturn: "map" | "tavern" = "map";
let roomResolved = false;
/** True during the standalone Stone Golem test battle (no run rewards). */
let golemTestBattle = false;

let busy = false;
let enemyRunning = false;
/** Incremented on run changes: a stale enemy loop sees the mismatch and stops. */
let enemyToken = 0;
let selectedAbilityId: AbilityId | null = null;
let speedMultiplier = 1;
let metaRewarded = false;

const HERO_CLASS_MAP = new Map(Object.entries(HERO_CLASSES));

function randomSeedString(): string {
  return `run-${Date.now().toString(36)}-${Math.floor(Math.random() * 1_000_000)}`;
}

function partyHeroes(): HeroState[] {
  if (!runSave) return meta.heroes;
  return meta.heroes.filter((h) => runSave?.partyIds.includes(h.id));
}

function replaceHero(updated: HeroState): void {
  meta = { ...meta, heroes: meta.heroes.map((h) => (h.id === updated.id ? updated : h)) };
  saveStore.saveMeta(meta);
}

function replaceHeroes(list: readonly HeroState[]): void {
  meta = { ...meta, heroes: meta.heroes.map((h) => list.find((u) => u.id === h.id) ?? h) };
  saveStore.saveMeta(meta);
}

function persistRun(): void {
  if (runSave) saveStore.saveRun(runSave);
}

function heroMaxHp(hero: HeroState): number {
  const cls = HERO_CLASS_MAP.get(hero.classId);
  return cls ? getDerivedStats(hero, cls, ITEM_BY_ID).maxHp : hero.currentHp;
}

function heroIcon(heroId: string): string {
  const hero = meta.heroes.find((h) => h.id === heroId);
  return HERO_CLASS_MAP.get(hero?.classId ?? "")?.icon ?? "🧑";
}

function buildStateForCurrentRoom(): CombatState {
  const room = run?.rooms[runSave?.nextRoomIndex ?? 0] ?? run?.rooms[0];
  if (!room) return createDemoCombatState();
  const built = createRoomCombatState(room, partyHeroes(), ITEM_BY_ID, HERO_CLASS_MAP);
  // Pending item buffs were consumed by the builder.
  if (partyHeroes().some((h) => h.pendingStatuses.length > 0)) {
    replaceHeroes(partyHeroes().map((h) => ({ ...h, pendingStatuses: [] })));
  }
  return built;
}

function backdropState(): CombatState {
  run = generateDungeonRun("tavern-backdrop", GOBLIN_MINES, 1);
  const room = run.rooms[0];
  if (!room) return createDemoCombatState();
  const heroes = meta.heroes.length > 0
    ? meta.heroes
    : [
        createHero("p1", "knight", "Рыцарь", HERO_CLASSES["warrior"] as NonNullable<(typeof HERO_CLASSES)[string]>),
        createHero("p1", "mage", "Маг", HERO_CLASSES["mage"] as NonNullable<(typeof HERO_CLASSES)[string]>),
      ];
  return createRoomCombatState(room, heroes, ITEM_BY_ID, HERO_CLASS_MAP);
}

// Boot scene state: resume the saved run room, else a tavern backdrop battle.
let state: CombatState;
if (runSave && meta.heroes.length > 0) {
  run = generateDungeonRun(runSave.seed, GOBLIN_MINES, runSave.difficulty as Difficulty);
  state = buildStateForCurrentRoomAt(runSave.nextRoomIndex);
} else {
  state = backdropState();
}
let scene = new BattleScene(appContainer, state);

const hud = createHud(document.body, {
  onEndTurn: () => void dispatchEndTurn(),
  onSelectAbility: (id) => selectAbility(id),
  onRestart: () => enterTavern(),
  onChooseRoom: (index) => chooseRoom(index),
  onPickLoot: (itemId) => assignChestItem(itemId, null),
  onNewRun: () => abandonRun(),
  onCreateHeroes: (specs) => createHeroes(specs),
  onStartDungeon: (difficulty) => startRun(difficulty),
  onEquip: (heroId, itemId) => equipFromStash(heroId, itemId),
  onUnequip: (heroId, itemId) => unequipToStash(heroId, itemId),
  onUsePotion: (heroId, itemId) => drinkPotion(heroId, itemId),
  onBuy: (itemId) => buyFromShop(itemId),
  onSell: (itemId) => sellToShop(itemId),
  onAcceptQuest: (questId) => {
    meta = { ...meta, quests: acceptQuest(normalizeQuests(), questId) };
    saveStore.saveMeta(meta);
    hud.showTavern(tavernView());
  },
  onClaimQuest: (questId) => claimQuestById(questId),
  onAssignChest: (itemId, heroId) => assignChestItem(itemId, heroId),
  onLevelChoice: (heroId, choice) => pickLevelChoice(heroId, choice),
  onRestAtTavern: () => restAtTavern(),
  onGolemBattle: () => startGolemBattle(),
  onResetMeta: () => {
    meta = { ...meta, gold: 250, gems: 15 };
    saveStore.saveMeta(meta);
    hud.setMeta(meta.gold, meta.gems);
  },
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
hud.setMeta(meta.gold, meta.gems);

// Browsers allow audio only after a user gesture: unlock on first interactions.
window.addEventListener("pointerdown", () => sfx.unlock());
window.addEventListener("keydown", () => sfx.unlock());

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Run/tavern flow ---------------------------------------------------------

function normalizeQuests(): MetaSave["quests"] {
  return QUEST_POOL.map(
    (def) => meta.quests.find((q) => q.id === def.id) ?? { id: def.id, status: "available" as const, progress: 0 },
  );
}

/** Full rest at the hearth: HP and resource restored, pending battle buffs cleared. */
function restAtTavern(): void {
  sfx.play("heal");
  replaceHeroes(meta.heroes.map((h) => ({ ...h, currentHp: heroMaxHp(h), pendingStatuses: [] })));
  hud.showTavern(tavernView());
}

function tavernView() {
  return {
    heroes: meta.heroes.map((hero) => {
      const cls = HERO_CLASS_MAP.get(hero.classId);
      const derived = cls ? getDerivedStats(hero, cls, ITEM_BY_ID) : null;
      return {
        id: hero.id,
        name: hero.name,
        className: cls?.name ?? hero.classId,
        icon: cls?.icon ?? "🧑",
        level: hero.level,
        xp: hero.xp,
        xpToNext: xpToNextLevel(hero.level),
        currentHp: hero.currentHp,
        maxHp: derived?.maxHp ?? hero.currentHp,
        statsLine: derived && cls
          ? `Броня ${derived.armor} · Урон +${derived.damageBonus} · Ход +${derived.movementBonus} · ${cls.resourceKind === "mana" ? "Мана" : "Энергия"} ${cls.resourceMax + derived.resourceMaxBonus}/${cls.resourceMax + derived.resourceMaxBonus}`
          : "",
        equipment: hero.equipment
          .map((id) => ITEM_BY_ID.get(id))
          .filter((i): i is LootItemDef => Boolean(i)),
        skills: hero.learnedSkills.map((sid) => {
          const entry = cls?.abilities.find((a) => a.id === sid);
          const upgrades = hero.skillUpgrades[sid] ?? [];
          return entry ? `${entry.definition.name}${upgrades.length > 0 ? ` (+${upgrades.length})` : ""}` : sid;
        }),
      };
    }),
    stash: meta.stash.map((id) => ITEM_BY_ID.get(id)).filter((i): i is LootItemDef => Boolean(i)),
    shop: SHOP_ITEMS,
    quests: QUEST_POOL.map((def) => ({
      def,
      state: normalizeQuests().find((q) => q.id === def.id) ?? { id: def.id, status: "available" as const, progress: 0 },
    })),
    gold: meta.gold,
    gems: meta.gems,
    dungeonName: GOBLIN_MINES.name,
    difficultyInfo: {
      1: { rooms: GOBLIN_MINES.roomsByDifficulty[1], rewardMult: GOBLIN_MINES.rewardMultiplierByDifficulty[1] },
      2: { rooms: GOBLIN_MINES.roomsByDifficulty[2], rewardMult: GOBLIN_MINES.rewardMultiplierByDifficulty[2] },
      3: { rooms: GOBLIN_MINES.roomsByDifficulty[3], rewardMult: GOBLIN_MINES.rewardMultiplierByDifficulty[3] },
    },
  };
}

function enterTavern(): void {
  enemyToken++;
  enemyRunning = false;
  mode = "tavern";
  meta = { ...meta, quests: normalizeQuests() };
  saveStore.saveMeta(meta);
  hud.hideRunMap();
  hud.hideChest();
  hud.hideLevelUp();
  hud.hideCreateScreen();
  hud.setBannerSuppressed(true);
  setBusy(true);
  hud.update(state, "", null);
  hud.setMeta(meta.gold, meta.gems);
  hud.showTavern(tavernView());
}

function createHeroes(specs: readonly { name: string; classId: string }[]): void {
  sfx.play("shield");
  meta = {
    ...meta,
    heroes: specs.map((s, i) => {
      const cls = HERO_CLASSES[s.classId] ?? HERO_CLASSES["warrior"];
      if (!cls) throw new Error(`Unknown class: ${s.classId}`);
      return createHero("p1", `hero-${i + 1}`, s.name || cls.name, cls);
    }),
  };
  saveStore.saveMeta(meta);
  state = backdropState();
  scene.dispose();
  scene = new BattleScene(appContainer, state);
  scene.setSpeedMultiplier(speedMultiplier);
  wireScene(scene);
  enterTavern();
}

function startRun(difficulty: number): void {
  sfx.play("click");
  const diff = (Math.max(1, Math.min(3, difficulty)) as 1 | 2 | 3);
  enemyToken++;
  enemyRunning = false;
  metaRewarded = false;
  roomResolved = false;
  bossClearedPending = false;
  leveledQueue = [];
  selectedAbilityId = null;
  run = generateDungeonRun(randomSeedString(), GOBLIN_MINES, diff);
  runSave = {
    saveVersion: 1,
    seed: run.seed,
    seedInput: run.seedInput,
    templateId: run.templateId,
    difficulty: diff,
    partyIds: meta.heroes.map((h) => h.id),
    nextRoomIndex: 0,
    completedRoomIds: [],
  };
  meta = { ...meta, stats: { ...meta.stats, totalRuns: meta.stats.totalRuns + 1 } };
  saveStore.saveMeta(meta);
  saveStore.saveRun(runSave);
  loadRoomBattle(0, false);
  enterMapMode();
}

function abandonRun(): void {
  sfx.play("click");
  enemyToken++;
  enemyRunning = false;
  if (runSave) {
    // Heroes crawl back to the tavern: revived at 30% if fallen.
    replaceHeroes(
      meta.heroes.map((h) => ({
        ...h,
        currentHp: h.currentHp <= 0 ? Math.ceil(heroMaxHp(h) * 0.3) : h.currentHp,
      })),
    );
    runSave = null;
    saveStore.clearRun();
  }
  enterTavern();
}

function completeCurrentRoom(): void {
  if (!runSave) return;
  const room = run?.rooms[runSave.nextRoomIndex];
  if (!room) return;
  runSave = {
    ...runSave,
    completedRoomIds: [...runSave.completedRoomIds, room.id],
    nextRoomIndex: runSave.nextRoomIndex + 1,
  };
  meta = { ...meta, stats: { ...meta.stats, deepestRoom: Math.max(meta.stats.deepestRoom, runSave.nextRoomIndex) } };
  saveStore.saveRun(runSave);
  saveStore.saveMeta(meta);
}

function loadRoomBattle(roomIndex: number, enterCombat: boolean): void {
  if (!run) return;
  golemTestBattle = false;
  state = buildStateForCurrentRoomAt(roomIndex);
  scene.dispose();
  scene = new BattleScene(appContainer, state);
  scene.setSpeedMultiplier(speedMultiplier);
  wireScene(scene);
  roomResolved = false;
  metaRewarded = false;
  pendingChest = [];
  bossClearedPending = false;
  if (enterCombat) {
    mode = "combat";
    hud.hideRunMap();
    hud.hideChest();
    hud.hideLevelUp();
    hud.hideTavern();
    hud.setBannerSuppressed(false);
    setBusy(false);
    hud.update(state, "", null);
    refreshHighlights();
  }
}

function buildStateForCurrentRoomAt(roomIndex: number): CombatState {
  const room = run?.rooms[roomIndex] ?? run?.rooms[0];
  if (!room) return createDemoCombatState();
  const built = createRoomCombatState(room, partyHeroes(), ITEM_BY_ID, HERO_CLASS_MAP);
  if (partyHeroes().some((h) => h.pendingStatuses.length > 0)) {
    replaceHeroes(partyHeroes().map((h) => ({ ...h, pendingStatuses: [] })));
  }
  return built;
}

/** Standalone GLB test battle in the tavern dungeon tab (does not touch the saved run). */
function startGolemBattle(): void {
  sfx.play("click");
  enemyToken++;
  enemyRunning = false;
  metaRewarded = false;
  roomResolved = false;
  selectedAbilityId = null;
  const heroes = meta.heroes.length > 0
    ? meta.heroes
    : [
        createHero("p1", "knight", "Рыцарь", HERO_CLASSES["warrior"] as NonNullable<(typeof HERO_CLASSES)[string]>),
        createHero("p1", "mage", "Маг", HERO_CLASSES["mage"] as NonNullable<(typeof HERO_CLASSES)[string]>),
      ];
  golemTestBattle = true;
  state = createStoneGolemBattle(heroes, ITEM_BY_ID, HERO_CLASS_MAP);
  scene.dispose();
  scene = new BattleScene(appContainer, state);
  scene.setSpeedMultiplier(speedMultiplier);
  wireScene(scene);
  mode = "combat";
  hud.hideTavern();
  hud.hideRunMap();
  hud.hideChest();
  hud.hideLevelUp();
  hud.setBannerSuppressed(false);
  setBusy(false);
  hud.update(state, "", null);
  refreshHighlights();
}

function enterMapMode(): void {
  if (!run || !runSave) return;
  mode = "map";
  hud.hideTavern();
  hud.hideChest();
  hud.hideLevelUp();
  hud.setBannerSuppressed(true);
  setBusy(true);
  hud.update(state, "", null);
  hud.showRunMap({
    seedInput: run.seedInput,
    rooms: run.rooms.map((r) => ({
      index: r.index,
      kind: r.kind,
      state: r.index < runSave!.nextRoomIndex ? "done" : r.index === runSave!.nextRoomIndex ? "current" : "locked",
    })),
    party: partyHeroes().map((m) => ({
      id: m.id,
      name: m.name,
      level: m.level,
      xp: m.xp,
      xpToNext: xpToNextLevel(m.level),
      currentHp: m.currentHp,
      maxHp: heroMaxHp(m),
    })),
  });
}

function chooseRoom(index: number): void {
  if (mode !== "map" || !runSave || index !== runSave.nextRoomIndex) return;
  const room = run?.rooms[index];
  if (!room || !run) return;
  sfx.play("click");
  if (room.kind === "shrine") {
    mode = "shrine";
    replaceHeroes(
      partyHeroes().map((m) => {
        const max = heroMaxHp(m);
        const healed = m.currentHp <= 0 ? Math.ceil(max * 0.5) : m.currentHp + Math.ceil((max - m.currentHp) * 0.5);
        return { ...m, currentHp: Math.min(max, healed) };
      }),
    );
    pendingChestKind = "shrine";
    pendingChest = generateChestLoot((run.seed ^ Math.imul(room.index + 1, 2654435761)) >>> 0, [...ITEM_BY_ID.values()], {
      count: 2,
      difficulty: run.difficulty,
      includeQuestItems: true,
    });
    hud.hideRunMap();
    hud.showChest({
      title: "⛩ Святилище",
      subtitle: "Отряд перевёл дух и восстановил силы. Выберите благословение — роллите или заберите в тайник:",
      items: pendingChest,
      heroes: partyHeroes().map((h) => ({ id: h.id, name: h.name, icon: heroIcon(h.id) })),
      seed: run.seed,
    });
    sfx.play("heal");
    return;
  }
  loadRoomBattle(index, true);
}

function assignChestItem(itemId: string, heroId: string | null): void {
  const item = pendingChest.find((i) => i.id === itemId);
  if (!item) return;
  sfx.play("shield");

  if (item.effect.type === "gold") {
    meta = { ...meta, gold: meta.gold + item.effect.amount };
    hud.setMeta(meta.gold, meta.gems);
  } else if (heroId) {
    const hero = meta.heroes.find((h) => h.id === heroId);
    if (hero) {
      if (item.slot === "potion") {
        replaceHero(usePotion(hero, item, heroMaxHp(hero)));
      } else {
        const equipped = equipItemWithPool(hero, item, ITEM_BY_ID);
        replaceHero(equipped.hero);
        if (equipped.displacedId) meta = { ...meta, stash: [...meta.stash, equipped.displacedId] };
      }
    }
  } else {
    meta = { ...meta, stash: [...meta.stash, item.id] };
  }

  meta = { ...meta, quests: recordItemPickup(meta.quests, QUEST_POOL, item.id) };
  saveStore.saveMeta(meta);
  pendingChest = pendingChest.filter((i) => i.id !== itemId);

  if (pendingChest.length > 0 && run) {
    hud.showChest({
      title: pendingChestKind === "shrine" ? "⛩ Святилище" : "🎁 Сундук",
      subtitle: "Остался ещё трофей:",
      items: pendingChest,
      heroes: partyHeroes().map((h) => ({ id: h.id, name: h.name, icon: heroIcon(h.id) })),
      seed: run.seed,
    });
    return;
  }
  hud.hideChest();
  finishAfterChest();
}

function finishAfterChest(): void {
  if (pendingChestKind === "shrine") {
    completeCurrentRoom();
    pendingChestKind = "combat";
    enterMapMode();
    return;
  }
  if (leveledQueue.length > 0) {
    showNextLevelUp();
    return;
  }
  if (bossClearedPending) {
    endRunVictory();
    return;
  }
  enterMapMode();
}

function endRunVictory(): void {
  bossClearedPending = false;
  meta = {
    ...meta,
    stats: { ...meta.stats, victories: meta.stats.victories + 1 },
    heroes: meta.heroes.map((h) => ({ ...h, currentHp: heroMaxHp(h) })),
  };
  runSave = null;
  saveStore.clearRun();
  saveStore.saveMeta(meta);
  enterTavern();
}

function pickLevelChoice(heroId: string, choice: DraftOption): void {
  const hero = meta.heroes.find((h) => h.id === heroId);
  if (!hero) return;
  sfx.play("shield");
  replaceHero(applyLevelUpChoice(hero, choice));
  leveledQueue = leveledQueue.filter((id) => id !== heroId);
  hud.hideLevelUp();
  if (leveledQueue.length > 0) {
    showNextLevelUp();
  } else if (afterLevelReturn === "tavern") {
    enterTavern();
  } else if (bossClearedPending) {
    endRunVictory();
  } else {
    enterMapMode();
  }
}

function showNextLevelUp(): void {
  const heroId = leveledQueue[0];
  const hero = heroId ? meta.heroes.find((h) => h.id === heroId) : undefined;
  if (!heroId || !hero) {
    hud.hideLevelUp();
    if (afterLevelReturn === "tavern") enterTavern();
    else if (bossClearedPending) endRunVictory();
    else enterMapMode();
    return;
  }
  const cls = HERO_CLASS_MAP.get(hero.classId);
  if (!cls) return;
  const draft = generateLevelUpDraft(((run?.seed ?? 1) ^ (hero.level * 7919)) >>> 0, hero, cls);
  const label = (opt: DraftOption): { title: string; text: string } => {
    if (opt.kind === "learn") {
      const entry = cls.abilities.find((a) => a.id === opt.abilityId);
      return { title: entry?.definition.name ?? opt.abilityId, text: "Новое умение в арсенал героя" };
    }
    if (opt.kind === "upgrade") {
      const entry = cls.abilities.find((a) => a.id === opt.abilityId);
      const up = entry?.upgrades.find((u) => u.id === opt.upgradeId);
      return { title: `${entry?.definition.name ?? opt.abilityId}: ${up?.name ?? opt.upgradeId}`, text: up?.text ?? "" };
    }
    return opt.stat === "attack"
      ? { title: "⚔️ Атака", text: `+${opt.amount} к урону` }
      : opt.stat === "defense"
        ? { title: "🛡️ Защита", text: `+${opt.amount} к броне` }
        : { title: "❤️ HP + Мана", text: `+${opt.amount} к макс. HP и +4 к ресурсу` };
  };
  mode = "levelup";
  hud.showLevelUp({
    heroId: hero.id,
    heroName: hero.name,
    heroIcon: heroIcon(hero.id),
    learn: draft.learn.map((option) => ({ option, ...label(option) })),
    upgrade: draft.upgrade.map((option) => ({ option, ...label(option) })),
  });
}

function writeBackPartyHp(): void {
  replaceHeroes(
    partyHeroes().map((m) => {
      const unit = state.units[m.id];
      return unit ? { ...m, currentHp: Math.max(0, unit.hp) } : m;
    }),
  );
}

function handleCombatEndTransition(): boolean {
  if (mode !== "combat" || roomResolved || state.outcome === "inProgress") return false;
  roomResolved = true;
  const room = run?.rooms[runSave?.nextRoomIndex ?? 0];
  writeBackPartyHp();
  if (golemTestBattle) return false; // test battle: banner only, no run rewards

  const deadKinds = Object.values(state.units)
    .filter((u) => u.team === "enemy" && u.hp <= 0)
    .map((u) => u.id.split("-")[0] ?? "");
  meta = { ...meta, quests: recordKills(normalizeQuests(), QUEST_POOL, deadKinds) };
  meta = { ...meta, quests: recordRoomCleared(meta.quests, QUEST_POOL) };

  if (state.outcome === "victory" && room) {
    if (room.kind === "boss") {
      meta = { ...meta, quests: recordBossClear(meta.quests, QUEST_POOL, run?.templateId ?? "") };
      bossClearedPending = true;
    }
    // XP to the whole party (dead members included), then rest.
    const awarded = partyHeroes().map((hero) => awardExperience(hero, room.xpReward));
    leveledQueue = awarded.filter((a) => a.leveledUp).map((a) => a.hero.id);
    const rested = restHeroes(awarded.map((a) => a.hero), heroMaxHp);
    replaceHeroes(rested);
    const wasBoss = room.kind === "boss";
    completeCurrentRoom();
    pendingChestKind = "combat";
    pendingChest = generateChestLoot((run!.seed ^ Math.imul(room.index + 1, 0x9e3779b9)) >>> 0, [...ITEM_BY_ID.values()], {
      count: room.kind === "elite" || wasBoss ? 2 : 1,
      difficulty: run!.difficulty,
      includeQuestItems: true,
    });
    mode = "chest";
    hud.setBannerSuppressed(true);
    hud.showChest({
      title: wasBoss ? "👑 Сокровища вождя" : "🎁 Сундук",
      subtitle: `+${room.xpReward} опыта отряду${leveledQueue.length > 0 ? " · герои подняли уровень!" : ""}. Роллите или заберите в тайник:`,
      items: pendingChest,
      heroes: partyHeroes().map((h) => ({ id: h.id, name: h.name, icon: heroIcon(h.id) })),
      seed: run!.seed,
    });
    saveStore.saveMeta(meta);
    return true;
  }

  if (state.outcome === "defeat" || state.outcome === "draw") {
    meta = { ...meta, stats: { ...meta.stats, defeats: meta.stats.defeats + 1 } };
    replaceHeroes(
      partyHeroes().map((h) => ({
        ...h,
        currentHp: h.currentHp <= 0 ? Math.ceil(heroMaxHp(h) * 0.3) : h.currentHp,
      })),
    );
    runSave = null;
    saveStore.clearRun();
    saveStore.saveMeta(meta);
    return true;
  }
  return true;
}

// --- Tavern economy / quests -------------------------------------------------

function equipFromStash(heroId: string, itemId: string): void {
  const item = ITEM_BY_ID.get(itemId);
  const hero = meta.heroes.find((h) => h.id === heroId);
  if (!item || !hero || !meta.stash.includes(itemId)) return;
  sfx.play("click");
  const equipped = equipItemWithPool(hero, item, ITEM_BY_ID);
  replaceHero(equipped.hero);
  meta = {
    ...meta,
    stash: [
      ...meta.stash.filter((id) => id !== itemId),
      ...(equipped.displacedId ? [equipped.displacedId] : []),
    ],
  };
  saveStore.saveMeta(meta);
  hud.showTavern(tavernView());
}

function unequipToStash(heroId: string, itemId: string): void {
  const hero = meta.heroes.find((h) => h.id === heroId);
  if (!hero) return;
  sfx.play("click");
  replaceHero({ ...hero, equipment: hero.equipment.filter((id) => id !== itemId) });
  meta = { ...meta, stash: [...meta.stash, itemId] };
  saveStore.saveMeta(meta);
  hud.showTavern(tavernView());
}

function drinkPotion(heroId: string, itemId: string): void {
  const item = ITEM_BY_ID.get(itemId);
  const hero = meta.heroes.find((h) => h.id === heroId);
  if (!item || !hero || !meta.stash.includes(itemId)) return;
  sfx.play("heal");
  replaceHero(usePotion(hero, item, heroMaxHp(hero)));
  meta = { ...meta, stash: meta.stash.filter((id) => id !== itemId) };
  saveStore.saveMeta(meta);
  hud.showTavern(tavernView());
}

function buyFromShop(itemId: string): void {
  const item = ITEM_BY_ID.get(itemId);
  if (!item) return;
  const bought = buyItem({ gold: meta.gold, stash: meta.stash }, item);
  if (!bought) {
    sfx.play("rejected");
    return;
  }
  sfx.play("shield");
  meta = { ...meta, gold: bought.gold, stash: [...bought.stash] };
  saveStore.saveMeta(meta);
  hud.setMeta(meta.gold, meta.gems);
  hud.showTavern(tavernView());
}

function sellToShop(itemId: string): void {
  const item = ITEM_BY_ID.get(itemId);
  if (!item) return;
  const sold = sellItem({ gold: meta.gold, stash: meta.stash }, item);
  if (!sold) return;
  sfx.play("click");
  meta = { ...meta, gold: sold.gold, stash: [...sold.stash] };
  saveStore.saveMeta(meta);
  hud.setMeta(meta.gold, meta.gems);
  hud.showTavern(tavernView());
}

function claimQuestById(questId: string): void {
  const def = QUEST_POOL.find((q) => q.id === questId);
  const current = normalizeQuests().find((q) => q.id === questId);
  if (!def || !current || current.status !== "ready") return;
  sfx.play("victory");
  meta = { ...meta, quests: claimQuest(normalizeQuests(), questId), gold: meta.gold + def.reward.gold };
  if (def.reward.itemId) meta = { ...meta, stash: [...meta.stash, def.reward.itemId] };
  saveStore.saveMeta(meta);
  hud.setMeta(meta.gold, meta.gems);
  if (def.reward.xp) {
    const awarded = meta.heroes.map((hero) => awardExperience(hero, def.reward.xp ?? 0));
    leveledQueue = awarded.filter((a) => a.leveledUp).map((a) => a.hero.id);
    replaceHeroes(awarded.map((a) => a.hero));
    if (leveledQueue.length > 0) {
      afterLevelReturn = "tavern";
      hud.hideTavern();
      showNextLevelUp();
      return;
    }
  }
  hud.showTavern(tavernView());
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
  if (busy || mode !== "combat") return;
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
        else if (event.shieldAbsorbed > 0 || event.armorAbsorbed > 0) scene.floatOnUnit(event.targetId, "Щит", "shield");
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
          meta = { ...meta, gold: meta.gold + 50, gems: meta.gems + 5 };
          saveStore.saveMeta(meta);
          hud.setMeta(meta.gold, meta.gems);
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
  if (busy || enemyRunning || mode !== "combat") return;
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
      if (token !== enemyToken || mode !== "combat" || state.outcome !== "inProgress") break;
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
      if (handleCombatEndTransition()) break;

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
      if (isPostCombatScreen()) {
        hud.update(state, "", selectedAbilityId); // stay busy: post-combat screen owns input
      } else {
        setBusy(false);
        hud.update(state, "", selectedAbilityId);
        refreshHighlights();
        maybeStartEnemyTurn();
      }
    }
  }
}

async function dispatchMove(destination: Position): Promise<void> {
  const activeId = state.activeUnitId;
  if (busy || mode !== "combat" || !activeId || state.outcome !== "inProgress") return;
  sfx.play("click");
  setBusy(true);
  const result = stepCombat(state, { type: "MOVE", unitId: activeId, destination });
  state = result.nextState;

  const { message } = await playEvents(result.events);
  scene.sync(state);
  const ended = handleCombatEndTransition();
  hud.update(state, message, selectedAbilityId);
  if (isLootMode()) return; // stay busy behind the loot screen
  setBusy(false);
  if (!ended) maybeStartEnemyTurn();
  refreshHighlights();
}

async function dispatchAbility(target: Position): Promise<void> {
  const activeId = state.activeUnitId;
  const abilityId = selectedAbilityId;
  if (busy || mode !== "combat" || !activeId || !abilityId || state.outcome !== "inProgress") return;
  setBusy(true);
  const result = stepCombat(state, { type: "USE_ABILITY", unitId: activeId, abilityId, target });
  state = result.nextState;

  const { message, usedAbility } = await playEvents(result.events);
  if (usedAbility) selectedAbilityId = null;
  scene.sync(state);
  const ended = handleCombatEndTransition();
  hud.update(state, message, selectedAbilityId);
  if (isLootMode()) return;
  setBusy(false);
  if (!ended) maybeStartEnemyTurn();
  refreshHighlights();
}

async function dispatchEndTurn(): Promise<void> {
  const activeId = state.activeUnitId;
  if (busy || mode !== "combat" || !activeId || state.outcome !== "inProgress") return;
  sfx.play("click");
  setBusy(true);
  selectedAbilityId = null;
  const result = stepCombat(state, { type: "END_TURN", unitId: activeId });
  state = result.nextState;

  await playEvents(result.events); // e.g. a unit burning at its turn start
  scene.sync(state);
  const ended = handleCombatEndTransition();
  hud.update(state, "", null);
  if (isLootMode()) return;
  setBusy(false);
  if (!ended) maybeStartEnemyTurn();
  refreshHighlights();
}

function handleHover(pos: Position | null, clientX: number, clientY: number): void {
  if (pos && !busy && mode === "combat") sfx.play("hover");
  if (busy || !pos || mode !== "combat") {
    scene.setHoveredUnit(null);
    hud.hideUnitTooltip();
    scene.setTargetPreview(null, 0, true);
    return;
  }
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
}

function wireScene(s: BattleScene): void {
  s.onTileClick((pos) => {
    if (mode !== "combat") return;
    if (selectedAbilityId) void dispatchAbility(pos);
    else void dispatchMove(pos);
  });
  s.onHoverTile((pos, clientX, clientY) => handleHover(pos, clientX, clientY));
}

// Boot: create screen, resumed run map, or tavern.
wireScene(scene);
if (meta.heroes.length === 0) {
  mode = "create";
  setBusy(true);
  hud.update(state, "", null);
  hud.showCreateScreen(
    Object.values(HERO_CLASSES).map((c) => ({ id: c.id, name: c.name, icon: c.icon, title: c.title })),
  );
} else if (runSave) {
  enterMapMode();
} else {
  enterTavern();
}
