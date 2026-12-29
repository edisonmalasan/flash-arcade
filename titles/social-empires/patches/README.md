# Overlay for AcidCaos/socialemperors f642e0b

The Dockerfile checks out only the pinned Python modules, GPL license,
configuration patches, initial village, NPCs and quests. It applies
`0001-command.patch` with `git apply` during the build.

* The patch passes a transaction-local village into `command` and
  `do_command`. It removes the import of `sessions`, the direct write,
  unused envelope fields and raw argument logging. Three client-controlled
  gift array expansions share a bounded helper.
* `adapter/web.py` replaces `server.py` and routes only supported requests.
  It decodes native form frames and JSON batches before passing commands into
  the locked mutation. The upstream Flask application is never imported.
* `adapter/game.py` replaces `sessions.py`, `get_player_info.py` and the
  path-based quest lookup. It initializes saves from `villages/initial.json`
  and indexes NPC and quest files at startup.
* `adapter/host.py` replaces the upstream template and download handler.
  It retains the three legacy SWF aliases and the default client selected
  by upstream's new-village flow.

When changing the pin, check the patch against a clean upstream checkout,
review command handlers for new persistence paths, and test a native command
batch against two independent Players before deployment.
