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
import type { AbilityId, CombatState, Unit, UnitId } from "../core/types.js";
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
}

export interface Hud {
  update(state: CombatState, message?: string, selectedAbilityId?: AbilityId | null): void;
  setBusy(busy: boolean): void;
  setMuted(muted: boolean): void;
  showUnitTooltip(unit: Unit, state: CombatState, clientX: number, clientY: number): void;
  hideUnitTooltip(): void;
  addMetaRewards(gold: number, gems: number): void;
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

const META_KEY = "mobra-meta";
const SPEED_STEPS = [1, 2, 4] as const;

interface MetaProfile {
  gold: number;
  gems: number;
}

function loadMeta(): MetaProfile {
  try {
    const raw = window.localStorage.getItem(META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MetaProfile>;
      return { gold: parsed.gold ?? 250, gems: parsed.gems ?? 15 };
    }
  } catch {
    // ignore
  }
  return { gold: 250, gems: 15 };
}

function saveMeta(meta: MetaProfile): void {
  try {
    window.localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    // ignore
  }
}

/** Cosmetic role from the unit's kit (avatar/emoji only). */
export function unitAvatar(unit: Unit): string {
  if (unit.abilities.some((a) => a === "fireball" || a === "arcane-bolt")) return "🧙";
  if (unit.team === "enemy") return "👺";
  if (unit.abilities.includes("sword-strike")) return "🛡️";
  return "🧑";
}

function abilityIcon(abilityId: AbilityId): string {
  if (abilityId.includes("fire")) return "☄️";
  if (abilityId.includes("arcane") || abilityId.includes("bolt")) return "⚡";
  if (abilityId.includes("frost")) return "💚";
  if (abilityId.includes("sword")) return "⚔️";
  if (abilityId.includes("stab")) return "🗡️";
  if (abilityId.includes("fel")) return "☠️";
  if (abilityId.includes("shield")) return "🛡️";
  if (abilityId.includes("provoke") || abilityId.includes("shriek")) return "📢";
  if (abilityId.includes("bandage") || abilityId.includes("mend")) return "✚";
  return "✦";
}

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
  let meta: MetaProfile = loadMeta();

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
  el("span", "hud-top-pill-icon", partyPill, "❤️");
  const partyHpEl = el("span", "hud-value", partyPill, "—");
  const goldPill = el("div", "hud-top-pill", topbar);
  el("span", "hud-top-pill-icon", goldPill, "◉");
  const goldEl = el("span", "hud-value", goldPill, "");
  const gemsPill = el("div", "hud-top-pill", topbar);
  el("span", "hud-top-pill-icon gems", gemsPill, "💎");
  const gemsEl = el("span", "hud-value", gemsPill, "");
  const topButtons = el("div", "hud-top-buttons", topbar);
  const muteBtn = el("button", "hud-icon-btn", topButtons, "🔊") as HTMLButtonElement;
  muteBtn.type = "button";
  muteBtn.title = "Звук вкл/выкл";
  const applyMuted = (muted: boolean): void => {
    muteBtn.textContent = muted ? "🔇" : "🔊";
    muteBtn.classList.toggle("is-muted", muted);
    soundCheckbox.checked = !muted;
  };
  muteBtn.addEventListener("click", () => applyMuted(callbacks.onToggleMute()));
  const gearBtn = el("button", "hud-icon-btn", topButtons, "⚙️") as HTMLButtonElement;
  gearBtn.type = "button";
  gearBtn.title = "Настройки";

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
    meta = { gold: 250, gems: 15 };
    saveMeta(meta);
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
  const makeTile = (icon: string, label: string): HTMLSpanElement => {
    const tile = el("div", "hud-stat-tile", statTiles);
    el("span", "hud-stat-icon", tile, icon);
    const texts = el("span", "hud-stat-texts", tile);
    el("span", "hud-stat-label", texts, label);
    return el("span", "hud-stat-value", texts, "—");
  };
  const moveValue = makeTile("👢", "Ход");
  const resourceValue = makeTile("🔮", "Ресурс");
  const initiativeValue = makeTile("⚡", "Инициатива");
  const threatValue = makeTile("🎯", "Агро на себе");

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
    if (state.outcome !== "inProgress") {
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
    goldEl.textContent = String(meta.gold);
    gemsEl.textContent = String(meta.gems);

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
      el("span", `hud-chip hud-status-chip is-${status.id}`, statusChips, `${label} ${detail}`);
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
      const iconBox = el("span", `hud-ability-icon ${abilityElementClass(state, abilityId)}`, btn, abilityIcon(abilityId));
      void iconBox;
      const texts = el("span", "hud-ability-texts", btn);
      el("span", "hud-ability-name", texts, def.name);
      el("span", "hud-ability-meta", texts, abilitySummary(state, abilityId));
      if (cooldown > 0) el("span", "hud-ability-meta hud-ability-cd", texts, `⏳ КД ${cooldown}`);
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
    addMetaRewards(gold: number, gems: number): void {
      meta = { gold: meta.gold + gold, gems: meta.gems + gems };
      saveMeta(meta);
      render();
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
      tooltip.remove();
      hintEl.remove();
      legend.remove();
    },
  };
}
