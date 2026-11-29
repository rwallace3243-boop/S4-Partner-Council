// Sends partner emails through Resend. Only a signed-in partner can trigger one, the people it
// goes to are looked up here on the server (never taken from the browser), and the wording is fixed.
import { createClient } from "@supabase/supabase-js";

const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const FROM = process.env.NOTIFY_FROM || "Synergies4 Partner AI Council <noreply@s4council.com>";
const SITE = process.env.SITE_URL || "https://www.s4council.com";
const nameOf = (email) => String(email || "").split("@")[0].split(/[._]/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ code: "method_not_allowed" });
  if (!process.env.RESEND_API_KEY) return res.status(503).json({ code: "not_configured" });

  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ code: "not_signed_in" });
  const { data: auth, error: authError } = await admin.auth.getUser(token);
  if (authError || !auth?.user) return res.status(401).json({ code: "not_signed_in" });

  const { data: people, error } = await admin.from("profiles").select("id, email, role").in("role", ["partner", "owner"]);
  if (error) return res.status(500).json({ code: "unavailable" });
  const me = (people || []).find((p) => p.id === auth.user.id);
  if (!me) return res.status(403).json({ code: "partners_only" });

  const kind = req.body?.kind, from = nameOf(me.email), first = from.split(" ")[0] || "A partner";
  let to = [], subject = "", lines = [];
  if (kind === "feedback_request") {
    // Everyone else who is a partner, plus any extra addresses the owner listed in PARTNER_EMAILS.
    const extra = String(process.env.PARTNER_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[^@\s]+@[^@\s]+$/.test(s));
    to = [...new Set([...(people || []).map((p) => String(p.email || "").toLowerCase()), ...extra])].filter((e) => e && e !== String(me.email).toLowerCase());
    subject = `${first} is asking for your feedback`;
    lines = [`${from} has asked the partners for feedback in the Partners Only room.`,
      "It takes about five minutes. Coach Luma asks you four short questions and turns your answers into a private gift that only " + first + " can read.",
      "Sign in with your Synergies4 email, open Partners Only, and choose " + first + "."];
  } else if (kind === "gift") {
    const local = String(req.body?.to || "").toLowerCase().replace(/[^a-z.]/g, "");
    to = (people || []).map((p) => String(p.email || "").toLowerCase()).filter((e) => local && e.split("@")[0] === local && e !== String(me.email).toLowerCase());
    subject = `${first} gave you feedback`;
    lines = [`${from} has given you feedback in the Partners Only room.`, "Only you can read it. Coach Luma can walk you through it.", "Sign in with your Synergies4 email and open Partners Only."];
  } else return res.status(400).json({ code: "invalid_argument" });
  if (!to.length) return res.status(200).json({ sent: 0 });

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#0A1F3C;max-width:560px">
<p style="font-weight:bold;color:#002F5F;font-size:18px;margin:0 0 12px">Synergies4 Partner AI Council</p>
${lines.map((l) => `<p style="margin:0 0 12px">${esc(l)}</p>`).join("")}
<p style="margin:18px 0"><a href="${SITE}" style="background:#F26B21;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:999px;display:inline-block">Open the council</a></p>
<p style="font-size:13px;color:#4F627C;margin:0">Feedback is a gift. This message was sent because a partner asked for it in the council.</p></div>`;
  let sent = 0;
  // One message per person, so nobody sees the other addresses.
  for (const addr of to.slice(0, 20)) {
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: FROM, to: [addr], subject, html, text: lines.join("\n\n") + "\n\n" + SITE }) }).catch(() => null);
    if (r && r.ok) sent++;
  }
  return res.status(sent ? 200 : 502).json({ sent, of: to.length });
}
