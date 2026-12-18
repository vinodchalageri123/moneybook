// Money Book: receives a bank SMS forwarded from Jarvis's own phone, reads the amount and payee,
// and either adds the entry (payee already known) or leaves it in "To sort" in the app.
// Auth: a long random key sent in the x-mb-key header; only its SHA-256 is stored.
// Nothing but the parsed amount, payee, date and reference is kept; the message text itself is never stored. OTP messages are refused.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function parseDate(t: string): string | null {
  let m = t.match(/\b(\d{1,2})[-\s]?([A-Za-z]{3})[a-z]*[-\s,]?(\d{2,4})\b/);
  if (m && MON[m[2].toLowerCase()]) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return `${y}-${String(MON[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  m = t.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})\b/);
  if (m) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
  return null;
}
const clean = (s?: string | null) => (s || "").replace(/\s+/g, " ").replace(/^[\s:;.,-]+|[\s:;.,-]+$/g, "").slice(0, 80) || null;

export function parse(text: string) {
  const t = text.replace(/\s+/g, " ").trim();
  const amt = t.match(/(?:Rs\.?|INR|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
  const debit = /\b(debited|spent|withdrawn|paid|sent)\b/i.test(t);
  const credit = !debit && /\b(credited|received|deposited)\b/i.test(t);
  if (!amt || (!debit && !credit)) return null;
  const amount = Math.round(parseFloat(amt[1].replace(/,/g, "")) * 100) / 100;
  if (!(amount > 0 && amount < 1e8)) return null;
  let payee: string | null = null;
  if (debit) {
    payee = clean((t.match(/;\s*([^;]+?)\s+credited/i) || [])[1])           // ICICI UPI: "...; TRC QSR KIOSK credited."
      || clean((t.match(/\b(?:spent|paid)\b.*?\b(?:at|on|to)\s+([A-Za-z][^.;]*?)(?:\.|;|\s+Avl|\s+Avail|$)/i) || [])[1])
      || clean((t.match(/\b(?:to|towards|for)\s+(?:VPA\s+)?([A-Za-z][^.;]*?)(?:\.|;|\s+on\s|\s+Ref|\s+UPI|$)/i) || [])[1]);
  } else {
    payee = clean((t.match(/\bfrom\s+(?:VPA\s+)?([A-Za-z][^.;]*?)(?:\.|;|\s+on\s|\s+UPI|\s+Ref|$)/i) || [])[1])
      || clean((t.match(/\bby\s+([A-Za-z][^.;]*?)(?:\.|;|\s+on\s|$)/i) || [])[1]);
  }
  if (payee && /^(a\/c|acct|account|card|your)\b/i.test(payee)) payee = null;
  const refM = (t.match(/\b(?:UPI|IMPS|NEFT|Ref(?:\s*No)?|RRN)[:\s.#-]*([A-Za-z0-9]*\d[A-Za-z0-9]*)/i) || [])[1] || null;
  const ref = refM && refM.length >= 6 && refM.length <= 30 ? refM : null;
  return { kind: debit ? "debit" : "credit", amount, payee, date: parseDate(t) || istToday(), ref };
}

const KW: [string, string[]][] = [
  ["Transport", ["petrol", "fuel", "indian oil", "petroleum", "hpcl", "bpcl", "toll", "fastag", "parking", "rapido", "uber", "ola", "metro", "electronic city"]],
  ["Food", ["hotel", "darshini", "cafe", "restaurant", "bakery", "tea", "chai", "kiosk", "qsr", "food", "swiggy", "zomato", "burger", "juice", "condiments"]],
  ["Groceries", ["mart", "stores", "store", "kirana", "supermarket", "zepto", "blinkit", "bigbasket", "instamart", "milk", "dairy", "water plant"]],
  ["Health", ["pharmacy", "medical", "medicals", "clinic", "hospital", "apollo"]],
  ["Bills", ["bescom", "jio", "airtel", "recharge", "broadband", "gas", "dth"]],
  ["Entertainment", ["bookmyshow", "pvr", "inox", "netflix", "hotstar"]],
];

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const k = req.headers.get("x-mb-key") || "";
  if (k.length < 32 || k.length > 128) return json(401, { error: "unauthorized" });
  const { data: who } = await db.from("sms_keys").select("user_id").eq("key_hash", await sha256(k)).maybeSingle();
  if (!who) return json(401, { error: "unauthorized" });
  const uid = who.user_id as string;

  const raw = await req.text();
  if (raw.length > 2000) return json(413, { error: "too long" });
  let text = raw;
  try { const j = JSON.parse(raw); if (j && typeof j.text === "string") text = j.text; } catch { /* plain text */ }
  // any one-time code from any app or bank is dropped at once, and so is anything that isn't a bank message
  if (/\b(otp|one[\s-]?time\s*(pass|code)|verification|verify|passcode|security code|login code|cvv|m?pin)\b/i.test(text)) return json(200, { ok: true, skipped: "code" });
  if (!/\b(bank|a\/c|acct|account|card|upi)\b/i.test(text)) return json(200, { ok: true, skipped: "not a bank message" });

  const since = new Date(Date.now() - 864e5).toISOString();
  const { count } = await db.from("sms_inbox").select("id", { count: "exact", head: true }).eq("user_id", uid).gte("created_at", since);
  if ((count || 0) > 300) return json(429, { error: "too many today" });

  const p = parse(text);
  if (!p) {
    // not a payment we can read: keep nothing of the message, only that one arrived
    await db.from("sms_inbox").insert({ user_id: uid, kind: "unparsed", status: "ignored" });
    return json(200, { ok: true, status: "unparsed" });
  }
  if (p.ref) {
    const { data: seen } = await db.from("sms_inbox").select("id").eq("user_id", uid).eq("ref", p.ref).maybeSingle();
    if (seen) return json(200, { ok: true, status: "seen" });
  }

  // what Money Book already knows: remembered payees, past notes, and today's entries (to avoid doubles)
  const [{ data: st }, { data: recent }] = await Promise.all([
    db.from("settings").select("config").eq("user_id", uid).maybeSingle(),
    db.from("entries").select("date,type,amount,cat,note").eq("user_id", uid).order("date", { ascending: false }).limit(600),
  ]);
  const cfg = (st?.config || {}) as Record<string, any>;
  const pk = key(p.payee || "");
  const payees = (cfg.payees || {}) as Record<string, string>;
  let cat: string | null = null, sure = false;
  if (pk) {
    const mk = p.kind === "credit" ? "in:" + pk : pk;
    if (payees[mk]) { cat = payees[mk]; sure = true; }
    else {
      const hit = (recent || []).find((r: any) => r.note && key(r.note) === pk && r.type === (p.kind === "debit" ? "expense" : "income") && r.cat && r.cat !== "Other");
      if (hit) { cat = hit.cat; sure = true; }
    }
    if (!cat && p.kind === "debit") { const s = " " + pk + " "; for (const [c, ws] of KW) if (ws.some((w) => s.includes(" " + w + " "))) { cat = c; break; } }
  }
  const type = p.kind === "debit" ? "expense" : "income";
  const dup = (recent || []).some((r: any) => r.date === p.date && r.type === type && Math.abs(+r.amount - p.amount) < 0.005);
  const row = { user_id: uid, kind: p.kind, amount: p.amount, payee: p.payee, txn_date: p.date, ref: p.ref, suggest_cat: cat };
  if (dup) { await db.from("sms_inbox").insert({ ...row, status: "dup" }); return json(200, { ok: true, status: "dup" }); }

  if (sure && p.kind === "debit") {
    const acc = ((cfg.accounts || []) as any[]).find((a) => !a.apart && a.type === "Bank") || ((cfg.accounts || []) as any[]).find((a) => !a.apart);
    if (acc) {
      const id = "s" + crypto.randomUUID().replace(/-/g, "").slice(0, 11);
      const { error } = await db.from("entries").insert({ id, user_id: uid, date: p.date, type, amount: p.amount, cat, acc: acc.id, note: p.payee, src: "sms" });
      if (!error) { await db.from("sms_inbox").insert({ ...row, status: "added", entry_id: id }); return json(200, { ok: true, status: "added" }); }
    }
  }
  await db.from("sms_inbox").insert({ ...row, status: "pending" });
  return json(200, { ok: true, status: "pending" });
});
