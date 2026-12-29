"""Friend-to-Neighbor projection helpers (ADR 0002)."""

from __future__ import annotations

from typing import Iterable, Mapping, TypeVar

T = TypeVar("T")


def filter_neighbors_by_friends(
    all_player_saves: Mapping[str, T],
    verified_player_id: str,
    accepted_friend_ids: Iterable[str],
    static_npcs: Iterable[T] = (),
) -> list[T]:
    """Returns only accepted mutual Friends' saves (never self or strangers) plus static NPCs."""
    allowed = {
        fid.strip()
        for fid in accepted_friend_ids
        if fid and fid.strip() and fid.strip() != verified_player_id
    }
    neighbors: list[T] = list(static_npcs)
    for fid in sorted(allowed):
        if fid in all_player_saves:
            neighbors.append(all_player_saves[fid])
    return neighbors
