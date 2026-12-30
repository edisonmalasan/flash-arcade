import { readFileSync, writeFileSync } from "node:fs";

// Run from the pinned checkout root. Abort the build on missing or ambiguous anchors.
function edit(file, changes) {
  let source = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  for (const [before, after] of changes) {
    if (source.split(before).length !== 2) throw new Error("Unexpected upstream in " + file + ": " + before);
    source = source.replace(before, () => after);
  }
  writeFileSync(file, source);
}

edit("game/handler.js", [
  ['"use strict";', '"use strict";\nconst { canJoin, publicPlayer } = require("../adapter/rooms.mjs");'],
  ["if(!session) return;", `if(!session || session.gameId || !session.launchId || session.launchId !== data.faLaunch) return;
            client.fa = { playerId: session.playerId, launchId: session.launchId, friends: data.faFriends };`],
  ["if(session && session.gameJoinExpiresAt && session.gameJoinExpiresAt > new Date()){",
   `if(session && session.launchId && session.launchId === data.faLaunch &&
                session.gameJoinExpiresAt && session.gameJoinExpiresAt > new Date() &&
                canJoin(client.getGame(), session.playerId, data.faFriends)){`],
  ["client.sendToGame(client.player);", "client.sendToGame(publicPlayer(client.player));"],
  ["var gameId = this.WOPW.findSlot(client, mapDetails, room.key);",
   `var gameId = this.WOPW.findSlot(client, mapDetails, room.key);
        if(gameId) this.WOPW.getGame(gameId).faOwner = client.fa.playerId;`],
  ["if(!gameRef){", "if(!canJoin(gameRef, client.fa.playerId, client.fa.friends)){"]
]);

edit("game/client/client.lobby.js", [
  ["this.db.createGameSession(this.player.id, this.gameId)",
   `this.db.createGameSession(this.player.id, this.gameId, this.fa,
            this.WOPW.getGame(this.gameId).faOwner === this.fa.playerId)`]
]);

// Whole-profile saves can still be in flight after the bridge closes. Keep
// the marker off the wire and require it on every cached snapshot write.
for (const scope of ["game", "lobby"]) {
  edit("game/client/client." + scope + ".js", [
    ["this.player.id = doc.id;", "this.faLastGrant = doc.faLastGrant ?? null;\n        this.player.id = doc.id;"],
    ['return this.db.update({"id" : this.player.id}, this.player);',
     "return this.db.update({ id: this.player.id, faLastGrant: this.faLastGrant }, this.player);"]
  ]);
}

edit("game/database.js", [
  ["async createGameSession(userId, gameId)", "async createGameSession(userId, gameId, fa, owner)"],
  ["gameJoinExpiresAt: new Date", "playerId: fa.playerId, launchId: fa.launchId, owner,\n      gameJoinExpiresAt: new Date"],
  ["{ $set: data }", "{ $set: require('../shared/profile.js').mutablePlayerUpdate(data) }"]
]);

// Opponents also appear in the initial roster and subsequent turn broadcasts.
edit("shared/player-wire.js", [
  ["function publicPlayerRecord(player) {", "function publicPlayerRecord(player) {\n  player = require('../adapter/rooms.mjs').publicPlayer(player);"]
]);
