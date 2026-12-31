import { DatabaseSync } from "node:sqlite";

export const ENERGY_CAP = 50;
export const MAX_RANK = 20;
export const starsForRank = rank => (rank - 1) * 3;

export const SHOP = {
  energy_refill: { cost: 200, currency: "coins", gives: { energy: 10 } },
  ticket_pack: { cost: 600, currency: "coins", gives: { tickets: 3 } },
  theme_neon: { cost: 800, currency: "coins", theme: "neon" },
  theme_candy: { cost: 1500, currency: "coins", theme: "candy" },
  theme_mono: { cost: 3, currency: "tickets", theme: "mono" },
};

export class GameError extends Error {
  constructor(status, code, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// One synchronous connection, no awaits inside a transaction: all writes serialize.
export class Store {
  #db;
  constructor(filename) {
    const db = new DatabaseSync(filename);
    db.exec("PRAGMA busy_timeout=5000");
    if (db.prepare("PRAGMA journal_mode=WAL").get().journal_mode !== "wal") throw new Error("SQLite WAL required");
    db.exec(`
      CREATE TABLE IF NOT EXISTS players (
        player_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
        coins INTEGER NOT NULL DEFAULT 300, energy INTEGER NOT NULL DEFAULT 20,
        tickets INTEGER NOT NULL DEFAULT 1, stars INTEGER NOT NULL DEFAULT 0,
        rank INTEGER NOT NULL DEFAULT 1, wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0, kos INTEGER NOT NULL DEFAULT 0,
        best_sprint_ms INTEGER, high_score INTEGER NOT NULL DEFAULT 0,
        themes TEXT NOT NULL DEFAULT '["classic"]', theme TEXT NOT NULL DEFAULT 'classic'
      ) STRICT;
      CREATE TABLE IF NOT EXISTS replays (
        player_id TEXT PRIMARY KEY NOT NULL, score INTEGER NOT NULL, frames TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS matches (
        player_id TEXT NOT NULL, match_id TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY (player_id, match_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS grant_receipts (
        grant_id TEXT PRIMARY KEY NOT NULL, request TEXT NOT NULL, result TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, checked INTEGER NOT NULL) STRICT;
    `);
    this.#db = db;
  }

  close() {
    if (this.#db.isOpen) this.#db.close();
  }

  writable() {
    try {
      this.#db.prepare("INSERT OR REPLACE INTO probe VALUES (1, ?)").run(Date.now());
      return Boolean(this.#db.prepare("SELECT checked FROM probe WHERE id = 1").get());
    } catch {
      return false;
    }
  }

  transaction(action) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = action(this.#db);
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #findPlayer;

  #row(playerId) {
    this.#findPlayer ??= this.#db.prepare("SELECT * FROM players WHERE player_id = ?");
    return this.#findPlayer.get(playerId);
  }

  #ensure({ playerId, playerName }) {
    this.#db.prepare(`INSERT INTO players (player_id, name) VALUES (?, ?)
      ON CONFLICT(player_id) DO UPDATE SET name = excluded.name`).run(playerId, playerName);
    return this.#row(playerId);
  }

  #view(row) {
    return {
      playerId: row.player_id, name: row.name, coins: row.coins, energy: row.energy, tickets: row.tickets,
      stars: row.stars, rank: row.rank, wins: row.wins, losses: row.losses, kos: row.kos,
      bestSprintMs: row.best_sprint_ms, highScore: row.high_score,
      themes: JSON.parse(row.themes), theme: row.theme,
    };
  }

  profile(player) {
    const row = this.#row(player.playerId);
    if (row?.name === player.playerName) return this.#view(row);
    return this.transaction(() => this.#view(this.#ensure(player)));
  }

  finish(player, match) {
    return this.transaction(db => {
      const prior = db.prepare("SELECT result FROM matches WHERE player_id = ? AND match_id = ?")
        .get(player.playerId, match.matchId);
      const row = this.#ensure(player);
      if (prior) return { ...JSON.parse(prior.result), duplicate: true, profile: this.#view(row) };

      const reward = { coins: 0, stars: 0, energy: 0, won: false };
      if (match.mode === "arena") {
        if (!match.ghost && match.rival > row.rank) throw new GameError(400, "RIVAL_LOCKED");
        const charged = row.energy > 0;
        reward.won = match.kos > match.kosTaken || (match.kos === match.kosTaken && match.sent > match.received);
        const coins = 30 + match.kos * 40 + match.sent * 2 + (reward.won ? 100 : 0);
        reward.coins = charged ? coins : Math.floor(coins / 2);
        const energy = Math.min(ENERGY_CAP, row.energy - (charged ? 1 : 0) + Math.min(match.kos, 3));
        reward.energy = energy - row.energy;
        let { rank, stars } = row;
        // Stars only come from beating the newest unlocked rival, never from ghosts.
        if (charged && reward.won && !match.ghost && match.rival === rank) {
          reward.stars = match.kos - match.kosTaken >= 2 ? 2 : 1;
          stars += reward.stars;
          while (rank < MAX_RANK && stars >= starsForRank(rank + 1)) rank += 1;
        }
        db.prepare(`UPDATE players SET coins = MIN(100000000, coins + ?), energy = ?, stars = ?, rank = ?,
          wins = wins + ?, losses = losses + ?, kos = kos + ?, high_score = MAX(high_score, ?)
          WHERE player_id = ?`).run(reward.coins, energy, stars, rank, reward.won ? 1 : 0, reward.won ? 0 : 1,
          match.kos, match.score, player.playerId);
        if (match.frames.length) {
          db.prepare(`INSERT INTO replays VALUES (?, ?, ?) ON CONFLICT(player_id) DO UPDATE
            SET score = excluded.score, frames = excluded.frames WHERE excluded.score >= replays.score`)
            .run(player.playerId, match.score, JSON.stringify(match.frames));
        }
      } else {
        const completed = match.lines >= 40;
        reward.won = completed;
        reward.coins = completed ? 120 : 0;
        db.prepare(`UPDATE players SET coins = MIN(100000000, coins + ?), high_score = MAX(high_score, ?),
          best_sprint_ms = CASE WHEN ? THEN MIN(COALESCE(best_sprint_ms, ?), ?) ELSE best_sprint_ms END
          WHERE player_id = ?`).run(reward.coins, match.score, completed ? 1 : 0,
          match.durationMs, match.durationMs, player.playerId);
      }
      db.prepare("INSERT INTO matches VALUES (?, ?, ?)").run(player.playerId, match.matchId, JSON.stringify(reward));
      return { ...reward, duplicate: false, profile: this.#view(this.#row(player.playerId)) };
    });
  }

  // Buying an owned theme again equips it for free.
  buy(player, itemId) {
    const item = Object.hasOwn(SHOP, itemId) ? SHOP[itemId] : null;
    if (!item && itemId !== "theme_classic") throw new GameError(400, "UNKNOWN_ITEM");
    return this.transaction(db => {
      const row = this.#ensure(player);
      const themes = JSON.parse(row.themes);
      const theme = itemId === "theme_classic" ? "classic" : item.theme;
      const owned = theme && themes.includes(theme);
      if (!owned) {
        if (row[item.currency] < item.cost) throw new GameError(409, "INSUFFICIENT_FUNDS");
        const gives = item.gives ?? {};
        if (gives.energy && row.energy + gives.energy > ENERGY_CAP) throw new GameError(409, "ENERGY_FULL");
        if (theme) themes.push(theme);
        db.prepare(`UPDATE players SET coins = coins - ?, tickets = tickets - ? + ?, energy = energy + ?
          WHERE player_id = ?`).run(item.currency === "coins" ? item.cost : 0,
          item.currency === "tickets" ? item.cost : 0, gives.tickets ?? 0, gives.energy ?? 0, player.playerId);
      }
      if (theme) {
        db.prepare("UPDATE players SET themes = ?, theme = ? WHERE player_id = ?")
          .run(JSON.stringify(themes), theme, player.playerId);
      }
      return this.#view(this.#row(player.playerId));
    });
  }

  leaderboard(player) {
    this.profile(player);
    const ids = [...new Set([player.playerId, ...player.friendIds])];
    const rows = this.#db.prepare(`SELECT p.*, r.player_id IS NOT NULL AS has_ghost FROM players p
      LEFT JOIN replays r USING (player_id)
      WHERE p.player_id IN (SELECT value FROM json_each(?))
      ORDER BY p.rank DESC, p.stars DESC, p.kos DESC, p.high_score DESC`).all(JSON.stringify(ids));
    return rows.map(row => ({
      playerId: row.player_id, name: row.name, rank: row.rank, stars: row.stars, wins: row.wins,
      kos: row.kos, bestSprintMs: row.best_sprint_ms, highScore: row.high_score,
      hasGhost: Boolean(row.has_ghost), self: row.player_id === player.playerId,
    }));
  }

  ghost(player, friendId) {
    if (friendId !== player.playerId && !player.friendIds.includes(friendId)) throw new GameError(404, "GHOST_NOT_FOUND");
    const row = this.#db.prepare(`SELECT p.name, r.frames FROM replays r JOIN players p USING (player_id)
      WHERE r.player_id = ?`).get(friendId);
    if (!row) throw new GameError(404, "GHOST_NOT_FOUND");
    return { name: row.name, frames: JSON.parse(row.frames) };
  }

  reset(playerId) {
    this.transaction(db => {
      db.prepare("DELETE FROM players WHERE player_id = ?").run(playerId);
      db.prepare("DELETE FROM replays WHERE player_id = ?").run(playerId);
      // Match and grant receipts stay so a replayed request cannot credit twice.
    });
  }
}
