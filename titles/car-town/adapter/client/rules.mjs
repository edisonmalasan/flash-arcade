// Game rules shared by the server (authoritative) and the browser (preview and race animation).

export const CARS = [
  { id: "veloce", name: "Veloce Coupe", price: 0, level: 1, power: 100, weight: 1100, grip: 9.0, shape: "coupe", blurb: "The yard's loaner. Honest and light." },
  { id: "wedge", name: "Nitro Wedge", price: 1500, level: 2, power: 122, weight: 1050, grip: 9.2, shape: "wedge", blurb: "All nose, no patience." },
  { id: "strato", name: "Strato Van", price: 2200, level: 2, power: 150, weight: 1500, grip: 10.0, shape: "van", blurb: "Parts hauler with a secret." },
  { id: "hawk", name: "Drift Hawk", price: 4000, level: 3, power: 160, weight: 1200, grip: 9.6, shape: "fastback", blurb: "Loud tail, quick hands." },
  { id: "volt", name: "Volt Roadster", price: 6000, level: 4, power: 178, weight: 1150, grip: 11.0, shape: "roadster", blurb: "Silent launch, instant torque." },
  { id: "titan", name: "Titan Hauler", price: 8000, level: 4, power: 240, weight: 1900, grip: 11.5, shape: "truck", blurb: "Heavy, angry, unstoppable." },
  { id: "apex", name: "Apex GT-R1", price: 14000, level: 6, power: 250, weight: 1250, grip: 12.0, shape: "gt", blurb: "Track-bred flagship." },
  { id: "solaris", name: "Solaris Proto", price: 25000, level: 8, power: 310, weight: 1100, grip: 13.0, shape: "proto", blurb: "One-off prototype. Handle with nerve." },
];

export const PAINTS = ["#e4572e", "#f2a93b", "#f4ead5", "#2f9e8f", "#2d6cdf", "#7b4fb5", "#c8385a", "#4a9b4f", "#2b2f36", "#b9c0c8"];
export const DECALS = ["none", "stripes", "flame", "bolt", "checker", "number"];
export const PAINT_COST = 50;
export const DECAL_COST = 100;
export const PARTS = ["engine", "turbo", "tires"];
export const MAX_PART = 5;

export const JOBS = {
  oil: { name: "Oil change", seconds: 20, coins: 45, xp: 10 },
  tires: { name: "Tire swap", seconds: 45, coins: 100, xp: 20 },
  tuneup: { name: "Tune-up", seconds: 120, coins: 240, xp: 45 },
  restore: { name: "Full restore", seconds: 300, coins: 560, xp: 100 },
};

export const OPPONENTS = {
  rookie: { name: "Rookie Rae", car: "veloce", parts: { engine: 0, turbo: 0, tires: 0 }, reaction: 560, shiftAt: 1.0, lag: 30, win: { coins: 70, xp: 20 } },
  street: { name: "Street Sol", car: "hawk", parts: { engine: 1, turbo: 1, tires: 1 }, reaction: 380, shiftAt: 0.97, lag: 8, win: { coins: 160, xp: 40 } },
  pro: { name: "Pro Kestrel", car: "apex", parts: { engine: 3, turbo: 3, tires: 2 }, reaction: 260, shiftAt: 0.9, lag: 0, win: { coins: 340, xp: 80 } },
};
export const FRIEND_WIN = { coins: 140, xp: 30 };
export const GHOST = { shiftAt: 0.93, lag: 4, reaction: 340 };
export const LOSS = { coins: 15, xp: 5 };

export const carModel = (id) => CARS.find((c) => c.id === id);
export const levelFloor = (level) => 50 * level * (level - 1);
export function levelFor(xp) {
  let level = 1;
  while (xp >= levelFloor(level + 1)) level += 1;
  return level;
}
export const bayCount = (level) => (level >= 4 ? 4 : 3);
export const upgradeCost = (modelId, part, current) =>
  Math.round((250 + (carModel(modelId).price || 1000) * 0.08) * (current + 1) * (part === "turbo" ? 1.25 : 1) / 10) * 10;

export function carStats(car) {
  const model = carModel(car.model);
  return {
    power: model.power * (1 + 0.07 * car.engine),
    weight: model.weight,
    grip: model.grip * (1 + 0.08 * car.tires),
    turbo: 0.05 * car.turbo,
  };
}

// ---- Deterministic quarter-mile simulation (fixed step, so client and server agree). ----
export const STEP = 1 / 100;
export const DISTANCE = 402;
export const GEAR_TOP = [17, 28, 40, 52, 68];
const GEAR_PULL = [1, 0.82, 0.66, 0.54, 0.45];
export const SWEET = [0.84, 0.96];

export const newRun = (stats) => ({ stats, step: 0, x: 0, v: 0, gear: 0, rpm: 0.25, cut: 0, boost: 0, perfect: 0, done: false, time: null });

export function shift(run) {
  if (run.gear >= GEAR_TOP.length - 1 || run.done) return null;
  const quality = run.rpm < SWEET[0] ? "early" : run.rpm <= SWEET[1] ? "perfect" : "late";
  run.gear += 1;
  run.cut = 14;
  if (quality === "perfect") {
    run.boost = 70;
    run.perfect += 1;
  }
  return quality;
}

function torque(rpm) {
  if (rpm >= 1) return 0;
  if (rpm > SWEET[1]) return 0.7;
  if (rpm >= SWEET[0]) return 1;
  if (rpm >= 0.45) return 0.72 + (rpm - 0.45) * 0.7;
  return 0.66;
}

export function stepRun(run) {
  if (run.done) return;
  const { stats } = run;
  const top = GEAR_TOP[run.gear];
  run.rpm = Math.max(0.25, Math.min(1, run.v / top));
  let accel = 0;
  if (run.cut > 0) run.cut -= 1;
  else {
    accel = (stats.power / stats.weight) * 125 * GEAR_PULL[run.gear] * torque(run.rpm);
    if (run.gear >= 2) accel *= 1 + stats.turbo * 2;
    if (run.boost > 0) accel *= 1.2;
    accel = Math.min(accel, stats.grip);
  }
  if (run.boost > 0) run.boost -= 1;
  accel -= 0.0004 * run.v * run.v;
  const before = run.x;
  run.v = Math.max(0, Math.min(top, run.v + accel * STEP));
  run.x += run.v * STEP;
  run.step += 1;
  if (run.x >= DISTANCE) {
    run.done = true;
    run.time = (run.step - 1 + (DISTANCE - before) / (run.x - before)) * STEP;
  }
}

const MAX_STEPS = 6000;

/** Replay a Player's run: shiftSteps are the step numbers at which the Player shifted. */
export function replayRun(stats, shiftSteps) {
  const run = newRun(stats);
  let next = 0;
  while (!run.done && run.step < MAX_STEPS) {
    while (next < shiftSteps.length && shiftSteps[next] <= run.step) {
      shift(run);
      next += 1;
    }
    stepRun(run);
  }
  return run;
}

/** An automatic driver: shifts `lag` steps after the revs pass `shiftAt`. */
export function driverShifts(stats, shiftAt, lag) {
  const run = newRun(stats);
  const shifts = [];
  let wait = -1;
  while (!run.done && run.step < MAX_STEPS) {
    if (wait < 0 && run.gear < GEAR_TOP.length - 1 && run.cut === 0 && run.rpm >= Math.min(shiftAt, 0.995)) wait = lag;
    if (wait === 0) {
      shifts.push(run.step);
      shift(run);
    }
    if (wait >= 0) wait -= 1;
    stepRun(run);
  }
  return shifts;
}

export const FALSE_START_PENALTY = 1;
export const elapsed = (run, reaction, falseStart) =>
  Math.round(((run.time ?? 60) + reaction / 1000 + (falseStart ? FALSE_START_PENALTY : 0)) * 1000) / 1000;
