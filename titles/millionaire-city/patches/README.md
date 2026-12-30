# Source overlay for b0ed9a3

[build.mjs](build.mjs) is used by both the Docker build and the host tests. It reads only selected blobs at `b0ed9a3200f34cdfc2c3daa3290f0de757a6c97c`, applies the overlay in memory and emits ESM using TypeScript. Missing section markers fail the build. No upstream working tree is modified.

- Retain the protocol envelopes, checksum, command service, starter bundle, NPC layouts, timer and rule logic. Replace the numeric singleton constant with a local protocol slot and require the external ID for new cities. Remove the saved-Neighbor database fallback from `get_world`.
- Route filesystem rules and item lookup to the read-only data tree. Extract the pinned server's case-insensitive lookup, rule filtering and free offline reward helpers. The local Express server, TLS shim, editable resources, legacy database and auto-reset repository are excluded.
- Keep the HTML host and Flash bridge, split CDN presentation assets from same-origin Flash data, remove the local editors and replace inactive footer links with the confirmed reset action.
- Extract only the pure universe and game config compatibility checks from `repository.ts` for Admin Grants. The adapter rejects incompatible saves without running the upstream backup or reseed paths.

To inspect the emitted files, run `node titles/millionaire-city/patches/build.mjs <empty-output-directory> b0ed9a3200f34cdfc2c3daa3290f0de757a6c97c` from the repository root with an output directory outside Git.
