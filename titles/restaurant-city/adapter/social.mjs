export class Forbidden extends Error {}

// This capability is created anew for each RPC, including each binary batch.
export function projection(owner, friends, npcs = []) {
  const allowed = new Set([...friends, ...npcs]);
  allowed.delete(owner);
  function check(id, self = false) {
    const uid = id.networkUid || String(id.playfishUid);
    if ((!allowed.has(uid) && !(self && uid === owner)) ||
        (id.playfishUid && String(id.playfishUid) !== uid)) {
      throw new Forbidden("Not a current Neighbor");
    }
  }

  function checkItem(item) {
    if (item.employee.networkUid || item.employee.playfishUid) check(item.employee, true);
  }

  // A visit needs placed furniture, cooks, unlocked ingredients and garden
  // plots. Never serialize the visited Player's inventory or social graph.
  function visibleProfile(profile) {
    const own = profile.networkUid === owner;
    if (!own && !allowed.has(profile.networkUid)) throw new Forbidden();
    const visible = uid => uid === owner || allowed.has(uid);
    return {
      ...profile,
      employees: profile.employees.filter(e => visible(e.networkUid)),
      ownedItems: profile.ownedItems.map(item =>
        !item.employeeNetworkUid || visible(item.employeeNetworkUid) ? item :
          { ...item, employeeNetwork: 0, employeeNetworkUid: "", employeePlayfishUid: 0 }),
      visits: own ? profile.visits.filter(v => allowed.has(v.friendNetworkUid)) : [],
      ...(own ? {} : {
        credits: 0, awards: null, inventoryItems: [],
        ingredients: profile.ingredients.filter(i => !i.isLocked),
      }),
    };
  }

  return {
    allowed, check, checkItem, visibleProfile,
    checkSave(audit) {
      for (const change of audit.employeeChanges) {
        if (!change.remove) check(change.id, true);
      }
      for (const visit of audit.visitedFriends) check(visit);
      for (const item of audit.upsertOwnedItems) checkItem(item);
    },
  };
}
