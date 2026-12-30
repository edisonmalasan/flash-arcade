// Apply once from the server root before compiling cdef695. Refuse drift.
import { readFileSync, writeFileSync } from "node:fs";

function edit(path, changes) {
  let source = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  for (const [before, after] of changes) {
    if (source.split(before).length !== 2) throw new Error("Unexpected " + path + " at " + before);
    source = source.replace(before, () => after);
  }
  writeFileSync(path, source);
}

// The PostgreSQL schema is generated from this source before prisma generate.
// Receipts deliberately outlive restaurant resets and native session cleanup.
edit("prisma/schema.prisma", [["model Account {", `model ArcadeGrant {
  grantId       String   @id
  adminPlayerId String
  result        Json
  createdAt     DateTime @default(now())
}

model Account {`]]);

// Only the adapter supplies this capability. Legacy auth is never mounted.
// The non-null assertions below deliberately fail closed for other callers.
edit("src/session.ts", [[
  "export interface ActiveAccount {",
  `import type { NetworkUidData, OwnedItemData, StoredProfile, SaveAuditData } from './db/profile-store';

export interface ActiveAccount {
  readonly arcade?: {
    allowed: ReadonlySet<string>;
    check(id: NetworkUidData, self?: boolean): void;
    checkItem(item: OwnedItemData): void;
    checkSave(audit: SaveAuditData): void;
    visibleProfile(profile: StoredProfile): StoredProfile;
  };`,
]]);

const scope = "account.arcade!";
const neighbors = "getProfiles([...account.arcade!.allowed], account.networkUid)";
edit("src/rpc/responders.ts", [
  ["getAllFriends as getAllFriendProfiles", "readOwnerProfile"],
  ["writeProfile(profile, true)", "writeProfile(account.arcade!.visibleProfile(profile), true)"],
  ["const friends = await getAllFriendProfiles(account.networkUid);",
    `const friends = [await readOwnerProfile(account), ...(await ${neighbors}).slice(0, 19)];`],
  ["writeArray(friends.map((profile) => writeProfile(profile, false)))",
    "writeArray(friends.map((profile) => writeProfile(account.arcade!.visibleProfile(profile), false)))"],
  ["requestedIds.map(String)", "requestedIds.map(String).filter(id => account.arcade!.allowed.has(id))"],
  ["writeProfileForItemContext(profile, itemContext)", "writeProfileForItemContext(account.arcade!.visibleProfile(profile), itemContext)"],
  ["const fallbackProfile =", "account.arcade!.checkSave(audit);\n  const fallbackProfile ="],
  ["network: profile.id.network || 2,", "network: 2,"],
  ["const result = await purchaseCashOwnedItem", "account.arcade!.checkItem(item);\n  const result = await purchaseCashOwnedItem"],
  ["mails.map(writeMail)", "mails.filter(m => m.senderNetworkUid === '1' || account.arcade!.allowed.has(m.senderNetworkUid)).map(writeMail)"],
  ...["streetUsers", "gourmetStreetUsers", "hireCandidates"].map(fn => [
    `const users = await ${fn}(account, count);`,
    (fn === "hireCandidates" ? "const hired = new Set((await readOwnerProfile(account)).employees.map(e => e.networkUid));\n  " : "") +
    `const users = (await ${neighbors})` +
    (fn === "hireCandidates" ? ".filter(p => !hired.has(p.networkUid))" : "") +
    ".slice(0, Math.min(count, 20)).map(account.arcade!.visibleProfile);",
  ]),
  ...[
    ["return writeU8(await rankRestaurant(", "target"],
    ["const result = await firstVisitFriend(", "target"],
    ["return writeU8(await swapIngredient(", "parsed.target"],
    ["return writeU8(await sendMail(", "mail.recipient"],
    ["return writeU8(await waterFriendGarden(", "parsed.plotOwner"],
    ["return writeU8(await sendNotification(", "recipient"],
  ].map(([line, target]) => [line, `${scope}.check(${target});\n  ${line}`]),
  ["waterFriendGarden(account, parsed.friend,", "waterFriendGarden(account, { network: 2, networkUid: account.networkUid, playfishUid: account.playfishUid },"],
]);

// Keep all native stock, token, lock and secure-mail checks, but never
// re-authorize a trade from the emulator's independent friendship table.
edit("src/db/rpc-store.ts", ["recipientUid", "targetUid"].map(uid => [
  `!(await isFriendOf(account.networkUid, ${uid}))`, `!account.arcade!.allowed.has(${uid})`,
]));

// Expose the existing pixel encoder without starting the original HTTP server.
edit("src/http-server.ts", [["function encodeArgbPng(", "export function encodeArgbPng("]]);

// Preserve superseded session IDs during the HMAC skew window, even on reset.
edit("src/moderation/snapshots.ts", [[
  "tx.session.deleteMany({ where: { accountId: account.id } })",
  "tx.session.updateMany({ where: { accountId: account.id }, data: { expiresAt: new Date(0), lastSeenAt: new Date(), rpcSessionToken: '' } })",
]]);
