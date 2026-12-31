import { LockMode } from "@mikro-orm/core";
import { User } from "../database/models/user.model.js";
import { Save } from "../database/models/save.model.js";
import { Denied, emailFor } from "./session.mjs";
import { clients } from "../chat/chatState.js";

export async function bootstrap(orm) {
  const em = orm.em.fork();
  const [row] = await em.execute("select to_regclass('bym.save') as relation");
  if (!row.relation) await orm.schema.create();
  await orm.migrator.up();
  // Receipts deliberately outlive resets and never cascade with a deleted yard.
  await em.execute(`create table if not exists bym.fa_grant_receipt (
    grant_id uuid primary key,
    receipt jsonb not null,
    applied_at timestamptz not null default now()
  )`);
}

export function database(postgres, redis) {
  return {
    ping: () => postgres.orm.em.fork().execute("select 1"),
    transaction: (id, run) => postgres.em.transactional(async em => {
      // Serialize first launch, native writes and reset across requests and processes.
      await em.execute("select pg_advisory_xact_lock(hashtextextended(?, 0))", [id.playerId]);
      const email = emailFor(id.playerId);
      const lock = { lockMode: LockMode.PESSIMISTIC_WRITE };
      const attackKey = row => "fa:attack:" + row.basesaveid;
      const attackValue = row => JSON.stringify([id.playerId, id.sessionId, row.attackid, row.saveuserid]);

      return run({
        async receipt(grantId) {
          // Different Players can contend for a single idempotency key.
          await em.execute("select pg_advisory_xact_lock(hashtextextended(?, 1))", [grantId.toLowerCase()]);
          const [row] = await em.execute("select receipt from bym.fa_grant_receipt where grant_id = ?", [grantId]);
          return row?.receipt;
        },
        async lockMainYard() {
          const [row] = await em.execute(`
            select s.userid, s.basesaveid, s.credits, s.resources, s.buildingdata,
                   s.level, s.points, s.basevalue, u.shiny_locked
            from bym."user" u join bym.save s on s.basesaveid = u.save_basesaveid
            where u.email = ? and s.type = 'main' and s.userid = u.userid and s.saveuserid = u.userid
            for update of u, s`, [email]);
          return row;
        },
        async credit(save, key, balance) {
          // Update exactly one scalar, preserving unrelated JSONB values without
          // parsing and re-serializing them through JavaScript numbers.
          if (key === "shiny") {
            await em.execute("update bym.save set credits = ? where basesaveid = ?", [balance, save.basesaveid]);
          } else {
            await em.execute(`update bym.save
              set resources = jsonb_set(resources, array[?]::text[], to_jsonb(?::integer), false)
              where basesaveid = ?`, [key, balance, save.basesaveid]);
          }
        },
        async setLevel(save, level, points) {
          await em.execute("update bym.save set level = ?, points = ? where basesaveid = ?",
            [level, points, save.basesaveid]);
        },
        async record(grantId, receipt) {
          await em.execute("insert into bym.fa_grant_receipt (grant_id, receipt) values (?, ?::jsonb)",
            [grantId, JSON.stringify(receipt)]);
        },
        async player(create) {
          // Launch only needs account status and id. Leave the potentially
          // large JSONB save unloaded until a gameplay request needs it.
          let user = await em.findOne(User, { email }, create ? {} : { populate: ["save"] });
          if (!user && create) {
            user = em.create(User, {
              username: id.playerName, email, password: "!", radio_news_alerts: false,
            });
            em.persist(user);
            await em.flush();
          }
          return user;
        },
        closeChat: userid => clients.get(userid)?.ws.close(1008),
        async friends(ids) {
          if (!ids.length) return [];
          const users = await em.find(User, { email: { $in: ids.map(emailFor) }, banned: false },
            { fields: ["userid"] });
          return users.map(user => user.userid);
        },
        async byBaseId(baseid) {
          if (typeof baseid !== "string" || !baseid) throw new Denied();
          const rows = await em.find(Save, { baseid }, { ...lock, limit: 2 });
          if (rows.length > 1) throw new Denied();
          return rows[0];
        },
        bySaveId: basesaveid => em.findOne(Save, { basesaveid }, lock),
        async bindAttack(row, response) {
          if (!row.attackid || response.basesaveid !== row.basesaveid ||
              response.attackid !== row.attackid) throw new Denied();
          await redis.setex(attackKey(row), 420, attackValue(row));
        },
        async attackAllowed(row) {
          return row.attackid !== 0 && await redis.get(attackKey(row)) === attackValue(row);
        },
        async reset(user) {
          const userid = user.userid;
          clients.get(userid)?.ws.close(1008);
          const world = user.save?.worldid;
          if (world) await em.execute(
            "update bym.world set player_count = greatest(0, player_count - 1) where uuid = ?", [world]);
          if (user.save) await em.execute("delete from bym.base_update where baseid = ?", [user.save.baseid]);
          user.save = null;
          user.infernosave = null;
          user.bookmarks = {};
          user.stats = {};
          user.timeplayed = 0;
          await em.flush();
          await em.nativeDelete(Save, { userid, saveuserid: userid, type: { $in: ["main", "inferno", "outpost"] } });
          await em.execute("delete from bym.world_map_cell where uid = ?", [userid]);
          await em.execute("delete from bym.maproom where userid = ?", [userid]);
          await em.execute("delete from bym.maproom_inferno where userid = ?", [userid]);
          await em.execute("delete from bym.event where userid = ?", [userid]);
          await em.execute("delete from bym.neighbour_link where user_a_id = ? or user_b_id = ?", [userid, userid]);
          await em.execute("delete from bym.gift where recipient_id = ?", [userid]);
          // BYM creates the fresh main yard on the next build-mode load.
        },
      });
    }),
  };
}
