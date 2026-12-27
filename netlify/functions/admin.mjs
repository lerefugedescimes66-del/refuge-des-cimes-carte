import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";
import { loadOrSeed, applyAction, makeStripe, UserError, fetchLinks, etatFrom, adminList } from "./lib/core.mjs";

const json = (o, status = 200) => Response.json(o, { status, headers: { "Cache-Control": "no-store" } });

function authorized(req) {
  const expected = process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWOR || "";
  const given = req.headers.get("x-admin-key") || "";
  if (expected.length < 8 || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// Relit Stripe : stock restant, liens ouverts/fermés, codes manquants. Partage l'état avec la carte publique.
async function sync(store, data, stripe) {
  const { etat, changed, sansPromo } = etatFrom(data, await fetchLinks(stripe));
  // Les liens créés à la main n'acceptent pas les codes promo : on l'active une fois pour toutes.
  for (const id of sansPromo) await stripe("POST", `/v1/payment_links/${id}`, { allow_promotion_codes: "true" });
  await store.setJSON("etat", { at: Date.now(), etat });
  return { etat, changed };
}

export default async (req) => {
  if (!authorized(req)) {
    await new Promise(r => setTimeout(r, 800)); // freine les essais de mot de passe
    return json({ error: "Mot de passe incorrect" }, 401);
  }
  const store = getStore("carte");
  const data = loadOrSeed(await store.get("vins", { type: "json" }));
  const key = process.env.STRIPE_SECRET_KEY;

  if (req.method === "GET") {
    if (!key) return json({ vins: adminList(data), updatedAt: data.updatedAt || null, stripe: false });
    try {
      const stripe = makeStripe(key);
      const { etat, changed } = await sync(store, data, stripe);
      if (changed) await store.setJSON("vins", data);
      return json({ vins: adminList(data, etat), updatedAt: data.updatedAt || null, stripe: true });
    } catch (e) {
      return json({ vins: adminList(data), stripe: true, warning: e.message });
    }
  }

  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  if (!key) return json({ error: "Clé Stripe absente : ajoutez STRIPE_SECRET_KEY dans Netlify" }, 500);

  let action;
  try { action = await req.json(); } catch { return json({ error: "Requête illisible" }, 400); }

  try {
    const stripe = makeStripe(key);
    const { etat } = await sync(store, data, stripe);
    const { data: next, message } = await applyAction(data, action, stripe, etat);
    await store.setJSON("vins", next);
    const after = await sync(store, next, stripe);
    if (after.changed) await store.setJSON("vins", next);
    return json({ ok: true, message, vins: adminList(next, after.etat) });
  } catch (e) {
    return json({ error: e instanceof UserError ? e.message : ("Erreur : " + e.message) }, e instanceof UserError ? 400 : 502);
  }
};

export const config = { path: "/api/admin" };
