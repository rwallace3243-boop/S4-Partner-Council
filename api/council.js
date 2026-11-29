// The only place the Anthropic API key is used. The browser sends the council prompt
// with the member's sign-in token; this function checks the token, applies a daily
// limit per member, calls Claude and returns the text.
import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@supabase/supabase-js";

const MODEL = process.env.COUNCIL_MODEL || "claude-opus-5-5";
const EFFORT = process.env.COUNCIL_EFFORT || "medium";
const FAST_MODEL = process.env.COUNCIL_FAST_MODEL || "claude-sonnet-5-5"; // short moderator calls
// A live session is about 20 separate calls: one per twin, one per reaction, and Coach Luma's moderating calls.
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 400); // Claude calls per member per day
const MAX_PROMPT_CHARS = 80000;
const WEB_SEARCHES = Number(process.env.WEB_SEARCHES || 5); // searches allowed per trend refresh

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ code: "method_not_allowed" });

  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ code: "not_signed_in" });
  const { data: auth, error: authError } = await admin.auth.getUser(token);
  if (authError || !auth?.user) return res.status(401).json({ code: "not_signed_in" });
  // Only people who proved their email (and, if you require it, their cell phone) get council answers.
  if (!auth.user.email_confirmed_at) return res.status(403).json({ code: "not_verified" });
  if (process.env.SMS_VERIFY === "required" && !auth.user.phone_confirmed_at) return res.status(403).json({ code: "not_verified" });
  const uid = auth.user.id;

  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt : "";
  if (!prompt.trim()) return res.status(400).json({ code: "invalid_argument" });
  if (prompt.length > MAX_PROMPT_CHARS) return res.status(413).json({ code: "too_large" });

  // Daily limit, counted in the database so it holds across server instances.
  const day = new Date().toISOString().slice(0, 10);
  const { data: used, error: usageError } = await admin.rpc("bump_usage", { p_uid: uid, p_day: day });
  if (usageError) return res.status(500).json({ code: "usage_unavailable" });
  if (used > DAILY_LIMIT) return res.status(429).json({ code: "rate_limited", message: "Daily limit reached." });

  try {
    // Trend research asks for live web search. Claude runs the searches on Anthropic's side.
    const tools = req.body?.web === true ? [{ type: "web_search_20260209", name: "web_search", max_uses: WEB_SEARCHES }] : undefined;
    const quick = req.body?.tier === "quick" && !tools;
    const messages = [{ role: "user", content: prompt }];
    let message;
    for (let round = 0; round < 4; round++) {
      const stream = anthropic.beta.messages.stream({
        model: quick ? FAST_MODEL : MODEL,
        max_tokens: 16000,
        output_config: { effort: quick ? "low" : EFFORT },
        // If Claude's safety checks decline a request, let the API retry on its default fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        ...(tools ? { tools } : {}),
        messages,
      });
      message = await stream.finalMessage();
      // A long search can pause; sending the partial answer back lets it continue.
      if (message.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: message.content });
    }
    if (message.stop_reason === "refusal") return res.status(200).json({ code: "refused", text: "" });
    const text = message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    return res.status(200).json({ text, truncated: message.stop_reason === "max_tokens" });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return res.status(429).json({ code: "rate_limited" });
    if (error instanceof Anthropic.AuthenticationError) return res.status(500).json({ code: "server_key_invalid" });
    if (error instanceof Anthropic.BadRequestError) return res.status(400).json({ code: "invalid_argument" });
    if (error instanceof Anthropic.APIError) return res.status(502).json({ code: "upstream_error", status: error.status });
    return res.status(500).json({ code: "internal" });
  }
}
