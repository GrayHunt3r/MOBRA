/**
 * DOM HUD: displays the active unit, its abilities and movement budget,
 * and forwards intents (END_TURN, ability selection). No combat rules here —
 * it renders CombatState fields and emits intents; main.ts validates via stepCombat.
 */
import type { AbilityId, CombatState } from "../core/types.js";
import "./hud.css";

export interface HudCallbacks {
  onEndTurn: () => void;
  onSelectAbility: (abilityId: AbilityId | null) => void;
  onRestart: () => void;
  /** Toggles sound in the audio layer; returns the new muted state. */
  onToggleMute: () => boolean;
}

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

export interface Hud {
  update(state: CombatState, message?: string, selectedAbilityId?: AbilityId | null): void;
  setBusy(busy: boolean): void;
  setMuted(muted: boolean): void;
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

  const panel = el("div", "hud-panel", root);
  const topRow = el("div", "hud-top-row", panel);
  el("div", "hud-title", topRow, "MOбра");
  const muteBtn = el("button", "hud-mute-btn", topRow, "🔊") as HTMLButtonElement;
  muteBtn.type = "button";
  muteBtn.title = "Звук вкл/выкл";
  const applyMuted = (muted: boolean): void => {
    muteBtn.textContent = muted ? "🔇" : "🔊";
    muteBtn.classList.toggle("is-muted", muted);
  };
  muteBtn.addEventListener("click", () => applyMuted(callbacks.onToggleMute()));

  const nameEl = el("div", "hud-active-name", panel, "—");
  const teamEl = el("div", "hud-active-team", panel, "");

  const hpRow = el("div", "hud-row", panel);
  el("span", "", hpRow, "Здоровье");
  const hpValue = el("span", "hud-value", hpRow, "");
  const hpBar = el("div", "hud-hp-bar", panel);
  const hpFill = el("div", "hud-hp-fill", hpBar);

  const moveRow = el("div", "hud-row", panel);
  el("span", "", moveRow, "Осталось хода");
  const moveValue = el("span", "hud-value", moveRow, "");

  const resourceRow = el("div", "hud-row", panel);
  const resourceLabel = el("span", "", resourceRow, "Ресурс");
  const resourceValue = el("span", "hud-value", resourceRow, "");

  const roundRow = el("div", "hud-row", panel);
  el("span", "", roundRow, "Раунд");
  const roundEl = el("span", "hud-value", roundRow, "");

  const chips = el("div", "hud-chips", panel);
  const chipAction = el("span", "hud-chip", chips, "Действие");
  const chipBonus = el("span", "hud-chip", chips, "Бонус");
  const chipReaction = el("span", "hud-chip", chips, "Реакция");
  const statusChips = el("div", "hud-chips", panel);

  // End-of-combat banner (shown from state.outcome).
  const banner = el("div", "hud-end-banner", root);
  banner.style.display = "none";
  const bannerTitle = el("div", "hud-end-title", banner, "");
  const bannerSub = el("div", "hud-end-sub", banner, "");
  const restartButton = el("button", "hud-end-turn hud-restart-btn", banner, "Начать заново") as HTMLButtonElement;
  restartButton.type = "button";
  restartButton.addEventListener("click", () => callbacks.onRestart());

  const abilitiesTitle = el("div", "hud-section-title", panel, "Способности");
  const abilitiesEl = el("div", "hud-abilities", panel);
  const abilityHint = el("div", "hud-ability-hint", panel, "");

  const messageEl = el("div", "hud-message", panel, "");

  const button = el("button", "hud-end-turn", panel, "Завершить ход") as HTMLButtonElement;
  button.type = "button";
  button.addEventListener("click", () => {
    if (!busy) callbacks.onEndTurn();
  });

  el(
    "div",
    "hud-hint",
    root,
    "Зелёные клетки — ход · способность выберите выше и кликните клетку/юнит · Кнопка — конец хода",
  );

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

  function render(): void {
    const state = lastState;
    button.disabled = busy || !state?.activeUnitId || state.outcome !== "inProgress";
    messageEl.textContent = lastMessage;
    if (!state) return;

    if (state.outcome !== "inProgress") {
      const text = OUTCOME_TEXT[state.outcome];
      banner.style.display = "flex";
      banner.className = `hud-end-banner is-${state.outcome}`;
      bannerTitle.textContent = text?.title ?? "Бой окончен";
      bannerSub.textContent = text?.sub ?? "";
    } else {
      banner.style.display = "none";
    }

    const active = state.activeUnitId ? state.units[state.activeUnitId] : undefined;
    roundEl.textContent = String(state.round);
    abilitiesEl.replaceChildren();
    abilityHint.textContent = "";
    if (!active) {
      nameEl.textContent = "Бой окончен";
      teamEl.textContent = "живых юнитов не осталось";
      hpValue.textContent = "—";
      moveValue.textContent = "—";
      resourceValue.textContent = "—";
      hpFill.style.width = "0%";
      abilitiesTitle.style.display = "none";
      return;
    }
    abilitiesTitle.style.display = "";

    nameEl.textContent = active.name;
    teamEl.textContent = TEAM_LABEL[active.team] ?? active.team;
    hpValue.textContent = `${active.hp} / ${active.maxHp}`;
    hpFill.style.width = `${Math.max(0, Math.min(100, (active.hp / Math.max(1, active.maxHp)) * 100))}%`;
    hpFill.className = `hud-hp-fill is-${active.team}`;
    moveValue.textContent = `${active.movementLeft} / ${active.movementPerTurn}`;
    resourceLabel.textContent = RESOURCE_LABEL[active.resource.kind] ?? "Ресурс";
    resourceValue.textContent = `${active.resource.current} / ${active.resource.max}`;
    chipAction.classList.toggle("is-spent", !active.actionEconomy.actionAvailable);
    chipBonus.classList.toggle("is-spent", !active.actionEconomy.bonusActionAvailable);
    chipReaction.classList.toggle("is-spent", !active.actionEconomy.reactionAvailable);

    statusChips.replaceChildren();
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
      const title = el("span", "hud-ability-name", btn, def.name);
      void title;
      el("span", "hud-ability-meta", btn, abilitySummary(state, abilityId));
      if (cooldown > 0) el("span", "hud-ability-meta hud-ability-cd", btn, `⏳ КД ${cooldown}`);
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
    dispose(): void {
      panel.remove();
    },
  };
}
