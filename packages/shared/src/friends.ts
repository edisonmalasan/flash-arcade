import { z } from "zod";
import { UsernameSchema } from "./auth.js";

export const FriendRequestInputSchema = z.object({
  targetUsername: UsernameSchema,
});
export type FriendRequestInput = z.infer<typeof FriendRequestInputSchema>;

export const FriendSummarySchema = z.object({
  playerId: z.string().uuid(),
  username: z.string(),
  since: z.string(),
});
export type FriendSummary = z.infer<typeof FriendSummarySchema>;

export const FriendRequestRecordSchema = z.object({
  requestId: z.string().uuid(),
  fromPlayerId: z.string().uuid(),
  fromUsername: z.string(),
  toPlayerId: z.string().uuid(),
  toUsername: z.string(),
  status: z.enum(["pending", "accepted", "declined"]),
  createdAt: z.string(),
});
export type FriendRequestRecord = z.infer<typeof FriendRequestRecordSchema>;

export const FriendsOverviewSchema = z.object({
  friends: z.array(FriendSummarySchema),
  incomingRequests: z.array(FriendRequestRecordSchema),
  outgoingRequests: z.array(FriendRequestRecordSchema),
});
export type FriendsOverview = z.infer<typeof FriendsOverviewSchema>;
