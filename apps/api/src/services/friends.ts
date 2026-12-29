import type {
  FriendRequestRecord,
  FriendsOverview,
  FriendSummary,
} from "@flash-arcade/shared";
import type { CoreDataStore, PlayerRecord } from "../stores/interfaces.js";
import { DomainError } from "./auth.js";

export class FriendService {
  constructor(private readonly dataStore: CoreDataStore) {}

  async sendRequest(actor: PlayerRecord, targetUsername: string): Promise<FriendRequestRecord> {
    const target = await this.dataStore.findPlayerByUsername(targetUsername);
    if (!target || target.banned || !target.emailVerified) {
      throw new DomainError(404, "PLAYER_NOT_FOUND", "Target Player not found.");
    }
    if (target.id === actor.id) {
      throw new DomainError(400, "SELF_FRIEND", "You cannot send a Friend request to yourself.");
    }
    if (await this.dataStore.areFriends(actor.id, target.id)) {
      throw new DomainError(409, "ALREADY_FRIENDS", "You are already Friends with this Player.");
    }

    const existing = await this.dataStore.listFriendRequestsForPlayer(actor.id);
    const duplicate = existing.find(
      (req) =>
        req.status === "pending" &&
        ((req.fromPlayerId === actor.id && req.toPlayerId === target.id) ||
          (req.fromPlayerId === target.id && req.toPlayerId === actor.id)),
    );
    if (duplicate) {
      throw new DomainError(409, "REQUEST_ALREADY_PENDING", "A pending Friend request already exists.");
    }

    const created = await this.dataStore.createFriendRequest(actor.id, target.id);
    return {
      requestId: created.id,
      fromPlayerId: actor.id,
      fromUsername: actor.username,
      toPlayerId: target.id,
      toUsername: target.username,
      status: created.status,
      createdAt: created.createdAt,
    };
  }

  async respondToRequest(
    actor: PlayerRecord,
    requestId: string,
    decision: "accepted" | "declined",
  ): Promise<FriendRequestRecord> {
    const req = await this.dataStore.findFriendRequestById(requestId);
    if (!req || req.status !== "pending") {
      throw new DomainError(404, "REQUEST_NOT_FOUND", "Pending Friend request not found.");
    }
    if (req.toPlayerId !== actor.id) {
      throw new DomainError(403, "FORBIDDEN", "Only the recipient can respond to this Friend request.");
    }

    const updated = await this.dataStore.updateFriendRequestStatus(requestId, decision);
    if (!updated) {
      throw new DomainError(404, "REQUEST_NOT_FOUND", "Pending Friend request not found.");
    }

    if (decision === "accepted") {
      await this.dataStore.addMutualFriendship(req.fromPlayerId, req.toPlayerId);
    }

    const sender = await this.dataStore.findPlayerById(req.fromPlayerId);
    return {
      requestId: updated.id,
      fromPlayerId: updated.fromPlayerId,
      fromUsername: sender?.username ?? "unknown",
      toPlayerId: actor.id,
      toUsername: actor.username,
      status: updated.status,
      createdAt: updated.createdAt,
    };
  }

  async removeFriend(actor: PlayerRecord, friendPlayerId: string): Promise<void> {
    await this.dataStore.removeMutualFriendship(actor.id, friendPlayerId);
  }

  async listFriendIds(playerId: string): Promise<string[]> {
    const rows = await this.dataStore.listFriendsForPlayer(playerId);
    const activeIds: string[] = [];
    for (const row of rows) {
      const friend = await this.dataStore.findPlayerById(row.friendPlayerId);
      if (friend && !friend.banned) {
        activeIds.push(friend.id);
      }
    }
    return activeIds.sort();
  }

  async getOverview(playerId: string): Promise<FriendsOverview> {
    const friendshipRows = await this.dataStore.listFriendsForPlayer(playerId);
    const friends: FriendSummary[] = [];
    for (const row of friendshipRows) {
      const friend = await this.dataStore.findPlayerById(row.friendPlayerId);
      if (friend && !friend.banned) {
        friends.push({
          playerId: friend.id,
          username: friend.username,
          since: row.createdAt,
        });
      }
    }

    const allRequests = await this.dataStore.listFriendRequestsForPlayer(playerId);
    const incomingRequests: FriendRequestRecord[] = [];
    const outgoingRequests: FriendRequestRecord[] = [];

    for (const req of allRequests) {
      if (req.status !== "pending") continue;
      const from = await this.dataStore.findPlayerById(req.fromPlayerId);
      const to = await this.dataStore.findPlayerById(req.toPlayerId);
      if (!from || !to) continue;
      const mapped: FriendRequestRecord = {
        requestId: req.id,
        fromPlayerId: from.id,
        fromUsername: from.username,
        toPlayerId: to.id,
        toUsername: to.username,
        status: req.status,
        createdAt: req.createdAt,
      };
      if (req.toPlayerId === playerId) {
        incomingRequests.push(mapped);
      } else {
        outgoingRequests.push(mapped);
      }
    }

    return { friends, incomingRequests, outgoingRequests };
  }
}
