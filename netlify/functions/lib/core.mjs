// Logique de la carte des vins : indépendante de Netlify pour pouvoir être testée.
import { SEED } from "./seed.mjs";

export const SECTIONS = { blanc: "B", rouge: "R", rose: "P", champ: "C" };
const SEC_LABEL = { blanc: "blanc", rouge: "rouge", rose: "rosé", champ: "" };

export function clone(o) { return JSON.parse(JSON.stringify(o)); }

export function loadOrSeed(stored) {
  return stored && Array.isArray(stored.vins) ? stored : clone(SEED);
}

// Ce que voit le public : jamais le code ni les identifiants Stripe.
export function publicList(data) {
  return data.vins
    .filter(v => v.actif !== false)
    .map(({ ref, sec, nom, annee, prix, lien }) => ({ ref, sec, nom, annee: annee || "", prix, lien: lien || "" }));
}

export function productName(v) {
  const parts = [v.nom];
  if (SEC_LABEL[v.sec]) parts.push(SEC_LABEL[v.sec]);
  if (v.annee) parts.push(String(v.annee));
  return parts.join(" ");
}

export function confirmationMessage(v) {
  return `Merci ! Code du bouchon ${v.ref} : ${v.code}. Belle dégustation au Refuge des Cimes. / ¡Gracias! Código del tapón ${v.ref}: ${v.code}. / Thank you! Lock code for ${v.ref}: ${v.code}.`;
}

export function nextRef(data, sec) {
  const p = SECTIONS[sec];
  const nums = data.vins.filter(v => v.ref.startsWith(p)).map(v => parseInt(v.ref.slice(1), 10) || 0);
  return p + ((nums.length ? Math.max(...nums) : 0) + 1);
}

export function validate(input, isNew) {
  const errs = [];
  if (isNew || input.sec !== undefined) if (!SECTIONS[input.sec]) errs.push("Type de vin invalide");
  if (isNew || input.nom !== undefined) if (!String(input.nom || "").trim()) errs.push("Nom obligatoire");
  if (isNew || input.prix !== undefined) {
    const p = Number(input.prix);
    if (!(p >= 1 && p <= 5000)) errs.push("Prix invalide (entre 1 et 5 000 €)");
  }
  if (isNew || input.code !== undefined) if (!/^\d{3}$/.test(String(input.code || ""))) errs.push("Le code doit faire 3 chiffres");
  if (input.annee !== undefined && input.annee !== "" && !/^\d{4}$/.test(String(input.annee))) errs.push("Millésime sur 4 chiffres");
  return errs;
}

// ---------- Stripe ----------
function linkSettings(v, priceId) {
  return {
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    "after_completion[type]": "hosted_confirmation",
    "after_completion[hosted_confirmation][custom_message]": confirmationMessage(v),
    "custom_fields[0][key]": "reservation",
    "custom_fields[0][label][type]": "custom",
    "custom_fields[0][label][custom]": "Nom de la réservation",
    "custom_fields[0][type]": "text",
    "custom_fields[0][optional]": "true",
    "metadata[ref]": v.ref,
    "metadata[source]": "refuge-des-cimes"
  };
}

// Retrouve l'identifiant d'un lien existant à partir de son URL (liens créés à la main).
async function resolveLink(stripe, v) {
  if (v.linkId) return v.linkId;
  if (!v.lien) return null;
  let starting_after = null;
  for (let page = 0; page < 10; page++) {
    const q = { limit: "100" };
    if (starting_after) q.starting_after = starting_after;
    const res = await stripe("GET", "/v1/payment_links", q);
    const hit = res.data.find(l => l.url === v.lien);
    if (hit) { v.linkId = hit.id; return hit.id; }
    if (!res.has_more || !res.data.length) break;
    starting_after = res.data[res.data.length - 1].id;
  }
  return null;
}

async function resolveProduct(stripe, v) {
  if (v.productId) return v.productId;
  const id = await resolveLink(stripe, v);
  if (!id) return null;
  const items = await stripe("GET", `/v1/payment_links/${id}/line_items`, { limit: "1" });
  const price = items.data[0] && items.data[0].price;
  if (price) { v.productId = typeof price.product === "string" ? price.product : price.product.id; v.priceId = price.id; }
  return v.productId || null;
}

async function createLink(stripe, v) {
  if (!/^\d{3}$/.test(String(v.code || ""))) throw new UserError(`Code du bouchon manquant pour ${v.ref} : indiquez-le avant de changer le prix`);
  if (!v.productId) {
    const prod = await stripe("POST", "/v1/products", { name: productName(v), "metadata[ref]": v.ref });
    v.productId = prod.id;
  }
  const price = await stripe("POST", "/v1/prices", { product: v.productId, currency: "eur", unit_amount: String(Math.round(v.prix * 100)) });
  v.priceId = price.id;
  const link = await stripe("POST", "/v1/payment_links", linkSettings(v, price.id));
  v.linkId = link.id; v.lien = link.url;
}

async function deactivate(stripe, v) {
  const id = await resolveLink(stripe, v);
  if (id) await stripe("POST", `/v1/payment_links/${id}`, { active: "false" });
}

// Applique une action de l'administration. Renvoie { data, message }.
export async function applyAction(data, action, stripe) {
  data = clone(data);
  const log = [];

  if (action.type === "add") {
    const errs = validate(action.vin, true);
    if (errs.length) throw new UserError(errs.join(". "));
    const v = {
      ref: nextRef(data, action.vin.sec), sec: action.vin.sec, nom: String(action.vin.nom).trim(),
      annee: action.vin.annee ? String(action.vin.annee) : "", prix: Number(action.vin.prix), code: String(action.vin.code), actif: true
    };
    await createLink(stripe, v);
    data.vins.push(v);
    log.push(`${v.ref} ajoutée, lien de paiement créé`);
  }

  else if (action.type === "update") {
    const v = data.vins.find(x => x.ref === action.ref);
    if (!v) throw new UserError("Référence introuvable");
    const ch = action.changes || {};
    const errs = validate(ch, false);
    if (errs.length) throw new UserError(errs.join(". "));
    const newNom = ch.nom !== undefined ? String(ch.nom).trim() : v.nom;
    const newAnnee = ch.annee !== undefined ? String(ch.annee || "") : v.annee;
    const newPrix = ch.prix !== undefined ? Number(ch.prix) : v.prix;
    const newCode = ch.code !== undefined ? String(ch.code) : v.code;
    const nameChanged = newNom !== v.nom || newAnnee !== (v.annee || "");
    const priceChanged = newPrix !== v.prix;
    const codeChanged = newCode !== v.code;
    v.nom = newNom; v.annee = newAnnee; v.code = newCode;

    if (nameChanged) {
      const pid = await resolveProduct(stripe, v);
      if (pid) await stripe("POST", `/v1/products/${pid}`, { name: productName(v) });
      log.push("nom mis à jour");
    }
    if (priceChanged || !v.lien) {
      // Un lien Stripe ne peut pas changer de prix : on en crée un nouveau et on désactive l'ancien.
      await resolveProduct(stripe, v);
      const old = { ...v };
      v.prix = newPrix;
      await createLink(stripe, v);
      if (old.lien && old.lien !== v.lien) await deactivate(stripe, old);
      log.push(priceChanged ? `prix passé à ${newPrix} €, nouveau lien de paiement` : "lien de paiement créé");
    } else if (codeChanged) {
      const id = await resolveLink(stripe, v);
      if (!id) throw new UserError("Lien Stripe introuvable pour mettre à jour le code");
      await stripe("POST", `/v1/payment_links/${id}`, {
        "after_completion[type]": "hosted_confirmation",
        "after_completion[hosted_confirmation][custom_message]": confirmationMessage(v)
      });
      log.push("code mis à jour dans le message Stripe");
    }
    if (priceChanged && codeChanged) log.push("code mis à jour");
    if (!log.length) log.push("aucun changement");
    log.unshift(v.ref);
  }

  else if (action.type === "hide" || action.type === "show") {
    const v = data.vins.find(x => x.ref === action.ref);
    if (!v) throw new UserError("Référence introuvable");
    if (action.type === "hide") { await deactivate(stripe, v); v.actif = false; log.push(`${v.ref} retirée de la carte, lien désactivé`); }
    else {
      const id = await resolveLink(stripe, v);
      if (id) await stripe("POST", `/v1/payment_links/${id}`, { active: "true" });
      else await createLink(stripe, v);
      v.actif = true; log.push(`${v.ref} remise sur la carte`);
    }
  }

  else throw new UserError("Action inconnue");

  data.version = (data.version || 1) + 1;
  data.updatedAt = new Date().toISOString();
  return { data, message: log.join(" – ") };
}

export class UserError extends Error {}

// Complète les codes manquants en relisant le message de confirmation de chaque lien Stripe.
export async function backfillCodes(data, stripe) {
  const missing = data.vins.filter(v => !v.code && v.lien);
  if (!missing.length) return false;
  const all = [];
  let starting_after = null;
  for (let page = 0; page < 10; page++) {
    const q = { limit: "100" };
    if (starting_after) q.starting_after = starting_after;
    const res = await stripe("GET", "/v1/payment_links", q);
    all.push(...res.data);
    if (!res.has_more || !res.data.length) break;
    starting_after = res.data[res.data.length - 1].id;
  }
  let changed = false;
  for (const v of missing) {
    const l = all.find(x => x.url === v.lien);
    const msg = l && l.after_completion && l.after_completion.hosted_confirmation && l.after_completion.hosted_confirmation.custom_message;
    const m = msg && msg.match(/(\d{3})/);
    if (l) v.linkId = l.id;
    if (m) { v.code = m[1]; changed = true; }
  }
  return changed;
}

// Appel Stripe en HTTP (pas de SDK) avec une clé restreinte.
export function makeStripe(key, fetchImpl = fetch) {
  return async function stripe(method, path, params = {}) {
    const body = new URLSearchParams(params).toString();
    const url = "https://api.stripe.com" + path + (method === "GET" && body ? "?" + body : "");
    const res = await fetchImpl(url, {
      method,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/x-www-form-urlencoded", "Stripe-Version": "2024-06-20" },
      body: method === "GET" ? undefined : body
    });
    const json = await res.json();
    if (!res.ok) throw new Error("Stripe : " + ((json.error && json.error.message) || res.status));
    return json;
  };
}
