import {
  boolean,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const players = pgTable(
  "players",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    username: text("username").notNull().unique(),
    usernameLower: text("username_lower").notNull().unique(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("Player"),
    banned: boolean("banned").notNull().default(false),
    banReason: text("ban_reason"),
    saveRetainedUntil: timestamp("save_retained_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("players_email_idx").on(table.email)],
);

export const emailVerifications = pgTable("email_verifications", {
  token: text("token").primaryKey(),
  playerId: uuid("player_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const friendRequests = pgTable("friend_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  fromPlayerId: uuid("from_player_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  toPlayerId: uuid("to_player_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const friendships = pgTable(
  "friendships",
  {
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    friendPlayerId: uuid("friend_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.playerId, table.friendPlayerId] })],
);

export const titleOverrides = pgTable("title_availability_overrides", {
  slug: text("slug").primaryKey(),
  desiredAvailability: text("desired_availability").notNull(),
  reason: text("reason"),
  updatedByPlayerId: uuid("updated_by_player_id").references(() => players.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorPlayerId: uuid("actor_player_id").references(() => players.id),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  metadataJson: text("metadata_json"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
