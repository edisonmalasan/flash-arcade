# Emulator changes at 1c6de79

The Docker source stage checks out the Python package, license and trusted seed only.
It runs `git apply /patches/cloud-save.patch` in that checkout, then copies
`call_type_init.py` over `handling/call_types/call_type_init.py`. The image
excludes the original Flask routes, static directory and file picker behavior.

* The package initializer binds `profile_handler` to the adapter's request-local
  `ContextVar` through Werkzeug's `LocalProxy`. Catalog loading moves to startup.
* `Profile` decodes bytes and returns serialized bytes. The SAVE handler leaves
  persistence to the outer transaction. The batch dispatcher propagates errors
  so that exceptions discard all changes, including prior successful subcalls.
* The INIT overlay consumes the server string and URL variables without logging
  either, then echoes the adapter's session token. LOAD and cafe handlers already
  read only the bound profile. Purchase handlers parse network UIDs but never
  select profiles with them. Audit visit IDs do not route writes.
* The adapter rejects nested batches, batches over 128 calls, mystery-box orders
  over 100, and overlong uintvar32 encodings to bound work on the shared process.

Run the image build smoke test when rebasing. Audit all new global state, identity
fields, file I/O and Neighbor handlers before enabling another upstream revision.
