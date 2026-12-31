// Loopback-only adapter harness for Node 26. The native controllers and WS
// transport live in the Bun service. This store only exercises their boundary.
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAdapter } from "./adapter/arcade.mjs";

function store(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS players (
      userid INTEGER PRIMARY KEY, player TEXT NOT NULL UNIQUE, yard TEXT
    );
    CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY COLLATE NOCASE, receipt TEXT NOT NULL);
  `);
  const read = sql.prepare("SELECT userid, yard FROM players WHERE player = ?");
  const write = sql.prepare("UPDATE players SET yard = ? WHERE player = ?");
  let pending = Promise.resolve();
  async function transaction(id, run) {
    const key = id.playerId;
    const get = () => {
      const row = read.get(key);
      return row && { userid: row.userid, save: JSON.parse(row.yard) };
    };
    sql.exec("BEGIN IMMEDIATE");
    try {
      const value = await run({
        player(create) {
          if (create) sql.prepare("INSERT OR IGNORE INTO players(player) VALUES (?)").run(key);
          return get();
        },
        friends: ids => ids.map(id => read.get(id)?.userid).filter(Boolean),
        closeChat() {},
        reset: () => write.run(null, key),
        byBaseId: baseid => baseid === get()?.save?.baseid ? get().save : undefined,
        bySaveId: saveid => saveid === get()?.save?.basesaveid ? get().save : undefined,
        receipt: grantId => JSON.parse(sql.prepare("SELECT receipt FROM grants WHERE id = ?").get(grantId)?.receipt ?? "null"),
        lockMainYard() {
          const user = get();
          const save = user?.save;
          return save?.type === "main" && save.userid === user.userid && save.saveuserid === user.userid
            ? save : undefined;
        },
        credit(save, resource, value) {
          if (resource === "shiny") save.credits = value;
          else save.resources[resource] = value;
          write.run(JSON.stringify(save), key);
        },
        setLevel(save, level, points) {
          save.level = level;
          save.points = points;
          write.run(JSON.stringify(save), key);
        },
        record: (grantId, receipt) => sql.prepare("INSERT INTO grants VALUES (?, ?)").run(grantId, JSON.stringify(receipt)),
      });
      sql.exec("COMMIT");
      return value;
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    checkName: "sqlite",
    ping: () => sql.prepare("SELECT 1").get(),
    transaction(id, run) {
      // SQLite has one writer. Queue asynchronous callbacks on this connection.
      const result = pending.then(() => transaction(id, run));
      pending = result.catch(() => {});
      return result;
    },
    load(ctx) {
      const { userid, save } = ctx.authUser;
      if (save) return save;
      const yard = {
        type: "main", userid, saveuserid: userid, baseid: String(userid + 999), basesaveid: userid,
        credits: 1500, shiny_locked: false, buildingdata: {}, tutorialstage: 0,
        level: 1, points: "0", basevalue: "0",
        resources: { r1: 0, r2: 0, r3: 0, r4: 0, r1max: 10000, r2max: 10000, r3max: 10000, r4max: 10000 },
      };
      write.run(JSON.stringify(yard), ctx.state.identity.playerId);
      return yard;
    },
  };
}

export function localServer(env, sql) {
  const db = store(sql);
  const keys = new Map();
  const adapter = createAdapter(db, {
    checkName: "memory",
    ping: () => "PONG",
    get(key) {
      const entry = keys.get(key);
      if (entry?.expires > Date.now()) return entry.value;
      keys.delete(key);
    },
    setex: (key, ttl, value) => keys.set(key, { value, expires: Date.now() + ttl * 1000 }),
    del: key => keys.delete(key),
  }, env);

  return createServer(async (req, res) => {
    const url = new URL(req.url, env.BASE_URL);
    const ctx = {
      headers: req.headers, path: url.pathname, query: Object.fromEntries(url.searchParams),
      method: req.method, state: {}, request: {}, status: 200,
      set: (k, v) => res.setHeader(k, v),
      is: type => req.headers["content-type"]?.split(";")[0] === type,
      redirect: target => { res.setHeader("Location", target); ctx.status = 302; },
    };
    try {
      await adapter.gate(ctx, async () => {
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          if ((length += chunk.length) > 65536) throw Object.assign(new Error(), { status: 413 });
          chunks.push(chunk);
        }
        try {
          ctx.request.body = length ? JSON.parse(Buffer.concat(chunks)) : {};
        } catch {
          throw Object.assign(new Error(), { status: 400 });
        }
        await adapter.bind(ctx, () => {
          if (ctx.method === "POST" && ctx.path === "/base/load" &&
              ctx.request.body.baseid === "0" && ctx.request.body.type === "build") {
            ctx.body = { error: 0, ...db.load(ctx) };
          } else if (ctx.method === "POST" && ctx.path === "/api/v1/player/getinfo") {
            ctx.body = { error: 0, userId: ctx.authUser.userid, token: ctx.state.gameToken };
          } else {
            ctx.status = 404;
          }
        });
      });
    } catch (err) {
      ctx.status = err.status ?? 500;
    }
    res.writeHead(ctx.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(ctx.body ?? {}));
  });
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 5054);
  const origin = "http://127.0.0.1:" + port;
  if (!process.env.FA_GATEWAY_HMAC_SECRET) throw new Error("Set FA_GATEWAY_HMAC_SECRET to the local gateway secret.");
  const sql = new DatabaseSync(process.env.FA_BYM_LOCAL_DB || join(tmpdir(), "fa-bym-local.sqlite"));
  const server = localServer({
    FA_GATEWAY_HMAC_SECRET: process.env.FA_GATEWAY_HMAC_SECRET,
    SECRET_KEY: process.env.FA_BYM_JWT_SECRET || randomBytes(32).toString("hex"),
    BASE_URL: process.env.BASE_URL || origin,
    FA_ASSET_CDN_BASE_URL: process.env.FA_ASSET_CDN_BASE_URL || "https://assets.invalid",
  }, sql);
  server.listen(port, "127.0.0.1", () => console.log("BYM adapter test store listening on " + origin));
}
