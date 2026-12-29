// Loaded by the private TCP engine. Only the adapter supplies these fields.
export function canJoin(room, playerId, friendIds) {
  return room?.fillPolicy === "auto" || Boolean(room?.faOwner &&
    (room.faOwner === playerId || friendIds.includes(room.faOwner)));
}

export function publicPlayer(player) {
  const { id, dname, net, command, level, status, playerStatus, currentPet, ownedPets,
    hp, speed, attack, defence, jump, wins, losses, xp, gamecount } = player;
  const pet = ownedPets?.[currentPet];
  return { id, dname, net, command, level, status, playerStatus, currentPet, hp, speed,
    attack, defence, jump, wins, losses, xp, gamecount, ownedPets: pet ? { [currentPet]: pet } : {} };
}
