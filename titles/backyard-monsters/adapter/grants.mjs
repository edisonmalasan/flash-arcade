import { verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import manifest from "../title.manifest.json" with { type: "json" };

const config = manifest.adminGrants;
export const grantPath = config.endpoint;
const schema = InternalAdminGrantRequestSchema.strict();
const intMax = 2 ** 31 - 1;
const validInt = n => Number.isInteger(n) && n >= 0 && n <= intMax;

class GrantError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function validate(headers, body, secret) {
  const verified = verifyAdminGrantHeaders(headers, body ?? {}, {
    secret, expectedTitleSlug: manifest.slug,
  });
  if (!verified.ok) throw new GrantError(401, verified.code, verified.reason);
  const resource = config.resources.find(r => r.key === body.resourceKey);
  if (!resource) throw new GrantError(400, "UNKNOWN_RESOURCE", "Resource is not grantable.");
  if (!Number.isSafeInteger(body.amount) || body.amount < resource.minAmount || body.amount > resource.maxAmount) {
    throw new GrantError(400, "AMOUNT_OUT_OF_BOUNDS", "Amount is outside the allowed range.");
  }
  if (!schema.safeParse(body).success) throw new GrantError(400, "INVALID_REQUEST", "Invalid Admin Grant body.");
  if (body.itemId != null) throw new GrantError(400, "INVALID_ITEM_ID", "Items are not grantable.");
  if (body.characterId != null) throw new GrantError(400, "INVALID_CHARACTER_ID", "There are no character slots.");
  return resource;
}

// BASE.CalcResources starts at 10,000 and adds type-6 silos. A saved
// rNmax may also include expired buffs or lost outposts. Never rely on those.
function storageLimit(save, key) {
  const max = save.resources?.[key + "max"];
  if (!validInt(max) || max === 0 || !save.buildingdata || Array.isArray(save.buildingdata) ||
      typeof save.buildingdata !== "object") {
    throw new GrantError(409, "INVALID_STORAGE", "Missing or invalid main yard storage.");
  }
  let capacity = 10000;
  const buildings = Object.values(save.buildingdata);
  for (const b of buildings) {
    if (b?.t === 6 && !b.cB && Number.isInteger(b.l) && b.l >= 1 && b.l <= 10) {
      capacity += 7500 * 2 ** (b.l - 1);
    }
  }
  // The client adds starter Twigs and Pebbles on first layout creation.
  const reserve = !buildings.length && (key === "r1" || key === "r2") ? 1600 : 0;
  return Math.min(max, capacity) - reserve;
}

function balances(save, resource, amount) {
  const shiny = resource.key === "shiny";
  if (shiny && save.shiny_locked !== false) {
    throw new GrantError(409, "SHINY_LOCKED", "Shiny is locked for this Player.");
  }
  const before = shiny ? save.credits : save.resources?.[resource.key];
  if (!validInt(before)) throw new GrantError(409, "INVALID_BALANCE", "Invalid stored balance.");
  const limit = Math.min(intMax, resource.maxTotalBalance, shiny ? intMax : storageLimit(save, resource.key));
  if (before + amount > limit) {
    throw new GrantError(409, "BALANCE_CAP_EXCEEDED", "Grant would exceed the safe balance or storage capacity.");
  }
  return { beforeBalance: before, afterBalance: before + amount };
}

async function apply(body, resource, store, sessions) {
  const { grantId, adminPlayerId, targetPlayerId, titleSlug, resourceKey, amount } = body;
  const previous = await store.receipt(grantId);
  if (previous) {
    const result = previous.result;
    if (previous.adminPlayerId !== adminPlayerId || result.targetPlayerId !== targetPlayerId ||
        result.resourceKey !== resourceKey || result.amountApplied !== amount || result.grantId !== grantId) {
      throw new GrantError(409, "GRANT_ID_CONFLICT", "Grant ID already used for a different request.");
    }
    return { ...result, idempotentReplay: true };
  }

  const save = await store.lockMainYard();
  if (!save) throw new GrantError(404, "GAME_SAVE_NOT_FOUND", "No canonical main yard for this Player.");
  const result = {
    ok: true, grantId, idempotentReplay: false, titleSlug, targetPlayerId, resourceKey,
    amountApplied: amount, itemId: null, characterId: null, ...balances(save, resource, amount),
    message: "Grant applied to the main yard. Relaunch to see the new balance.",
  };
  // Fail closed if Redis is unavailable. Only the balance and receipt need
  // transactional rollback. A disconnected client can always relaunch.
  await sessions.revoke(targetPlayerId, save.userid);
  store.closeChat(save.userid);
  await store.credit(save, resourceKey, result.afterBalance);
  await store.record(grantId, { adminPlayerId, result });
  return result;
}

export async function grant(ctx, db, sessions, secret) {
  try {
    const body = ctx.request.body;
    const resource = validate(ctx.headers, body, secret);
    ctx.body = await db.transaction({ playerId: body.targetPlayerId },
      store => apply(body, resource, store, sessions));
    ctx.status = 200;
  } catch (error) {
    const known = error instanceof GrantError;
    ctx.status = known ? error.status : 503;
    ctx.body = known ? { ok: false, code: error.code, message: error.message } :
      { ok: false, code: "GRANT_UNAVAILABLE", message: "Unable to commit grant. Retry with the same grant ID." };
  }
}
