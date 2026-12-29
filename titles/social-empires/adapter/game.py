"""Native village format, ownership and read-only Neighbor projection."""

import json
import secrets
import time
from copy import deepcopy
from pathlib import Path

from flash_arcade_adapter import LockedAtomicJsonSaveStore, filter_neighbors_by_friends

# Upstream keeps these alternate Arthur maps visitable but off the Friend bar.
ARTHUR = {"100000030", "100000031", "100000032"}
RESOURCES = ("coins", "xp", "level", "stone", "wood", "food")
PUBLIC_INFO = ("pid", "name", "pic", "default_map", "map_names", "map_sizes", "world_id")


class Villages:
    def __init__(self, villages: Path, saves: Path, version: str):
        self.version = version
        self.initial = json.loads((villages / "initial.json").read_bytes())
        self.npcs = {}
        for path in sorted(villages.glob("*.json")):
            if path.name != "initial.json":
                npc = json.loads(path.read_bytes())
                self.npcs[str(npc["playerInfo"]["pid"])] = npc
        self.quests = {p.stem: p for p in (villages / "quests").glob("*.json")}
        self.store = LockedAtomicJsonSaveStore(saves, self.new_village)

    def new_village(self, player_id):
        village = deepcopy(self.initial)
        village["version"] = self.version
        village["playerInfo"].update(pid=player_id, sp_ref_uid=player_id)
        village["maps"][0]["timestamp"] = int(time.time())
        village["privateState"]["dartsRandomSeed"] = secrets.randbelow(65536)
        return village

    def _visible(self, identity):
        # Never enumerate saves. Do not acquire another Player's lock inside mutate().
        friends = {}
        for fid in set(identity.friend_ids) - {identity.player_id}:
            save = self.store.load_readonly(fid)
            if save and save["playerInfo"]["pid"] == fid:
                friends[fid] = save
        return filter_neighbors_by_friends(
            friends, identity.player_id, identity.friend_ids,
            (v for key, v in self.npcs.items() if key not in ARTHUR),
        )

    @staticmethod
    def _public_info(village):
        info = village["playerInfo"]
        return {k: info[k] for k in PUBLIC_INFO if k in info}

    def neighbors(self, identity):
        result = []
        for village in self._visible(identity):
            info = self._public_info(village)
            town = village["maps"][0]
            info.update({key: town[key] for key in RESOURCES})
            result.append(info)
        return result

    def fb_friends_str(self, identity):
        return [{"uid": v["playerInfo"]["pid"], "pic_square": "/img/profile/1025.png"}
                for v in self._visible(identity)]

    def player_info(self, identity, target, map_index):
        now = int(time.time())
        if target == identity.player_id:
            def record_login(save):
                save["playerInfo"]["last_logged_in"] = now

            village, _ = self.store.mutate(identity.player_id, record_login)
            info = village["playerInfo"]
            private = village["privateState"]
            neighbors = self.neighbors(identity)
        elif target in self.quests:
            return json.loads(self.quests[target].read_bytes())
        elif target in self.npcs:
            village = self.npcs[target]
            info = village["playerInfo"]
            private = village["privateState"]
            neighbors = []
        elif target in identity.friend_ids:
            village = self.store.load_readonly(target)
            if not village or village["playerInfo"]["pid"] != target:
                return None
            info = self._public_info(village)
            private = {}
            neighbors = []
        else:
            return None

        if not 0 <= map_index < len(village["maps"]):
            return None
        return {
            "result": "ok", "processed_errors": 0, "timestamp": now,
            "playerInfo": info, "map": village["maps"][map_index],
            "privateState": private, "neighbors": neighbors,
        }
