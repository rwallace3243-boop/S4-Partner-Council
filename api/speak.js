// Coach Luma's voice. Turns one line of text into natural speech with a paid voice service.
// Works with Google Cloud Text-to-Speech (GOOGLE_TTS_API_KEY), ElevenLabs (ELEVENLABS_API_KEY) or OpenAI (OPENAI_API_KEY). With no key set,
// the site falls back to the visitor's own browser voice. The key stays on the server.
import { createClient } from "@supabase/supabase-js";

const MAX_CHARS = 1500;
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ code: "method_not_allowed" });
  const google = process.env.GOOGLE_TTS_API_KEY, eleven = process.env.ELEVENLABS_API_KEY, openai = process.env.OPENAI_API_KEY;
  if (!google && !eleven && !openai) return res.status(503).json({ code: "voice_not_set_up" });

  // Signed-in members only, so nobody else can spend the voice budget.
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ code: "not_signed_in" });
  const { data: auth, error: authError } = await admin.auth.getUser(token);
  if (authError || !auth?.user || !auth.user.email_confirmed_at) return res.status(401).json({ code: "not_signed_in" });

  const text = typeof req.body?.text === "string" ? req.body.text.replace(/\s+/g, " ").trim().slice(0, MAX_CHARS) : "";
  if (!text) return res.status(400).json({ code: "invalid_argument" });

  try {
    let upstream;
    if (google) {
      // Google returns the audio as base64 inside JSON. Try the newest natural voice first, then an older one.
      const voices = [process.env.GOOGLE_TTS_VOICE || "en-US-Chirp3-HD-Aoede", "en-US-Neural2-F"];
      for (const name of voices) {
        const r = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(google)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ input: { text }, voice: { languageCode: name.split("-").slice(0, 2).join("-"), name }, audioConfig: { audioEncoding: "MP3" } }),
        });
        if (r.ok) {
          const body = await r.json();
          if (body.audioContent) {
            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Cache-Control", "no-store");
            return res.status(200).send(Buffer.from(body.audioContent, "base64"));
          }
        } else console.error("google voice", name, r.status, (await r.text()).slice(0, 300));
      }
      return res.status(502).json({ code: "voice_failed" });
    } else if (eleven) {
      const voice = process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM"; // "Rachel", a calm US voice
      upstream = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
        method: "POST",
        headers: { "xi-api-key": eleven, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL || "eleven_turbo_v2_5" }),
      });
    } else {
      upstream = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: { Authorization: `Bearer ${openai}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts",
          voice: process.env.OPENAI_TTS_VOICE || "sage",
          input: text,
          response_format: "mp3",
        }),
      });
    }
    if (!upstream.ok) {
      console.error("voice upstream", upstream.status, (await upstream.text()).slice(0, 300));
      return res.status(502).json({ code: "voice_failed" });
    }
    const audio = Buffer.from(await upstream.arrayBuffer());
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).send(audio);
  } catch (err) {
    console.error("voice error", err);
    return res.status(502).json({ code: "voice_failed" });
  }
}
