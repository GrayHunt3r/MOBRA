/**
 * Short console smoke test for core. Run: npm run test:core
 * (node:assert throws on failure, so a non-zero exit means a regression.)
 */
import assert from "node:assert/strict";
import { createArena, createCombatState, stepCombat } from "./combat.js";
import { chooseEnemyAction } from "./ai.js";
import type { AbilityDefinition, Unit } from "./types.js";

function makeUnit(partial: Partial<Unit> & Pick<Unit, "id" | "name" | "team" | "pos" | "initiative">): Unit {
  return {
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

const arena = createArena(new Map([["3,1", { blocked: true }]])); // a wall tile
const knight = makeUnit({ id: "knight", name: "Knight", team: "player", pos: { x: 1, y: 1 }, initiative: 20 });
const goblin = makeUnit({ id: "goblin", name: "Goblin", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10 });

const s0 = createCombatState(arena, [goblin, knight]);
assert.equal(s0.activeUnitId, "knight", "higher initiative acts first");
assert.equal(s0.arena.width, 10);
assert.equal(s0.arena.height, 10);
console.log("ok: initiative order, 10x10 arena");

// MOVE: success, input state must not be mutated
const moved = stepCombat(s0, { type: "MOVE", unitId: "knight", destination: { x: 2, y: 1 } });
assert.equal(moved.events[0]?.type, "UNIT_MOVED");
assert.deepEqual(s0.units["knight"]?.pos, { x: 1, y: 1 }, "input state untouched");
assert.deepEqual(moved.nextState.units["knight"]?.pos, { x: 2, y: 1 });
assert.equal(moved.nextState.units["knight"]?.movementLeft, 4);
console.log("ok: MOVE spends 1 movement, state is immutable");

// MOVE: rejections keep the same state reference
const far = stepCombat(moved.nextState, { type: "MOVE", unitId: "knight", destination: { x: 9, y: 1 } });
assert.equal(far.nextState, moved.nextState);
assert.deepEqual(far.events[0], {
  type: "UNIT_MOVE_REJECTED", unitId: "knight", reason: "insufficientMovement", destination: { x: 9, y: 1 },
});

const blocked = stepCombat(moved.nextState, { type: "MOVE", unitId: "knight", destination: { x: 3, y: 1 } });
assert.equal(blocked.events[0]?.type, "UNIT_MOVE_REJECTED");
assert.equal(blocked.events[0]?.type === "UNIT_MOVE_REJECTED" && blocked.events[0].reason, "destinationBlocked");

const inactive = stepCombat(moved.nextState, { type: "MOVE", unitId: "goblin", destination: { x: 8, y: 7 } });
assert.equal(inactive.events[0]?.type === "UNIT_MOVE_REJECTED" && inactive.events[0].reason, "notActiveUnit");

const brokenPath = stepCombat(moved.nextState, {
  type: "MOVE", unitId: "knight", destination: { x: 2, y: 3 }, path: [{ x: 2, y: 3 }],
});
assert.equal(brokenPath.events[0]?.type === "UNIT_MOVE_REJECTED" && brokenPath.events[0].reason, "pathNotContiguous");
console.log("ok: MOVE rejections (movement budget, wall, inactive unit, broken path)");

// END_TURN: switch by initiative, reset resources, wrap into round 2
const endKnight = stepCombat(moved.nextState, { type: "END_TURN", unitId: "knight" });
assert.equal(endKnight.nextState.activeUnitId, "goblin");
assert.equal(endKnight.nextState.round, 1);
assert.deepEqual(endKnight.events.map((e) => e.type), ["TURN_ENDED", "TURN_STARTED"]);

const endGoblin = stepCombat(endKnight.nextState, { type: "END_TURN", unitId: "goblin" });
assert.equal(endGoblin.nextState.activeUnitId, "knight");
assert.equal(endGoblin.nextState.round, 2, "wrapping the order starts a new round");
assert.equal(endGoblin.nextState.units["knight"]?.movementLeft, 5, "movement reset at turn start");
assert.equal(endGoblin.nextState.units["knight"]?.actionEconomy.actionAvailable, true);

const wrongEnd = stepCombat(endGoblin.nextState, { type: "END_TURN", unitId: "goblin" });
assert.equal(wrongEnd.nextState, endGoblin.nextState);
assert.equal(wrongEnd.events[0]?.type, "TURN_END_REJECTED");
console.log("ok: END_TURN rotates initiative, resets turn resources, rejects non-active unit");

// ---------------------------------------------------------------------------
// USE_ABILITY
// ---------------------------------------------------------------------------

const DEFS: AbilityDefinition[] = [
  { id: "sword-strike", name: "Sword strike", actionCost: "action", resourceCost: 0, movementCost: 0, cooldownTurns: 0, range: 1, target: "unit", threatAmount: 3, requiresLineOfSight: false, effects: [{ type: "damage", amount: 7, damageKind: "physical" }] },
  { id: "provoke", name: "Provoke", actionCost: "bonusAction", resourceCost: 2, movementCost: 0, cooldownTurns: 2, range: 5, target: "unit", requiresLineOfSight: false, effects: [{ type: "threat", amount: 6 }] },
  { id: "bandage", name: "Bandage", actionCost: "action", resourceCost: 3, movementCost: 0, cooldownTurns: 3, range: 0, target: "self", requiresLineOfSight: false, effects: [{ type: "heal", amount: 5 }] },
  { id: "dash-strike", name: "Dash strike", actionCost: "action", resourceCost: 0, movementCost: 3, cooldownTurns: 0, range: 2, target: "unit", requiresLineOfSight: false, effects: [{ type: "damage", amount: 3, damageKind: "physical" }] },
  { id: "fireball", name: "Fireball", actionCost: "action", resourceCost: 4, movementCost: 0, cooldownTurns: 2, range: 6, target: "tile", areaRadius: 1, requiresLineOfSight: true, effects: [{ type: "damage", amount: 6, damageKind: "fire" }, { type: "applySurface", surface: "fire", durationTurns: 2 }] },
  { id: "arcane-bolt", name: "Arcane bolt", actionCost: "action", resourceCost: 2, movementCost: 0, cooldownTurns: 0, range: 6, target: "unit", requiresLineOfSight: true, effects: [{ type: "damage", amount: 4, damageKind: "arcane" }] },
  { id: "goblin-shriek", name: "Shriek", actionCost: "reaction", resourceCost: 0, movementCost: 0, cooldownTurns: 1, range: 3, target: "unit", requiresLineOfSight: false, effects: [{ type: "threat", amount: 3 }] },
  { id: "ember-bolt", name: "Ember bolt", actionCost: "action", resourceCost: 1, movementCost: 0, cooldownTurns: 0, range: 5, target: "unit", requiresLineOfSight: false, effects: [{ type: "applyStatus", statusId: "burning", magnitude: 2, durationTurns: 2 }] },
  { id: "nova", name: "Nova", actionCost: "action", resourceCost: 0, movementCost: 0, cooldownTurns: 0, range: 0, target: "self", areaRadius: 1, requiresLineOfSight: false, effects: [{ type: "damage", amount: 6, damageKind: "arcane" }] },
];
const KNIGHT_ABILITIES = ["sword-strike", "provoke", "bandage", "dash-strike"];
const MAGE_ABILITIES = ["fireball", "arcane-bolt"];
const GOBLIN_ABILITIES = ["sword-strike", "goblin-shriek"];

function abilityState(units: Unit[], walls: readonly (readonly [number, number])[] = []) {
  const overrides = new Map(walls.map(([x, y]) => [`${x},${y}`, { blocked: true }]));
  return createCombatState(createArena(overrides), units, DEFS);
}
function reasonOf(result: ReturnType<typeof stepCombat>): string | undefined {
  const e = result.events[0];
  return e?.type === "ABILITY_REJECTED" ? e.reason : undefined;
}

// Damage + threat + action spent + input immutability
{
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 2, y: 1 }, initiative: 10, abilities: GOBLIN_ABILITIES });
  const s = abilityState([k, g]);
  const hit = stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 2, y: 1 } });
  assert.deepEqual(hit.events.map((e) => e.type), ["ABILITY_USED", "DAMAGE_DEALT"]);
  const dmg = hit.events[1];
  assert.equal(dmg?.type === "DAMAGE_DEALT" && dmg.amount, 7);
  assert.equal(dmg?.type === "DAMAGE_DEALT" && dmg.targetHpAfter, 13);
  assert.equal(hit.nextState.units["goblin"]?.hp, 13);
  assert.equal(hit.nextState.units["goblin"]?.threat["knight"], 10, "threat = dealt 7 + flat 3");
  assert.equal(hit.nextState.units["knight"]?.actionEconomy.actionAvailable, false);
  assert.equal(s.units["goblin"]?.hp, 20, "input state untouched");

  const again = stepCombat(hit.nextState, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 2, y: 1 } });
  assert.equal(again.nextState, hit.nextState);
  assert.equal(reasonOf(again), "actionSpent");
  console.log("ok: ability damage, threat generation, action spent");
}

// Reject reasons: range / no unit / unknown / not known / not active
{
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10, abilities: GOBLIN_ABILITIES });
  const s = abilityState([k, g]);
  assert.equal(reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 8, y: 8 } })), "targetOutOfRange");
  assert.equal(reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 1, y: 2 } })), "noUnitAtTarget");
  assert.equal(reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "fireball", target: { x: 3, y: 1 } })), "abilityNotKnown");
  assert.equal(reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "nope", target: { x: 3, y: 1 } })), "abilityNotFound");
  assert.equal(reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "goblin", abilityId: "sword-strike", target: { x: 1, y: 1 } })), "notActiveUnit");
  assert.equal(reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "provoke" })), "targetMissing");
  console.log("ok: ability rejects (range, no unit, unknown, not known, not active, missing target)");
}

// Bonus action + cooldown ticking across the owner's turns
{
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES, resource: { kind: "mana", current: 6, max: 10 } });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 3, y: 1 }, initiative: 10, abilities: GOBLIN_ABILITIES });
  let s = abilityState([k, g]);
  const use = () => stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "provoke", target: { x: 3, y: 1 } });
  const first = use();
  s = first.nextState;
  assert.equal(s.units["goblin"]?.threat["knight"], 6);
  assert.equal(s.units["knight"]?.resource.current, 4);
  assert.equal(reasonOf(use()), "bonusActionSpent");
  s = stepCombat(s, { type: "END_TURN", unitId: "knight" }).nextState;
  s = stepCombat(s, { type: "END_TURN", unitId: "goblin" }).nextState; // round 2: knight cooldown 2 -> 1
  assert.equal(s.units["knight"]?.cooldowns["provoke"], 1);
  assert.equal(reasonOf(use()), "onCooldown");
  s = stepCombat(s, { type: "END_TURN", unitId: "knight" }).nextState;
  s = stepCombat(s, { type: "END_TURN", unitId: "goblin" }).nextState; // round 3: cooldown back to 0
  assert.equal(use().events[0]?.type, "ABILITY_USED");
  console.log("ok: bonus action, threat-only effect, cooldown ticks at owner turn start");
}

// Heal with cap + self target
{
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, hp: 19, maxHp: 20, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10, abilities: GOBLIN_ABILITIES });
  const s = abilityState([k, g]);
  const healed = stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "bandage" });
  const ev = healed.events[1];
  assert.equal(ev?.type === "UNIT_HEALED" && ev.amount, 1, "heal capped at maxHp");
  assert.equal(healed.nextState.units["knight"]?.hp, 20);
  console.log("ok: self heal capped at maxHp");
}

// Area damage + surface creation and expiry at round start; LOS; resource
{
  const m = makeUnit({ id: "mage", name: "M", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: MAGE_ABILITIES, resource: { kind: "mana", current: 9, max: 10 } });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 4, y: 2 }, initiative: 10, abilities: GOBLIN_ABILITIES });
  let s = abilityState([m, g]);
  const cast = stepCombat(s, { type: "USE_ABILITY", unitId: "mage", abilityId: "fireball", target: { x: 4, y: 1 } });
  assert.deepEqual(cast.events.map((e) => e.type), ["ABILITY_USED", "DAMAGE_DEALT", "SURFACE_APPLIED"]);
  s = cast.nextState;
  assert.equal(s.units["goblin"]?.hp, 14, "area radius 1 hits the goblin next to the target tile");
  assert.equal(s.arena.tiles[1]?.[4]?.surface, "fire");
  assert.equal(s.arena.tiles[1]?.[4]?.surfaceTurnsLeft, 2);
  s = stepCombat(s, { type: "END_TURN", unitId: "mage" }).nextState;
  s = stepCombat(s, { type: "END_TURN", unitId: "goblin" }).nextState; // round 2
  assert.equal(s.arena.tiles[1]?.[4]?.surface, "fire");
  assert.equal(s.arena.tiles[1]?.[4]?.surfaceTurnsLeft, 1);
  s = stepCombat(s, { type: "END_TURN", unitId: "mage" }).nextState;
  s = stepCombat(s, { type: "END_TURN", unitId: "goblin" }).nextState; // round 3: expires
  assert.equal(s.arena.tiles[1]?.[4]?.surface, "none");
  console.log("ok: area damage, surface applied, surface ticks/expires at round start");

  const poorMage = makeUnit({ id: "mage", name: "M", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: MAGE_ABILITIES, resource: { kind: "mana", current: 1, max: 10 } });
  const s2 = abilityState([poorMage, makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 4, y: 1 }, initiative: 10, abilities: GOBLIN_ABILITIES })]);
  assert.equal(reasonOf(stepCombat(s2, { type: "USE_ABILITY", unitId: "mage", abilityId: "fireball", target: { x: 4, y: 1 } })), "insufficientResource");

  const walled = abilityState(
    [
      makeUnit({ id: "mage", name: "M", team: "player", pos: { x: 0, y: 1 }, initiative: 20, abilities: MAGE_ABILITIES }),
      makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 4, y: 1 }, initiative: 10, abilities: GOBLIN_ABILITIES }),
    ],
    [[2, 1]],
  );
  assert.equal(reasonOf(stepCombat(walled, { type: "USE_ABILITY", unitId: "mage", abilityId: "arcane-bolt", target: { x: 4, y: 1 } })), "lineOfSightBlocked");
  console.log("ok: ability rejects (insufficient resource, line of sight blocked by wall)");
}

// Reaction by a non-active unit; death; movement-cost ability
{
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 2, y: 1 }, initiative: 10, hp: 5, abilities: GOBLIN_ABILITIES });
  let s = abilityState([k, g]);
  const shriek = stepCombat(s, { type: "USE_ABILITY", unitId: "goblin", abilityId: "goblin-shriek", target: { x: 1, y: 1 } });
  assert.equal(shriek.events[0]?.type, "ABILITY_USED", "reaction usable while another unit is active");
  s = shriek.nextState;
  assert.equal(s.units["knight"]?.threat["goblin"], 3);
  assert.equal(reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "goblin", abilityId: "goblin-shriek", target: { x: 1, y: 1 } })), "reactionSpent");

  const kill = stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 2, y: 1 } });
  assert.deepEqual(kill.events.map((e) => e.type), ["ABILITY_USED", "DAMAGE_DEALT", "UNIT_DIED", "COMBAT_ENDED"]);
  assert.equal(kill.nextState.units["goblin"]?.hp, 0);
  assert.equal(reasonOf(stepCombat(kill.nextState, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 2, y: 1 } })), "combatOver");
  console.log("ok: reaction ability off-turn, lethal damage emits UNIT_DIED");

  const k2 = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES });
  const g2 = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 6, y: 1 }, initiative: 10, abilities: GOBLIN_ABILITIES });
  let s3 = abilityState([k2, g2]);
  s3 = stepCombat(s3, { type: "MOVE", unitId: "knight", destination: { x: 5, y: 1 } }).nextState;
  assert.equal(s3.units["knight"]?.movementLeft, 1);
  assert.equal(reasonOf(stepCombat(s3, { type: "USE_ABILITY", unitId: "knight", abilityId: "dash-strike", target: { x: 6, y: 1 } })), "insufficientMovement");
  console.log("ok: movement-cost ability rejects when movementLeft is too low");
}

// ---------------------------------------------------------------------------
// Surface effects: enter (MOVE) and turn start
// ---------------------------------------------------------------------------

function surfaceState(
  units: Unit[],
  surfaces: readonly (readonly [number, number, "fire" | "ice" | "fel"])[],
) {
  const overrides = new Map(surfaces.map(([x, y, s]) => [`${x},${y}`, { surface: s }]));
  return createCombatState(createArena(overrides), units, DEFS);
}
function surfaceEvents(result: ReturnType<typeof stepCombat>) {
  return result.events.filter((e) => e.type === "SURFACE_TRIGGERED");
}

{
  // Fire on enter: damage as you pass through the tile.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20 });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10 });
  const s = surfaceState([k, g], [[2, 1, "fire"]]);
  const moved = stepCombat(s, { type: "MOVE", unitId: "knight", destination: { x: 3, y: 1 } });
  assert.deepEqual(moved.events.map((e) => e.type), ["UNIT_MOVED", "SURFACE_TRIGGERED"]);
  const trig = surfaceEvents(moved)[0];
  assert.equal(trig?.type === "SURFACE_TRIGGERED" && trig.cause, "enter");
  assert.equal(trig?.type === "SURFACE_TRIGGERED" && trig.damageDealt, 3);
  assert.equal(moved.nextState.units["knight"]?.hp, 17);
  assert.equal(moved.nextState.units["knight"]?.movementLeft, 3, "fire costs no extra movement");
  console.log("ok: fire damages on enter (pass-through)");
}

{
  // Ice: +1 movement per ice tile entered; rejects when the budget is short.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20 });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10 });
  const s = surfaceState([k, g], [[2, 1, "ice"], [3, 1, "ice"]]);
  const moved = stepCombat(s, { type: "MOVE", unitId: "knight", destination: { x: 3, y: 1 } });
  const ev = moved.events[0];
  assert.equal(ev?.type === "UNIT_MOVED" && ev.movementSpent, 4, "2 steps + 2 ice surcharges");
  assert.equal(moved.nextState.units["knight"]?.movementLeft, 1);
  assert.equal(surfaceEvents(moved).length, 2);
  const firstTrig = surfaceEvents(moved)[0];
  assert.equal(firstTrig?.type === "SURFACE_TRIGGERED" && firstTrig.movementExtraCost, 1);

  const tired = surfaceState(
    [makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, movementPerTurn: 3, movementLeft: 3 }), g],
    [[2, 1, "ice"], [3, 1, "ice"]],
  );
  const reject = stepCombat(tired, { type: "MOVE", unitId: "knight", destination: { x: 3, y: 1 } });
  assert.equal(reject.events[0]?.type === "UNIT_MOVE_REJECTED" && reject.events[0].reason, "insufficientMovement");
  assert.equal(reject.nextState, tired, "no damage either when the move is rejected");
  console.log("ok: ice surcharges movement, insufficient budget rejects the whole move");
}

{
  // Fel on enter: damage + resource drain. Lethal fire stops the unit mid-path.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, resource: { kind: "mana", current: 5, max: 10 } });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10 });
  const s = surfaceState([k, g], [[2, 1, "fel"]]);
  const moved = stepCombat(s, { type: "MOVE", unitId: "knight", destination: { x: 2, y: 1 } });
  assert.equal(moved.nextState.units["knight"]?.hp, 18);
  assert.equal(moved.nextState.units["knight"]?.resource.current, 4);

  const dying = surfaceState(
    [makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, hp: 2 }), g],
    [[2, 1, "fire"]],
  );
  const died = stepCombat(dying, { type: "MOVE", unitId: "knight", destination: { x: 4, y: 1 } });
  assert.deepEqual(died.events.map((e) => e.type), ["UNIT_MOVED", "SURFACE_TRIGGERED", "UNIT_DIED", "COMBAT_ENDED"]);
  const moveEv = died.events[0];
  assert.deepEqual(moveEv?.type === "UNIT_MOVED" ? moveEv.to : null, { x: 2, y: 1 }, "unit stops on the lethal tile");
  assert.equal(moveEv?.type === "UNIT_MOVED" && moveEv.movementSpent, 1, "only the taken step is charged");
  assert.deepEqual(died.nextState.units["knight"]?.pos, { x: 2, y: 1 });
  assert.equal(died.events[2]?.type === "UNIT_DIED" && died.events[2].killerId, null);
  console.log("ok: fel drains resource, lethal surface truncates the path");
}

{
  // Turn start: standing on fire hurts when your turn starts (not at creation).
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 2, y: 1 }, initiative: 20 });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10 });
  let s = surfaceState([k, g], [[2, 1, "fire"]]);
  assert.equal(s.units["knight"]?.hp, 20, "no trigger at combat creation");
  s = stepCombat(s, { type: "END_TURN", unitId: "knight" }).nextState;
  const back = stepCombat(s, { type: "END_TURN", unitId: "goblin" });
  assert.deepEqual(back.events.map((e) => e.type), ["TURN_ENDED", "SURFACE_TRIGGERED", "TURN_STARTED"]);
  const trig = surfaceEvents(back)[0];
  assert.equal(trig?.type === "SURFACE_TRIGGERED" && trig.cause, "turnStart");
  assert.equal(back.nextState.units["knight"]?.hp, 17);
  assert.equal(back.nextState.activeUnitId, "knight");
  console.log("ok: standing surface triggers at turn start");
}

{
  // Turn-start death: the unit burns before acting and the turn skips to the next living unit.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20 });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10, hp: 2 });
  const s = surfaceState([k, g], [[8, 8, "fire"]]);
  const end = stepCombat(s, { type: "END_TURN", unitId: "knight" });
  // (The goblin was the last enemy, so its death also ends the combat in victory.)
  assert.deepEqual(end.events.map((e) => e.type), [
    "TURN_ENDED", "SURFACE_TRIGGERED", "UNIT_DIED", "TURN_ENDED", "COMBAT_ENDED",
  ]);
  assert.equal(end.nextState.activeUnitId, null, "dead-at-turn-start unit is skipped and combat ends");
  assert.equal(end.nextState.outcome, "victory");
  assert.equal(end.nextState.round, 1, "combat ended before the order wrapped");
  assert.equal(end.nextState.units["goblin"]?.hp, 0);
  console.log("ok: dying at turn start skips the unit's turn");
}

// ---------------------------------------------------------------------------
// Enemy AI (chooseEnemyAction)
// ---------------------------------------------------------------------------

{
  // Adjacent enemy prefers a damaging ability on the primary (highest-threat) target.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 2, y: 1 }, initiative: 20, threat: { goblin: 50 } });
  const m = makeUnit({ id: "mage", name: "M", team: "player", pos: { x: 1, y: 2 }, initiative: 15, threat: { goblin: 0 } });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 3, y: 1 }, initiative: 30, abilities: GOBLIN_ABILITIES });
  const s = createCombatState(createArena(), [k, m, g], DEFS);
  assert.equal(s.activeUnitId, "goblin");
  const action = chooseEnemyAction(s);
  assert.equal(action?.type, "USE_ABILITY");
  assert.equal(action?.type === "USE_ABILITY" && action.abilityId, "sword-strike");
  assert.deepEqual(action?.type === "USE_ABILITY" ? action.target : null, { x: 2, y: 1 }, "hits the high-threat knight, not the mage");
  console.log("ok: AI attacks primary threat target when in range");
}

{
  // Far enemy moves closer to the primary target along reachable tiles.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 5, y: 2 }, initiative: 20, threat: { goblin: 9 } });
  const m = makeUnit({ id: "mage", name: "M", team: "player", pos: { x: 5, y: 9 }, initiative: 15, threat: { goblin: 0 } });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 5, y: 5 }, initiative: 30, abilities: GOBLIN_ABILITIES });
  const s = createCombatState(createArena(), [k, m, g], DEFS);
  const action = chooseEnemyAction(s);
  assert.equal(action?.type, "MOVE");
  if (action?.type === "MOVE") {
    const dist = Math.abs(action.destination.x - 5) + Math.abs(action.destination.y - 2);
    assert.ok(dist < 3, `expected a step toward the knight, got distance ${dist}`);
    assert.ok(action.destination.y < 5, "moves toward the knight (threat leader), not the mage");
  }
  console.log("ok: AI approaches the primary target when out of range");
}

{
  // Ranged ability in range beats moving; harmless self-heal at low HP is used.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 4, y: 1 }, initiative: 20 });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 1, y: 1 }, initiative: 30, abilities: ["arcane-bolt"] });
  const s = createCombatState(createArena(), [k, g], DEFS);
  const action = chooseEnemyAction(s);
  assert.equal(action?.type, "USE_ABILITY");
  assert.equal(action?.type === "USE_ABILITY" && action.abilityId, "arcane-bolt");

  const hurt = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 1, y: 1 }, initiative: 30, hp: 4, abilities: ["bandage"] });
  const farKnight = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 9, y: 9 }, initiative: 20 });
  const s2 = createCombatState(createArena(), [hurt, farKnight], DEFS);
  const healAction = chooseEnemyAction(s2);
  assert.equal(healAction?.type, "USE_ABILITY", "hurt enemy uses its self-heal instead of chasing");
  console.log("ok: AI uses ranged ability in range and self-heals when hurt");
}

{
  // Nothing useful to do (adjacent, damage on cooldown, cannot get closer) -> END_TURN; player's turn -> null.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 2, y: 1 }, initiative: 20 });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 3, y: 1 }, initiative: 30, abilities: ["sword-strike"], cooldowns: { "sword-strike": 99 } });
  const s = createCombatState(createArena(), [k, g], DEFS);
  // createCombatState ticks the first unit's cooldowns 99 -> 98; still unusable.
  const action = chooseEnemyAction(s);
  assert.deepEqual(action, { type: "END_TURN", unitId: "goblin" });

  const playerTurn = abilityState([
    makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES }),
    makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10, abilities: GOBLIN_ABILITIES }),
  ]);
  assert.equal(chooseEnemyAction(playerTurn), null, "no AI action on a player's turn");
  console.log("ok: AI falls back to END_TURN, returns null off enemy turn");
}

// ---------------------------------------------------------------------------
// Status effects and combat outcome
// ---------------------------------------------------------------------------

function st(id: string, magnitude: number, remainingTurns: number, sourceId: string | null = null) {
  return { id, magnitude, remainingTurns, sourceId };
}

{
  // Shield soaks damage before HP; threat still counts the full hit.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({
    id: "goblin", name: "G", team: "enemy", pos: { x: 2, y: 1 }, initiative: 10, abilities: GOBLIN_ABILITIES,
    statusEffects: [st("shield", 5, 3)],
  });
  const s = abilityState([k, g]);
  const hit = stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 2, y: 1 } });
  const dmg = hit.events.find((e) => e.type === "DAMAGE_DEALT");
  assert.equal(dmg?.type === "DAMAGE_DEALT" && dmg.amount, 2, "7 damage - 5 soaked");
  assert.equal(dmg?.type === "DAMAGE_DEALT" && dmg.shieldAbsorbed, 5);
  assert.equal(hit.nextState.units["goblin"]?.hp, 18);
  assert.equal(hit.nextState.units["goblin"]?.threat["knight"], 10, "threat counts the full handled hit");
  assert.equal(hit.nextState.units["goblin"]?.statusEffects.find((x) => x.id === "shield"), undefined, "pool of 5 fully soaked and depleted");
  assert.ok(hit.events.some((e) => e.type === "STATUS_EXPIRED" && e.statusId === "shield"));

  // Shield also blocks surface damage.
  const walker = surfaceState(
    [makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, statusEffects: [st("shield", 6, 3)] }),
     makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10 })],
    [[2, 1, "fire"]],
  );
  const stepped = stepCombat(walker, { type: "MOVE", unitId: "knight", destination: { x: 2, y: 1 } });
  const trig = surfaceEvents(stepped)[0];
  assert.equal(trig?.type === "SURFACE_TRIGGERED" && trig.damageDealt, 0);
  assert.equal(trig?.type === "SURFACE_TRIGGERED" && trig.shieldAbsorbed, 3);
  assert.equal(stepped.nextState.units["knight"]?.hp, 20);
  console.log("ok: shield absorbs ability and surface damage");
}

{
  // Burning ticks at the start of the victim's turns, then expires.
  const m = makeUnit({ id: "mage", name: "M", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: ["ember-bolt"] });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 3, y: 1 }, initiative: 10, abilities: GOBLIN_ABILITIES });
  let s = abilityState([m, g]);
  const cast = stepCombat(s, { type: "USE_ABILITY", unitId: "mage", abilityId: "ember-bolt", target: { x: 3, y: 1 } });
  assert.deepEqual(cast.events.map((e) => e.type), ["ABILITY_USED", "STATUS_APPLIED"]);
  s = cast.nextState;
  assert.equal(s.units["goblin"]?.statusEffects[0]?.remainingTurns, 2);

  const tick1 = stepCombat(s, { type: "END_TURN", unitId: "mage" });
  assert.ok(tick1.events.some((e) => e.type === "STATUS_TICKED" && e.amount === 2));
  s = tick1.nextState;
  assert.equal(s.units["goblin"]?.hp, 18);
  assert.equal(s.units["goblin"]?.statusEffects[0]?.remainingTurns, 1);

  s = stepCombat(s, { type: "END_TURN", unitId: "goblin" }).nextState;
  const tick2 = stepCombat(s, { type: "END_TURN", unitId: "mage" });
  assert.ok(tick2.events.some((e) => e.type === "STATUS_TICKED"));
  assert.ok(tick2.events.some((e) => e.type === "STATUS_EXPIRED" && e.statusId === "burning"));
  assert.equal(tick2.nextState.units["goblin"]?.hp, 16);
  assert.equal(tick2.nextState.units["goblin"]?.statusEffects.length, 0);
  console.log("ok: burning ticks at victim turn start and expires after its duration");
}

{
  // Regen ticks heal; stun skips exactly its duration of turns and blocks reactions.
  const k = makeUnit({
    id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, hp: 10, abilities: KNIGHT_ABILITIES,
    statusEffects: [st("regen", 3, 2)],
  });
  const g = makeUnit({
    id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10, abilities: GOBLIN_ABILITIES,
    statusEffects: [st("stun", 0, 1)],
  });
  let s = abilityState([k, g]);
  assert.equal(
    reasonOf(stepCombat(s, { type: "USE_ABILITY", unitId: "goblin", abilityId: "goblin-shriek", target: { x: 1, y: 1 } })),
    "stunned",
    "stunned unit cannot even spend its reaction",
  );
  const skip = stepCombat(s, { type: "END_TURN", unitId: "knight" }); // goblin's turn: stunned -> skipped, knight starts round 2
  assert.ok(skip.events.some((e) => e.type === "TURN_SKIPPED" && e.unitId === "goblin"));
  s = skip.nextState;
  assert.equal(s.activeUnitId, "knight", "stunned goblin loses its turn");
  assert.equal(s.round, 2);
  assert.equal(s.units["knight"]?.hp, 13, "regen ticked at the knight's round-2 turn start");
  assert.equal(s.units["goblin"]?.statusEffects.length, 0, "stun expired after skipping one turn");

  s = stepCombat(s, { type: "END_TURN", unitId: "knight" }).nextState; // goblin acts normally again
  assert.equal(s.activeUnitId, "goblin");
  const regenerated = stepCombat(s, { type: "END_TURN", unitId: "goblin" }); // knight round 3: second regen tick, then expiry
  assert.ok(regenerated.events.some((e) => e.type === "STATUS_TICKED" && e.effect === "heal" && e.amount === 3));
  assert.equal(regenerated.nextState.units["knight"]?.hp, 16);
  assert.equal(regenerated.nextState.units["knight"]?.statusEffects.length, 0, "regen expired after 2 ticks");
  console.log("ok: regen ticks, stun skips turns and blocks reactions while active");
}

{
  // Victory: last enemy dies -> COMBAT_ENDED, then every action is rejected as combatOver.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 2, y: 1 }, initiative: 10, hp: 5, abilities: GOBLIN_ABILITIES });
  const s = abilityState([k, g]);
  const kill = stepCombat(s, { type: "USE_ABILITY", unitId: "knight", abilityId: "sword-strike", target: { x: 2, y: 1 } });
  assert.deepEqual(kill.events.map((e) => e.type), ["ABILITY_USED", "DAMAGE_DEALT", "UNIT_DIED", "COMBAT_ENDED"]);
  const ended = kill.events[3];
  assert.equal(ended?.type === "COMBAT_ENDED" && ended.outcome, "victory");
  assert.equal(kill.nextState.outcome, "victory");
  assert.equal(kill.nextState.activeUnitId, null);

  const moveAfter = stepCombat(kill.nextState, { type: "MOVE", unitId: "knight", destination: { x: 1, y: 2 } });
  assert.equal(moveAfter.nextState, kill.nextState);
  assert.equal(moveAfter.events[0]?.type === "UNIT_MOVE_REJECTED" && moveAfter.events[0].reason, "combatOver");
  const endAfter = stepCombat(kill.nextState, { type: "END_TURN", unitId: "knight" });
  assert.equal(endAfter.events[0]?.type === "TURN_END_REJECTED" && endAfter.events[0].reason, "combatOver");
  assert.equal(chooseEnemyAction(kill.nextState), null);
  console.log("ok: victory ends combat and blocks further actions");
}

{
  // Defeat (player team extinct) and draw (both teams die to one nova).
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 2, y: 1 }, initiative: 10, hp: 3, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 3, y: 1 }, initiative: 30, abilities: ["sword-strike"] });
  const sDefeat = abilityState([k, g]);
  const defeat = stepCombat(sDefeat, { type: "USE_ABILITY", unitId: "goblin", abilityId: "sword-strike", target: { x: 2, y: 1 } });
  assert.equal(defeat.nextState.outcome, "defeat");
  assert.ok(defeat.events.some((e) => e.type === "COMBAT_ENDED" && e.outcome === "defeat"));

  const m = makeUnit({ id: "mage", name: "M", team: "player", pos: { x: 1, y: 1 }, initiative: 20, hp: 3, abilities: ["nova"] });
  const g2 = makeUnit({ id: "goblin", name: "G", team: "enemy", pos: { x: 2, y: 1 }, initiative: 10, hp: 5, abilities: GOBLIN_ABILITIES });
  const sDraw = abilityState([m, g2]);
  const nova = stepCombat(sDraw, { type: "USE_ABILITY", unitId: "mage", abilityId: "nova", target: { x: 1, y: 1 } });
  assert.equal(nova.events.filter((e) => e.type === "UNIT_DIED").length, 2);
  assert.equal(nova.nextState.outcome, "draw");
  console.log("ok: defeat and draw outcomes are detected");
}

{
  // DoT kills the last enemy at its turn start: victory without a TURN_STARTED for the dead unit.
  const k = makeUnit({ id: "knight", name: "K", team: "player", pos: { x: 1, y: 1 }, initiative: 20, abilities: KNIGHT_ABILITIES });
  const g = makeUnit({
    id: "goblin", name: "G", team: "enemy", pos: { x: 8, y: 8 }, initiative: 10, hp: 2, abilities: GOBLIN_ABILITIES,
    statusEffects: [st("burning", 3, 2, "knight")],
  });
  const s = abilityState([k, g]);
  const end = stepCombat(s, { type: "END_TURN", unitId: "knight" });
  assert.deepEqual(end.events.map((e) => e.type), [
    "TURN_ENDED", "STATUS_TICKED", "UNIT_DIED", "TURN_ENDED", "COMBAT_ENDED",
  ]);
  assert.equal(end.nextState.outcome, "victory");
  assert.equal(end.nextState.activeUnitId, null);
  console.log("ok: lethal DoT at turn start ends combat with victory");
}

console.log("\nAll core combat tests passed.");
