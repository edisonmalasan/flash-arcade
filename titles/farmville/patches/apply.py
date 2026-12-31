"""Build-time overlay for AcidCaos/farmvillage 2dc25ca. Run in its source root."""

from pathlib import Path


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Expected one patch anchor {old!r}")
    return text.replace(old, new)


def section(text, start, end):
    left = text.index(start)
    return text[left:text.index(end, left)]


def patch_player(src):
    # Preserve the starter farm, migrations and native social payloads only.
    return (
        section(src, "import os", "__villages =")
        + "from adapter.farms import session, village, neighbor_uids\n\n"
        + section(src, "__initial_village =", "# Load saved villages")
        + "def new_village(UID):\n    ts_now = timestamp_now()\n"
        + section(src, "    # Copy init", "    # Memory saves")
        + '    return village\n\n'
        + 'def profile_pic(uid):\n    return "/img/profile/acid.48.jpg" if uid == "AcidCaos" else ""\n\n'
        + section(src, "def neighbor_metadata", "def get_player")
        + section(src, "def social_network_friends", "# Persistency")
    )


def patch_server(src):
    # Keep the service dispatcher. No Flask routes, automatic asset download,
    # session cookies, untrusted log payloads or direct disk writes survive.
    loop = section(src, "        response = {", "    save_session(UID)")
    loop = replace(loop, "            log_unhandled_command(reqq.functionName, reqq['params'])", "")
    loop = loop.replace("reqq.functionName", 'reqq["functionName"]')
    loop = replace(loop, '            neighbor_id = reqq[\'params\'][0]',
                   '            neighbor_id = reqq["params"][0]\n            require_neighbor(str(neighbor_id))')
    return (
        "import commands\nfrom adapter.farms import require_neighbor\nfrom engine import timestamp_now\n\n"
        "def dispatch(UID, reqs):\n    resps = []\n    for reqq in reqs:\n"
        + loop
        + '    return {"serverTime": timestamp_now(), "errorType": 0, "data": resps}\n'
    )


def patch_items(src):
    # All pinned callers go through these two lookups. Keep the AMF decoder
    # and its JSON output, including existing local installations.
    return replace(src, section(src, "def load_items()", "def item_has_feature"), '''from adapter.catalog import Catalog


def load_items():
    global _cached_items
    if not os.path.exists(CACHE_ITEMS_JSON):
        _cache_items()
    _cached_items = Catalog(CACHE_ITEMS_JSON)


def get_item_by_name(name):
    return _cached_items.lookup("name", name)


def get_item_by_code(code):
    return _cached_items.lookup("code", code)


''')


def patch_commands(src):
    src = replace(src, "neighbor_metadata, save_session", "neighbor_metadata\nfrom adapter.farms import require_neighbor")
    src = replace(src, section(src, "    # The worked object arrives", "    # Reward the visitor"),
                  "    require_neighbor(host_id)\n\n")
    # Temporary object mappings must survive subsequent batches, but not a new launch.
    return replace(src, "    quests.start_session(save)", """    for obj in save["world"]["objectsArray"]:
        obj.pop("tempId", None)
    quests.start_session(save)""")


def patch_template(src):
    src = src.replace('"{{ user.name }}"', '{{ user.name|tojson }}')
    src = replace(src, ' (<a href="/">Log Out</a>)', '')
    src = replace(src, 'Every other save in /saves plus every static village in /villages',
                  'Accepted Friends with farms plus AcidCaos')
    src = replace(src, section(src, '            function getNonAppFriendsInfo()',
                               '            function checkForPublishPermission('),
                  '''            function getNonAppFriendsInfo() {
                document.getElementById('flashapp').onNonAppFriendsCallback({data: []});
            }
            function getNonAppFriendsInfoV2() {
                document.getElementById('flashapp').onNonAppFriendsV2Callback([]);
            }
''')
    src = replace(src, section(src, '                    if (method === "friends.getAppUsers")',
                               '                    } else if (method === "users.hasAppPermission")'),
                  '''                    if (method === "friends.getAppUsers") {
                        callback(getAppFriendIds(), null)
                    } else if (method === "friends.get") {
                        callback(getFriendData(), null)
                    } else if (method === "users.getLoggedInUser") {
                        callback(getUserInfo(), null)
                    } else if (method === "users.getInfo") {
                        callback([getUserInfo()], null)
''')
    for key in ("uid", "user_key", "fb_sig_user"):
        if "&" + key + "={{ user.uid }}" not in src:
            raise ValueError(f"Missing FlashVar {key}")
    return src


if __name__ == "__main__":
    for name, transform in (("player.py", patch_player), ("server.py", patch_server), ("items.py", patch_items),
                            ("commands.py", patch_commands), ("templates/play.html", patch_template)):
        path = Path(name)
        patched = transform(path.read_text(encoding="utf-8"))
        if path.suffix == ".py":
            compile(patched, name, "exec")
        path.write_text(patched, encoding="utf-8")
