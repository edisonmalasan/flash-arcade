# Per-title subdomain origin isolation with unified launch tickets

Every target Flash **Emulator** expects to own root-relative paths on its origin (`/files/.../gateway.php`, `/dynamic.flash1.dev.socialpoint.es/...`, `/g/rpc/`, `/assets/...`, `/socket`), and legacy Flash or Ruffle game pages must not share a browser origin or cookie jar with the main hub's platform session. We will host the web hub at `<domain>` and route each **Title** on its own subdomain (`<title-slug>.play.<domain>`) under wildcard TLS, using the same single-use **Launch Ticket** exchange for both `Web` and `Desktop` launches to mint a **Title**-scoped `HttpOnly` session cookie.

## Considered Options

- **Path-prefix routing (`<domain>/play/<title-slug>/...`):** Avoids wildcard TLS and extra DNS records, but breaks hardcoded root-relative SWF/AMF URLs across every **Emulator** and shares browser origin security boundaries with the main hub.

## Consequences

- Upstream SWFs and **Emulator** routes work without fragile path-prefix rewriting.
- Browser `localStorage`, Ruffle `SharedObject`s, CSP policies, and any XSS blast radius stay confined to a single **Title** origin.
- Both `Web` and `Desktop` **Delivery Channels** share one uniform **Launch Ticket** redemption flow.
