// Pure game rules: no DOM, so node --test can drive them.
export const COLS = 10;
export const ROWS = 24;
export const HIDDEN = 4;
export const GARBAGE = 8;
export const TYPES = "IOTSZJL";
export const MATCH_MS = 120_000;

const BASE = {
  I: ["....", "####", "....", "...."], O: ["##", "##"], T: [".#.", "###", "..."],
  S: [".##", "##.", "..."], Z: ["##.", ".##", "..."], J: ["#..", "###", "..."], L: ["..#", "###", "..."],
};
export const SHAPES = Object.fromEntries(Object.entries(BASE).map(([type, rows]) => {
  const size = rows.length;
  let cells = rows.flatMap((row, y) => [...row].flatMap((c, x) => (c === "#" ? [[x, y]] : [])));
  const states = [];
  for (let r = 0; r < 4; r += 1) {
    states.push(cells);
    cells = cells.map(([x, y]) => [size - 1 - y, x]);
  }
  return [type, states];
}));

// Super Rotation System wall kicks, written with y pointing up.
const kicks = text => text.split(" ").map(pair => pair.split(",").map(Number));
const JLSTZ = {
  "01": "0,0 -1,0 -1,1 0,-2 -1,-2", "10": "0,0 1,0 1,-1 0,2 1,2",
  "12": "0,0 1,0 1,-1 0,2 1,2", "21": "0,0 -1,0 -1,1 0,-2 -1,-2",
  "23": "0,0 1,0 1,1 0,-2 1,-2", "32": "0,0 -1,0 -1,-1 0,2 -1,2",
  "30": "0,0 -1,0 -1,-1 0,2 -1,2", "03": "0,0 1,0 1,1 0,-2 1,-2",
};
const IKICK = {
  "01": "0,0 -2,0 1,0 -2,-1 1,2", "10": "0,0 2,0 -1,0 2,1 -1,-2",
  "12": "0,0 -1,0 2,0 -1,2 2,-1", "21": "0,0 1,0 -2,0 1,-2 -2,1",
  "23": "0,0 2,0 -1,0 2,1 -1,-2", "32": "0,0 -2,0 1,0 -2,-1 1,2",
  "30": "0,0 1,0 -2,0 1,-2 -2,1", "03": "0,0 -1,0 2,0 -1,2 2,-1",
};

export function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const emptyRow = () => Array(COLS).fill(0);
const emptyBoard = () => Array.from({ length: ROWS }, emptyRow);

const NO_EVENTS = Object.freeze([]);

export function fits(board, type, r, x, y) {
  const cells = SHAPES[type][r];
  for (let i = 0; i < cells.length; i++) {
    const px = x + cells[i][0];
    const py = y + cells[i][1];
    if (px < 0 || px >= COLS || py < 0 || py >= ROWS || board[py][px]) return false;
  }
  return true;
}

export function attackFor({ lines, spin, b2b, combo, perfect }) {
  if (!lines) return 0;
  let attack = spin === "full" ? lines * 2 : spin === "mini" ? lines - 1 : [0, 0, 1, 2, 4][lines];
  if (b2b) attack += 1;
  attack += [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5][Math.min(combo, 11)];
  return attack + (perfect ? 6 : 0);
}

export class Game {
  constructor({ seed = 1, ko = true } = {}) {
    this.rng = makeRng(seed);
    this.koMode = ko;
    this.board = emptyBoard();
    this.revision = 0;
    this.queue = [];
    this.holdType = null;
    this.holdUsed = false;
    this.events = [];
    this.pending = [];
    this.gravityMs = 800;
    this.time = 0;
    this.lines = 0;
    this.sent = 0;
    this.received = 0;
    this.score = 0;
    this.kosTaken = 0;
    this.combo = -1;
    this.b2bReady = false;
    this.pieces = 0;
    this.over = false;
    this.refill();
    this.spawn();
  }

  refill() {
    while (this.queue.length < 7) {
      const bag = [...TYPES];
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(this.rng() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      this.queue.push(...bag);
    }
  }

  spawn(type) {
    const next = type ?? this.queue.shift();
    this.refill();
    this.active = { type: next, r: 0, x: next === "O" ? 4 : 3, y: HIDDEN - 2 };
    this.fallMs = 0;
    this.lockMs = 0;
    this.lockResets = 0;
    this.lastKick = -1;
    this.pieces += 1;
    if (!fits(this.board, next, 0, this.active.x, this.active.y)) return this.topOut();
    if (!this.grounded()) this.active.y += 1;
  }

  grounded() {
    const { type, r, x, y } = this.active;
    return !fits(this.board, type, r, x, y + 1);
  }

  ghostY() {
    const { type, r, x } = this.active;
    let { y } = this.active;
    while (fits(this.board, type, r, x, y + 1)) y += 1;
    return y;
  }

  // Lock delay restarts on a successful shift or turn, at most 15 times per piece.
  touched() {
    if (this.lockMs && this.lockResets < 15) {
      this.lockMs = 0;
      this.lockResets += 1;
    }
  }

  move(dx) {
    if (this.over) return false;
    const { type, r, x, y } = this.active;
    if (!fits(this.board, type, r, x + dx, y)) return false;
    this.active.x += dx;
    this.lastKick = -1;
    this.touched();
    return true;
  }

  rotate(dir) {
    if (this.over || this.active.type === "O") return false;
    const { type, r, x, y } = this.active;
    const to = (r + dir + 4) % 4;
    const table = (type === "I" ? IKICK : JLSTZ)[`${r}${to}`];
    for (const [index, [dx, dy]] of kicks(table).entries()) {
      if (!fits(this.board, type, to, x + dx, y - dy)) continue;
      Object.assign(this.active, { r: to, x: x + dx, y: y - dy });
      this.lastKick = index;
      this.touched();
      return true;
    }
    return false;
  }

  softDrop() {
    if (this.over || this.grounded()) return false;
    this.active.y += 1;
    this.lastKick = -1;
    this.score += 1;
    this.fallMs = 0;
    return true;
  }

  hardDrop() {
    if (this.over) return;
    const y = this.ghostY();
    const distance = y - this.active.y;
    if (distance) this.lastKick = -1;
    this.score += distance * 2;
    this.active.y = y;
    this.events.push({ type: "drop" });
    this.lock();
  }

  hold() {
    if (this.over || this.holdUsed) return false;
    const previous = this.holdType;
    this.holdType = this.active.type;
    this.holdUsed = true;
    this.events.push({ type: "hold" });
    this.spawn(previous ?? undefined);
    return true;
  }

  spinKind() {
    const { type, r, x, y } = this.active;
    if (type !== "T" || this.lastKick < 0) return null;
    const filled = ([cx, cy]) => {
      const px = x + cx;
      const py = y + cy;
      return px < 0 || px >= COLS || py >= ROWS || py < 0 || Boolean(this.board[py][px]);
    };
    const corners = [[0, 0], [2, 0], [2, 2], [0, 2]];
    if (corners.filter(filled).length < 3) return null;
    const front = [corners[r], corners[(r + 1) % 4]].filter(filled).length;
    return front === 2 || this.lastKick === 4 ? "full" : "mini";
  }

  lock() {
    this.revision += 1;
    const { type, r, x, y } = this.active;
    const spin = this.spinKind();
    let hidden = true;
    for (const [cx, cy] of SHAPES[type][r]) {
      this.board[y + cy][x + cx] = TYPES.indexOf(type) + 1;
      if (y + cy >= HIDDEN) hidden = false;
    }
    this.holdUsed = false;

    const full = [];
    for (let i = 0; i < ROWS; i++) if (this.board[i].every(Boolean)) full.push(i);
    let attack = 0;
    if (full.length) {
      this.board = this.board.filter((_, i) => !full.includes(i));
      while (this.board.length < ROWS) this.board.unshift(emptyRow());
      this.combo += 1;
      const hard = full.length === 4 || Boolean(spin);
      const b2b = hard && this.b2bReady;
      this.b2bReady = hard;
      const perfect = this.board.every(row => row.every(c => !c));
      attack = attackFor({ lines: full.length, spin, b2b, combo: this.combo, perfect });
      this.lines += full.length;
      this.score += ([0, 100, 300, 500, 800][full.length] + (spin ? 400 : 0) + (b2b ? 200 : 0) + this.combo * 50);
      this.events.push({ type: "clear", lines: full.length, rows: full, spin, b2b, combo: this.combo, perfect });
      // Outgoing attack cancels waiting garbage before anything is sent.
      while (attack && this.pending.length) {
        const cancelled = Math.min(attack, this.pending[0].lines);
        attack -= cancelled;
        this.pending[0].lines -= cancelled;
        if (!this.pending[0].lines) this.pending.shift();
      }
      if (attack) {
        this.sent += attack;
        this.events.push({ type: "attack", lines: attack });
      }
    } else {
      this.combo = -1;
    }
    this.events.push({ type: "lock", attack });

    if (hidden && !full.length) return this.topOut();
    if (!full.length && !this.insertGarbage()) return this.topOut();
    this.spawn();
  }

  receive(lines) {
    if (this.over || lines <= 0) return;
    this.received += lines;
    this.pending.push({ lines, at: this.time + 500, hole: Math.floor(this.rng() * COLS) });
  }

  pendingLines() {
    return this.pending.reduce((sum, batch) => sum + batch.lines, 0);
  }

  insertGarbage() {
    let budget = 8;
    while (budget && this.pending.length && this.pending[0].at <= this.time) {
      const batch = this.pending[0];
      const count = Math.min(budget, batch.lines);
      for (let i = 0; i < count; i += 1) {
        if (this.board.shift().some(Boolean)) return false;
        const row = Array(COLS).fill(GARBAGE);
        row[batch.hole] = 0;
        this.board.push(row);
      }
      budget -= count;
      batch.lines -= count;
      if (!batch.lines) this.pending.shift();
    }
    return true;
  }

  topOut() {
    this.revision += 1;
    if (!this.koMode) {
      this.over = true;
      this.events.push({ type: "over" });
      return;
    }
    this.kosTaken += 1;
    this.events.push({ type: "ko" });
    this.pending = [];
    this.combo = -1;
    this.board = this.board.filter(row => !row.includes(GARBAGE));
    while (this.board.length < ROWS) this.board.unshift(emptyRow());
    if (this.board.slice(0, HIDDEN + 10).some(row => row.some(Boolean))) this.board = emptyBoard();
    this.spawn();
  }

  update(dt) {
    if (this.over) return;
    this.time += dt;
    if (this.grounded()) {
      this.lockMs += dt;
      if (this.lockMs >= 500 || this.lockResets >= 15) this.lock();
      return;
    }
    this.fallMs += dt;
    while (this.fallMs >= this.gravityMs && !this.grounded()) {
      this.fallMs -= this.gravityMs;
      this.active.y += 1;
      this.lastKick = -1;
    }
  }

  drain() {
    return this.events.length ? this.events.splice(0) : NO_EVENTS;
  }

  visibleString() {
    return this.board.slice(HIDDEN).map(row => row.join("")).join("");
  }
}

// Placement heuristic: fewer holes, lower and flatter stacks, reward clears.
export function scorePlacement(board, type, r, x, saveWell) {
  let y = HIDDEN - 2;
  if (!fits(board, type, r, x, y)) return -Infinity;
  while (fits(board, type, r, x, y + 1)) y += 1;
  let grid = board.map(row => row.slice());
  for (const [cx, cy] of SHAPES[type][r]) grid[y + cy][x + cx] = 1;
  const before = grid.length;
  grid = grid.filter(row => !row.every(Boolean));
  const cleared = before - grid.length;
  while (grid.length < ROWS) grid.unshift(emptyRow());
  let holes = 0;
  const heights = [];
  for (let col = 0; col < COLS; col += 1) {
    let top = ROWS;
    for (let row = 0; row < ROWS; row += 1) {
      if (grid[row][col]) top = Math.min(top, row);
      else if (row > top) holes += 1;
    }
    heights.push(ROWS - top);
  }
  const used = saveWell ? heights.slice(0, -1) : heights;
  const total = heights.reduce((a, b) => a + b, 0);
  const bumps = used.slice(1).reduce((sum, h, i) => sum + Math.abs(h - used[i]), 0);
  let value = -0.51 * total - 3.6 * holes - 0.18 * bumps + 0.76 * cleared;
  // Strong rivals keep the right column open while low, then cash it in for four lines.
  if (saveWell && Math.max(...heights) < 9 && !holes) value += cleared === 4 ? 12 : -cleared * 2 - heights[COLS - 1] * 1.2;
  return value;
}

export class AiRival {
  constructor(rank, seed) {
    this.rank = rank;
    this.game = new Game({ seed });
    this.game.gravityMs = 1000;
    this.rng = makeRng(seed ^ 0x5f3759df);
    const skill = (rank - 1) / 19;
    this.pieceMs = 2200 - 1750 * skill;
    this.mistake = 0.35 * (1 - skill) ** 2;
    this.saveWell = rank >= 9;
    this.plan = null;
    this.wait = 0;
  }

  choose() {
    const { board, active } = this.game;
    const options = [];
    for (let r = 0; r < (active.type === "O" ? 1 : 4); r += 1) {
      for (let x = -2; x < COLS; x += 1) {
        const value = scorePlacement(board, active.type, r, x, this.saveWell);
        if (value > -Infinity) options.push({ r, x, value });
      }
    }
    options.sort((a, b) => b.value - a.value);
    const pick = this.rng() < this.mistake ? Math.floor(this.rng() * Math.min(8, options.length)) : 0;
    return { ...options[pick], piece: this.game.pieces, steps: 0 };
  }

  update(dt) {
    const game = this.game;
    game.update(dt);
    if (game.over) return;
    if (this.plan?.piece !== game.pieces) {
      this.plan = this.choose();
      this.wait = 0;
    }
    this.wait += dt;
    const tick = this.pieceMs / 7;
    while (this.wait >= tick && this.plan.piece === game.pieces) {
      this.wait -= tick;
      const { r, x } = this.plan;
      this.plan.steps += 1;
      if (this.plan.steps > 14) game.hardDrop();
      else if (r !== undefined && game.active.r !== r) game.rotate(r === 3 ? -1 : 1);
      else if (x !== undefined && game.active.x !== x && game.move(Math.sign(x - game.active.x))) continue;
      else if (this.plan.steps >= 6) game.hardDrop();
    }
  }

  receive(lines) { this.game.receive(lines); }
  drain() { return this.game.drain(); }
  cells() { return this.game.board.slice(HIDDEN); }
}

// A Friend's recorded boards. Your attack stacks under the recording until it overflows.
export class GhostRival {
  constructor(frames) {
    this.frames = frames;
    this.index = 0;
    this.time = 0;
    this.board = "0".repeat(200);
    this.garbage = 0;
    this.events = [];
  }

  height() {
    const first = this.board.search(/[1-8]/);
    return first < 0 ? 0 : 20 - Math.floor(first / COLS);
  }

  overflow() {
    if (this.height() + this.garbage < 20) return;
    this.garbage = 0;
    this.board = "0".repeat(200);
    this.events.push({ type: "ko" });
  }

  update(dt) {
    this.time += dt;
    while (this.index < this.frames.length && this.frames[this.index][0] <= this.time) {
      const [, board, attack] = this.frames[this.index];
      this.index += 1;
      this.board = board;
      const cancelled = Math.min(attack, this.garbage);
      this.garbage -= cancelled;
      if (attack > cancelled) this.events.push({ type: "attack", lines: attack - cancelled });
      this.overflow();
    }
  }

  receive(lines) {
    this.garbage += lines;
    this.overflow();
  }

  drain() { return this.events.length ? this.events.splice(0) : NO_EVENTS; }

  cells() {
    // Reuse the display buffer. The recording only advances on lock events.
    if (this.lastBoard === this.board && this.lastGarbage === this.garbage) return this.rows;
    this.lastBoard = this.board;
    this.lastGarbage = this.garbage;
    this.rows ??= Array.from({ length: 20 }, emptyRow);
    for (let y = 0; y < 20; y++) {
      const offset = (y + this.garbage) * COLS;
      for (let x = 0; x < COLS; x++) {
        this.rows[y][x] = offset < this.board.length ? this.board.charCodeAt(offset + x) - 48 : x === 4 ? 0 : GARBAGE;
      }
    }
    return this.rows;
  }
}
