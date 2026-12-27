import { getStore } from "@netlify/blobs";
import { loadOrSeed, publicList, makeStripe, fetchLinks, etatFrom } from "./lib/core.mjs";

const FRAIS = 60 * 1000; // l'état de stock est relu dans Stripe au plus une fois par minute

// Liste publique de la carte : sans codes ni identifiants Stripe, avec la mention « épuisé ».
export default async () => {
  const store = getStore("carte");
  const data = loadOrSeed(await store.get("vins", { type: "json" }));
  let cache = await store.get("etat", { type: "json" });
  const key = process.env.STRIPE_SECRET_KEY;
  if (key && (!cache || Date.now() - cache.at > FRAIS)) {
    try {
      const { etat } = etatFrom(data, await fetchLinks(makeStripe(key)));
      cache = { at: Date.now(), etat };
      await store.setJSON("etat", cache);
    } catch (e) { /* Stripe indisponible : on garde le dernier état connu */ }
  }
  return Response.json({ vins: publicList(data, cache ? cache.etat : {}), updatedAt: data.updatedAt || null }, {
    headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
  });
};

export const config = { path: "/api/vins" };
