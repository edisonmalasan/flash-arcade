# Social Warriors overlay at c3fceeb

The image selects the command engine, helper modules, license, configuration,
mods and village templates from the pinned tree. It omits the original HTTP
server, login templates, client assets and sessions module.

`command.patch` passes the dictionary held by `LockedAtomicJsonSaveStore.mutate`
through `command` and `do_command`. It removes the global session lookup and
the second, unlocked save. A failed batch never reaches the atomic replacement.

`python -m adapter` supplies the HTTP routes, initializes villages with the
upstream migration function, calls the upstream login reset logic and projects
visits. General Mike's two IDs both select village 100000030. As upstream does,
the adapter excludes Mike and quests from ordinary Friend lists.

To check a rebase, run `git apply --check <path-to-command.patch>` from a clean
upstream checkout, then verify the command signature and test a complete batch.
