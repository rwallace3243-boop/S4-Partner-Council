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
2. **Supabase sign-in** (Authentication menu):
   - URL Configuration: set "Site URL" to your website address from step 4 and add the same address under "Redirect URLs".
   - Sign In / Providers, Email: keep "Confirm email" on. Minimum password length 6 is the default, which matches the sign-up form.
   - Emails, Templates: in both "Confirm signup" and "Magic Link", put the code in the message, for example `Your Synergies4 code is {{ .Token }}`. The website asks the member to type that 6-digit code. Set the code length to 6 under Email provider settings if it is not already.
   - Emails, SMTP Settings: Supabase's built-in sender only allows a few emails an hour and is meant for testing. Before real members sign up, connect a sending service (Resend, SendGrid, Postmark or your Microsoft 365 mailbox) so codes come from a synergies4.com address.
3. **Anthropic**: create an API key at console.anthropic.com and set a monthly spending limit.
4. **Vercel**: import this GitHub repository. In Settings, Git, set the Production Branch to `member-app`. In Settings, Environment Variables, add:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | Supabase, Project Settings, API, Project URL |
   | `SUPABASE_ANON_KEY` | same page, "anon public" key |
   | `SUPABASE_SERVICE_ROLE_KEY` | same page, "service_role" key. Secret, never share it |
   | `ANTHROPIC_API_KEY` | the key from step 3. Secret |
   | `DAILY_LIMIT` | optional. Claude calls per member per day, default 400. One live session is about 20 calls, because every twin is its own AI agent |
   | `COUNCIL_FAST_MODEL` | optional. Model for Coach Luma's short moderating calls. Default `claude-sonnet-5-5` |
   | `GOOGLE_TTS_API_KEY` | optional. Google Cloud Text-to-Speech key. Gives Coach Luma a natural voice for signed-in members (`GOOGLE_TTS_VOICE` picks the voice, default `en-US-Chirp3-HD-Aoede`) |
   | `ELEVENLABS_API_KEY` | optional. Gives Coach Luma a natural voice for signed-in members. Without it the visitor's browser voice is used |
   | `ELEVENLABS_VOICE_ID` | optional. Which ElevenLabs voice to use. Default is "Rachel" |
   | `OPENAI_API_KEY` | optional. Alternative to ElevenLabs for the natural voice (`OPENAI_TTS_VOICE` picks the voice, default `sage`) |
   | `COUNCIL_MODEL` | optional. Default `claude-opus-5-5` |
   | `COUNCIL_EFFORT` | optional. Default `medium` |
   | `WEB_SEARCHES` | optional. Web searches allowed per trend refresh, default 5 |
   | `SMS_VERIFY` | optional. `off` (default), `optional` or `required`. See "Text codes" below |

   Then redeploy.
5. **Make yourself the owner**: sign in once on the website with your own email, then run this in the Supabase SQL editor with your address:
   `update public.profiles set role = 'owner' where email = 'you@synergies4.com';`

## Who can reach what

- **Visitor (not signed in)**: the prepared sample session only. No storage, no live answers.
- **Member (any other email)**: asks questions, sees their own history and all member questions. Cannot read the Partners Only room or the event log; the database refuses, not just the page.
- **Partner (any @synergies4.com email)**: everything a member can do, plus the Partners Only room, twin knowledge, guests and reviewing twin answers on member questions.
- **Owner**: a partner who also confirms partner seats.

## Website address: www.s4council.com

The domain was bought on Cloudflare (2026-11-28). To point it at the website:

1. Vercel, your project, Settings, Domains: add `www.s4council.com` and `s4council.com`. Vercel shows the DNS records it wants.
2. Cloudflare, the s4council.com zone, DNS, Records: add those records (normally a CNAME for `www` to `cname.vercel-dns.com` and an A record for `@`). Set each to "DNS only" (grey cloud) so Vercel can issue the certificate.
3. Supabase, Authentication, URL Configuration: set "Site URL" to `https://www.s4council.com` and add it under "Redirect URLs".
4. When you connect an email sending service for the codes, verify s4council.com (or synergies4.com) there; it gives you a few more DNS records to add in Cloudflare.

## How members sign in

Until a mail-sending service is connected under Supabase, Authentication, Emails, SMTP Settings, Supabase does not allow the email text to be edited, so the confirmation email carries a link instead of a 6-digit code. The site accepts either: clicking the link signs the member in. Supabase's built-in sender is also limited to a couple of emails an hour.

A member signs up with an email and a password (6 characters or more). Supabase emails a 6-digit code; the login only works after the member types it in, which proves the address is theirs. That matters for partners too: nobody gets partner access by typing a synergies4.com address they cannot open. "Forgot password" emails a code and then asks for a new password. Passwords are stored by Supabase as one-way hashes; nobody at Synergies4 can read them.

## Text codes to a cell phone (optional)

The page can also text a 6-digit code to a member's cell. This needs a texting service, which costs a little per message:

1. Open a Twilio account (or MessageBird or Vonage) and get a sending number. US numbers need a short carrier registration.
2. Supabase, Authentication, Sign In / Providers, Phone: turn it on and paste the Twilio details there.
3. In Vercel set `SMS_VERIFY` to `optional` (signed-in members see a "Verify cell" button) or `required` (no council answers until the cell is verified), then redeploy.

Leave `SMS_VERIFY` unset until steps 1 and 2 are done.

## Trending questions use real web search

On this website the trend scan searches the live internet (articles, forums, social posts) and shows each trend's source and link. It runs for every signed-in member when the page opens and when the role changes, so each visit costs a few searches plus one Claude call. Web search must be switched on for your organization in the Anthropic Console (Settings, Privacy), or the scan falls back to an answer without sources.

## Not done yet

- Email notifications to partners when a member question arrives.
- Payments.
- Coach Luma's voice uses the browser's built-in speech here, not the Claude voice. Speak-to-type is off.
- This code has been tested against stand-ins only. The first real deployment is the real test.
