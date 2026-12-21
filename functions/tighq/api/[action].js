// functions/tighq/api/[action].js
// TigHQ booking engine API (Cloudflare Pages Function). Data lives in Supabase (schema `tighq`).
//   GET  /tighq/api/catalog                     -> spaces, rates, bookable lengths (public price list)
//   GET  /tighq/api/availability?space=kitchen&date=YYYY-MM-DD
//   POST /tighq/api/hold     {space, date, start, minutes, cameras, addons[], name, phone, email} -> Razorpay order
//   POST /tighq/api/verify   {razorpay_order_id, razorpay_payment_id, razorpay_signature}
//   POST /tighq/api/release  {booking_id}            (customer closed checkout)
//   POST /tighq/api/webhook  Razorpay webhook (payment.captured / order.paid), backstop for verify
//
// Overlaps are impossible at the database level (exclusion constraint on tighq.bookings).
// Secrets come only from Cloudflare Pages environment variables, never from this file:
//   SUPABASE_SERVICE_ROLE_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET

const SB_URL = "https://snlcskmszhbipinffwpy.supabase.co";
const SB_PUBLISHABLE = "sb_publishable_8_Fj46gQBqoA4HgidRKP6g_1uDbhWPM"; // public, already in site JS
const SPACES = ["kitchen", "podcast", "desk", "edit", "stream"];

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const ERRORS = {
  SLOT_TAKEN: [409, "That slot was just taken. Pick another time."],
  OUTSIDE_HOURS: [400, "TigHQ is open 10 AM to 10 PM."],
  BAD_DURATION: [400, "Pick one of the listed lengths."],
  BAD_SETUP: [400, "That setup isn't available for this space."],
  IN_PAST: [400, "That time has already passed."],
  TOO_FAR: [400, "Bookings open up to 60 days ahead."],
  BAD_CONTACT: [400, "Add your name and a valid phone number."],
  BAD_TYPE: [400, "Unknown space."],
  UNKNOWN_ORDER: [404, "Booking not found."],
  SLOT_LOST: [409, "Payment received but the slot lapsed. We'll refund you or rebook you — we'll call shortly."],
};

async function rpc(fn, args, key) {
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`; // legacy JWT keys
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers, body: JSON.stringify(args) });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) {}
  if (!r.ok) {
    const msg = (data && data.message) || text;
    const code = Object.keys(ERRORS).find((k) => msg.includes(k));
    const err = new Error(code || "DB_ERROR");
    err.code = code;
    err.detail = msg;
    throw err;
  }
  return data;
}

const fail = (e) => {
  if (e.code && ERRORS[e.code]) return json({ error: e.code, message: ERRORS[e.code][1] }, ERRORS[e.code][0]);
  console.log("tighq api error", e.message, e.detail || "");
  return json({ error: "SERVER", message: "Something went wrong. Please try again or WhatsApp us." }, 500);
};

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const paymentsReady = (env) => env.SUPABASE_SERVICE_ROLE_KEY && env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET;

// ---------- handlers ----------

async function catalog() {
  try {
    const c = await rpc("tighq_catalog", {}, SB_PUBLISHABLE);
    return new Response(JSON.stringify(c), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
  } catch (e) { return fail(e); }
}

async function availability(request) {
  const u = new URL(request.url);
  const space = u.searchParams.get("space");
  const date = u.searchParams.get("date");
  if (!SPACES.includes(space) || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return json({ error: "BAD_INPUT" }, 400);
  try {
    const rows = await rpc("tighq_availability", { p_space: space, p_date: date }, SB_PUBLISHABLE);
    return json({ space, date, slots: rows });
  } catch (e) { return fail(e); }
}

async function hold(request, env) {
  if (!paymentsReady(env)) return json({ error: "PAYMENTS_OFF", message: "Online payments are being set up. Please WhatsApp us to book." }, 503);
  let b;
  try { b = await request.json(); } catch (_) { return json({ error: "BAD_INPUT" }, 400); }
  if (!SPACES.includes(b.space)) return json({ error: "BAD_TYPE", message: ERRORS.BAD_TYPE[1] }, 400);
  const addons = Array.isArray(b.addons) ? b.addons.filter((a) => typeof a === "string" && /^[a-z_]{1,20}$/.test(a)).slice(0, 5) : [];
  const args = {
    p_space: b.space,
    p_date: String(b.date || ""),
    p_start: Number(b.start),
    p_minutes: Number(b.minutes),
    p_cameras: Number(b.cameras || 0),
    p_addons: addons,
    p_name: String(b.name || "").slice(0, 80),
    p_phone: String(b.phone || "").slice(0, 20),
    p_email: String(b.email || "").slice(0, 120),
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.p_date) || !Number.isInteger(args.p_start) || !Number.isInteger(args.p_minutes) || !Number.isInteger(args.p_cameras))
    return json({ error: "BAD_INPUT" }, 400);

  let h;
  try {
    [h] = await rpc("tighq_create_hold", args, env.SUPABASE_SERVICE_ROLE_KEY);
  } catch (e) { return fail(e); }

  const auth = "Basic " + btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`);
  const r = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: h.total_paise,
      currency: "INR",
      receipt: h.booking_id,
      notes: { booking_id: h.booking_id, space: args.p_space, date: args.p_date, start: `${args.p_start}:00`, minutes: String(args.p_minutes), setup: `cams:${args.p_cameras} ${addons.join(",")}` },
    }),
  });
  if (!r.ok) {
    console.log("razorpay order failed", r.status, await r.text());
    await rpc("tighq_release_hold", { p_booking: h.booking_id }, env.SUPABASE_SERVICE_ROLE_KEY).catch(() => {});
    return json({ error: "PAYMENT_INIT", message: "Couldn't start payment. Please try again." }, 502);
  }
  const order = await r.json();
  try {
    await rpc("tighq_attach_order", { p_booking: h.booking_id, p_order: order.id }, env.SUPABASE_SERVICE_ROLE_KEY);
  } catch (e) { return fail(e); }

  return json({
    booking_id: h.booking_id,
    unit_label: h.unit_label,
    amount_paise: h.amount_paise,
    discount_paise: h.discount_paise,
    gst_paise: h.gst_paise,
    total_paise: h.total_paise,
    hold_expires_at: h.hold_expires_at,
    razorpay: { key_id: env.RAZORPAY_KEY_ID, order_id: order.id, amount: order.amount, currency: order.currency },
  });
}

async function verify(request, env) {
  if (!paymentsReady(env)) return json({ error: "PAYMENTS_OFF" }, 503);
  let b;
  try { b = await request.json(); } catch (_) { return json({ error: "BAD_INPUT" }, 400); }
  const { razorpay_order_id: o, razorpay_payment_id: p, razorpay_signature: s } = b || {};
  if (!o || !p || !s) return json({ error: "BAD_INPUT" }, 400);
  const expected = await hmacHex(env.RAZORPAY_KEY_SECRET, `${o}|${p}`);
  if (!safeEqual(expected, String(s))) return json({ error: "BAD_SIGNATURE", message: "Payment could not be verified." }, 400);
  try {
    const [bk] = await rpc("tighq_confirm", { p_order: o, p_payment: p }, env.SUPABASE_SERVICE_ROLE_KEY);
    return json({ booking: bk });
  } catch (e) { return fail(e); }
}

async function release(request, env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ ok: true });
  let b;
  try { b = await request.json(); } catch (_) { return json({ error: "BAD_INPUT" }, 400); }
  if (!/^[0-9a-f-]{36}$/.test(String(b.booking_id || ""))) return json({ error: "BAD_INPUT" }, 400);
  // Only cancels rows still in 'held' (never a paid booking).
  await rpc("tighq_release_hold", { p_booking: b.booking_id }, env.SUPABASE_SERVICE_ROLE_KEY).catch(() => {});
  return json({ ok: true });
}

async function webhook(request, env) {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "NOT_CONFIGURED" }, 503);
  const raw = await request.text();
  const sig = request.headers.get("x-razorpay-signature") || "";
  const expected = await hmacHex(env.RAZORPAY_WEBHOOK_SECRET, raw);
  if (!safeEqual(expected, sig)) return json({ error: "BAD_SIGNATURE" }, 400);
  let ev;
  try { ev = JSON.parse(raw); } catch (_) { return json({ error: "BAD_INPUT" }, 400); }
  const pay = ev?.payload?.payment?.entity;
  const orderId = ev?.payload?.order?.entity?.id || pay?.order_id;
  if (!["payment.captured", "order.paid"].includes(ev.event) || !orderId || !pay?.id) return json({ ignored: true });
  try {
    await rpc("tighq_confirm", { p_order: orderId, p_payment: pay.id }, env.SUPABASE_SERVICE_ROLE_KEY);
  } catch (e) {
    if (e.code !== "UNKNOWN_ORDER") console.log("webhook confirm failed", e.message, e.detail || "");
  }
  return json({ ok: true }); // always 200 once signature is valid, so Razorpay doesn't retry forever
}

export async function onRequest({ request, env, params }) {
  const action = params.action;
  const m = request.method;
  if (action === "catalog" && m === "GET") return catalog();
  if (action === "availability" && m === "GET") return availability(request);
  if (action === "hold" && m === "POST") return hold(request, env);
  if (action === "verify" && m === "POST") return verify(request, env);
  if (action === "release" && m === "POST") return release(request, env);
  if (action === "webhook" && m === "POST") return webhook(request, env);
  return json({ error: "NOT_FOUND" }, 404);
}
