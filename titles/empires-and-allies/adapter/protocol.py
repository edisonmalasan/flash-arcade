"""Only the actor comes from Flash Arcade. Numeric visit targets remain separate."""

from flash_arcade_adapter.auth import UNTRUSTED_IDENTITY_KEYS


def bind_amf(envelope, zid, allowed_worlds):
    envelope.headers.clear()
    for _, message in envelope.bodies:
        # Upstream dispatches body[1]. Replace the entire untrusted auth block.
        message.body[0] = {"uid": zid, "userId": zid, "zid": zid}
        for command in message.body[1]:
            for key in list(command):
                if str(key).lower() in UNTRUSTED_IDENTITY_KEYS | {"zid", "snuid"}:
                    del command[key]
            command["userId"] = zid
            if command["functionName"] == "WorldService.loadWorld":
                target = int(command["params"][0])
                if target != zid and target not in allowed_worlds():
                    raise PermissionError("Unknown Neighbor")
                command["params"][0] = target


def external_interface(identity, zid, picture, friends, app_ids):
    return {
        "getUserInfo": {
            "uid": zid, "zid": zid, "name": identity.player_name,
            "first_name": identity.player_name, "sex": "F", "pic_square": picture,
        },
        "getFriendData": friends,
        "getAppFriendIds": app_ids,
    }
