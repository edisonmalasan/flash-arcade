import { AsyncLocalStorage } from "node:async_hooks";
import { Denied } from "./session.mjs";

// No native friendship rows or caches survive a change to the signed graph.
export const projection = new AsyncLocalStorage();

export async function getFriendIds(userid, candidates) {
  const current = projection.getStore();
  if (!current) return new Set();
  const allowed = current.userid === userid ? current.friends :
    current.friends.has(userid) ? new Set([current.userid]) : new Set();
  return new Set((candidates ?? [...allowed]).filter(id => allowed.has(id)));
}

export async function areFriends(userid, other) {
  return (await getFriendIds(userid, [other])).has(other);
}

const untrusted = /^(userid|uid|saveuserid|playerid|fbsiguser|userkey|account|dname|snum|email|password|token|sessionkey|sessionid|sessiontype|discordid|discordverified|meetsdiscordagecheck|proto|constructor|prototype)$/i;

export function clean(input) {
  if (Array.isArray(input)) return input.map(clean);
  if (!input || typeof input !== "object") return input;
  const result = {};
  for (const key of Object.keys(input)) {
    // This check also excludes __proto__ before assigning any property.
    if (!untrusted.test(key.includes("_") ? key.replaceAll("_", "") : key)) {
      result[key] = clean(input[key]);
    }
  }
  return result;
}

export function normalize(ctx, userid, friends) {
  const raw = ctx.request.body ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Denied();
  const body = clean(raw);
  const query = clean(ctx.query);
  if (ctx.path === "/worldmapv3/relocate") {
    // Here userid means a destination, never the actor.
    if (raw.userid != null) {
      if (!friends.has(Number(raw.userid))) throw new Denied();
      body.userid = Number(raw.userid);
    }
  } else if (ctx.path.endsWith("/base/load") || "userid" in raw) {
    body.userid = String(userid);
  }
  if (ctx.path.endsWith("/gifts/send") && body.recipients !== "all") {
    if (!Array.isArray(body.recipients) || body.recipients.some(id => !friends.has(Number(id)))) {
      throw new Denied();
    }
  }
  // Coordinates, outposts and chat routing are maintained by the server.
  if (ctx.path.endsWith("/base/save")) {
    for (const key of ["homebase", "outposts", "chatservers", "coords"]) delete body[key];
  }
  ctx.request.body = body;
  ctx.query = query;
  delete ctx.headers.cookie;
}

// Check selectors using the same rows and transaction as the native controllers.
export async function authorizeYard(path, body, user, store) {
  const owned = row => row && row.saveuserid === user.userid && row.userid === user.userid;
  const npc = row => row?.type === "tribe" || row?.type === "iwm";
  if (path.endsWith("/base/save")) {
    if (!/^-?\d+$/.test(body.basesaveid) || !Number.isSafeInteger(Number(body.basesaveid))) {
      throw new Denied();
    }
    const row = await store.bySaveId(Number(body.basesaveid));
    // Transient tribe and event saves are resolved by BYM without a database row.
    if (!row) {
      if (await store.byBaseId(body.baseid)) throw new Denied();
      return;
    }
    if (row.baseid !== body.baseid) throw new Denied();
    if (!owned(row) && !npc(row)) {
      if ((row.type === "inferno") !== path.startsWith("/api/") || !await store.attackAllowed(row)) {
        throw new Denied();
      }
      return row;
    }
  } else if (path === "/worldmapv2/transferassets") {
    for (const key of ["frombaseid", "tobaseid"]) {
      if (!owned(await store.byBaseId(body[key]))) throw new Denied();
    }
    if (body.frombaseid === body.tobaseid) throw new Denied();
  } else if (path === "/base/migrate" && body.type !== "random") {
    const row = await store.byBaseId(body.baseid);
    if (!owned(row) || row.type !== "outpost") throw new Denied();
  } else if (path === "/worldmapv2/takeoverCell") {
    const row = await store.byBaseId(body.baseid);
    if (!npc(row) && !(row?.type === "outpost" && await store.attackAllowed(row))) throw new Denied();
  } else if (/\/base\/(load|updatesaved|saveupdate)$/.test(path) && body.baseid !== "0") {
    const row = await store.byBaseId(body.baseid);
    if (!row || npc(row) || owned(row)) return;
    if (path.endsWith("/saveupdate") || !/^i?(wm)?(view|attack)$/.test(body.type)) {
      throw new Denied();
    }
    // Direct visits require a Friend. Competitive encounters require a shared world.
    const sameWorld = row.worldid && row.worldid === user.save?.worldid &&
      row.mapversion === user.save.mapversion && Number(body.mapversion) === row.mapversion;
    if (!sameWorld) {
      if (!await areFriends(user.userid, row.saveuserid)) throw new Denied();
      if (body.type.endsWith("attack") && (row.worldid || Number(body.mapversion) !== 1)) throw new Denied();
    }
    return row;
  }
}

// Only the fields required to render an encounter may leave another Player's yard.
const visible = new Set(("error id baseid basesaveid userid saveuserid name pic_square level " +
  "buildingdata buildinghealthdata buildingkeydata monsters champion damage destroyed " +
  "savetime currenttime protected locked attackid canattack flags worldsize storeitems " +
  "relationship attpowerups mapversion wmid type").split(" "));

export function publicYard(response) {
  return Object.fromEntries(Object.entries(response).filter(([key]) => visible.has(key)));
}
