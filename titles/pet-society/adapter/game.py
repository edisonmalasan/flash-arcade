import hashlib
from contextvars import ContextVar

from .storage import BinaryStore

# The patched Emulator resolves every profile_handler access through this binding.
current_profile = ContextVar("pet_society_profile")


def playfish_uid(player_id: str) -> int:
    # NetworkUid.playfishUid is a nonzero uintvar31. Never use it as a storage key.
    digest = hashlib.sha256(player_id.encode("ascii")).digest()
    return 1 + int.from_bytes(digest[:8], "big") % 0x7fffffff


def session_token(identity) -> str:
    # The gateway session ID is itself a cookie credential. Keep it out of Flash.
    return hashlib.sha256(f"pet-society:{identity.session_id}".encode()).hexdigest()


class Game:
    def __init__(self, store: BinaryStore, seed: bytes, profile_type, network_uid,
                 input_stream, handle_message):
        self.store = store
        self.seed = seed
        self.profile_type = profile_type
        self.network_uid = network_uid
        self.input_stream = input_stream
        self.handle_message = handle_message
        self.npc_ids = {friend.id for friend in self._decode(seed).friends}

    def _decode(self, data):
        profile = self.profile_type()
        profile.load_bytes(data)
        return profile

    def _profile(self, player_id, saved):
        profile = self._decode(self.seed if saved is None else saved)
        uid = playfish_uid(player_id)
        profile.user.id = self.network_uid(2, str(uid), uid)
        profile.friends = [npc for npc in profile.friends if npc.id in self.npc_ids]
        return profile

    def reset(self, player_id):
        def fresh(_):
            return self._profile(player_id, None).serialize(), b""

        self.store.transact(player_id, fresh, reset=True)

    def rpc(self, identity, body: bytes) -> bytes:
        stream = self.input_stream(body)
        stream.readUint8()  # encapsulation
        message = stream.readUint8()
        stream.readString()  # discard the client-supplied session
        context = {"session_id": session_token(identity)}

        def dispatch(saved):
            profile = self._profile(identity.player_id, saved)
            binding = current_profile.set(profile)
            try:
                payload = self.handle_message(message, stream, context)
                return profile.serialize(), bytes((0, message)) + payload
            finally:
                current_profile.reset(binding)

        return self.store.transact(identity.player_id, dispatch)
