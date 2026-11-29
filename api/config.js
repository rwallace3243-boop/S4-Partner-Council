// Public configuration for the browser. Both values are safe to expose:
// the anon key only works together with the database access rules in supabase/schema.sql.
export default function handler(req, res) {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.status(200).json({
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    // "off" (default), "optional" or "required": whether members verify a cell phone by text code.
    smsVerify: ["optional", "required"].includes(process.env.SMS_VERIFY) ? process.env.SMS_VERIFY : "off",
    // true when a natural voice service is connected (see api/speak.js).
    voice: !!(process.env.GOOGLE_TTS_API_KEY || process.env.ELEVENLABS_API_KEY || process.env.OPENAI_API_KEY),
  });
}
