import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import { verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };

const schema = InternalAdminGrantRequestSchema.strict();
const companyValueCap = 2_000_000_000;
const intMax = 2_147_483_647;

export class GrantError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function missingSave() {
  throw new GrantError(404, "GAME_SAVE_NOT_FOUND", "A valid existing city is required.");
}

function balance(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,9})$/.test(value) || Number(value) > intMax) {
    missingSave();
  }
  return Number(value);
}

function readCity(db, id, game) {
  const row = db.prepare("SELECT documents, sync FROM saves WHERE player_id = ?").get(id);
  if (!row || !Number.isSafeInteger(row.sync) || row.sync < game.DEFAULT_SYNC) missingSave();
  let documents;
  try {
    documents = JSON.parse(row.documents);
  } catch {
    missingSave();
  }
  for (const tag of Object.values(game.SAVE_TAGS)) {
    const doc = documents?.[tag];
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) missingSave();
  }
  const { universe, gameConfig } = documents;
  if (game.isLegacyBrokenUniverse(universe) || game.isLegacyBrokenGameConfig(gameConfig)) missingSave();
  const profiles = universe.universe.filter(node => Array.isArray(node?.Profile));
  const profile = profiles[0];
  if (profiles.length !== 1 || profile.extId !== id || profile.profileId !== String(game.LOCAL_PROFILE_ID)) missingSave();
  if (balance(profile.DCCashPaid) > balance(profile.DCCash)) missingSave();
  return {
    index: universe.universe.indexOf(profile),
    profile,
    coins: balance(profile.DCCoins),
    gold: balance(profile.DCCash),
    companyValue: balance(profile.companyValue),
  };
}

function levelUpdate({ profile }, { levelXp }, resource, amount) {
  // 0.501 UserDataFacade.securityUpdate sends expNow as a signed int.
  // The upstream loader returns [0] for a missing or empty XPTable.xml.
  if (levelXp.length !== 351 || levelXp[0] !== 0 ||
      levelXp.some((xp, i) => !Number.isSafeInteger(xp) || (i > 0 && xp <= levelXp[i - 1])) ||
      levelXp.findIndex(xp => xp > intMax) !== resource.maxAmount) {
    throw new GrantError(503, "INVALID_XP_TABLE", "The City Level rules are missing or incompatible.");
  }
  const exp = balance(profile.exp);
  const beforeBalance = levelXp.findIndex(xp => xp > exp);
  // Starter cities have only exp. An explicit level overrides XP in the emulator.
  if (profile.level !== undefined && balance(profile.level) !== beforeBalance) missingSave();
  return { beforeBalance, afterBalance: amount, field: "level", derivedField: "exp", derivedValue: levelXp[amount - 1] };
}

function currencyUpdate(city, rules, resource, amount) {
  const resourceKey = resource.key;
  const beforeBalance = city[resourceKey];
  const afterBalance = beforeBalance + amount;
  const rate = resourceKey === "coins" ? 1 : rules.cashToCoins;
  const companyValue = city.companyValue + amount * rate;
  if (afterBalance > resource.maxTotalBalance || !Number.isSafeInteger(rate) || rate < 1 ||
      !Number.isSafeInteger(companyValue) || companyValue > companyValueCap ||
      (resourceKey === "gold" && afterBalance * rate > companyValueCap)) {
    throw new GrantError(409, "BALANCE_CAP_EXCEEDED", "The balance or company value would exceed its safe limit.");
  }

  const field = resourceKey === "coins" ? "DCCoins" : "DCCash";
  return { beforeBalance, afterBalance, field, derivedField: "companyValue", derivedValue: companyValue };
}

function apply(db, game, rules, request, resource) {
  const { grantId, adminPlayerId, targetPlayerId, resourceKey, amount, titleSlug } = request;
  const receipt = db.prepare("SELECT admin_id, result FROM grant_receipts WHERE grant_id = ?").get(grantId);
  if (receipt) {
    const prior = JSON.parse(receipt.result);
    if (receipt.admin_id !== adminPlayerId || prior.targetPlayerId !== targetPlayerId ||
        prior.resourceKey !== resourceKey || prior.amountApplied !== amount) {
      throw new GrantError(409, "GRANT_ID_CONFLICT", "This grant ID already identifies a different grant.");
    }
    return { ...prior, idempotentReplay: true };
  }

  const city = readCity(db, targetPlayerId, game);
  const isLevel = resourceKey === "level";
  const { beforeBalance, afterBalance, field, derivedField, derivedValue } = isLevel
    ? levelUpdate(city, rules, resource, amount)
    : currencyUpdate(city, rules, resource, amount);

  // The two paths are in the Player profile, never the similarly named world company.
  // Keep numeric attributes as strings and avoid re-serializing unrelated JS numbers.
  const base = `$.universe.universe[${city.index}]`;
  const update = db.prepare(`UPDATE saves SET documents=json_set(documents, ?, ?, ?, ?)
    WHERE player_id = ?`).run(base + "." + field, String(afterBalance),
      base + "." + derivedField, String(derivedValue), targetPlayerId);
  if (update.changes !== 1) missingSave();
  const result = {
    ok: true, grantId, idempotentReplay: false, titleSlug, targetPlayerId, resourceKey,
    amountApplied: amount, itemId: null, characterId: null, beforeBalance, afterBalance,
    message: isLevel
      ? `City Level set to ${afterBalance}. Relaunch Millionaire City to load the new level.`
      : "Grant applied. Relaunch Millionaire City to load the updated balance.",
  };
  const inserted = db.prepare("INSERT INTO grant_receipts (grant_id, admin_id, result) VALUES (?, ?, ?)")
    .run(grantId, adminPlayerId, JSON.stringify(result));
  if (inserted.changes !== 1) throw new Error("Grant receipt was not stored");
  return result;
}

export function grant(headers, body, secret, saves, game, rules) {
  const auth = verifyAdminGrantHeaders(headers, body, { secret, expectedTitleSlug: manifest.slug });
  if (!auth.ok) throw new GrantError(auth.code === "TITLE_SLUG_MISMATCH" ? 403 : 401, auth.code, auth.reason);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    if (parsed.error.issues.some(issue => issue.path[0] === "amount")) {
      throw new GrantError(400, "AMOUNT_OUT_OF_BOUNDS", "Use a positive whole amount.");
    }
    throw new GrantError(400, "INVALID_REQUEST", "Invalid Admin Grant request.");
  }
  const request = parsed.data;
  if (request.itemId != null) throw new GrantError(400, "INVALID_ITEM_ID", "Items are unsupported.");
  if (request.characterId != null) throw new GrantError(400, "CHARACTER_NOT_FOUND", "Characters are unsupported.");
  const resource = manifest.adminGrants.resources.find(entry => entry.key === request.resourceKey);
  if (!resource) throw new GrantError(400, "UNKNOWN_RESOURCE", "Only coins, gold and City Level are supported.");
  if (request.amount < resource.minAmount || request.amount > resource.maxAmount) {
    throw new GrantError(400, "AMOUNT_OUT_OF_BOUNDS", "Amount exceeds the permitted range.");
  }
  return saves.transaction(db => apply(db, game, rules, request, resource));
}
