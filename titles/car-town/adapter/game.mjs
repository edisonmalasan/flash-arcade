// Server-authoritative gameplay. Every action mutates the save passed in, or throws GameError.
import * as rules from "./client/rules.mjs";

export { rules };

export class GameError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const fail = (code, message, status = 409) => {
  throw new GameError(status, code, message);
};
const invalid = (message) => fail("INVALID_REQUEST", message, 400);

export const COIN_CAP = 100_000_000;
export const TOKEN_CAP = 100_000;
const RACE_COOLDOWN_MS = 6000;

export function newSave(name) {
  return {
    version: 1,
    name,
    coins: 600,
    tokens: 5,
    xp: 0,
    level: 1,
    cars: [{ model: "veloce", paint: rules.PAINTS[0], decal: "none", engine: 0, turbo: 0, tires: 0 }],
    activeCar: "veloce",
    jobs: [null, null, null, null],
    jobsDone: 0,
    races: 0,
    racesWon: 0,
    best: null,
    lastRaceAt: 0,
  };
}

function earn(save, coins, xp) {
  save.coins = Math.min(COIN_CAP, save.coins + coins);
  save.xp += xp;
  const level = rules.levelFor(save.xp);
  const gained = level - save.level;
  if (gained > 0) {
    save.level = level;
    save.tokens = Math.min(TOKEN_CAP, save.tokens + 2 * gained);
  }
  return gained > 0;
}

function spend(save, coins) {
  if (save.coins < coins) fail("NOT_ENOUGH_COINS", "Not enough Coins.");
  save.coins -= coins;
}

function ownedCar(save, id) {
  return save.cars.find((car) => car.model === id) ?? fail("CAR_NOT_OWNED", "You do not own that car.", 404);
}

function bayIndex(save, value) {
  if (!Number.isInteger(value) || value < 0 || value >= rules.bayCount(save.level)) invalid("Unknown garage bay.");
  return value;
}

export function startJob(save, body, now, random = Math.random) {
  const bay = bayIndex(save, body.bay);
  const job = Object.hasOwn(rules.JOBS, body.job) ? rules.JOBS[body.job] : invalid("Unknown job.");
  if (save.jobs[bay]) fail("BAY_BUSY", "That bay already has a car in it.");
  const pick = (list) => list[Math.floor(random() * list.length)];
  save.jobs[bay] = {
    type: body.job,
    startedAt: now,
    readyAt: now + job.seconds * 1000,
    customer: { model: pick(rules.CARS).id, paint: pick(rules.PAINTS) },
  };
  return {};
}

export function collectJob(save, body, now) {
  const bay = bayIndex(save, body.bay);
  const active = save.jobs[bay] ?? fail("BAY_EMPTY", "Nothing to collect in that bay.");
  if (now < active.readyAt) {
    if (body.rush !== true) fail("JOB_NOT_READY", "The crew is still working.");
    if (save.tokens < 1) fail("NOT_ENOUGH_TOKENS", "Rushing a job costs 1 Token.");
    save.tokens -= 1;
  }
  const { coins, xp } = rules.JOBS[active.type];
  save.jobs[bay] = null;
  save.jobsDone += 1;
  return { coins, xp, levelUp: earn(save, coins, xp) };
}

export function buyCar(save, body) {
  const model = rules.carModel(body.model) ?? invalid("Unknown car.");
  if (save.cars.some((car) => car.model === model.id)) fail("ALREADY_OWNED", "That car is already yours.");
  if (save.level < model.level) fail("LEVEL_LOCKED", `Reach level ${model.level} first.`);
  spend(save, model.price);
  save.cars.push({ model: model.id, paint: rules.PAINTS[save.cars.length % rules.PAINTS.length], decal: "none", engine: 0, turbo: 0, tires: 0 });
  save.activeCar = model.id;
  return {};
}

export function customizeCar(save, body) {
  const car = ownedCar(save, body.model);
  const { paint = car.paint, decal = car.decal, active } = body;
  if (!rules.PAINTS.includes(paint)) invalid("Unknown paint.");
  if (!rules.DECALS.includes(decal)) invalid("Unknown decal.");
  spend(save, (paint !== car.paint ? rules.PAINT_COST : 0) + (decal !== car.decal ? rules.DECAL_COST : 0));
  car.paint = paint;
  car.decal = decal;
  if (active === true) save.activeCar = car.model;
  return {};
}

export function upgradeCar(save, body) {
  const car = ownedCar(save, body.model);
  if (!rules.PARTS.includes(body.part)) invalid("Unknown part.");
  if (car[body.part] >= rules.MAX_PART) fail("MAX_LEVEL", "That part is maxed out.");
  spend(save, rules.upgradeCost(car.model, body.part, car[body.part]));
  car[body.part] += 1;
  return {};
}

/** ghost is the Friend's save when racing a Friend; rivals come from rules.OPPONENTS. */
export function finishRace(save, body, now, ghost) {
  const { opponent, reaction, shifts, falseStart = false } = body;
  if (!Number.isInteger(reaction) || reaction < 0 || reaction > 3000) invalid("Invalid reaction time.");
  if (typeof falseStart !== "boolean") invalid("Invalid start flag.");
  if (!Array.isArray(shifts) || shifts.length >= rules.GEAR_TOP.length ||
      !shifts.every((s, i) => Number.isInteger(s) && s >= 0 && s <= 6000 && (i === 0 || s > shifts[i - 1]))) {
    invalid("Invalid shift record.");
  }
  if (now - save.lastRaceAt < RACE_COOLDOWN_MS) fail("RACE_COOLDOWN", "Let the engine cool for a moment.", 429);

  const rival = opponentFor(opponent, ghost);
  const stats = rules.carStats(ownedCar(save, save.activeCar));
  const playerTime = rules.elapsed(rules.replayRun(stats, shifts), reaction, falseStart);
  const rivalTime = rules.elapsed(rules.replayRun(rival.stats, rival.shifts), rival.reaction, false);
  const won = playerTime < rivalTime;
  const reward = won ? rival.win : rules.LOSS;
  save.lastRaceAt = now;
  save.races += 1;
  if (won) save.racesWon += 1;
  if (!falseStart && (save.best === null || playerTime < save.best)) save.best = playerTime;
  return { won, playerTime, opponentTime: rivalTime, coins: reward.coins, xp: reward.xp, levelUp: earn(save, reward.coins, reward.xp) };
}

export function opponentFor(id, ghost) {
  if (ghost) {
    const car = ghost.cars.find((c) => c.model === ghost.activeCar);
    const stats = rules.carStats(car);
    return { stats, shifts: rules.driverShifts(stats, rules.GHOST.shiftAt, rules.GHOST.lag), reaction: rules.GHOST.reaction, win: rules.FRIEND_WIN };
  }
  const rival = Object.hasOwn(rules.OPPONENTS, id) ? rules.OPPONENTS[id] : invalid("Unknown opponent.");
  const stats = rules.carStats({ model: rival.car, ...rival.parts });
  return { stats, shifts: rules.driverShifts(stats, rival.shiftAt, rival.lag), reaction: rival.reaction, win: rival.win };
}

/** The read-only slice of a save that Friends may see: no balances, no jobs. */
export function showcase(id, save) {
  return { id, name: save.name, level: save.level, racesWon: save.racesWon, best: save.best, activeCar: save.activeCar, cars: save.cars };
}
