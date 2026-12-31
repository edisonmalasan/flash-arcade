import * as rules from "./rules.mjs";
import { drawCarIso, drawCarSide, drawWheels, drawMechanic, poly, shade } from "./art.mjs";
import { engineRev, engineStart, engineStop, setMuted, sfx, unlock } from "./audio.mjs";

const $ = (id) => document.getElementById(id);
const canvas = $("scene");
let g = canvas.getContext("2d");
const W = 1100;
const H = 680;
const FONT = 'Bahnschrift, "Roboto Condensed", "Arial Narrow", sans-serif';

let save = null;
let skew = 0;
let tab = "garage";
let popupBay = null;
let friends = [];
let race = null;
let opponentId = "rookie";
let tuneModel = null;
let pending = false;
const particles = [];
const MAX_PARTICLES = 8 * 17;
const serverNow = () => Date.now() + skew;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------------- API ----------------
async function api(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({ message: "The yard did not answer." }));
  if (!response.ok) {
    const error = new Error(response.status === 401 ? "Your session ended. Relaunch from the arcade." : data.message);
    error.code = data.code;
    throw error;
  }
  if (data.save) {
    save = data.save;
    skew = data.serverNow - Date.now();
    updateHud();
  }
  return data;
}

async function act(path, body, onDone) {
  if (pending) return;
  pending = true;
  try {
    const data = await api(path, body);
    onDone?.(data.result ?? {});
  } catch (error) {
    sfx.error();
    toast(error.message);
  } finally {
    pending = false;
  }
}

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2600);
}

function updateHud() {
  $("coins").textContent = save.coins.toLocaleString();
  $("tokens").textContent = save.tokens.toLocaleString();
  $("level").textContent = save.level;
  const floor = rules.levelFloor(save.level);
  $("xp").value = (save.xp - floor) / (rules.levelFloor(save.level + 1) - floor);
  $("xp").title = `${save.xp} XP, next level at ${rules.levelFloor(save.level + 1)}`;
}

// ---------------- DOM helpers ----------------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "on") node.addEventListener("click", value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== false));
  return node;
}
const button = (label, on, props = {}) => el("button", { type: "button", on: () => { unlock(); sfx.click(); on(); }, ...props }, label);
const coins = (n) => `${n.toLocaleString()} coins`;

function carThumb(car, scale = 1.35) {
  const thumb = el("canvas", { width: 520, height: 300 });
  const c = thumb.getContext("2d");
  c.scale(2, 2);
  c.strokeStyle = "rgba(255,255,255,.08)";
  for (let i = -6; i < 14; i += 1) {
    c.beginPath(); c.moveTo(i * 36, 0); c.lineTo(i * 36 + 260, 150); c.stroke();
    c.beginPath(); c.moveTo(i * 36 + 260, 0); c.lineTo(i * 36, 150); c.stroke();
  }
  drawCarIso(c, rules.carModel(car.model).shape, car.paint, car.decal, 130, 98, scale);
  return thumb;
}

function statBars(car) {
  const stats = rules.carStats(car);
  const bar = (label, share) => {
    const fill = el("i");
    fill.style.width = `${Math.round(Math.min(1, share) * 100)}%`;
    return [el("span", {}, label), fill];
  };
  return el("div", { className: "bars" },
    ...bar("Power", stats.power / 420), ...bar("Grip", stats.grip / 18), ...bar("Lightness", 900 / stats.weight), ...bar("Boost", 0.05 + stats.turbo * 4));
}

// ---------------- Panels ----------------
const panel = $("panel");
const hints = {
  garage: "Click a bay to book a job. Gold bays are ready: click to collect.",
  race: "Press GO the moment the light turns green, then SHIFT while the needle is in the teal band.",
};

function setTab(next) {
  if (race && race.phase !== "done" && next !== "race") endRace();
  tab = next;
  closePopup();
  for (const node of $("tabs").children) {
    if (node.dataset.tab === tab) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  }
  $("stage").hidden = !(tab === "garage" || tab === "race");
  $("hint").textContent = hints[tab] ?? "";
  panel.hidden = tab === "garage";
  if (tab !== "race") { race = null; $("pedals").hidden = true; engineStop(); }
  renderPanel();
}

function renderPanel() {
  panel.replaceChildren();
  if (tab === "cars") renderShowroom();
  else if (tab === "tune") renderTune();
  else if (tab === "race") renderRaceMenu();
  else if (tab === "friends") loadFriends();
  else if (tab === "settings") renderSettings();
}

function renderShowroom() {
  const cards = rules.CARS.map((model) => {
    const owned = save.cars.find((c) => c.model === model.id);
    const car = owned ?? { model: model.id, paint: rules.PAINTS[rules.CARS.indexOf(model)], decal: "none", engine: 0, turbo: 0, tires: 0 };
    let action;
    if (save.activeCar === model.id) action = button("Race car", () => {}, { disabled: true });
    else if (owned) action = button("Make race car", () => act("/api/car/customize", { model: model.id, active: true }, renderPanel));
    else if (save.level < model.level) action = button(`Unlocks at level ${model.level}`, () => {}, { disabled: true });
    else action = button(`Buy for ${coins(model.price)}`, () => act("/api/car/buy", { model: model.id }, () => {
      sfx.buy(); toast(`${model.name} is yours.`); renderPanel();
    }), { className: "primary", disabled: save.coins < model.price });
    return el("article", { className: owned ? "card on" : "card" },
      carThumb(car), el("h3", {}, model.name), el("p", {}, model.blurb), statBars(car), action);
  });
  panel.append(el("h2", {}, `Showroom: ${save.cars.length} of ${rules.CARS.length} collected`), el("div", { className: "grid" }, ...cards));
}

function renderTune() {
  const car = save.cars.find((c) => c.model === tuneModel) ?? save.cars.find((c) => c.model === save.activeCar);
  tuneModel = car.model;
  const model = rules.carModel(car.model);
  const change = (body) => act("/api/car/customize", { model: car.model, ...body }, () => { sfx.wrench(); renderPanel(); });
  const picker = el("div", { className: "row" }, ...save.cars.map((c) =>
    button(rules.carModel(c.model).name, () => { tuneModel = c.model; renderPanel(); }, { className: "pick", "aria-pressed": String(c.model === car.model) })));
  const paints = el("div", { className: "row" }, ...rules.PAINTS.map((paint) => {
    const swatch = button("", () => change({ paint }), { className: "swatch", "aria-pressed": String(car.paint === paint), "aria-label": `Paint ${paint}` });
    swatch.style.background = paint;
    return swatch;
  }));
  const decals = el("div", { className: "row" }, ...rules.DECALS.map((decal) =>
    button(decal, () => change({ decal }), { className: "pick", "aria-pressed": String(car.decal === decal) })));
  const parts = rules.PARTS.map((part) => {
    const level = car[part];
    const cost = rules.upgradeCost(car.model, part, level);
    const label = { engine: "Engine", turbo: "Turbo", tires: "Tires" }[part];
    return el("div", { className: "row" },
      el("span", { className: "grow" }, `${label}  ${"■".repeat(level)}${"□".repeat(rules.MAX_PART - level)}`),
      level >= rules.MAX_PART ? button("Maxed", () => {}, { disabled: true })
        : button(`Upgrade, ${coins(cost)}`, () => act("/api/car/upgrade", { model: car.model, part }, () => { sfx.wrench(); renderPanel(); }), { disabled: save.coins < cost }));
  });
  panel.append(el("h2", {}, "Tune shop"), picker, el("div", { className: "grid" },
    el("article", { className: "card on" }, carThumb(car, 1.5), el("h3", {}, model.name), statBars(car)),
    el("article", { className: "card" }, el("h3", {}, `Paint, ${coins(rules.PAINT_COST)}`), paints, el("h3", {}, `Decal, ${coins(rules.DECAL_COST)}`), decals),
    el("article", { className: "card" }, el("h3", {}, "Performance parts"), ...parts)));
}

function renderRaceMenu() {
  if (race && race.phase !== "done") return;
  const choose = (id, name, car, prize) => el("article", { className: opponentId === id ? "card on" : "card" },
    carThumb(car, 1.2), el("h3", {}, name), el("p", {}, `${rules.carModel(car.model).name}. Win ${coins(prize.coins)} and ${prize.xp} XP.`),
    button("Race", () => startRace(id, name, car), { className: "primary" }));
  const rivals = Object.entries(rules.OPPONENTS).map(([id, o]) =>
    choose(id, o.name, { model: o.car, paint: { rookie: "#4a9b4f", street: "#f2a93b", pro: "#2b2f36" }[id], decal: id === "pro" ? "number" : "stripes", ...o.parts }, o.win));
  const ghosts = friends.filter((f) => f.car).map((f) => choose(f.id, `${f.name}'s ghost`, f.car, rules.FRIEND_WIN));
  const mine = rules.carModel(save.activeCar).name;
  panel.append(el("h2", {}, `Quarter mile in your ${mine}${save.best ? `, best ${save.best.toFixed(3)} s` : ""}`), el("div", { className: "grid" }, ...rivals, ...ghosts));
}

async function fetchFriends() {
  const data = await api("/api/friends");
  friends = data.friends;
  await Promise.all(friends.filter((f) => f.hasGarage).map(async (f) => {
    const { garage } = await api(`/api/friends/${encodeURIComponent(f.id)}/visit`);
    f.garage = garage;
    f.car = garage.cars.find((c) => c.model === garage.activeCar);
  }));
}

async function loadFriends() {
  panel.replaceChildren(el("p", {}, "Calling your friends…"));
  try { await fetchFriends(); } catch (error) { toast(error.message); }
  if (tab !== "friends") return;
  panel.replaceChildren(el("h2", {}, "Friend garages"));
  if (!friends.length) {
    panel.append(el("p", {}, "No friends yet. Add friends in the arcade hub and their garages show up here."));
    return;
  }
  panel.append(el("div", { className: "grid" }, ...friends.map((f, i) => {
    if (!f.hasGarage) return el("article", { className: "card" }, el("h3", {}, `Friend ${i + 1}`), el("p", {}, "Has not opened a garage yet."));
    return el("article", { className: "card" }, carThumb(f.car), el("h3", {}, f.name),
      el("p", {}, `Level ${f.level}, ${f.cars} car${f.cars === 1 ? "" : "s"}`),
      button("Visit garage", () => visit(f)));
  })));
}

function visit(friend) {
  const { garage } = friend;
  const tip = button(friend.tippedToday ? "Tip sent today" : "Send Tune-Up Tip, +25 coins", () =>
    act(`/api/friends/${encodeURIComponent(friend.id)}/visit`, {}, () => {
      sfx.coin(); toast(`${garage.name} gets 25 coins.`); friend.tippedToday = true; visit(friend);
    }), { className: "primary", disabled: friend.tippedToday });
  panel.replaceChildren(
    el("h2", {}, `${garage.name}'s showroom`),
    el("p", {}, `Level ${garage.level}, ${garage.racesWon} race wins${garage.best ? `, best ${garage.best.toFixed(3)} s` : ""}. Look, don't touch.`),
    el("div", { className: "row" }, button("Back to friends", loadFriends), tip),
    el("div", { className: "grid" }, ...garage.cars.map((car) =>
      el("article", { className: car.model === garage.activeCar ? "card on" : "card" }, carThumb(car), el("h3", {}, rules.carModel(car.model).name), statBars(car)))));
}

function renderSettings() {
  const input = el("input", { type: "text", placeholder: "Type RESET", "aria-label": "Type RESET to confirm", autocomplete: "off" });
  const wipe = button("Erase my garage", () => act("/api/reset", { confirm: "RESET" }, () => {
    tuneModel = null; toast("Fresh garage, fresh start."); setTab("garage");
  }), { className: "primary", disabled: true });
  input.addEventListener("input", () => { wipe.disabled = input.value !== "RESET"; });
  panel.append(el("h2", {}, "Reset save"), el("p", {}, "This erases your cars, coins and level for good. Type RESET to unlock the button."),
    el("div", { className: "row" }, input, wipe));
}

// ---------------- Garage scene (2.5D) ----------------
const ORIGIN = { x: 550, y: 150 };
const TILE = 62;
const iso = (tx, ty, z = 0) => [ORIGIN.x + (tx - ty) * TILE * 0.866, ORIGIN.y + (tx + ty) * TILE * 0.5 - z];
const BAYS = [[1.5, 1.6], [4.3, 1.6], [1.5, 4.6], [4.3, 4.6]];
const PARKING = [[7, 1], [7, 2.55], [7, 4.1], [7, 5.65]];
const CREW = ["#2d6cdf", "#c8385a", "#2f9e8f", "#7b4fb5"];
const crew = BAYS.map(([x, y], i) => ({ x: x + 0.2, y: y + 1.1, home: [3 + i * 0.35, 6.4] }));

function box(tx, ty, w, d, h, colour, z = 0) {
  const p = (x, y, up) => iso(x, y, z + up);
  poly(g, [p(tx, ty + d, 0), p(tx + w, ty + d, 0), p(tx + w, ty + d, h), p(tx, ty + d, h)], shade(colour, -0.15), "#1d1f24");
  poly(g, [p(tx + w, ty, 0), p(tx + w, ty + d, 0), p(tx + w, ty + d, h), p(tx + w, ty, h)], shade(colour, -0.35), "#1d1f24");
  poly(g, [p(tx, ty, h), p(tx + w, ty, h), p(tx + w, ty + d, h), p(tx, ty + d, h)], shade(colour, 0.12), "#1d1f24");
}

function toolbox(tx, ty, colour) {
  box(tx, ty, 0.9, 0.5, 44, colour);
  for (const h of [12, 24, 36]) {
    const [ax, ay] = iso(tx + 0.1, ty + 0.5, h);
    const [bx, by] = iso(tx + 0.8, ty + 0.5, h);
    g.strokeStyle = "#e9e4d8"; g.lineWidth = 2;
    g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
  }
}

function tyres(tx, ty) {
  const [x, y] = iso(tx, ty);
  for (let i = 0; i < 3; i += 1) {
    g.fillStyle = "#17181c";
    g.beginPath(); g.ellipse(x, y - i * 11, 24, 13, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#4b505b";
    g.beginPath(); g.ellipse(x, y - i * 11 - 4, 11, 5, 0, 0, Math.PI * 2); g.fill();
  }
}

function drawRoom() {
  g.fillStyle = "#1b1d22";
  g.fillRect(0, 0, W, H);
  const wall = (a, b, colour) => poly(g, [iso(...a), iso(...b), iso(b[0], b[1], 128), iso(a[0], a[1], 128)], colour, "#1d1f24", 2);
  wall([0, 0], [8, 0], "#6e4a3a");
  wall([0, 0], [0, 7], "#5a3d32");
  g.strokeStyle = "rgba(0,0,0,.18)"; g.lineWidth = 1;
  for (let z = 16; z < 128; z += 16) {
    g.beginPath(); g.moveTo(...iso(0, 7, z)); g.lineTo(...iso(0, 0, z)); g.lineTo(...iso(8, 0, z)); g.stroke();
  }
  for (const [x, w] of [[0.6, 1.6], [5.6, 1.6]]) {
    poly(g, [iso(x, 0, 44), iso(x + w, 0, 44), iso(x + w, 0, 102), iso(x, 0, 102)], "#f2c879", "#2b2f36", 4);
    g.beginPath(); g.moveTo(...iso(x + w / 2, 0, 44)); g.lineTo(...iso(x + w / 2, 0, 102)); g.stroke();
  }
  g.save();
  g.translate(...iso(2.6, 0, 62));
  g.transform(0.866, 0.5, 0, 1, 0, 0);
  g.fillStyle = "#1d1f24"; g.fillRect(0, -34, 150, 46);
  g.fillStyle = "#f2a93b"; g.font = `bold 26px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText("TORQUE YARD", 75, -10);
  g.restore();

  for (let x = 0; x < 8; x += 1) {
    for (let y = 0; y < 7; y += 1) {
      const colour = x >= 6 ? ((x + y) % 2 ? "#3a3d44" : "#3f434a") : (x + y) % 2 ? "#8d877b" : "#98917f";
      poly(g, [iso(x, y), iso(x + 1, y), iso(x + 1, y + 1), iso(x, y + 1)], colour, "rgba(0,0,0,.2)");
    }
  }
  g.strokeStyle = "#f4ead5"; g.lineWidth = 3;
  for (let i = 0; i <= 4; i += 1) {
    g.beginPath(); g.moveTo(...iso(6.1, 0.2 + i * 1.55)); g.lineTo(...iso(7.9, 0.2 + i * 1.55)); g.stroke();
  }
}

function bayScreen(i) {
  const [x, y] = BAYS[i];
  return iso(x, y);
}

function drawBay(i) {
  const [x, y] = BAYS[i];
  const open = i < rules.bayCount(save.level);
  const job = save.jobs[i];
  const ready = job && serverNow() >= job.readyAt;
  const pad = [iso(x - 1.1, y - 0.75), iso(x + 1.1, y - 0.75), iso(x + 1.1, y + 0.75), iso(x - 1.1, y + 0.75)];
  poly(g, pad, ready ? "rgba(242,169,59,.55)" : "rgba(29,31,36,.35)", ready ? "#ffd36b" : "#f2a93b", popupBay === i ? 5 : 3);
  const [sx, sy] = bayScreen(i);
  if (!open) {
    label(sx, sy, "Bay opens at level 4", "#f4ead5");
    return;
  }
  const post = (dx) => { box(x + dx, y - 0.85, 0.14, 0.14, 92, "#2f9e8f"); };
  post(-1.15);
  post(1);
  if (job) {
    const lift = job.type === "oil" || job.type === "restore" ? 26 : 6;
    box(x - 0.75, y - 0.12, 1.5, 0.24, 6, "#f2a93b", lift - 6);
    drawCarIso(g, rules.carModel(job.customer.model).shape, job.customer.paint, "none", sx, sy - lift, 1.05);
  } else {
    label(sx, sy, "+ Book a job", "#f4ead5");
  }
}

function label(x, y, text, colour) {
  g.font = `bold 17px ${FONT}`;
  g.textAlign = "center"; g.textBaseline = "middle";
  const w = g.measureText(text).width + 20;
  g.fillStyle = "rgba(29,31,36,.85)";
  g.fillRect(x - w / 2, y - 13, w, 26);
  g.fillStyle = colour;
  g.fillText(text, x, y + 1);
}

function drawProgress(i, t) {
  const job = save.jobs[i];
  if (!job) return;
  const [sx, sy] = bayScreen(i);
  const spec = rules.JOBS[job.type];
  const left = Math.max(0, job.readyAt - serverNow());
  const y = sy - 108;
  if (left === 0) {
    const bounce = reducedMotion ? 0 : Math.abs(Math.sin(t * 4)) * 8;
    g.fillStyle = "#ffd36b"; g.beginPath(); g.arc(sx, y - bounce, 20, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#8a5a12"; g.lineWidth = 3; g.stroke();
    g.fillStyle = "#1d1f24"; g.font = `bold 22px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("$", sx, y - bounce + 1);
    return;
  }
  g.fillStyle = "#1d1f24"; g.fillRect(sx - 62, y - 12, 124, 30);
  g.fillStyle = "#4b505b"; g.fillRect(sx - 56, y + 7, 112, 6);
  g.fillStyle = "#57d1bd"; g.fillRect(sx - 56, y + 7, 112 * (1 - left / (spec.seconds * 1000)), 6);
  g.fillStyle = "#f4ead5"; g.font = `bold 13px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(`${spec.name}  ${Math.ceil(left / 1000)}s`, sx, y - 2);
}

// Render once at the same backing resolution as the main canvas. Keep
// bays and cars separate so a walking mechanic can pass behind them.
function cacheSprite(x, y, width, height, paint) {
  const layer = document.createElement("canvas");
  layer.width = Math.ceil(width * ratio);
  layer.height = Math.ceil(height * ratio);
  const display = g;
  g = layer.getContext("2d");
  g.setTransform(ratio, 0, 0, ratio, -x * ratio, -y * ratio);
  paint();
  g = display;
  return () => g.drawImage(layer, x, y, width, height);
}

function drawWorkshop() {
  drawRoom();
  toolbox(0.15, 0.25, "#c8385a");
  toolbox(2.9, 0.15, "#2d6cdf");
  tyres(0.5, 6.2);
  tyres(5.6, 0.6);
  box(0.15, 3, 0.45, 0.8, 30, "#8a6a3f");
}

let workshop;
let garageSave;
let selectedBay;
let readyMask;
const fixtures = [];
const mechanics = crew.map((person, index) => ({ person, index }));
const byDepth = (a, b) => a.depth - b.depth;

function cacheGarage(ready) {
  garageSave = save;
  selectedBay = popupBay;
  readyMask = ready;
  fixtures.length = 0;
  BAYS.forEach(([x, y], i) => {
    const [sx, sy] = bayScreen(i);
    fixtures.push({ depth: x + y, draw: cacheSprite(sx - 120, sy - 170, 240, 246, () => drawBay(i)) });
  });
  const cars = save.cars.slice().sort((a, b) => Number(b.model === save.activeCar) - Number(a.model === save.activeCar));
  cars.slice(0, PARKING.length).forEach((car, i) => {
    const [px, py] = PARKING[i];
    const [x, y] = iso(px, py);
    const draw = cacheSprite(x - 90, y - 100, 180, 160, () =>
      drawCarIso(g, rules.carModel(car.model).shape, car.paint, car.decal, x, y, 0.9));
    fixtures.push({ depth: px + py, draw });
  });
  fixtures.sort(byDepth);
}

function drawGarage(t, dt) {
  workshop ??= cacheSprite(0, 0, W, H, drawWorkshop);
  workshop();
  const now = serverNow();
  let ready = 0;
  for (let i = 0; i < BAYS.length; i++) {
    if (save.jobs[i] && now >= save.jobs[i].readyAt) ready |= 1 << i;
  }
  if (garageSave !== save || selectedBay !== popupBay || readyMask !== ready) cacheGarage(ready);

  for (const actor of mechanics) {
    const { person: m, index: i } = actor;
    const busy = save.jobs[i] && !(ready & (1 << i));
    const tx = busy ? BAYS[i][0] + 0.2 : m.home[0];
    const ty = busy ? BAYS[i][1] + 0.95 : m.home[1];
    const dist = Math.hypot(tx - m.x, ty - m.y);
    const walk = Math.min(dist, dt * 2.2);
    if (dist > 0.01) { m.x += ((tx - m.x) / dist) * walk; m.y += ((ty - m.y) / dist) * walk; }
    actor.depth = m.x + m.y;
    actor.working = busy && dist < 0.05;
  }
  mechanics.sort(byDepth);
  let cursor = 0;
  for (const { person, index, depth, working } of mechanics) {
    if (index >= rules.bayCount(save.level)) continue;
    while (cursor < fixtures.length && fixtures[cursor].depth <= depth) fixtures[cursor++].draw();
    drawMechanic(g, ...iso(person.x, person.y), t + index, working, CREW[index]);
  }
  while (cursor < fixtures.length) fixtures[cursor++].draw();
  for (let i = 0; i < BAYS.length; i++) drawProgress(i, t);
}

function burst(x, y, text) {
  const overflow = particles.length + (reducedMotion ? 1 : 17) - MAX_PARTICLES;
  if (overflow > 0) particles.splice(0, overflow);
  particles.push({ x, y: y - 40, vx: 0, vy: -50, life: 1.4, text });
  if (reducedMotion) return;
  for (let i = 0; i < 16; i += 1) particles.push({ x, y: y - 60, vx: (Math.random() - 0.5) * 260, vy: -120 - Math.random() * 220, life: 1 });
}

function drawParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.text) {
      g.font = `bold 28px ${FONT}`; g.textAlign = "center"; g.lineWidth = 5;
      g.strokeStyle = "#1d1f24"; g.strokeText(p.text, p.x, p.y);
      g.fillStyle = "#ffd36b"; g.fillText(p.text, p.x, p.y);
    } else {
      p.vy += 620 * dt;
      g.fillStyle = "#f2a93b"; g.beginPath(); g.ellipse(p.x, p.y, 7 * Math.abs(Math.cos(p.life * 9)) + 1, 7, 0, 0, Math.PI * 2); g.fill();
    }
  }
}

// ---------------- Bay popup ----------------
function closePopup() {
  popupBay = null;
  $("popup").hidden = true;
}

function openPopup(i) {
  const popup = $("popup");
  popupBay = i;
  const job = save.jobs[i];
  popup.replaceChildren();
  if (job) {
    popup.append(el("h3", {}, `${rules.JOBS[job.type].name} on a ${rules.carModel(job.customer.model).name}`),
      button("Rush it (1 Token)", () => collect(i, true), { className: "primary", disabled: save.tokens < 1 }));
  } else {
    popup.append(el("h3", {}, `Bay ${i + 1}: book a job`), ...Object.entries(rules.JOBS).map(([id, spec]) =>
      button(spec.name, () => act("/api/job/start", { bay: i, job: id }, () => { sfx.wrench(); closePopup(); }), {})));
    [...popup.querySelectorAll("button")].forEach((node, n) => {
      const spec = Object.values(rules.JOBS)[n];
      node.append(el("small", {}, `${spec.seconds}s · +${spec.coins}`));
    });
  }
  popup.append(button("Close", closePopup));
  const [x, y] = bayScreen(i);
  popup.hidden = false;
  popup.style.left = `${Math.min(74, Math.max(1, (x / W) * 100 - 11))}%`;
  popup.style.top = `${Math.min(40, Math.max(2, (y / H) * 100 - 30))}%`;
}

function collect(i, rush) {
  act("/api/job/collect", { bay: i, rush }, (result) => {
    closePopup();
    sfx.coin();
    burst(...bayScreen(i), `+${result.coins}`);
    if (result.levelUp) { sfx.buy(); toast(`Level ${save.level}! +2 Tokens.`); }
  });
}

canvas.addEventListener("pointerdown", (event) => {
  unlock();
  if (tab !== "garage" || !save) return;
  const rect = canvas.getBoundingClientRect();
  const x = ((event.clientX - rect.left) / rect.width) * W;
  const y = ((event.clientY - rect.top) / rect.height) * H;
  const hit = BAYS.findIndex((_, i) => {
    const [bx, by] = bayScreen(i);
    return Math.abs(x - bx) < 85 && y > by - 130 && y < by + 55;
  });
  if (hit < 0 || hit >= rules.bayCount(save.level)) return closePopup();
  sfx.click();
  const job = save.jobs[hit];
  if (job && serverNow() >= job.readyAt) collect(hit, false);
  else openPopup(hit);
});

// ---------------- Drag race ----------------
function startRace(id, name, car) {
  unlock();
  opponentId = id;
  const mine = save.cars.find((c) => c.model === save.activeCar);
  const rivalStats = rules.carStats(car);
  const rival = rules.OPPONENTS[id];
  const rivalShifts = rival ? rules.driverShifts(rivalStats, rival.shiftAt, rival.lag) : rules.driverShifts(rivalStats, rules.GHOST.shiftAt, rules.GHOST.lag);
  race = {
    id, name, car, mine,
    run: rules.newRun(rules.carStats(mine)),
    rival: rules.newRun(rivalStats), rivalShifts, rivalNext: 0, rivalReaction: rival ? rival.reaction : rules.GHOST.reaction,
    phase: "staging", born: performance.now(), greenAt: performance.now() + 2200 + Math.random() * 1200, lamps: 0,
    launchedAt: null, reaction: 0, falseStart: false, shifts: [], flash: null, result: null,
  };
  panel.replaceChildren();
  $("pedals").hidden = false;
  engineStart();
  $("stage").scrollIntoView({ block: "nearest" });
}

function endRace() {
  race = null;
  $("pedals").hidden = true;
  engineStop();
}

function pressGo() {
  if (!race || race.phase !== "staging" || race.launchedAt !== null || race.falseStart) return;
  const now = performance.now();
  if (now < race.greenAt) {
    race.falseStart = true;
    race.flash = { text: "JUMPED THE LIGHT  +1.0s", until: now + 1600 };
    sfx.error();
    return;
  }
  launch(now);
}

function launch(now) {
  race.reaction = race.falseStart ? 0 : Math.min(3000, Math.round(now - race.greenAt));
  race.launchedAt = now;
  race.phase = "running";
  if (!race.falseStart) race.flash = { text: `Reaction ${(race.reaction / 1000).toFixed(3)}`, until: now + 1100 };
}

function pressShift() {
  if (!race || race.phase !== "running" || race.run.done) return;
  const step = race.run.step;
  if (race.shifts.at(-1) === step) return;
  const quality = rules.shift(race.run);
  if (!quality) return;
  race.shifts.push(step);
  race.flash = { text: { early: "Early shift", perfect: "PERFECT SHIFT", late: "Late shift" }[quality], until: performance.now() + 800 };
  sfx.shift(quality === "perfect");
}

function updateRace(now) {
  if (race.phase === "staging") {
    const lamps = Math.min(3, Math.floor((now - race.born) / 600));
    if (lamps > race.lamps) { race.lamps = lamps; sfx.lamp(); }
    if (now >= race.greenAt && race.lamps < 4) { race.lamps = 4; sfx.green(); }
    if (race.falseStart && now >= race.greenAt) launch(now);
    else if (now >= race.greenAt + 3000) launch(now);
    engineRev(0.2 + Math.random() * 0.08);
  }
  // Fixed steps tied to wall-clock time, so both cars and the server replay agree.
  if (race.launchedAt !== null) {
    const target = Math.floor((now - race.launchedAt) / (rules.STEP * 1000));
    while (!race.run.done && race.run.step < target) rules.stepRun(race.run);
  }
  if (now >= race.greenAt) {
    const target = Math.floor((now - race.greenAt - race.rivalReaction) / (rules.STEP * 1000));
    while (!race.rival.done && race.rival.step < target) {
      while (race.rivalShifts[race.rivalNext] <= race.rival.step) { rules.shift(race.rival); race.rivalNext += 1; }
      rules.stepRun(race.rival);
    }
  }
  if (race.phase === "running") {
    engineRev(race.run.rpm);
    if (race.run.done) finishRace();
  }
}

async function finishRace() {
  const current = race;
  current.phase = "posting";
  engineStop();
  try {
    const { result } = await api("/api/race/finish", { opponent: current.id, reaction: current.reaction, shifts: current.shifts, falseStart: current.falseStart });
    current.result = result;
    result.won ? sfx.win() : sfx.lose();
    if (result.levelUp) toast(`Level ${save.level}! +2 Tokens.`);
  } catch (error) {
    current.error = error.message;
    toast(error.message);
  }
  if (race !== current) return;
  current.phase = "done";
  $("pedals").hidden = true;
  renderPanel();
}

function raceCar(car, scale) {
  const { shape } = rules.carModel(car.model);
  const body = cacheSprite(-64 * scale, -65 * scale, 128 * scale, 74 * scale, () =>
    drawCarSide(g, shape, car.paint, car.decal, 0, 0, scale, null));
  return (x, y, spin) => {
    g.save();
    g.translate(x, y);
    body();
    g.scale(scale, scale);
    drawWheels(g, shape, spin);
    g.restore();
  };
}

const sky = g.createLinearGradient(0, 0, 0, 330);
sky.addColorStop(0, "#2b3358");
sky.addColorStop(1, "#e88a52");
const markers = [[0, 8], [rules.DISTANCE, 40]];

function drawStrip(now) {
  const run = race?.run;
  const camera = run ? Math.min(run.x, rules.DISTANCE + 6) : 0;
  const PPM = 22;
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  for (let i = -1; i < 16; i += 1) {
    const k = i + Math.floor((camera * 4) / 90);
    const h = 60 + ((k * 73) % 110);
    const x = i * 90 - ((camera * 4) % 90);
    g.fillStyle = "#2a2733"; g.fillRect(x, 300 - h, 74, h);
    g.fillStyle = "#f2c879";
    for (let y = 310 - h; y < 290; y += 18) if ((k + y) % 3) g.fillRect(x + 12, y, 8, 8);
  }
  g.fillStyle = "#4a4d55"; g.fillRect(0, 300, W, 250);
  g.fillStyle = "#1d1f24"; g.fillRect(0, 550, W, 130);
  const sx = (m) => 230 + (m - camera) * PPM;
  g.fillStyle = "#f4ead5";
  for (let m = Math.floor((camera - 15) / 8) * 8; m < camera + 45; m += 8) g.fillRect(sx(m), 422, 70, 5);
  g.font = `bold 20px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
  for (let m = 0; m <= rules.DISTANCE; m += 50) {
    g.fillStyle = "#f4ead5"; g.fillRect(sx(m) - 2, 276, 4, 26);
    g.fillText(`${m} m`, sx(m), 266);
  }
  for (const [mark, width] of markers) {
    for (let y = 300; y < 550; y += 10) {
      g.fillStyle = (y / 10) % 2 ? "#f4ead5" : "#1d1f24";
      g.fillRect(sx(mark), y, width / 2, 10);
      g.fillStyle = (y / 10) % 2 ? "#1d1f24" : "#f4ead5";
      g.fillRect(sx(mark) + width / 2, y, width / 2, 10);
    }
  }
  if (!race) {
    drawCarSide(g, rules.carModel(save.activeCar).shape, save.cars.find((c) => c.model === save.activeCar).paint, save.cars.find((c) => c.model === save.activeCar).decal, 300, 520, 2.2);
    label(550, 120, "Pick a rival below to line up", "#f4ead5");
    return;
  }

  race.rivalArt ??= raceCar(race.car, 1.5);
  race.mineArt ??= raceCar(race.mine, 1.8);
  race.rivalArt(sx(race.rival.x) - 60, 390, race.rival.x * 3);
  race.mineArt(sx(run.x) - 66, 515, run.x * 3);
  label(Math.max(90, Math.min(W - 90, sx(race.rival.x) - 60)), 306, race.name, "#f4ead5");
  if (run.boost > 0 && !reducedMotion) {
    poly(g, [[sx(run.x) - 165, 488], [sx(run.x) - 225 - Math.random() * 30, 494], [sx(run.x) - 165, 500]], "#57d1bd");
  }

  // Start tree
  if (race.phase === "staging" || now < race.greenAt + 900) {
    g.fillStyle = "#1d1f24"; g.fillRect(515, 30, 70, 230);
    for (let i = 0; i < 4; i += 1) {
      const lit = i < 3 ? race.lamps > i && race.lamps < 4 : race.lamps === 4;
      g.fillStyle = lit ? (i < 3 ? "#ffb627" : "#43e07a") : "#3a3d44";
      g.beginPath(); g.arc(550, 60 + i * 54, 22, 0, Math.PI * 2); g.fill();
    }
  }
  // Dash: tachometer, gear, speed
  g.fillStyle = "rgba(29,31,36,.92)"; g.fillRect(20, 560, 760, 105);
  const cx = 110;
  const cy = 648;
  const angle = (r) => Math.PI * (1 + r);
  g.lineWidth = 14;
  const arc = (from, to, colour) => { g.strokeStyle = colour; g.beginPath(); g.arc(cx, cy, 68, angle(from), angle(to)); g.stroke(); };
  arc(0, 1, "#4b505b");
  arc(rules.SWEET[0], rules.SWEET[1], "#57d1bd");
  arc(rules.SWEET[1], 1, "#e4572e");
  g.strokeStyle = "#f4ead5"; g.lineWidth = 4;
  g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(angle(run.rpm)) * 66, cy + Math.sin(angle(run.rpm)) * 66); g.stroke();
  g.fillStyle = "#f4ead5"; g.textAlign = "left";
  g.font = `bold 46px ${FONT}`; g.fillText(`GEAR ${run.gear + 1}`, 220, 615);
  g.fillText(`${Math.round(run.v * 3.6)} km/h`, 410, 615);
  g.font = `bold 18px ${FONT}`; g.fillStyle = "#b3ab9a";
  g.fillText(`${Math.max(0, Math.round(rules.DISTANCE - run.x))} m to go`, 220, 650);
  g.textAlign = "center";
  if (run.rpm >= rules.SWEET[0] && run.gear < 4 && race.phase === "running") label(cx + 290, 540, "SHIFT!", "#57d1bd");
  if (race.flash && now < race.flash.until) label(550, 290, race.flash.text, "#ffd36b");

  if (race.phase === "posting") label(550, 180, "Checking the timing slip…", "#f4ead5");
  if (race.phase === "done") {
    g.fillStyle = "rgba(29,31,36,.93)"; g.fillRect(300, 70, 500, 210);
    const r = race.result;
    g.font = `bold 44px ${FONT}`; g.fillStyle = r?.won ? "#ffd36b" : "#f4ead5";
    g.fillText(r ? (r.won ? "YOU WIN" : "BEATEN THIS TIME") : "NO RESULT", 550, 115);
    g.font = `bold 22px ${FONT}`; g.fillStyle = "#f4ead5";
    if (r) {
      g.fillText(`You ${r.playerTime.toFixed(3)} s    ${race.name} ${r.opponentTime.toFixed(3)} s`, 550, 170);
      g.fillText(`+${r.coins} coins   +${r.xp} XP   ${race.shifts.length}/4 shifts`, 550, 215);
      g.fillStyle = "#b3ab9a"; g.fillText("Pick a rival below to run again", 550, 255);
    } else {
      g.fillText(race.error, 550, 180);
    }
  }
}

$("go").addEventListener("pointerdown", (e) => { e.preventDefault(); pressGo(); });
$("shift").addEventListener("pointerdown", (e) => { e.preventDefault(); pressShift(); });
// Keyboard activation of the pedal buttons (pointer input is handled above).
$("go").addEventListener("click", (e) => { if (e.detail === 0) pressGo(); });
$("shift").addEventListener("click", (e) => { if (e.detail === 0) pressShift(); });
addEventListener("keydown", (event) => {
  if (event.key === "Escape") return closePopup();
  if (tab !== "race" || !race || race.phase === "done" || !["Space", "ArrowUp", "Enter"].includes(event.code)) return;
  event.preventDefault();
  if (event.repeat) return;
  if (race.phase === "staging") pressGo();
  else pressShift();
});

// ---------------- Boot ----------------
$("tabs").addEventListener("click", (event) => {
  const next = event.target.dataset.tab;
  if (!next || !save) return;
  unlock();
  sfx.click();
  setTab(next);
  if (next === "race") fetchFriends().then(() => { if (tab === "race" && !race) renderPanel(); }).catch(() => {});
});
$("mute").addEventListener("click", () => {
  const muted = $("mute").getAttribute("aria-pressed") !== "true";
  setMuted(muted);
  $("mute").setAttribute("aria-pressed", String(muted));
  $("mute").textContent = muted ? "Sound off" : "Sound on";
});

const ratio = Math.min(2, window.devicePixelRatio || 1);
canvas.width = W * ratio;
canvas.height = H * ratio;

let last = performance.now();
function frame(now) {
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (save && tab === "garage") {
    drawGarage(now / 1000, dt);
    drawParticles(dt);
  } else if (save && tab === "race") {
    if (race) updateRace(performance.now());
    drawStrip(performance.now());
  }
  requestAnimationFrame(frame);
}

let readyNotified = false;
function notifyHubReady() {
  if (readyNotified || window.parent === window) return;
  const m = location.hostname.match(/^[^.]+\.play\.(.+)$/);
  if (!m) return;
  readyNotified = true;
  const hubOrigin = `${location.protocol}//${m[1]}${location.port ? ":" + location.port : ""}`;
  try { window.parent.postMessage({ type: "fa:ready", slug: location.hostname.split(".")[0] }, hubOrigin); } catch {}
}

async function boot() {
  try {
    await api("/api/state");
    setTab("garage");
  } catch (error) {
    $("hint").textContent = error.message;
  }
  requestAnimationFrame((now) => {
    frame(now);
    notifyHubReady();
  });
}
boot();
