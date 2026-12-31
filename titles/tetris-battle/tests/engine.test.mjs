import assert from "node:assert/strict";
import { test } from "node:test";
import { AiRival, COLS, GARBAGE, Game, GhostRival, ROWS, attackFor } from "../adapter/client/engine.js";

const garbageRow = hole => Array.from({ length: COLS }, (_, x) => (x === hole ? 0 : GARBAGE));

test("7-bag deals every piece once per bag", () => {
  const game = new Game({ seed: 7 });
  const dealt = [game.active.type, ...game.queue.slice(0, 6)];
  assert.equal(new Set(dealt).size, 7);
});

test("hard drop locks, hold swaps once per piece", () => {
  const game = new Game({ seed: 3 });
  const first = game.active.type;
  assert.equal(game.hold(), true);
  assert.equal(game.holdType, first);
  assert.equal(game.hold(), false);
  game.hardDrop();
  assert.equal(game.board.flat().filter(Boolean).length, 4);
  assert.equal(game.hold(), true);
});

test("a four-line clear sends four lines and cancels incoming garbage first", () => {
  const game = new Game({ seed: 1 });
  for (let y = ROWS - 4; y < ROWS; y += 1) game.board[y] = garbageRow(0);
  game.board[ROWS - 5] = [...garbageRow(0).slice(0, 9), 0];
  game.receive(3);
  game.active = { type: "I", r: 0, x: 3, y: 2 };
  game.rotate(-1);
  while (game.move(-1));
  game.hardDrop();
  assert.equal(game.lines, 4);
  assert.equal(game.pendingLines(), 0);
  assert.equal(game.sent, 1);
});

test("T-spin double is detected after a kick-in rotation", () => {
  const game = new Game({ seed: 1 });
  const rows = ["...#......", "###...####", "####.#####"];
  rows.forEach((text, i) => { game.board[ROWS - 3 + i] = [...text].map(c => (c === "#" ? 8 : 0)); });
  game.active = { type: "T", r: 1, x: 3, y: ROWS - 3 };
  assert.equal(game.rotate(1), true);
  assert.equal(game.spinKind(), "full");
  game.hardDrop();
  assert.equal(game.lines, 2);
  assert.equal(game.sent, 4);
});

test("attack table", () => {
  assert.equal(attackFor({ lines: 1, combo: 0 }), 0);
  assert.equal(attackFor({ lines: 4, b2b: true, combo: 0 }), 5);
  assert.equal(attackFor({ lines: 3, spin: "full", combo: 2 }), 7);
});

test("KO clears garbage in the arena; sprint ends instead", () => {
  const arena = new Game({ seed: 2 });
  for (let y = 2; y < ROWS; y += 1) arena.board[y] = garbageRow(9);
  arena.spawn();
  assert.equal(arena.kosTaken, 1);
  assert.equal(arena.over, false);
  assert.ok(!arena.board.some(row => row.includes(GARBAGE)));

  const sprint = new Game({ seed: 2, ko: false });
  for (let y = 0; y < ROWS; y += 1) sprint.board[y] = garbageRow(9);
  sprint.spawn();
  assert.equal(sprint.over, true);
});

test("AI rivals clear lines, and higher ranks play faster", () => {
  const run = rank => {
    const rival = new AiRival(rank, 99);
    for (let t = 0; t < 60_000; t += 16) rival.update(16);
    return rival.game;
  };
  const low = run(1);
  const high = run(20);
  assert.ok(high.pieces > low.pieces * 2);
  assert.ok(high.lines >= 30, `rank 20 cleared ${high.lines}`);
  assert.ok(high.sent > 0);
  assert.equal(high.kosTaken, 0);
});

test("ghost rivals attack on schedule and can be knocked out", () => {
  const blank = "0".repeat(200);
  const ghost = new GhostRival([[100, blank, 4]]);
  ghost.update(200);
  assert.deepEqual(ghost.drain(), [{ type: "attack", lines: 4 }]);
  ghost.receive(19);
  assert.equal(ghost.cells()[1].filter(v => v === GARBAGE).length, 9);
  ghost.receive(1);
  assert.deepEqual(ghost.drain(), [{ type: "ko" }]);
});

test("replay display buffer follows frames, garbage and overflow without rebuilding idle rows", () => {
  const rival = new GhostRival([[100, "0".repeat(190) + "1234567801", 0]]);
  const rows = rival.cells();
  const bottom = rows[19];
  assert.equal(rival.cells(), rows);
  rival.update(100);
  assert.equal(rival.cells()[19], bottom);
  assert.equal(bottom.join(""), "1234567801");
  rival.receive(2);
  assert.equal(rival.cells()[17].join(""), "1234567801");
  assert.deepEqual(bottom, garbageRow(4));
  rival.receive(17);
  assert.ok(rival.cells().every(row => row.every(value => !value)));
  assert.deepEqual(rival.drain(), [{ type: "ko" }]);
});
