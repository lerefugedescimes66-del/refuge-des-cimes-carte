import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";
import { loadOrSeed, applyAction, makeStripe, UserError, backfillCodes } from "./lib/core.mjs";

const json = (o, status = 200) => Response.json(o, { status, headers: { "Cache-Control": "no-store" } });

function authorized(req) {
  const expected = process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWOR || "";
  const given = req.headers.get("x-admin-key") || "";
  if (expected.length < 8 || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export default async (req) => {
  if (!authorized(req)) {
    await new Promise(r => setTimeout(r, 800)); // freine les essais de mot de passe
    return json({ error: "Mot de passe incorrect" }, 401);
  }
  const store = getStore("carte");
  const data = loadOrSeed(await store.get("vins", { type: "json" }));

  if (req.method === "GET") {
    if (process.env.STRIPE_SECRET_KEY) {
      try { if (await backfillCodes(data, makeStripe(process.env.STRIPE_SECRET_KEY))) await store.setJSON("vins", data); }
      catch (e) { return json({ vins: data.vins.map(({ linkId, productId, priceId, ...v }) => v), stripe: true, warning: "Stripe : " + e.message }); }
    }
    return json({ vins: data.vins.map(({ linkId, productId, priceId, ...v }) => v), updatedAt: data.updatedAt || null, stripe: !!process.env.STRIPE_SECRET_KEY });
  }

  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  if (!process.env.STRIPE_SECRET_KEY) return json({ error: "Clé Stripe absente : ajoutez STRIPE_SECRET_KEY dans Netlify" }, 500);

  let action;
  try { action = await req.json(); } catch { return json({ error: "Requête illisible" }, 400); }

  try {
    const stripe = makeStripe(process.env.STRIPE_SECRET_KEY);
    await backfillCodes(data, stripe);
    const { data: next, message } = await applyAction(data, action, stripe);
    await store.setJSON("vins", next);
    return json({ ok: true, message, vins: next.vins.map(({ linkId, productId, priceId, ...v }) => v) });
  } catch (e) {
    return json({ error: e instanceof UserError ? e.message : ("Erreur : " + e.message) }, e instanceof UserError ? 400 : 502);
  }
};

export const config = { path: "/api/admin" };
