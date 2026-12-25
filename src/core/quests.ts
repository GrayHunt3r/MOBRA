/**
 * Quest-board logic: definitions are content (data layer), this module
 * owns the state machine (available -> active -> ready -> done) and the
 * deterministic progress recording (kills, picked-up items, boss clears).
 * Pure: every transition returns a new quest list.
 */
export type QuestGoal =
  | { readonly type: "kill"; readonly targetKind: string; readonly count: number }
  | { readonly type: "collect"; readonly itemId: string; readonly count: number }
  | { readonly type: "boss"; readonly templateId: string }
  | { readonly type: "roomsCleared"; readonly count: number };

export interface QuestReward {
  readonly gold: number;
  readonly xp?: number;
  readonly itemId?: string;
}

export interface QuestDef {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly goal: QuestGoal;
  readonly reward: QuestReward;
}

export type QuestStatus = "available" | "active" | "ready" | "done";

export interface QuestState {
  readonly id: string;
  status: QuestStatus;
  progress: number;
}

/** Goal size for progress reporting / readiness checks. */
export function questGoalCount(def: QuestDef): number {
  return def.goal.type === "boss" ? 1 : def.goal.count;
}

export function acceptQuest(quests: readonly QuestState[], questId: string): QuestState[] {
  return quests.map((q) =>
    q.id === questId && q.status === "available" ? { ...q, status: "active" as const } : { ...q },
  );
}

function advance(
  quests: readonly QuestState[],
  defs: readonly QuestDef[],
  matches: (def: QuestDef) => number,
): QuestState[] {
  const byId = new Map(defs.map((d) => [d.id, d] as const));
  return quests.map((q) => {
    if (q.status !== "active") return { ...q };
    const def = byId.get(q.id);
    if (!def) return { ...q };
    const gained = matches(def);
    if (gained <= 0) return { ...q };
    const progress = Math.min(questGoalCount(def), q.progress + gained);
    return {
      ...q,
      progress,
      status: progress >= questGoalCount(def) ? ("ready" as const) : ("active" as const),
    };
  });
}

/** Record enemy defeats from a finished room (enemy template ids, e.g. "goblin"). */
export function recordKills(
  quests: readonly QuestState[],
  defs: readonly QuestDef[],
  enemyKinds: readonly string[],
): QuestState[] {
  return advance(quests, defs, (def) => {
    const goal = def.goal;
    return goal.type === "kill" ? enemyKinds.filter((k) => k === goal.targetKind).length : 0;
  });
}

/** Record picked-up items (collect quests). */
export function recordItemPickup(
  quests: readonly QuestState[],
  defs: readonly QuestDef[],
  itemId: string,
): QuestState[] {
  return advance(quests, defs, (def) =>
    def.goal.type === "collect" && def.goal.itemId === itemId ? 1 : 0,
  );
}

/** Record a cleared dungeon boss room. */
export function recordBossClear(
  quests: readonly QuestState[],
  defs: readonly QuestDef[],
  templateId: string,
): QuestState[] {
  return advance(quests, defs, (def) =>
    def.goal.type === "boss" && def.goal.templateId === templateId ? 1 : 0,
  );
}

/** Record cleared rooms (any kind). */
export function recordRoomCleared(
  quests: readonly QuestState[],
  defs: readonly QuestDef[],
): QuestState[] {
  return advance(quests, defs, (def) => (def.goal.type === "roomsCleared" ? 1 : 0));
}

/** Claim a ready quest: marks it done; the caller credits gold/xp/item. */
export function claimQuest(quests: readonly QuestState[], questId: string): QuestState[] {
  return quests.map((q) =>
    q.id === questId && q.status === "ready" ? { ...q, status: "done" as const } : { ...q },
  );
}
