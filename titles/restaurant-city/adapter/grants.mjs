import { InternalAdminGrantRequestSchema } from "../../../packages/shared/dist/admin-grants.js";
import { verifyAdminGrantHeaders } from "../../../packages/shared/dist/headers-node.js";
import manifest from "../title.manifest.json" with { type: "json" };

const requestSchema = InternalAdminGrantRequestSchema.strict();
const config = manifest.adminGrants;

class GrantError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readGrant(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) {
      req.resume();
      throw new GrantError(413, "INVALID_REQUEST", "Grant body is too large.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GrantError(400, "INVALID_REQUEST", "Expected a JSON grant.");
  }
}

function validate(headers, body, secret) {
  const verified = verifyAdminGrantHeaders(headers, body ?? {}, { secret, expectedTitleSlug: manifest.slug });
  if (!verified.ok) throw new GrantError(401, verified.code, verified.reason);
  const resource = config.resources.find(r => r.key === body.resourceKey);
  if (!resource) throw new GrantError(400, "UNKNOWN_RESOURCE", "Resource is not grantable.");
  if (!Number.isSafeInteger(body.amount) || body.amount < resource.minAmount || body.amount > resource.maxAmount) {
    throw new GrantError(400, "AMOUNT_OUT_OF_BOUNDS", "Amount is outside the allowed range.");
  }
  if (!requestSchema.safeParse(body).success) throw new GrantError(400, "INVALID_REQUEST", "Invalid grant fields.");
  if (body.characterId != null) throw new GrantError(400, "INVALID_CHARACTER_ID", "Restaurant City has no slots.");
  if (resource.requiresItemId ? !resource.allowedItemIds.includes(body.itemId) : body.itemId != null) {
    throw new GrantError(400, "INVALID_ITEM_ID", "Item is not allowed for this resource.");
  }
  return resource;
}

export async function grantResponse(req, secret, queue, store) {
  try {
    if (!req.headers["x-fa-signature"]) throw new GrantError(401, "UNAUTHORIZED", "Missing signature.");
    const body = await readGrant(req);
    const resource = validate(req.headers, body, secret);
    const result = await queue([body.targetPlayerId], () => store.grant(body, resource));
    return [200, result];
  } catch (error) {
    if (error instanceof GrantError) {
      return [error.status, { ok: false, code: error.code, message: error.message }];
    }
    console.error("Restaurant City grant failed", error?.code ?? error?.name);
    return [503, { ok: false, code: "GRANT_UNAVAILABLE", message: "Retry with the same grant ID." }];
  }
}

export async function applyGrant(tx, body, resource) {
  const { grantId, adminPlayerId, targetPlayerId, titleSlug, resourceKey, amount, itemId = null } = body;
  const key = grantId.toLowerCase();
  // Serialize even the first use of an ID, including requests for different Players.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
  const previous = await tx.arcadeGrant.findUnique({ where: { grantId: key } });
  if (previous) {
    const { result } = previous;
    if (previous.adminPlayerId !== adminPlayerId || result.targetPlayerId !== targetPlayerId ||
        result.resourceKey !== resourceKey || result.amountApplied !== amount || result.itemId !== itemId) {
      throw new GrantError(409, "GRANT_ID_CONFLICT", "Grant ID already used for another operation.");
    }
    return { ...result, grantId, idempotentReplay: true };
  }

  const [save] = await tx.$queryRaw`
    SELECT p.id, p.credits, p."cashBalance", p."playCount", p."userLevel"
    FROM "Account" a JOIN "UserProfile" p ON p."networkUid" = a."networkUid"
      AND p.id = 'facebook:' || a."networkUid" AND p."playfishUid" = a."playfishUid"
    WHERE a.id = ${targetPlayerId} FOR UPDATE OF a, p`;
  if (!save) throw new GrantError(404, "GAME_SAVE_NOT_FOUND", "No canonical restaurant for this Player.");

  let beforeBalance;
  const globalItemId = Number(itemId);
  if (resourceKey === "ingredient") {
    const [stack] = await tx.$queryRaw`
      SELECT number FROM "IngredientInventory"
      WHERE "userProfileId" = ${save.id} AND "globalItemId" = ${globalItemId} FOR UPDATE`;
    beforeBalance = stack ? stack.number : 0;
  } else if (resourceKey === "coins") {
    if (save.playCount <= 1 || save.userLevel <= 0) {
      throw new GrantError(409, "TUTORIAL_ACTIVE", "Complete the tutorial and relaunch before granting coins.");
    }
    beforeBalance = save.credits;
  } else if (resourceKey === "playfish_cash") {
    beforeBalance = save.cashBalance;
  } else {
    throw new GrantError(400, "UNKNOWN_RESOURCE", "Unsupported grant.");
  }

  if (!Number.isSafeInteger(beforeBalance) || beforeBalance < 0) {
    throw new GrantError(409, "INVALID_BALANCE", "Invalid stored balance.");
  }
  const afterBalance = beforeBalance + amount;
  if (afterBalance > resource.maxTotalBalance || afterBalance > 2147483647) {
    throw new GrantError(409, "BALANCE_CAP_EXCEEDED", "Grant would exceed the balance cap.");
  }

  // Preserve the revoked session tombstone so an old tab cannot reclaim it.
  await tx.session.updateMany({
    where: { accountId: targetPlayerId, expiresAt: { gt: new Date(0) } },
    data: { expiresAt: new Date(0), lastSeenAt: new Date(), rpcSessionToken: "", csrfToken: "" },
  });
  if (resourceKey === "ingredient") {
    const userProfileId = save.id;
    await tx.ingredientInventory.upsert({
      where: { userProfileId_globalItemId: { userProfileId, globalItemId } },
      create: { id: userProfileId + ":ingredient:" + itemId, userProfileId, globalItemId, number: amount, isLocked: true },
      update: { number: afterBalance, isLocked: true },
    });
  } else {
    await tx.userProfile.update({
      where: { id: save.id },
      data: resourceKey === "coins" ? { credits: afterBalance } : { cashBalance: afterBalance },
    });
  }

  const result = {
    ok: true, grantId, titleSlug, targetPlayerId, resourceKey, amountApplied: amount,
    itemId, characterId: null, beforeBalance, afterBalance, idempotentReplay: false,
    message: "Grant applied. Relaunch Restaurant City to refresh the balance.",
  };
  await tx.arcadeGrant.create({ data: { grantId: key, adminPlayerId, result } });
  return result;
}
