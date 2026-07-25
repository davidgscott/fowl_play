# Leaderboard setup

The leaderboard is **off by default**: with no config, the game builds and plays
exactly as before (no network, no UI). To turn it on, create a free Supabase
project, apply the schema, and provide two public values to the build.

## 1. Create a Supabase project
- Sign up at <https://supabase.com>, create a project.
- **Project Settings → API**: copy the **Project URL** and the **anon/public key**.
  (The anon key is public by design — Row-Level Security enforces access. It is
  safe to ship in the static bundle.)

## 2. Apply the schema
- **SQL Editor → New query**, paste all of [`supabase/schema.sql`](../supabase/schema.sql), run it.
  This creates `profiles`, `scores`, the `leaderboard` view, and the RLS policies.

## 3. Auth settings (dashboard → Authentication)
- **Providers → Anonymous**: enable **Allow anonymous sign-ins**.
- **Providers → Email**: enable it. We use **6-digit OTP codes**, not magic links,
  so they work inside the itch.io iframe.
- **Email Templates → "Confirm email change"**: make sure the template includes the
  **`{{ .Token }}`** variable (the 6-digit code). This is the email sent when a
  player links an address to their anonymous account.

## 4. Configure the build
**Local dev:** copy `.env.example` to `.env` and fill in:
```
VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR-ANON-KEY
```
Then `npm run dev`.

**GitHub Pages:** repo **Settings → Secrets and variables → Actions → Variables**,
add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. The deploy workflow already
passes them to `npm run build`.

**itch.io:** the export is a normal `npm run build`, so build with the env vars set
(e.g. from your `.env`), then re-zip `dist/` and re-upload. Without them the itch
build simply ships with the leaderboard disabled.

## 5. Verify
1. `npm run dev`, play, die → the game-over screen shows a claim panel.
2. Enter a name → **POST MY SCORE**. Check **Table Editor → scores** for the row.
3. Play again, die, add your email → enter the emailed 6-digit code → your row
   gains a **VERIFIED ✓** badge, and it's the *same* `user_id` (past scores kept).
4. **LEADERBOARD** button (title or game over) shows the ranked top 100.
5. Sanity-check RLS: in the SQL editor, try inserting a `scores` row with a random
   `user_id` as the `anon` role — it should be rejected.

## Notes / roadmap
- **Anti-cheat (v1):** scores are client-submitted and trusted; RLS only guarantees
  you can insert rows for *yourself*. To harden later, replace the direct insert
  with a `submit_score` security-definer RPC / Edge Function that bounds-checks
  score against wave and duration.
- **Phone login (later):** the schema and UI already accommodate it — enable the
  Phone provider (needs a paid SMS provider like Twilio) and add a phone branch to
  the claim widget.
- **Multiplayer (later):** the anonymous-first identity + `profiles` are the
  foundation. Add `matches` / presence via Supabase Realtime channels.
