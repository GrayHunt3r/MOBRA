/**
 * DOM HUD (dark-fantasy game layout):
 * - top bar: logo/level, party HP pill, gold/gems meta pills, mute + settings
 * - left character card: avatar, name, turn-order badge, big HP bar, stat
 *   tiles (movement/resource/initiative), economy chips, status chips,
 *   ability buttons with icon tiles, END_TURN
 * - right objectives panel: level goals + game-speed button
 * - bottom-left squad portraits, bottom-center action trio, bottom-right minimap
 * - floating unit tooltip on hover, settings popover (sound/hints/meta reset)
 * No combat rules here: it renders CombatState fields and emits intents;
 * main.ts validates everything through stepCombat / dry-runs.
 * Gold/gems are a light UI meta-profile (localStorage), awarded on victory.
 */
import { describeItemEffect, rollForItem, type LootItemDef } from "../core/loot.js";
import type { DraftOption } from "../core/progression.js";
import type { QuestDef, QuestState } from "../core/quests.js";
import type { AbilityId, CombatState, Unit, UnitId } from "../core/types.js";
import { icon } from "./icons.js";
import "./hud.css";

export interface HudCallbacks {
  onEndTurn: () => void;
  onSelectAbility: (abilityId: AbilityId | null) => void;
  onRestart: () => void;
  onToggleMute: () => boolean;
  onSpeedChange: (multiplier: number) => void;
  onFocusUnit: (unitId: UnitId) => void;
  onMoveMode: () => void;
  onAbilityShortcut: () => void;
  onChooseRoom: (roomIndex: number) => void;
  onPickLoot: (itemId: string) => void;
  onNewRun: () => void;
  onCreateHeroes: (specs: readonly { name: string; classId: string }[]) => void;
  onStartDungeon: (difficulty: number) => void;
  onEquip: (heroId: string, itemId: string) => void;
  onUnequip: (heroId: string, itemId: string) => void;
  onUsePotion: (heroId: string, itemId: string) => void;
  onBuy: (itemId: string) => void;
  onSell: (itemId: string) => void;
  onAcceptQuest: (questId: string) => void;
  onClaimQuest: (questId: string) => void;
  onAssignChest: (itemId: string, heroId: string | null) => void;
  onLevelChoice: (heroId: string, choice: DraftOption) => void;
  onResetMeta: () => void;
  onRestAtTavern: () => void;
  onGolemBattle: () => void;
}

export interface TavernHeroView {
  readonly id: string;
  readonly name: string;
  readonly className: string;
  readonly icon: string;
  readonly level: number;
  readonly xp: number;
  readonly xpToNext: number;
  readonly currentHp: number;
  readonly maxHp: number;
  readonly statsLine: string;
  readonly equipment: readonly LootItemDef[];
  readonly skills: readonly string[];
}

export interface TavernView {
  readonly heroes: readonly TavernHeroView[];
  readonly stash: readonly LootItemDef[];
  readonly shop: readonly LootItemDef[];
  readonly quests: readonly { def: QuestDef; state: QuestState }[];
  readonly gold: number;
  readonly gems: number;
  readonly dungeonName: string;
  readonly difficultyInfo: Readonly<Record<number, { rooms: number; rewardMult: number }>>;
}

export interface RunMapRoomView {
  readonly index: number;
  readonly kind: "combat" | "elite" | "shrine" | "boss";
  readonly state: "done" | "current" | "locked";
}

export interface RunMapPartySummary {
  readonly id: string;
  readonly name: string;
  readonly level: number;
  readonly xp: number;
  readonly xpToNext: number;
  readonly currentHp: number;
  readonly maxHp: number;
}

export interface Hud {
  update(state: CombatState, message?: string, selectedAbilityId?: AbilityId | null): void;
  setBusy(busy: boolean): void;
  setMuted(muted: boolean): void;
  showUnitTooltip(unit: Unit, state: CombatState, clientX: number, clientY: number): void;
  hideUnitTooltip(): void;
  setMeta(gold: number, gems: number): void;
  showCreateScreen(classes: readonly { id: string; name: string; icon: string; title: string }[]): void;
  hideCreateScreen(): void;
  showTavern(view: TavernView): void;
  hideTavern(): void;
  showChest(view: { title: string; subtitle: string; items: readonly LootItemDef[]; heroes: readonly { id: string; name: string; icon: string }[]; seed: number }): void;
  hideChest(): void;
  showLevelUp(view: { heroId: string; heroName: string; heroIcon: string; learn: readonly { option: DraftOption; title: string; text: string }[]; upgrade: readonly { option: DraftOption; title: string; text: string }[] }): void;
  hideLevelUp(): void;
  showRunMap(view: { seedInput: string; rooms: readonly RunMapRoomView[]; party: readonly RunMapPartySummary[] }): void;
  hideRunMap(): void;
  showLootScreen(view: { title: string; subtitle: string; items: readonly LootItemDef[] }): void;
  hideLootScreen(): void;
  setBannerSuppressed(suppressed: boolean): void;
  dispose(): void;
}

const TEAM_LABEL: Record<string, string> = {
  player: "Игрок",
  enemy: "Враг",
  neutral: "Нейтрал",
};

const ACTION_LABEL: Record<string, string> = {
  action: "Действие",
  bonusAction: "Бонус",
  reaction: "Реакция",
  free: "Свободно",
};

const RESOURCE_LABEL: Record<string, string> = {
  mana: "Мана",
  energy: "Энергия",
  rage: "Ярость",
};

const STATUS_LABEL: Record<string, string> = {
  shield: "Щит",
  burning: "Горение",
  stun: "Оглушение",
  regen: "Регенерация",
};

const OUTCOME_TEXT: Record<string, { title: string; sub: string }> = {
  victory: { title: "Победа!", sub: "Все враги повержены." },
  defeat: { title: "Поражение", sub: "Ваша партия пала." },
  draw: { title: "Ничья", sub: "Обе партии уничтожены." },
};

const SPEED_STEPS = [1, 2, 4] as const;

/** Cosmetic role from the unit's kit (avatar/emoji only). */
export function unitAvatar(unit: Unit): string {
  if (unit.abilities.some((a) => a.includes("fireball") || a.includes("arcane-bolt"))) return "🧙";
  if (unit.team === "enemy") return "👺";
  if (unit.abilities.some((a) => a.includes("sword-strike"))) return "🛡️";
  return "🧑";
}

/** Maps an ability id to an SVG icon name (icons.ts, with diamond fallback). */
function abilityIconName(abilityId: AbilityId): string {
  if (abilityId.includes("fire")) return "fire";
  if (abilityId.includes("arcane") || abilityId.includes("bolt")) return "bolt";
  if (abilityId.includes("frost") || abilityId.includes("mend") || abilityId.includes("bandage")) return "heal";
  if (abilityId.includes("staff")) return "staff";
  if (abilityId.includes("bow") || abilityId.includes("volley") || abilityId.includes("aimed")) return "bow";
  if (abilityId.includes("dagger") || abilityId.includes("stab")) return "dagger";
  if (abilityId.includes("sword") || abilityId.includes("whirlwind")) return "sword";
  if (abilityId.includes("fel")) return "fel";
  if (abilityId.includes("shield") || abilityId.includes("smoke")) return "shield";
  if (abilityId.includes("provoke") || abilityId.includes("shriek") || abilityId.includes("callwolf")) return "horn";
  if (abilityId.includes("trap")) return "ice";
  return "star";
}

const STATUS_ICON_NAME: Record<string, string> = {
  shield: "shield",
  burning: "burn",
  stun: "stun",
  regen: "regen",
};

const STATUS_TOOLTIP_TEXT: Record<string, string> = {
  shield: "Поглощает входящий урон до исчерпания запаса.",
  burning: "Получает урон в начале своего хода.",
  stun: "Пропускает ход и не может тратить реакции.",
  regen: "Восстанавливает здоровье в начале своего хода.",
};

function abilityElementClass(state: CombatState, abilityId: AbilityId): string {
  const def = state.abilities[abilityId];
  if (!def) return "el-phys";
  if (def.effects.some((e) => e.type === "applySurface" && e.surface === "fire")) return "el-fire";
  if (def.effects.some((e) => e.type === "applySurface" && e.surface === "fel") || abilityId.includes("fel")) return "el-fel";
  if (def.effects.some((e) => e.type === "applySurface" && e.surface === "ice")) return "el-ice";
  if (def.effects.some((e) => e.type === "heal")) return "el-heal";
  if (def.effects.some((e) => e.type === "damage")) return "el-arcane";
  return "el-phys";
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent: HTMLElement,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  parent.append(node);
  return node;
}

function abilitySummary(state: CombatState, abilityId: AbilityId): string {
  const def = state.abilities[abilityId];
  if (!def) return abilityId;
  const parts: string[] = [ACTION_LABEL[def.actionCost] ?? def.actionCost];
  if (def.resourceCost > 0) parts.push(`${def.resourceCost} рес.`);
  if (def.movementCost > 0) parts.push(`${def.movementCost} ход.`);
  parts.push(def.target === "self" ? "на себя" : `дальность ${def.range}`);
  if ((def.areaRadius ?? 0) > 0) parts.push(`радиус ${def.areaRadius}`);
  return parts.join(" · ");
}

export function createHud(root: HTMLElement, callbacks: HudCallbacks): Hud {
  let busy = false;
  let lastState: CombatState | null = null;
  let lastMessage = "";
  let selectedAbilityId: AbilityId | null = null;
  let speedIndex = 0;
  let goldDisplay = 250;
  let gemsDisplay = 15;

  /* Generic hover/focus tooltip (180ms delay, viewport-clamped). */
  const globalTooltip = el("div", "hud-global-tooltip", root);
  globalTooltip.style.display = "none";
  let tooltipTimer: number | undefined;
  const hideTooltipNow = (): void => {
    window.clearTimeout(tooltipTimer);
    globalTooltip.style.display = "none";
  };
  const attachTooltip = (elm: HTMLElement, html: string | (() => string)): void => {
    const show = (): void => {
      window.clearTimeout(tooltipTimer);
      tooltipTimer = window.setTimeout(() => {
        globalTooltip.innerHTML = typeof html === "string" ? html : html();
        globalTooltip.style.display = "block";
        const rect = elm.getBoundingClientRect();
        const tw = 240;
        const th = globalTooltip.offsetHeight;
        const x = Math.max(8, Math.min(rect.left, window.innerWidth - tw - 8));
        let y = rect.bottom + 8;
        if (y + th > window.innerHeight - 8) y = Math.max(8, rect.top - th - 8);
        globalTooltip.style.left = `${x}px`;
        globalTooltip.style.top = `${y}px`;
      }, 180);
    };
    elm.addEventListener("mouseenter", show);
    elm.addEventListener("mouseleave", hideTooltipNow);
    elm.addEventListener("focus", show);
    elm.addEventListener("blur", hideTooltipNow);
  };

  /* ---------------- Top bar ---------------- */
  const topbar = el("div", "hud-topbar", root);
  const logo = el("div", "hud-logo", topbar);
  el("span", "hud-logo-icon", logo, "👑");
  el("span", "hud-logo-text", logo, "МОБРА");
  const levelPill = el("div", "hud-top-pill hud-level-pill", topbar);
  const levelText = el("span", "", levelPill, "Уровень 1-1 • Тактическая битва");
  void levelText;
  const roundPill = el("div", "hud-top-pill", topbar);
  el("span", "hud-top-pill-icon", roundPill, "◆");
  const roundEl = el("span", "hud-value", roundPill, "1");
  const partyPill = el("div", "hud-top-pill", topbar);
  const partyIcon = el("span", "hud-top-pill-icon", partyPill, "");
  partyIcon.innerHTML = icon("heart", 14);
  const partyHpEl = el("span", "hud-value", partyPill, "—");
  const goldPill = el("div", "hud-top-pill", topbar);
  const goldIcon = el("span", "hud-top-pill-icon", goldPill, "");
  goldIcon.innerHTML = icon("coin", 15);
  const goldEl = el("span", "hud-value", goldPill, "");
  const gemsPill = el("div", "hud-top-pill", topbar);
  const gemsIcon = el("span", "hud-top-pill-icon gems", gemsPill, "");
  gemsIcon.innerHTML = icon("gem", 15);
  const gemsEl = el("span", "hud-value", gemsPill, "");
  attachTooltip(partyPill, () => `<b>Здоровье партии</b><br>${partyHpEl.textContent ?? ""} — сумма HP всех героев отряда.`);
  attachTooltip(goldPill, () => `<b>Золото: ${goldDisplay}</b><br>Тратится на рынке в таверне, зарабатывается квестами и победами.`);
  attachTooltip(gemsPill, () => `<b>Кристаллы: ${gemsDisplay}</b><br>Редкая валюта мета-прогресса (награды за победы).`);
  attachTooltip(roundPill, () => `<b>Раунд ${roundEl.textContent ?? "1"}</b><br>Номер текущего раунда в этом бою забега.`);
  const topButtons = el("div", "hud-top-buttons", topbar);
  const muteBtn = el("button", "hud-icon-btn", topButtons, "") as HTMLButtonElement;
  muteBtn.type = "button";
  muteBtn.title = "Звук вкл/выкл";
  muteBtn.innerHTML = icon("soundOn", 17);
  const applyMuted = (muted: boolean): void => {
    muteBtn.innerHTML = icon(muted ? "soundOff" : "soundOn", 17);
    muteBtn.classList.toggle("is-muted", muted);
    soundCheckbox.checked = !muted;
  };
  attachTooltip(muteBtn, "<b>Звук</b><br>Вкл/выкл все процедурные звуки. Сохраняется в браузере.");
  muteBtn.addEventListener("click", () => applyMuted(callbacks.onToggleMute()));
  const gearBtn = el("button", "hud-icon-btn", topButtons, "") as HTMLButtonElement;
  gearBtn.type = "button";
  gearBtn.title = "Настройки";
  gearBtn.innerHTML = icon("gear", 17);
  attachTooltip(gearBtn, "<b>Настройки</b><br>Звук, подсказки внизу экрана и сброс золота/кристаллов.");

  /* ---------------- Settings popover ---------------- */
  const settings = el("div", "hud-settings", root);
  settings.style.display = "none";
  el("div", "hud-section-title", settings, "Настройки");
  const soundRow = el("label", "hud-setting-row", settings);
  const soundCheckbox = document.createElement("input");
  soundCheckbox.type = "checkbox";
  soundCheckbox.checked = true;
  soundRow.append(soundCheckbox, document.createTextNode("Звук"));
  soundCheckbox.addEventListener("change", () => {
    const muted = callbacks.onToggleMute();
    applyMuted(muted);
  });
  const hintRow = el("label", "hud-setting-row", settings);
  const hintCheckbox = document.createElement("input");
  hintCheckbox.type = "checkbox";
  hintCheckbox.checked = true;
  hintRow.append(hintCheckbox, document.createTextNode("Подсказки внизу экрана"));
  const resetMetaBtn = el("button", "hud-settings-reset", settings, "Сбросить золото и кристаллы") as HTMLButtonElement;
  resetMetaBtn.type = "button";
  resetMetaBtn.addEventListener("click", () => {
    callbacks.onResetMeta();
    render();
  });
  gearBtn.addEventListener("click", () => {
    settings.style.display = settings.style.display === "none" ? "block" : "none";
  });

  /* ---------------- Left character card ---------------- */
  const panel = el("div", "hud-panel", root);
  const cardHead = el("div", "hud-card-head", panel);
  const avatarBox = el("div", "hud-avatar", cardHead, "🧑");
  const headTexts = el("div", "hud-card-head-texts", cardHead);
  const nameEl = el("div", "hud-active-name", headTexts, "—");
  const teamEl = el("div", "hud-active-team", headTexts, "");
  const orderBadge = el("div", "hud-order-badge", cardHead, "1");
  orderBadge.title = "Номер в порядке ходов";

  const hpRow = el("div", "hud-row", panel);
  el("span", "", hpRow, "❤️ Здоровье");
  const hpValue = el("span", "hud-value", hpRow, "");
  const hpBar = el("div", "hud-hp-bar", panel);
  const hpFill = el("div", "hud-hp-fill", hpBar);

  const statTiles = el("div", "hud-stat-tiles", panel);
  const makeTile = (iconName: string, label: string): { value: HTMLSpanElement; iconEl: HTMLSpanElement } => {
    const tile = el("div", "hud-stat-tile", statTiles);
    const iconEl = el("span", "hud-stat-icon", tile, "");
    iconEl.innerHTML = icon(iconName, 17);
    const texts = el("span", "hud-stat-texts", tile);
    el("span", "hud-stat-label", texts, label);
    const value = el("span", "hud-stat-value", texts, "—");
    return { value, iconEl };
  };
  const moveTile = makeTile("boot", "Ход");
  const resourceTile = makeTile("mana", "Ресурс");
  const initiativeTile = makeTile("energy", "Инициатива");
  const threatTile = makeTile("target", "Агро на себе");
  const moveValue = moveTile.value;
  const resourceValue = resourceTile.value;
  const initiativeValue = initiativeTile.value;
  const threatValue = threatTile.value;

  const chips = el("div", "hud-chips", panel);
  const chipAction = el("span", "hud-chip", chips, "Действие");
  const chipBonus = el("span", "hud-chip", chips, "Бонус");
  const chipReaction = el("span", "hud-chip", chips, "Реакция");
  const statusChips = el("div", "hud-chips", panel);

  el("div", "hud-section-title", panel, "✦ Способности");
  const abilitiesEl = el("div", "hud-abilities", panel);
  const abilityHint = el("div", "hud-ability-hint", panel, "");
  const messageEl = el("div", "hud-message", panel, "");
  const button = el("button", "hud-end-turn", panel, "⏩ Завершить ход") as HTMLButtonElement;
  button.type = "button";
  button.addEventListener("click", () => {
    if (!busy) callbacks.onEndTurn();
  });

  /* ---------------- Right objectives panel ---------------- */
  const objectives = el("div", "hud-objectives", root);
  el("div", "hud-objectives-title", objectives, "🎯 Цели уровня");
  const goalEnemies = el("div", "hud-goal", objectives);
  const goalAllies = el("div", "hud-goal", objectives);
  const goalRound = el("div", "hud-goal", objectives);
  const goalBar = el("div", "hud-hp-bar hud-goal-bar", objectives);
  const goalFill = el("div", "hud-hp-fill", goalBar);
  const speedRow = el("div", "hud-speed-row", objectives);
  el("span", "hud-speed-label", speedRow, "Скорость игры");
  const speedBtn = el("button", "hud-speed-btn", speedRow, "1× ▶▶") as HTMLButtonElement;
  speedBtn.type = "button";
  speedBtn.addEventListener("click", () => {
    speedIndex = (speedIndex + 1) % SPEED_STEPS.length;
    const mult = SPEED_STEPS[speedIndex] ?? 1;
    speedBtn.textContent = `${mult}× ▶▶`;
    callbacks.onSpeedChange(mult);
  });

  const newRunBtn = el("button", "hud-newrun-btn", objectives, "↻ Новый забег") as HTMLButtonElement;
  newRunBtn.type = "button";
  newRunBtn.addEventListener("click", () => callbacks.onNewRun());

  /* ---------------- Run map + loot/shrine screens ---------------- */
  const mapPanel = el("div", "hud-map-panel", root);
  mapPanel.style.display = "none";
  const lootPanel = el("div", "hud-loot-panel", root);
  lootPanel.style.display = "none";
  let bannerSuppressed = false;

  /* ---------------- Create-heroes / tavern / chest / level-up screens ---------------- */
  const createPanel = el("div", "hud-screen-panel", root);
  createPanel.style.display = "none";
  const tavernPanel = el("div", "hud-screen-panel hud-tavern-panel", root);
  tavernPanel.style.display = "none";
  const chestPanel = el("div", "hud-screen-panel", root);
  chestPanel.style.display = "none";
  const levelPanel = el("div", "hud-screen-panel", root);
  levelPanel.style.display = "none";
  let tavernTab: "dungeon" | "heroes" | "market" | "quests" = "dungeon";
  let tavernDifficulty = 1;
  let tavernViewCache: TavernView | null = null;
  const createSelections: { name: string; classId: string }[] = [
    { name: "", classId: "warrior" },
    { name: "", classId: "mage" },
  ];
  const chestRolls = new Map<string, number>();

  function renderTavernContent(): void {
    const view = tavernViewCache;
    tavernPanel.replaceChildren();
    if (!view) return;
    el("div", "hud-screen-title", tavernPanel, "🏰 Таверна «Последний приют»");
    el("div", "hud-screen-sub", tavernPanel, `🪙 ${view.gold} · 💎 ${view.gems} · Забегов: ${view.heroes.length > 0 ? "—" : "0"}`);
    const tabs = el("div", "hud-tavern-tabs", tavernPanel);
    const TAB_DEFS: readonly { id: typeof tavernTab; label: string }[] = [
      { id: "dungeon", label: "Подземелье" },
      { id: "heroes", label: "Герои и тайник" },
      { id: "market", label: "Рынок" },
      { id: "quests", label: "Доска заданий" },
    ];
    for (const tab of TAB_DEFS) {
      const btn = el("button", `hud-tab-btn${tavernTab === tab.id ? " is-active" : ""}`, tabs, tab.label) as HTMLButtonElement;
      btn.type = "button";
      btn.addEventListener("click", () => {
        tavernTab = tab.id;
        renderTavernContent();
      });
    }
    const body = el("div", "hud-tavern-body", tavernPanel);

    if (tavernTab === "dungeon") {
      el("div", "hud-dungeon-name", body, `⛏ ${view.dungeonName}`);
      const diffRow = el("div", "hud-diff-row", body);
      for (const d of [1, 2, 3] as const) {
        const info = view.difficultyInfo[d];
        const btn = el("button", `hud-diff-btn${tavernDifficulty === d ? " is-active" : ""}`, diffRow, `Сложность ${d}`) as HTMLButtonElement;
        btn.type = "button";
        el("span", "hud-diff-meta", btn, info ? `${info.rooms + 1} комнат · награды ×${info.rewardMult}` : "");
        btn.addEventListener("click", () => {
          tavernDifficulty = d;
          renderTavernContent();
        });
      }
      const go = el("button", "hud-end-turn hud-tavern-go", body, "⚔️ В бой!") as HTMLButtonElement;
      go.type = "button";
      attachTooltip(go, () => `<b>Начать забег</b><br>«${view.dungeonName}», сложность ${tavernDifficulty}: ${(view.difficultyInfo[tavernDifficulty]?.rooms ?? 3) + 1} комнат(ы) с боссом, награды ×${view.difficultyInfo[tavernDifficulty]?.rewardMult ?? 1}.`);
      go.addEventListener("click", () => callbacks.onStartDungeon(tavernDifficulty));
      const rest = el("button", "hud-tavern-rest", body, "🔥 Отдохнуть у очага") as HTMLButtonElement;
      rest.type = "button";
      attachTooltip(rest, "<b>Отдохнуть у очага</b><br>Полностью восстанавливает HP и ресурс-ману обоих героев, снимает боевые дебаффы и pending-баффы. Кулдауны сбрасываются со стартом следующего боя.");
      rest.addEventListener("click", () => callbacks.onRestAtTavern());
      const golemBtn = el("button", "hud-tavern-golem", body, "🗿 Бой с каменным големом") as HTMLButtonElement;
      golemBtn.type = "button";
      attachTooltip(golemBtn, "<b>Каменный голем</b><br>Тестовый бой с GLB-моделью: 65 HP, броня 3, тяжёлый удар и бросок камня. Прогресс забега не затрагивает.");
      golemBtn.addEventListener("click", () => callbacks.onGolemBattle());
    } else if (tavernTab === "heroes") {
      for (const hero of view.heroes) {
        const card = el("div", "hud-tavern-hero-card", body);
        el("span", "hud-party-avatar", card, hero.icon);
        const texts = el("span", "hud-party-texts", card);
        el("span", "hud-party-name", texts, `${hero.name} · ${hero.className} · уровень ${hero.level}`);
        el("span", "hud-ability-meta", texts, `❤️ ${hero.currentHp}/${hero.maxHp} · ${hero.statsLine}`);
        const xpBar = el("span", "hud-party-xpbar", texts);
        const xpFill = el("span", "hud-party-xpfill", xpBar);
        xpFill.style.width = `${Math.min(100, (hero.xp / Math.max(1, hero.xpToNext)) * 100)}%`;
        el("span", "hud-ability-meta", texts, `Навыки: ${hero.skills.join(", ") || "—"}`);
        const eqRow = el("div", "hud-tavern-eq", texts);
        if (hero.equipment.length === 0) el("span", "hud-ability-meta", eqRow, "Экипировка пуста");
        for (const item of hero.equipment) {
          const chip = el("button", "hud-mini-btn", eqRow, `${item.icon} ${item.name} · в тайник`) as HTMLButtonElement;
          chip.type = "button";
          chip.addEventListener("click", () => callbacks.onUnequip(hero.id, item.id));
        }
      }
      el("div", "hud-section-title", body, "🎒 Тайник");
      if (view.stash.length === 0) el("div", "hud-ability-meta", body, "Пусто — трофеи из данжа появятся здесь.");
      for (const item of view.stash) {
        const row = el("div", "hud-stash-row", body);
        el("span", "", row, `${item.icon} ${item.name} — ${describeItemEffect(item)}`);
        const actions = el("span", "hud-stash-actions", row);
        for (const hero of view.heroes) {
          const btn = el("button", "hud-mini-btn", actions, item.slot === "potion" ? `🧪 ${hero.name}` : `⚔️ ${hero.name}`) as HTMLButtonElement;
          btn.type = "button";
          btn.title = item.slot === "potion" ? "Выпить" : "Экипировать";
          btn.addEventListener("click", () => {
            if (item.slot === "potion") callbacks.onUsePotion(hero.id, item.id);
            else callbacks.onEquip(hero.id, item.id);
          });
        }
      }
    } else if (tavernTab === "market") {
      el("div", "hud-section-title", body, `Рынок · у вас 🪙 ${view.gold}`);
      const grid = el("div", "hud-market-grid", body);
      for (const item of view.shop) {
        const card = el("div", "hud-loot-card hud-market-card", grid);
        el("span", "hud-loot-icon", card, item.icon);
        el("span", "hud-loot-name", card, item.name);
        el("span", `hud-loot-rarity is-${item.rarity}`, card, item.rarity === "epic" ? "Эпический" : item.rarity === "rare" ? "Редкий" : "Обычный");
        el("span", "hud-loot-effect", card, describeItemEffect(item));
        const buy = el("button", "hud-end-turn hud-market-buy", card, `Купить · 🪙${item.price}`) as HTMLButtonElement;
        buy.type = "button";
        buy.disabled = view.gold < item.price;
        buy.addEventListener("click", () => callbacks.onBuy(item.id));
      }
      el("div", "hud-section-title", body, "Продажа из тайника (полцены)");
      for (const item of view.stash) {
        const row = el("div", "hud-stash-row", body);
        el("span", "", row, `${item.icon} ${item.name}`);
        const sell = el("button", "hud-mini-btn", row, `Продать · 🪙${Math.floor(item.price / 2)}`) as HTMLButtonElement;
        sell.type = "button";
        sell.addEventListener("click", () => callbacks.onSell(item.id));
      }
    } else {
      for (const { def, state: q } of view.quests) {
        const card = el("div", "hud-quest-card", body);
        el("div", "hud-quest-title", card, q.status === "done" ? "✓ " : "📜 " + def.title);
        el("div", "hud-ability-meta", card, def.description);
        const goalCount = def.goal.type === "boss" ? 1 : def.goal.count;
        const bar = el("div", "hud-hp-bar", card);
        const fill = el("div", "hud-hp-fill", bar);
        fill.style.width = `${Math.min(100, (q.progress / Math.max(1, goalCount)) * 100)}%`;
        const btn = el("button", "hud-mini-btn hud-quest-btn", card) as HTMLButtonElement;
        btn.type = "button";
        if (q.status === "available") {
          btn.textContent = "Взять задание";
          btn.addEventListener("click", () => callbacks.onAcceptQuest(def.id));
        } else if (q.status === "active") {
          btn.textContent = `Выполнено ${q.progress}/${goalCount}`;
          btn.disabled = true;
        } else if (q.status === "ready") {
          btn.textContent = `Сдать · награда 🪙${def.reward.gold}`;
          btn.addEventListener("click", () => callbacks.onClaimQuest(def.id));
        } else {
          btn.textContent = "Выполнено ✓";
          btn.disabled = true;
        }
      }
    }
  }

  /* ---------------- Bottom-left squad portraits ---------------- */
  const squad = el("div", "hud-squad", root);
  el("div", "hud-squad-title", squad, "⛉ Отряды");
  const squadRow = el("div", "hud-squad-row", squad);

  /* ---------------- Bottom-center hint + action trio ---------------- */
  const hintEl = el(
    "div",
    "hud-hint",
    root,
    "Зелёные клетки — ход · способность выберите выше и кликните клетку/юнит · Кнопка — конец хода",
  );
  hintCheckbox.addEventListener("change", () => {
    hintEl.style.display = hintCheckbox.checked ? "" : "none";
  });

  const trio = el("div", "hud-action-trio", root);
  const moveModeBtn = el("button", "hud-trio-btn is-move", trio) as HTMLButtonElement;
  moveModeBtn.type = "button";
  el("span", "hud-trio-icon", moveModeBtn, "👢");
  el("span", "hud-trio-label", moveModeBtn, "Движение");
  moveModeBtn.addEventListener("click", () => {
    if (!busy) callbacks.onMoveMode();
  });
  const abilityBtn = el("button", "hud-trio-btn is-ability", trio) as HTMLButtonElement;
  abilityBtn.type = "button";
  el("span", "hud-trio-icon", abilityBtn, "🔮");
  el("span", "hud-trio-label", abilityBtn, "Способность");
  abilityBtn.addEventListener("click", () => {
    if (!busy) callbacks.onAbilityShortcut();
  });
  const endTurnBtn = el("button", "hud-trio-btn is-endturn", trio) as HTMLButtonElement;
  endTurnBtn.type = "button";
  el("span", "hud-trio-icon", endTurnBtn, "⏳");
  el("span", "hud-trio-label", endTurnBtn, "Конец хода");
  endTurnBtn.addEventListener("click", () => {
    if (!busy) callbacks.onEndTurn();
  });

  /* ---------------- Bottom-right minimap ---------------- */
  const minimapBox = el("div", "hud-minimap-box", root);
  el("div", "hud-minimap-title", minimapBox, "Мини-карта поля");
  const minimap = document.createElement("canvas");
  minimap.width = 100;
  minimap.height = 100;
  minimap.className = "hud-minimap";
  minimapBox.append(minimap);

  /* ---------------- End-of-combat banner ---------------- */
  const banner = el("div", "hud-end-banner", root);
  banner.style.display = "none";
  const bannerTitle = el("div", "hud-end-title", banner, "");
  const bannerSub = el("div", "hud-end-sub", banner, "");
  const restartButton = el("button", "hud-end-turn hud-restart-btn", banner, "Начать заново") as HTMLButtonElement;
  restartButton.type = "button";
  restartButton.addEventListener("click", () => callbacks.onRestart());

  /* ---------------- Hover unit tooltip ---------------- */
  const tooltip = el("div", "hud-unit-tooltip", root);
  tooltip.style.display = "none";

  const legend = el("div", "hud-legend", root);
  for (const [kind, label] of [["fire", "Огонь"], ["ice", "Лёд"], ["fel", "Скверна"]] as const) {
    const item = el("span", "", legend);
    const dot = el("span", `dot dot-${kind}`, item);
    void dot;
    item.append(document.createTextNode(label));
  }

  function economySpent(state: CombatState, unitId: string, cost: string): boolean {
    const unit = state.units[unitId];
    if (!unit) return true;
    if (cost === "action") return !unit.actionEconomy.actionAvailable;
    if (cost === "bonusAction") return !unit.actionEconomy.bonusActionAvailable;
    if (cost === "reaction") return !unit.actionEconomy.reactionAvailable;
    return false;
  }

  function drawMinimap(state: CombatState): void {
    const ctx = minimap.getContext("2d");
    if (!ctx) return;
    const cell = minimap.width / state.arena.width;
    ctx.fillStyle = "#241d2a";
    ctx.fillRect(0, 0, minimap.width, minimap.height);
    for (const row of state.arena.tiles) {
      for (const tile of row) {
        if (tile.blocked) ctx.fillStyle = "#6e7a88";
        else if (tile.surface === "fire") ctx.fillStyle = "#f4842c";
        else if (tile.surface === "ice") ctx.fillStyle = "#5cc8e6";
        else if (tile.surface === "fel") ctx.fillStyle = "#a04de0";
        else continue;
        ctx.fillRect(tile.x * cell + 0.5, tile.y * cell + 0.5, cell - 1, cell - 1);
      }
    }
    for (const unit of Object.values(state.units)) {
      const cx = unit.pos.x * cell + cell / 2;
      const cy = unit.pos.y * cell + cell / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.36, 0, Math.PI * 2);
      ctx.fillStyle = unit.hp <= 0 ? "#555" : unit.team === "player" ? "#58a6e0" : unit.team === "enemy" ? "#e05c4d" : "#b8b2a4";
      ctx.fill();
      if (unit.id === state.activeUnitId) {
        ctx.strokeStyle = "#ffd166";
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }
  }

  function render(): void {
    const state = lastState;
    button.disabled = busy || !state?.activeUnitId || state.outcome !== "inProgress";
    moveModeBtn.disabled = endTurnBtn.disabled = abilityBtn.disabled = button.disabled;
    messageEl.textContent = lastMessage;
    if (!state) return;

    /* top bar + banner */
    if (state.outcome !== "inProgress" && !bannerSuppressed) {
      const text = OUTCOME_TEXT[state.outcome];
      banner.style.display = "flex";
      banner.className = `hud-end-banner is-${state.outcome}`;
      bannerTitle.textContent = text?.title ?? "Бой окончен";
      bannerSub.textContent = text?.sub ?? "";
    } else {
      banner.style.display = "none";
    }
    roundEl.textContent = String(state.round);
    const playerUnits = Object.values(state.units).filter((u) => u.team === "player");
    const partyHp = playerUnits.reduce((sum, u) => sum + Math.max(0, u.hp), 0);
    const partyMax = playerUnits.reduce((sum, u) => sum + u.maxHp, 0);
    partyHpEl.textContent = `${partyHp} / ${partyMax}`;
    goldEl.textContent = String(goldDisplay);
    gemsEl.textContent = String(gemsDisplay);

    /* objectives */
    const enemies = Object.values(state.units).filter((u) => u.team === "enemy");
    const enemiesDead = enemies.filter((u) => u.hp <= 0).length;
    const alliesAlive = playerUnits.filter((u) => u.hp > 0).length;
    goalEnemies.textContent = `${enemiesDead >= enemies.length && enemies.length > 0 ? "★" : "☆"} Врагов повержено: ${enemiesDead} / ${enemies.length}`;
    goalEnemies.classList.toggle("is-done", enemies.length > 0 && enemiesDead >= enemies.length);
    goalAllies.textContent = `${alliesAlive > 0 ? "★" : "☆"} Союзники живы: ${alliesAlive} / ${playerUnits.length}`;
    goalAllies.classList.toggle("is-done", alliesAlive === playerUnits.length);
    goalRound.textContent = `⏱ Раунд ${state.round}`;
    goalFill.style.width = `${enemies.length > 0 ? (enemiesDead / enemies.length) * 100 : 0}%`;
    drawMinimap(state);

    /* squad portraits */
    squadRow.replaceChildren();
    state.turnOrder.forEach((unitId, idx) => {
      const unit = state.units[unitId];
      if (!unit) return;
      const dead = unit.hp <= 0;
      const portrait = el("button", `hud-portrait${unit.id === state.activeUnitId ? " is-active" : ""}${dead ? " is-dead" : ""}`, squadRow) as HTMLButtonElement;
      portrait.type = "button";
      portrait.title = `${unit.name} — ${unit.hp}/${unit.maxHp}`;
      el("span", "hud-portrait-face", portrait, dead ? "💀" : unitAvatar(unit));
      const mini = el("span", "hud-portrait-hp", portrait);
      const fill = el("span", "hud-portrait-hp-fill", mini);
      fill.style.width = `${Math.max(0, (unit.hp / Math.max(1, unit.maxHp)) * 100)}%`;
      fill.className = `hud-portrait-hp-fill is-${unit.team}`;
      el("span", "hud-portrait-badge", portrait, String(idx + 1));
      portrait.addEventListener("click", () => callbacks.onFocusUnit(unit.id));
    });

    /* character card */
    abilitiesEl.replaceChildren();
    abilityHint.textContent = "";
    statusChips.replaceChildren();
    const active = state.activeUnitId ? state.units[state.activeUnitId] : undefined;
    if (!active) {
      nameEl.textContent = "Бой окончен";
      teamEl.textContent = "живых юнитов не осталось";
      avatarBox.textContent = "🏁";
      orderBadge.style.display = "none";
      hpValue.textContent = "—";
      moveValue.textContent = "—";
      resourceValue.textContent = "—";
      initiativeValue.textContent = "—";
      threatValue.textContent = "—";
      hpFill.style.width = "0%";
      return;
    }
    orderBadge.style.display = "";
    avatarBox.textContent = unitAvatar(active);
    avatarBox.className = `hud-avatar is-${active.team}`;
    nameEl.textContent = active.name;
    teamEl.textContent = TEAM_LABEL[active.team] ?? active.team;
    orderBadge.textContent = String(state.turnOrder.indexOf(active.id) + 1);
    hpValue.textContent = `${active.hp} / ${active.maxHp}`;
    hpFill.style.width = `${Math.max(0, Math.min(100, (active.hp / Math.max(1, active.maxHp)) * 100))}%`;
    hpFill.className = `hud-hp-fill is-${active.team}`;
    moveValue.textContent = `${active.movementLeft} / ${active.movementPerTurn}`;
    resourceValue.textContent = `${active.resource.current} / ${active.resource.max}`;
    resourceTile.iconEl.innerHTML = icon(active.resource.kind === "mana" ? "mana" : "energy", 17);
    initiativeValue.textContent = String(active.initiative);
    threatValue.textContent = String(Math.max(0, ...Object.values(active.threat)));
    chipAction.classList.toggle("is-spent", !active.actionEconomy.actionAvailable);
    chipBonus.classList.toggle("is-spent", !active.actionEconomy.bonusActionAvailable);
    chipReaction.classList.toggle("is-spent", !active.actionEconomy.reactionAvailable);
    moveModeBtn.classList.toggle("is-active", !selectedAbilityId);
    abilityBtn.classList.toggle("is-active", Boolean(selectedAbilityId));

    for (const status of active.statusEffects) {
      const label = STATUS_LABEL[status.id] ?? status.id;
      const detail = status.id === "shield" ? `${status.magnitude} · ${status.remainingTurns}х` : `${status.remainingTurns}х`;
      const chip = el("span", `hud-chip hud-status-chip is-${status.id}`, statusChips, "");
      chip.innerHTML = `${icon(STATUS_ICON_NAME[status.id] ?? "star", 12)} ${label} ${detail}`;
      const desc = STATUS_TOOLTIP_TEXT[status.id] ?? "Временное боевое состояние юнита.";
      const magnitudeLine = status.id === "shield" ? `Запас щита: ${status.magnitude}.` : `Сила: ${status.magnitude}.`;
      attachTooltip(chip, () => `<b>${label}</b><br>${desc}<br>${magnitudeLine} Осталось ходов: ${status.remainingTurns}.`);
      chip.tabIndex = 0;
    }

    for (const abilityId of active.abilities) {
      const def = state.abilities[abilityId];
      if (!def) continue;
      const btn = el("button", `hud-ability-btn is-${def.actionCost}`, abilitiesEl) as HTMLButtonElement;
      btn.type = "button";
      const cooldown = active.cooldowns[abilityId] ?? 0;
      const unavailable =
        economySpent(state, active.id, def.actionCost) ||
        def.resourceCost > active.resource.current ||
        cooldown > 0;
      btn.disabled = busy || unavailable;
      btn.classList.toggle("is-selected", selectedAbilityId === abilityId);
      const iconBox = el("span", `hud-ability-icon ${abilityElementClass(state, abilityId)}`, btn, "");
      iconBox.innerHTML = icon(abilityIconName(abilityId), 19);
      const texts = el("span", "hud-ability-texts", btn);
      el("span", "hud-ability-name", texts, def.name);
      el("span", "hud-ability-meta", texts, abilitySummary(state, abilityId));
      if (cooldown > 0) el("span", "hud-ability-meta hud-ability-cd", texts, `⏳ КД ${cooldown}`);
      attachTooltip(btn, () => {
        const lines = def.effects.map((e) => {
          if (e.type === "damage") return `Урон ${e.amount} (${e.damageKind})${(def.areaRadius ?? 0) > 0 ? ` по площади ${def.areaRadius}` : ""}`;
          if (e.type === "heal") return `Исцеляет ${e.amount} HP`;
          if (e.type === "threat") return `Угроза +${e.amount}`;
          if (e.type === "applyStatus") return `Статус ${e.statusId} (${e.magnitude}) на ${e.durationTurns} ход.`;
          return `Поверхность ${e.surface} на ${e.durationTurns} ход.`;
        });
        const cdLine = cooldown > 0 ? `Перезарядка: осталось ${cooldown}` : def.cooldownTurns > 0 ? `Перезарядка: ${def.cooldownTurns} ход.` : "Без перезарядки";
        return `<b>${def.name}</b><br>${abilitySummary(state, abilityId)}<br>${lines.join("<br>")}<br>${cdLine}${def.requiresLineOfSight ? "<br>Нужна прямая видимость" : ""}`;
      });
      btn.addEventListener("click", () => {
        if (busy) return;
        callbacks.onSelectAbility(selectedAbilityId === abilityId ? null : abilityId);
      });
      if (selectedAbilityId === abilityId) {
        abilityHint.textContent = def.target === "self"
          ? "Кликните по своему юниту, чтобы применить."
          : "Кликните клетку или юнита в радиусе действия.";
      }
    }
  }

  return {
    update(state: CombatState, message = "", nextSelected: AbilityId | null = null): void {
      lastState = state;
      lastMessage = message;
      selectedAbilityId = nextSelected;
      render();
    },
    setBusy(next: boolean): void {
      busy = next;
      render();
    },
    setMuted(muted: boolean): void {
      applyMuted(muted);
    },
    showUnitTooltip(unit: Unit, state: CombatState, clientX: number, clientY: number): void {
      const activeId = state.activeUnitId;
      const threat = activeId ? (unit.threat[activeId] ?? 0) : 0;
      const statuses = unit.statusEffects
        .map((s) => `${STATUS_LABEL[s.id] ?? s.id} ${s.remainingTurns}х`)
        .join(", ");
      tooltip.replaceChildren();
      el("div", "hud-tooltip-name", tooltip, `${unitAvatar(unit)} ${unit.name}`);
      el("div", "hud-tooltip-row", tooltip, `❤️ ${unit.hp}/${unit.maxHp} · ${TEAM_LABEL[unit.team] ?? unit.team}`);
      el("div", "hud-tooltip-row", tooltip, `👢 Ход ${unit.movementLeft}/${unit.movementPerTurn} · ⚡ Инициатива ${unit.initiative}`);
      if (threat > 0) el("div", "hud-tooltip-row", tooltip, `🎯 Агро активного юнита: ${threat}`);
      if (statuses) el("div", "hud-tooltip-row", tooltip, `Статусы: ${statuses}`);
      tooltip.style.display = "block";
      const x = Math.min(clientX + 16, window.innerWidth - 210);
      const y = Math.min(clientY + 14, window.innerHeight - 130);
      tooltip.style.left = `${Math.max(8, x)}px`;
      tooltip.style.top = `${Math.max(8, y)}px`;
    },
    hideUnitTooltip(): void {
      tooltip.style.display = "none";
    },
    setMeta(gold: number, gems: number): void {
      goldDisplay = gold;
      gemsDisplay = gems;
      render();
    },
    showRunMap(view): void {
      mapPanel.replaceChildren();
      el("div", "hud-map-title", mapPanel, "🗺 Карта забега");
      el("div", "hud-map-seed", mapPanel, `Сид: ${view.seedInput}`);
      const nodes = el("div", "hud-map-nodes", mapPanel);
      const KIND_ICON: Record<string, string> = { combat: "⚔️", elite: "⭐", shrine: "⛩️", boss: "👑" };
      const KIND_LABEL: Record<string, string> = { combat: "Бой", elite: "Элита", shrine: "Святилище", boss: "Босс" };
      view.rooms.forEach((room, i) => {
        if (i > 0) el("span", "hud-map-arrow", nodes, "→");
        const node = el("button", `hud-map-node is-${room.state}`, nodes) as HTMLButtonElement;
        node.type = "button";
        node.disabled = room.state !== "current";
        el("span", "hud-map-node-icon", node, room.state === "done" ? "✓" : (KIND_ICON[room.kind] ?? "⚔️"));
        el("span", "hud-map-node-label", node, KIND_LABEL[room.kind] ?? room.kind);
        node.addEventListener("click", () => callbacks.onChooseRoom(room.index));
      });
      el("div", "hud-section-title", mapPanel, "Отряд");
      for (const member of view.party) {
        const row = el("div", "hud-party-row", mapPanel);
        el("span", "hud-party-avatar", row, member.id === "mage" ? "🧙" : "🛡️");
        const texts = el("span", "hud-party-texts", row);
        el("span", "hud-party-name", texts, `${member.name} · уровень ${member.level}`);
        const xpBar = el("span", "hud-party-xpbar", texts);
        const xpFill = el("span", "hud-party-xpfill", xpBar);
        xpFill.style.width = `${Math.min(100, (member.xp / Math.max(1, member.xpToNext)) * 100)}%`;
        el("span", "hud-party-hp", row, `❤️ ${member.currentHp}/${member.maxHp}`);
      }
      const newRun = el("button", "hud-end-turn hud-map-newrun", mapPanel, "↻ Новый забег") as HTMLButtonElement;
      newRun.type = "button";
      newRun.addEventListener("click", () => callbacks.onNewRun());
      mapPanel.style.display = "block";
    },
    hideRunMap(): void {
      mapPanel.style.display = "none";
    },
    showLootScreen(view): void {
      lootPanel.replaceChildren();
      el("div", "hud-loot-title", lootPanel, view.title);
      el("div", "hud-loot-sub", lootPanel, view.subtitle);
      const cards = el("div", "hud-loot-cards", lootPanel);
      for (const item of view.items) {
        const card = el("button", `hud-loot-card is-${item.rarity}`, cards) as HTMLButtonElement;
        card.type = "button";
        el("span", "hud-loot-icon", card, item.icon);
        el("span", "hud-loot-name", card, item.name);
        el("span", `hud-loot-rarity is-${item.rarity}`, card, item.rarity === "epic" ? "Эпический" : item.rarity === "rare" ? "Редкий" : "Обычный");
        el("span", "hud-loot-effect", card, describeItemEffect(item));
        card.addEventListener("click", () => callbacks.onPickLoot(item.id));
      }
      lootPanel.style.display = "block";
    },
    hideLootScreen(): void {
      lootPanel.style.display = "none";
    },
    setBannerSuppressed(suppressed: boolean): void {
      bannerSuppressed = suppressed;
      if (suppressed) banner.style.display = "none";
      render();
    },
    showCreateScreen(classes): void {
      createPanel.replaceChildren();
      el("div", "hud-screen-title", createPanel, "⚔️ Создание отряда");
      el("div", "hud-screen-sub", createPanel, "Два героя отправятся в подземелье. Имена можно поменять.");
      const forms = el("div", "hud-create-forms", createPanel);
      createSelections.forEach((sel, slot) => {
        const form = el("div", "hud-create-form", forms);
        el("div", "hud-create-slot", form, `Герой ${slot + 1}`);
        const input = document.createElement("input");
        input.className = "hud-create-name";
        input.placeholder = slot === 0 ? "Имя воина…" : "Имя мага…";
        input.value = sel.name;
        input.addEventListener("input", () => {
          sel.name = input.value;
        });
        form.append(input);
        const classRow = el("div", "hud-class-row", form);
        for (const cls of classes) {
          const chip = el("button", `hud-class-chip${sel.classId === cls.id ? " is-active" : ""}`, classRow) as HTMLButtonElement;
          chip.type = "button";
          el("span", "hud-class-chip-icon", chip, cls.icon);
          el("span", "hud-class-chip-name", chip, cls.name);
          el("span", "hud-class-chip-title", chip, cls.title);
          chip.addEventListener("click", () => {
            sel.classId = cls.id;
            this.showCreateScreen(classes);
          });
        }
      });
      const createBtn = el("button", "hud-end-turn hud-create-btn", createPanel, "Создать отряд") as HTMLButtonElement;
      createBtn.type = "button";
      createBtn.addEventListener("click", () => {
        callbacks.onCreateHeroes(createSelections.map((s, i) => ({
          name: s.name.trim() || (i === 0 ? classes[0]?.name ?? "Герой" : "Герой"),
          classId: s.classId,
        })));
      });
      createPanel.style.display = "block";
    },
    hideCreateScreen(): void {
      createPanel.style.display = "none";
    },
    showTavern(view): void {
      tavernViewCache = view;
      goldDisplay = view.gold;
      gemsDisplay = view.gems;
      renderTavernContent();
      tavernPanel.style.display = "block";
    },
    hideTavern(): void {
      tavernPanel.style.display = "none";
    },
    showChest(view): void {
      chestPanel.replaceChildren();
      chestRolls.clear();
      el("div", "hud-screen-title", chestPanel, "🎁 Сундук");
      el("div", "hud-screen-sub", chestPanel, view.subtitle);
      const cards = el("div", "hud-loot-cards", chestPanel);
      for (const item of view.items) {
        const card = el("div", `hud-loot-card is-${item.rarity}`, cards);
        el("span", "hud-loot-icon", card, item.icon);
        el("span", "hud-loot-name", card, item.name);
        el("span", `hud-loot-rarity is-${item.rarity}`, card, item.rarity === "epic" ? "Эпический" : item.rarity === "rare" ? "Редкий" : "Обычный");
        el("span", "hud-loot-effect", card, describeItemEffect(item));
        for (const hero of view.heroes) {
          const rollKey = `${item.id}:${hero.id}`;
          const rollBtn = el("button", "hud-mini-btn hud-chest-roll", card) as HTMLButtonElement;
          rollBtn.type = "button";
          rollBtn.textContent = `${hero.icon} 🎲 Ролл`;
          rollBtn.addEventListener("click", () => {
            const value = rollForItem(view.seed, item.id, hero.id);
            chestRolls.set(rollKey, value);
            rollBtn.textContent = `${hero.icon} 🎲 ${value}`;
            rollBtn.disabled = true;
          });
          const takeBtn = el("button", "hud-mini-btn", card, `${hero.icon} Взять`) as HTMLButtonElement;
          takeBtn.type = "button";
          takeBtn.addEventListener("click", () => callbacks.onAssignChest(item.id, hero.id));
        }
        const stashBtn = el("button", "hud-mini-btn", card, "🎒 В тайник") as HTMLButtonElement;
        stashBtn.type = "button";
        stashBtn.addEventListener("click", () => callbacks.onAssignChest(item.id, null));
      }
      chestPanel.style.display = "block";
    },
    hideChest(): void {
      chestPanel.style.display = "none";
    },
    showLevelUp(view): void {
      levelPanel.replaceChildren();
      el("div", "hud-screen-title", levelPanel, "⭐ Повышение уровня!");
      el("div", "hud-screen-sub", levelPanel, `${view.heroIcon} ${view.heroName} стал сильнее. Выберите одно новое умение и одно улучшение:`);
      const cols = el("div", "hud-level-cols", levelPanel);
      const colLearn = el("div", "hud-level-col", cols);
      el("div", "hud-section-title", colLearn, "Новое умение");
      for (const opt of view.learn) {
        const card = el("button", "hud-loot-card hud-level-card", colLearn) as HTMLButtonElement;
        card.type = "button";
        el("span", "hud-loot-name", card, opt.title);
        el("span", "hud-loot-effect", card, opt.text);
        card.addEventListener("click", () => callbacks.onLevelChoice(view.heroId, opt.option));
      }
      const colUp = el("div", "hud-level-col", cols);
      el("div", "hud-section-title", colUp, "Улучшение изученного");
      for (const opt of view.upgrade) {
        const card = el("button", "hud-loot-card hud-level-card", colUp) as HTMLButtonElement;
        card.type = "button";
        el("span", "hud-loot-name", card, opt.title);
        el("span", "hud-loot-effect", card, opt.text);
        card.addEventListener("click", () => callbacks.onLevelChoice(view.heroId, opt.option));
      }
      levelPanel.style.display = "block";
    },
    hideLevelUp(): void {
      levelPanel.style.display = "none";
    },
    dispose(): void {
      panel.remove();
      topbar.remove();
      objectives.remove();
      squad.remove();
      trio.remove();
      minimapBox.remove();
      banner.remove();
      settings.remove();
      mapPanel.remove();
      lootPanel.remove();
      createPanel.remove();
      tavernPanel.remove();
      chestPanel.remove();
      levelPanel.remove();
      tooltip.remove();
      globalTooltip.remove();
      hintEl.remove();
      legend.remove();
    },
  };
}
