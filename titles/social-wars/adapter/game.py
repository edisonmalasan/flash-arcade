"""Social Warriors village operations. Only the gateway selects the writable save."""

import json
import time
from copy import deepcopy
from pathlib import Path

from flash_arcade_adapter import filter_neighbors_by_friends

from .grants import VillageStore

MIKE = ("100000030", "100000031")
RESOURCES = ("xp", "level", "gold", "wood", "oil", "steel")


def load_villages(directory):
    villages = {}
    for path in directory.glob("*.json"):
        if path.name != "initial.json":
            village = json.loads(path.read_bytes())
            villages[village["playerInfo"]["pid"]] = village
    return villages


class Game:
    def __init__(self, root, *, command, reset_stuff, migrate, config, saves_dir=None):
        villages = Path(root) / "villages"
        self.initial = json.loads((villages / "initial.json").read_bytes())
        self.npcs = load_villages(villages)
        self.quests = load_villages(villages / "quest")
        self.command = command
        self.reset_stuff = reset_stuff
        self.migrate = migrate
        self.config = config
        self.store = VillageStore(saves_dir or Path(root) / "saves", self.new_save)

    def new_save(self, player_id):
        save = deepcopy(self.initial)
        save["version"] = None
        save["playerInfo"]["pid"] = player_id
        save["maps"][0]["timestamp"] = int(time.time())
        save["privateState"]["timeStampDartsReset"] = 0
        self.migrate(save)
        return save

    def neighbors(self, identity):
        def summary(village):
            return {**village["playerInfo"],
                    **{key: village["maps"][0][key] for key in RESOURCES}}

        # Hold only one save lock at a time and retain just the public summaries.
        friends = {}
        for fid in set(identity.friend_ids) - {identity.player_id}:
            save = self.store.load_readonly(fid)
            if save:
                friends[fid] = summary(save)
        static = [summary(v) for pid, v in self.npcs.items() if pid not in MIKE]
        return filter_neighbors_by_friends(
            friends, identity.player_id, identity.friend_ids, static
        )

    def player_info(self, identity):
        def login(save):
            self.migrate(save)
            save["playerInfo"]["last_logged_in"] = int(time.time())
            self.reset_stuff(save)

        save, _ = self.store.mutate(identity.player_id, login)
        info = self.info(save, 0)
        info["neighbors"] = self.neighbors(identity)
        return info

    @staticmethod
    def info(village, index, *, friend=False):
        if not village or not 0 <= index < len(village["maps"]):
            return None
        return {
            "result": "ok",
            "processed_errors": 0,
            "timestamp": int(time.time()),
            "playerInfo": village["playerInfo"],
            "map": village["maps"][index],
            "privateState": {} if friend else village["privateState"],
        }

    def visit(self, identity, target, index):
        if target in MIKE:
            return self.info(self.npcs[MIKE[0]], index)
        if target.startswith("100000") and target.isdecimal():
            return self.info(self.quests.get(target), index)
        if target in self.npcs:
            return self.info(self.npcs[target], index)
        if target != identity.player_id and target in identity.friend_ids:
            return self.info(self.store.load_readonly(target), index, friend=True)
        return None

    def execute(self, identity, data):
        # A batch can be empty after the adapter removes stale flash_debug snapshots.
        if not data["commands"]:
            return

        def apply(save):
            self.migrate(save)
            self.command(save, data)

        self.store.mutate(identity.player_id, apply)
