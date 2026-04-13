# Internet deployment: authentication, admin boundary, paywall

This document describes how the MVP is **designed** to be exposed on the public internet while keeping **operator control** on private infrastructure.

## Goals

1. **End users** can register (when enabled), sign in with JWT, and **manage only their own RSS sources** on the free tier.
2. **Paid tier** (flag on the user row, set by you or a future billing webhook) unlocks **non-RSS connector types** listed in `PAID_USER_CONNECTOR_TYPES`.
3. **Shared / org connectors** (`owner_user_id` null) are visible to all signed-in users and guests (when `USER_AUTH_ENABLED=0`), but **only the operator** (valid `ADMIN_TOKEN` + optional network rule) can create or mutate them.
4. **Model providers, API keys, system maintenance, preview-draft probes, and n8n wiring** stay on **Admin routes** protected by `ADMIN_TOKEN` (and optionally **private-network enforcement**).
5. **Stripe (or another PSP)** is not wired yet: treat `subscription_tier = paid` as a **manual or future-webhook** flag.

## Environment flags (API)

| Variable | Purpose |
|----------|---------|
| `USER_AUTH_ENABLED` | `1` turns on JWT auth, connector ownership, and free/paid connector rules. |
| `PUBLIC_USER_REGISTRATION` | `1` allows `POST /api/auth/register`. Turn off for invite-only; create users via SQL or a future admin UI. |
| `ADMIN_TOKEN` | **Required for meaningful admin** when `USER_AUTH_ENABLED=1`. Without it, nobody is treated as operator-admin for connector scope. |
| `ADMIN_ENFORCE_PRIVATE_NETWORK` | `1` rejects **all** admin-token routes unless the client IP is loopback or RFC1918 (see `security/user_auth.py`). Use with care behind Docker/reverse proxies; set `TRUST_X_FORWARDED_FOR=1` only if your edge strips untrusted `X-Forwarded-For`. |
| `FREE_USER_RSS_CONNECTOR_MAX` | Max RSS connectors per **free** user (default `5`). |
| `PAID_USER_CONNECTOR_TYPES` | Comma list of extra types allowed for **paid** users (default includes `rest`, `scraper`, `opendata`, etc.). |
| `JWT_EXPIRE_DAYS` | Access token lifetime (default `14`). |
| `SECRET_KEY` | Signs JWTs (already required). |

## Frontend

| Variable | Purpose |
|----------|---------|
| `VITE_SHOW_ADMIN_NAV` | Set to `false` in production builds to **hide the Admin nav link** (operators use a bookmark or separate host). |

## API behavior summary

- **`USER_AUTH_ENABLED=0`** (default): previous behavior — connector CRUD requires admin when `ADMIN_TOKEN` is set; list is unfiltered.
- **`USER_AUTH_ENABLED=1`**:  
  - **List connectors**: shared (`owner_user_id` null) + own rows; operator-admin sees all.  
  - **Create**: operator-admin (valid `ADMIN_TOKEN` + `require_admin`) creates **shared** rows (`owner_user_id` null). Signed-in **user** creates **owned** rows; free = RSS only + cap; paid = extra types per env.  
  - **Mutate** (patch, delete, poll, keywords, test): owner or operator-admin only; **not** shared rows for self-serve users.

## Roadmap (not implemented here)

- **Stripe Checkout + webhook** → set `subscription_tier` and optional `stripe_customer_id`.
- **Scoped chat sessions** per `user_id` to prevent cross-tenant session leakage.
- **Email verification** and password reset.
- **Separate admin hostname** + mTLS or VPN-only bind for `/api/admin/*`.

## Promoting a user to paid (manual)

```sql
UPDATE "user" SET subscription_tier = 'paid' WHERE email = 'customer@example.com';
```

(Adjust table name quoting for your Postgres version.)
