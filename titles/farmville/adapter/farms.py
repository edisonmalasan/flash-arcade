"""Request-scoped replacements for farmvillage's global player registry."""

from contextvars import ContextVar
from copy import deepcopy
from dataclasses import dataclass
from uuid import UUID

from flash_arcade_adapter import GatewayIdentity, LockedAtomicJsonSaveStore, filter_neighbors_by_friends

NPC = "AcidCaos"
RECEIPTS = "_fa_grants"


def validate_id(uid):
    # Canonical spelling also excludes aliases on case-insensitive filesystems.
    if not isinstance(uid, str) or str(UUID(uid)) != uid:
        raise ValueError("Expected canonical Player UUID")
    return uid


@dataclass
class Visit:
    identity: GatewayIdentity
    owner: dict
    neighbors: dict


_current = ContextVar("farmville_visit")


def session(uid):
    visit = _current.get()
    if uid != visit.identity.player_id:
        raise PermissionError("Only the current farm is writable")
    return visit.owner


def neighbor_uids(uid):
    session(uid)
    return list(_current.get().neighbors)


def village(uid):
    # Called only for visits and metadata. Never fall back to a filesystem lookup.
    return _current.get().neighbors.get(uid)


def require_neighbor(uid):
    if village(uid) is None:
        raise PermissionError("Not a Neighbor")


def public_farm(save):
    info = save["userInfo"]
    player = info["player"]
    return {
        "world": save["world"],
        "userInfo": {
            "attr": {"name": info.get("attr", {}).get("name", "Farmer")},
            "avatar": info.get("avatar"),
            "player": {key: player.get(key) for key in ("xp", "worldScores")},
            "worldSummaryData": {"farm": {
                "lastLoaded": info.get("worldSummaryData", {}).get("farm", {}).get("lastLoaded", 0)
            }},
        },
    }


class FarmStore(LockedAtomicJsonSaveStore):
    def run_batch(self, uid, operation):
        # The response is already encoded. No caller needs a deep copy of the
        # committed world, and a failed first batch need not create a save.
        with self._lock_for(validate_id(uid)):
            save = self.load_readonly(uid)
            if save is None:
                save = self._default_factory(uid)
            result = operation(save)
            self._atomic_write(self._save_path(uid), save)
            return result

    def reset_save(self, player_id):
        uid = validate_id(player_id)
        with self._lock_for(uid):
            previous = self.load_readonly(uid)
            fresh = self._default_factory(uid)
            if previous is not None and RECEIPTS in previous:
                fresh[RECEIPTS] = previous[RECEIPTS]
            self._atomic_write(self._save_path(uid), fresh)
            return fresh

    def update_existing(self, uid, operation):
        # The kit's mutate() creates missing farms and always rewrites on success.
        # A replay must neither create a farm nor trigger another write.
        with self._lock_for(validate_id(uid)):
            save = self.load_readonly(uid)
            changed, result = operation(save)
            if changed:
                self._atomic_write(self._save_path(uid), save)
            return result


class Farms:
    def __init__(self, directory, factory, npc):
        self.store = FarmStore(directory, factory)
        self.npc = public_farm(npc)

    def neighbors(self, identity):
        allowed = filter_neighbors_by_friends(
            {uid: uid for uid in identity.friend_ids}, identity.player_id, identity.friend_ids
        )
        result = {NPC: deepcopy(self.npc)}
        for uid in allowed:
            snapshot = self.store.load_readonly(validate_id(uid))
            if snapshot is not None:
                result[uid] = public_farm(snapshot)
        return result

    def run(self, identity, operation, *, social=True):
        uid = validate_id(identity.player_id)
        # Acquire and release each Friend's read lock BEFORE locking our own
        # save. Two Friends visiting each other cannot deadlock.
        neighbors = self.neighbors(identity) if social else {}

        def batch(save):
            info = save["userInfo"]
            info.setdefault("attr", {})["name"] = identity.player_name
            info["player"]["userId"] = uid
            save["flashHotParams"]["ZYNGA_USER_ID"] = uid
            # initUser serializes the entire farm. Keep Admin metadata private
            # until the response is encoded, then persist it with the batch.
            receipts = save.pop(RECEIPTS, None)
            token = _current.set(Visit(identity, save, neighbors))
            try:
                return operation(uid)
            finally:
                _current.reset(token)
                if receipts is not None:
                    save[RECEIPTS] = receipts

        # Dispatch and response encoding must succeed before the atomic replace.
        return self.store.run_batch(uid, batch)

    def reset(self, identity):
        self.store.reset_save(validate_id(identity.player_id))


def bind_batch(body, uid):
    """Normalize the pinned gateway's [header, requests, ...] AMF body."""
    if not isinstance(body, (list, tuple)) or len(body) < 2:
        raise ValueError("Missing batch")
    # Discard the entire client-supplied header, including session credentials.
    requests = body[1]
    if isinstance(requests, dict):
        requests = [requests[k] for k in sorted(requests, key=int)]
    if not isinstance(requests, (list, tuple)) or not requests or len(requests) > 1000:
        raise ValueError("Invalid batch size")
    for command in requests:
        if not isinstance(command, dict) or not isinstance(command.get("functionName"), str):
            raise ValueError("Invalid command")
        if "sequence" not in command or "params" not in command:
            raise ValueError("Missing command fields")
    return [{"uid": uid}, requests]
