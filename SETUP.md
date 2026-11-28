# Member web app: setup

This branch (`member-app`) turns the council page into a real website with member sign-in.
Nothing here is live until the three accounts below exist and the steps are done.

## What each piece does

| File | Job |
|---|---|
| `index.html` | The council page (built from the prototype by `build_app.py`). |
| `app-shim.js` | Connects the page to real sign-in, storage and council answers. |
| `api/council.js` | The only place the Anthropic API key is used. Checks the member's sign-in, applies a daily limit, calls Claude. |
| `api/config.js` | Hands the browser the two public Supabase values. |
| `supabase/schema.sql` | Creates the database tables and the access rules. |

## Steps

1. **Supabase**: create a project. Open the SQL editor, paste all of `supabase/schema.sql`, run it.
2. **Supabase sign-in emails**: Authentication, URL Configuration. Set "Site URL" to your website address from step 4 and add the same address under "Redirect URLs".
3. **Anthropic**: create an API key at console.anthropic.com and set a monthly spending limit.
4. **Vercel**: import this GitHub repository. In Settings, Git, set the Production Branch to `member-app`. In Settings, Environment Variables, add:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | Supabase, Project Settings, API, Project URL |
   | `SUPABASE_ANON_KEY` | same page, "anon public" key |
   | `SUPABASE_SERVICE_ROLE_KEY` | same page, "service_role" key. Secret, never share it |
   | `ANTHROPIC_API_KEY` | the key from step 3. Secret |
   | `DAILY_LIMIT` | optional. Claude calls per member per day, default 60 (one council session uses several) |
   | `COUNCIL_MODEL` | optional. Default `claude-opus-5-5` |
   | `COUNCIL_EFFORT` | optional. Default `medium` |
   | `WEB_SEARCHES` | optional. Web searches allowed per trend refresh, default 5 |

   Then redeploy.
5. **Make yourself the owner**: sign in once on the website with your own email, then run this in the Supabase SQL editor with your address:
   `update public.profiles set role = 'owner' where email = 'you@synergies4.com';`

## Who can reach what

- **Visitor (not signed in)**: the prepared sample session only. No storage, no live answers.
- **Member (any other email)**: asks questions, sees their own history and all member questions. Cannot read the Partners Only room or the event log; the database refuses, not just the page.
- **Partner (any @synergies4.com email)**: everything a member can do, plus the Partners Only room, twin knowledge, guests and reviewing twin answers on member questions.
- **Owner**: a partner who also confirms partner seats.

## Trending questions use real web search

On this website the trend scan searches the live internet (articles, forums, social posts) and shows each trend's source and link. It runs for every signed-in member when the page opens and when the role changes, so each visit costs a few searches plus one Claude call. Web search must be switched on for your organization in the Anthropic Console (Settings, Privacy), or the scan falls back to an answer without sources.

## Not done yet

- Email notifications to partners when a member question arrives.
- Payments.
- Coach Luma's voice uses the browser's built-in speech here, not the Claude voice. Speak-to-type is off.
- This code has been tested against stand-ins only. The first real deployment is the real test.
