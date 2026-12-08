---
type: user-story
title: Register as a guest
description: A guest registers with email and display name (no password) plus an optional initial RSVP (wedding + whale-watch counts, changeable later); the registration starts in pending state, the guest confirms their email, and then it waits for an admin decision. The admins are alerted about the new registration by email (with approve/reject links) as soon as it is made.
generated: { by: pi/Qwen3.8-27B-TEE, at: 2026-10-24T17:02:53Z }
---

# Register as a guest

**As a** guest of the wedding,
**I want to** register my email and display name (no password),
**so that** I can confirm my address, be approved, and get access to the
site.

## Flow

1. Guest opens the site (public landing is visible without an account)
   and chooses "register".
2. Form collects **email and display name** (there is no password) and
   **optional initial RSVP counts** — wedding and whale-watch party
   sizes, each blank ("not sure yet") or 0–8, with a note that they can
   be changed later and don't count toward the headcount until the
   registration is approved. The FE validates (non-empty, email shape,
   whole numbers 0–8 when a count is given) before calling the API.
3. The magic-link signup call (GoTrue `/otp`, see [Client
   authentication](/client-auth.md) Flow 1, which carries the counts in
   the signup metadata) succeeds → the DB trigger
   creates the registration row in `pending` — with the initial RSVP
   counts when they were given — → GoTrue emails a
   **confirm-your-email** link (**step 1 of 2 for initial login**). No
   session yet; the FE shows a
   "check your email to confirm your address" screen. In passing the
   FE fires [notify-registration](../api/notify-registration.md) — the
   admins get an email about the new registration (best effort; a
   fallback re-fires it once the guest is signed in on the
   awaiting-approval screen).
4. Guest clicks the confirmation link → the account is confirmed and a
   session is established in this browser → the guest lands on the
   **"awaiting approval"** screen (no site content yet).
5. An admin later approves (see
   [Review registrations](/review-registrations.md)) → the guest receives
   an email with their **login link** (**step 2 of 2**, see
   [Sign in with a login link](/sign-in-with-login-link.md)) → guest
   content.

## Acceptance criteria

- [ ] A new registration always lands in `pending` and unconfirmed — no
      path (UI or hand-crafted request) can create a row in any other
      state or claim a verification timestamp.
- [ ] An initial RSVP given at registration (before any email
      confirmation) is stored on the row, is changeable later from the
      [RSVP](/rsvp-party-size.md) page, and does not count toward the
      hosts' headcounts until the row is approved; blank counts stay
      null ("hasn't rsvp'd"), and an out-of-range count is refused by
      the form before any signup call goes out.
- [ ] Email confirmation is on: **no session exists before the guest
      clicks the confirmation link**; after clicking it, the guest is
      signed in and sees the awaiting-approval screen with their display
      name.
- [ ] Registration works with no password anywhere in the flow.
- [ ] Re-registering with an existing email fails with a friendly
      "account already exists — sign in" message; the guest signs in
      instead (a rejected account leads to the rejection screen).
- [ ] The guest role is **not** held and **no login link has been sent**
      before approval (verified in the DB).

## Business rules

- **The admins are alerted about every new registration:** the
  registration emails every admin the guest's details with approve and
  reject deep links — at most one alert per registration (idempotent
  stamp), and only for the *new* `pending` registration, never again on
  re-approval. A guest who never confirms their email is only alerted
  about if the signup-time call got through (the fallback needs a
  session); such rows still appear in the admin's list. Mechanics in
  [notify-registration](../api/notify-registration.md).
- **One registration per email** — the register form probes for an
  existing email before signing up (the probe emails that account a login
  link in passing), the magic-link endpoint never creates a duplicate
  (a known email is linked to the existing account), and `users.email`
  is unique.
- **Two gates before access:** (1) email verification — automated, via
  Supabase's confirmation email or the login link itself (GoTrue confirms
  an unconfirmed email when a magiclink is redeemed), proving the guest
  controls the address; (2) admin approval — the human vouching (see
  [users](../db/users.md)). Both must pass, in **either order** — an admin
  may approve an unconfirmed email, in which case the approval email's
  login link doubles as the confirmation; no login link is ever sent
  before approval.
- **Registration data is minimal:** email + display name, no password —
  passwordless by design, not a v1 limitation.
- **An initial RSVP at registration is optional:** the form's two count
  fields are blank by default; when given, they ride along in the signup
  metadata and the row-creation trigger
  ([users](../db/users.md)) copies them onto the row. A hand-crafted
  insert still can't claim counts (the guard). The counts join the
  headcounts only while the row is approved — see
  [RSVP for the wedding and the whale watch](/rsvp-party-size.md).
- **A rejected user cannot re-register** (their auth account exists);
  only an admin can re-approve them. Rejection ends link eligibility — a
  previously emailed link may still be exchangeable briefly, but a
  rejected user gets nothing from it (RLS + rejection screen; see
  [Sign in with a login link](/sign-in-with-login-link.md)).
- **A temp-rejected confirmation email is not a failed registration:**
  the signup call can 500 when the recipient's gateway temp-rejects the
  confirmation mail (observed: umich.edu); the whole signup rolls back
  with it, so the FE retries a few times with backoff and, if that still
  fails, tells the guest to try again in a few minutes — never a dead
  end. (Recipient-gateway policy; [bugs](../platform/bugs.md).)
- The confirmation email uses Supabase's auth email template; the
  post-approval email is our own invite (edge function; provider —
  [project notes](../platform/project.md)).

## Depends on

- [users](../db/users.md) (row-creation trigger, confirmation mirror,
  guard trigger, RLS, `admin_notified_at` stamp)
- [Client authentication](../api/client-auth.md) (signup + confirmation
  contract)
- [RSVP for the wedding and the whale watch](/rsvp-party-size.md) (what
  the initial counts become; where they can be changed)
- [notify-registration](../api/notify-registration.md) (the admin alert)
- [Sign in with a login link](/sign-in-with-login-link.md) (what step 2
  looks like)
- [Access by approval status](/access-by-approval-status.md) (what the
  pending screen is)
