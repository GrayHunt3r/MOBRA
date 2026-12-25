/**
 * Dungeon template («Гоблинские штольни») with 3 difficulties and the
 * quest-board pool. Pure content data.
 */
import type { DungeonTemplate } from "../core/dungeon.js";
import type { QuestDef } from "../core/quests.js";

export const GOBLIN_MINES: DungeonTemplate = {
  id: "goblin-mines",
  name: "Гоблинские штольни",
  // Normal (combat/elite/shrine) rooms before the boss, per difficulty.
  roomsByDifficulty: { 1: 3, 2: 4, 3: 4 },
  rewardMultiplierByDifficulty: { 1: 1, 2: 1.5, 3: 2.2 },
};

export const QUEST_POOL: readonly QuestDef[] = [
  {
    id: "kill-goblins",
    title: "Зачистка штолен",
    description: "Убить 5 гоблинов в подземельях.",
    goal: { type: "kill", targetKind: "goblin", count: 5 },
    reward: { gold: 60, xp: 30 },
  },
  {
    id: "wolf-fangs",
    title: "Клыки для Торвальда",
    description: "Принести 3 клыка волка из сундуков в данже.",
    goal: { type: "collect", itemId: "wolf-fang", count: 3 },
    reward: { gold: 90, itemId: "minor-potion" },
  },
  {
    id: "boss-slayer",
    title: "Убийца вождя",
    description: "Победить босса «Гоблинских штолен».",
    goal: { type: "boss", templateId: "goblin-mines" },
    reward: { gold: 150, xp: 50 },
  },
  {
    id: "deep-delver",
    title: "Глубокий нырок",
    description: "Зачистить 6 комнат в подземельях.",
    goal: { type: "roomsCleared", count: 6 },
    reward: { gold: 80 },
  },
];
