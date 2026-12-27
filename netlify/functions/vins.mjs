import { getStore } from "@netlify/blobs";
import { loadOrSeed, publicList } from "./lib/core.mjs";

// Liste publique de la carte : sans codes ni identifiants Stripe.
export default async () => {
  const store = getStore("carte");
  const data = loadOrSeed(await store.get("vins", { type: "json" }));
  return Response.json({ vins: publicList(data), updatedAt: data.updatedAt || null }, {
    headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
  });
};

export const config = { path: "/api/vins" };
