// Run from the pinned upstream server/ directory. Abort on drift instead of
// silently shipping a server with only some of the guards installed.
import { readFileSync, writeFileSync } from "node:fs";

function patch(file, edits) {
  const path = "src/" + file + ".ts";
  let source = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  for (const [pattern, replacement] of edits) {
    const next = source.replace(pattern, replacement);
    if (source === next) throw new Error("Missing patch anchor in " + path + " " + pattern);
    source = next;
  }
  writeFileSync(path, source);
}

patch("server", [
  [/^import Koa/, `import { createAdapter } from "./fa/arcade.mjs";
import { bootstrap, database } from "./fa/database.mjs";
import Koa`],
  ['"./chat/chatServer.js"', '"./fa/listen.mjs"'],
  [/  if \(process.env.ENV !== Env.PROD\)[\s\S]*?app.use\(corsCacheControl\);/, `  await bootstrap(postgres.orm);
  await redis.connect();
  const adapter = createAdapter(database(postgres, redis), redis, process.env);
  app.use(ErrorInterceptor);
  app.use(adapter.gate);`],
  [/  \/\/ Logs[\s\S]*?app.use\(ErrorInterceptor\);/, `  app.use(adapter.bind);`],
  [/  app.listen\(PORT,[\s\S]*?\n  \}\);/, `  app.listen(3001, "127.0.0.1", () => startChatServer(adapter, Number(PORT)));`],
]);

patch("app.routes", [
  ["new Router()", "new Router({ strict: true, sensitive: true })"],
  [/^import .*controllers\/auth\/(?!login).*\n/gm, ""],
  [/^router\..*(?:player\/(?:logout|register|forgotPassword|reset-password|account|changeusername|settings|radio|recorddebugdata)|\/radio\/unsubscribe|\/friends\/|verifyApiConsumer).*\n/gm, ""],
]);

// Only the signed gateway may supply a principal. Keep the native game-info
// response and route guards but remove password, Discord and launcher login.
patch("middleware/auth", [
  [/^[\s\S]*export const verifyUserAuth =[\s\S]*$/, `import type { Context, Next } from "koa";
import { authFailureErr } from "../errors/errors.js";

export const verifyUserAuth = async (ctx: Context, next: Next) => {
  if (!ctx.authUser || !ctx.state.gameToken || !ctx.state.identity) throw authFailureErr();
  await next();
};
export const verifyAccountStatus = verifyUserAuth;\n`],
]);
patch("controllers/auth/login", [
  [/^import .*middleware\/auth\.js.*\n/m, ""],
  [/type SessionLifetime[\s\S]*?  const filteredUser =/, `export const login: KoaController = async (ctx) => {
  const user = ctx.authUser;
  const newToken = ctx.state.gameToken;
  const filteredUser =`],
  [/  const userAgent[\s\S]*?  ctx.status/, "  ctx.status"],
]);

patch("services/friends/friendList", [
  [/export const areFriends =[\s\S]*?export const searchPlayers =/, `import { getFriendIds } from "../../fa/policy.mjs";
export { areFriends, getFriendIds } from "../../fa/policy.mjs";

export const getFriendList = async (user: User): Promise<FriendList> => {
  const ids = [...await getFriendIds(user.userid)];
  const rows = await postgres.em.find(User, { userid: { $in: ids } }, { fields: PLAYER_FIELDS });
  const seen = await getLastSeen(ids, BaseType.MAIN);
  const friends = rows.map(row => ({
    ...toFriendPlayer({ userid: row.userid, username: row.username, pic_square: row.pic_square,
      points: row.save?.points, basevalue: row.save?.basevalue }, seen),
    since: null,
  }));
  return { friends, incoming: [], outgoing: [] };
};

export const searchPlayers =`],
]);
patch("controllers/maproom/getNeighbours", [
  [/  const currentDate = new Date\(\);[\s\S]*?  const userIds = neighbourIds/, `  const projected = await getFriendIds(userId);
  const userIds = [...projected]`],
]);
patch("controllers/mail/getMessageTargets", [
  ["[...new Set([...partnerIds, ...friendIds])]", "[...friendIds]"],
]);

// Apply ownership to the native queries as well as the adapter preflight.
// Outpost loot also mutates the defender's main resource pool. Lock that
// second row before the native read/modify/write, just as grants do.
patch("services/base/getOutpostOwnerSave", [
  [/^import /, 'import { LockMode } from "@mikro-orm/core";\nimport '],
  ['{ fields: ["resources"] }', '{ fields: ["resources"], lockMode: LockMode.PESSIMISTIC_WRITE }'],
]);
patch("controllers/maproom/v2/transferMonsters", [
  ["baseid: { $in: [frombaseid, tobaseid] },", "baseid: { $in: [frombaseid, tobaseid] }, saveuserid: ctx.authUser.userid,"],
]);
patch("controllers/maproom/v2/migrateBase", [
  ["baseid: { $in: [baseid, userSave.baseid] }", "baseid: { $in: [baseid, userSave.baseid] }, uid: currentUser.userid"],
]);
patch("controllers/base/load/modes/baseModeView", [
  ["save && save.wmid !== 0", 'save && save.type === "tribe" && save.wmid !== 0'],
]);
for (const file of ["controllers/maproom/getNewMap", "controllers/maproom/v3/relocate"]) {
  patch(file, [["${BASE_URL}:${PORT}/api/bm/getnewmap", "${BASE_URL}/api/v1/bm/getnewmap"]]);
}
patch("middleware/clientSafeError", [
  ["internalInfo: this.internalInfo?.stack", "internalInfo: undefined"],
]);
