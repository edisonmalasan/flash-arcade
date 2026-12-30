import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function loadEmulator(root) {
  const server = join(root, "apps/server/src");
  const modules = ["commandHandlers", "commandHandlers/universe", "saveDefaults",
    "launcherHtml", "rules", "serverApp", "repository", "../../../packages/shared/src/index"];
  return Object.assign({}, ...await Promise.all(modules.map(name =>
    import(pathToFileURL(join(server, name + ".js"))))));
}

export class RequestError extends Error {
  constructor(status) {
    super("Invalid request");
    this.status = status;
  }
}

const identity = /^(?:uid|user_?id|user_?key|userName|extId|userExtId|fb_sig_user|snum|dname|account|token|oauth_token|access_token|session_?key|session_?id|cookie|wcrm_user)$/i;
const forbidden = new Set(["__proto__", "constructor", "prototype"]);
const socialTargets = new Set(["get_world", "get_upgrades_list", "add_upgrade_item"]);

function sanitize(value, depth = 0) {
  if (depth > 32) throw new RequestError(400);
  if (Array.isArray(value)) return value.map(entry => sanitize(entry, depth + 1));
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (forbidden.has(key)) throw new RequestError(400);
    if (!identity.test(key) && !/^(targetUserId|ownerId)$/i.test(key)) {
      result[key] = sanitize(entry, depth + 1);
    }
  }
  return result;
}

function command(entry, playerId) {
  const { _cmd, _dat = {} } = entry;
  if (!/^[a-zA-Z0-9_]{1,80}$/.test(_cmd) || !_dat || typeof _dat !== "object" || Array.isArray(_dat)) {
    throw new RequestError(400);
  }
  const data = sanitize(_dat);
  if (socialTargets.has(_cmd)) {
    const target = _dat.targetUserId ?? _dat.ownerId ?? (_cmd === "get_upgrades_list" ? _dat.userId : null) ?? 1;
    if (![1, "1", playerId, 100, "100", 101, "101"].includes(target)) throw new RequestError(403);
    data.targetUserId = target === playerId ? 1 : Number(target);
  }
  return { _cmd, _dat: data };
}

export function parseGameRequest({ cmd, data = {} }, playerId, game) {
  if (cmd === "login") return { cmd };
  if (cmd !== "cmdList" && cmd !== "payments") throw new RequestError(400);
  const payload = typeof data === "string" ? JSON.parse(data) : data;
  if (!payload || typeof payload !== "object") throw new RequestError(400);
  if (cmd === "payments") return { cmd, data: { type: payload.type, sku: payload.sku } };
  const list = game.normalizeIncomingCommandList(payload);
  if (!Array.isArray(payload._cmdList) || list.length !== payload._cmdList.length || list.length > 128) {
    throw new RequestError(400);
  }
  const count = Number(payload._msgCount ?? -1);
  return { cmd, list: list.map(entry => command(entry, playerId)), count: Number.isSafeInteger(count) ? count : -1 };
}

export function execute(game, repo, playerId, request, rules) {
  const slot = game.LOCAL_PROFILE_ID;
  const session = repo.getSession(slot);
  if (request.cmd === "login") {
    session.sync = game.DEFAULT_SYNC;
    return game.buildLoginEnvelope({
      _cmd: "logOK", _sync: session.sync,
      _dat: {
        userId: slot, userExtId: playerId, advisorId: game.DEFAULT_ADVISOR_IDS,
        token: playerId, currentServerTime: Date.now(),
      },
    });
  }
  if (request.cmd === "payments") {
    const gold = game.applyOfflinePayment(repo, slot, request.data, rules.rewards, rules.cashToCoins);
    if (gold) repo.incrementSessionSync(slot);
    return game.buildCommandEnvelope([{
      _cmd: "payments",
      _dat: { success: "1", unavailableOffline: "1", privateServerFreePurchase: "1", awardedGold: String(gold) },
    }], -1, session.sync);
  }
  const service = new game.CommandService(repo);
  const replies = request.list.flatMap(entry => service.handleCommand(slot, entry));
  const xml = game.buildCommandEnvelope(replies, request.count, session.sync);
  // Echoed mutation data must not terminate the protocol's CDATA section.
  if (xml.indexOf("]]>") !== xml.lastIndexOf("]]>")) throw new RequestError(400);
  return xml;
}
