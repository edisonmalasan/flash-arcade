# Mandatory verified email signup with trusted-provider allowlist

Public Flash preservation portals are frequent targets for automated throwaway accounts and disposable temp-mail signups, while email-less accounts prevent self-service password recovery and weaken moderation accountability. Every **Player** must register with a username, password, bot challenge (Turnstile/CAPTCHA), and a verified email address from a configurable allowlist of trusted email providers (such as Gmail, Outlook/Hotmail/Live, Yahoo, iCloud, and Proton).

## Considered Options

- **Optional email at signup (gating only social features):** Leaves solo play open to unlimited email-less throwaway accounts and still requires manual password resets for unverified **Players**.
- **Mandatory email with a disposable-domain blocklist:** Permits arbitrary custom domains, creating an ongoing cat-and-mouse race against rotating temp-mail domains.

## Consequences

- Some legitimate **Players** with custom, corporate, or university email domains cannot register unless their domain is added to the allowlist.
- Core platform infrastructure requires a transactional email sender (e.g., Resend, Postmark, or SES) from v0.1 for verification and password-reset flows.
