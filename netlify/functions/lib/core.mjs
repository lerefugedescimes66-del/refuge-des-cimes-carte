// Logique de la carte des vins : indépendante de Netlify pour pouvoir être testée.
import { SEED } from "./seed.mjs";

export const SECTIONS = { blanc: "B", rouge: "R", rose: "P", champ: "C" };
const SEC_LABEL = { blanc: "blanc", rouge: "rouge", rose: "rosé", champ: "" };

export function clone(o) { return JSON.parse(JSON.stringify(o)); }

export function loadOrSeed(stored) {
  return stored && Array.isArray(stored.vins) ? stored : clone(SEED);
}

// État de stock lu dans Stripe : { ref: { reste: n|null, ouvert: bool } }
export function isEpuise(v, e) {
  if (v.epuise || v.rupture) return true;
  if (!e) return false;
  return e.ouvert === false || e.reste === 0;
}

// Ce que voit le public : jamais le code ni les identifiants Stripe.
export function publicList(data, etat = {}) {
  return data.vins
    .filter(v => v.actif !== false)
    .map(v => {
      const ep = isEpuise(v, etat[v.ref]);
      return { ref: v.ref, sec: v.sec, nom: v.nom, annee: v.annee || "", prix: v.prix, lien: ep ? "" : (v.lien || ""), epuise: ep };
    });
}

// Ce que voit l'administration : tout sauf les identifiants Stripe internes.
export function adminList(data, etat = {}) {
  return data.vins.map(({ linkId, productId, priceId, ...v }) => {
    const e = etat[v.ref];
    return { ...v, reste: e ? e.reste : null, epuise: isEpuise(v, e), epuiseManuel: !!v.epuise };
  });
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
  if (input.stock !== undefined && input.stock !== null && input.stock !== "" && !/^\d{1,3}$/.test(String(input.stock))) errs.push("Stock : un nombre entre 0 et 999 (vide = pas de suivi)");
  return errs;
}

// ---------- Stripe ----------
export const INACTIVE_MSG = "Cette bouteille est épuisée : merci d'en choisir une autre sur la carte. / Botella agotada: elija otra en la carta. / This bottle is sold out: please choose another one from the list.";
const normStock = x => (x === undefined || x === null || x === "") ? null : Number(x);

function linkSettings(v, priceId, reste) {
  const o = {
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
    "metadata[source]": "refuge-des-cimes",
    inactive_message: INACTIVE_MSG,
    allow_promotion_codes: "true"
  };
  if (reste != null && reste > 0) o["restrictions[completed_sessions][limit]"] = String(reste);
  return o;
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

async function createLink(stripe, v, reste = null) {
  if (!/^\d{3}$/.test(String(v.code || ""))) throw new UserError(`Code du bouchon manquant pour ${v.ref} : indiquez-le avant de changer le prix`);
  if (!v.productId) {
    const prod = await stripe("POST", "/v1/products", { name: productName(v), "metadata[ref]": v.ref });
    v.productId = prod.id;
  }
  const price = await stripe("POST", "/v1/prices", { product: v.productId, currency: "eur", unit_amount: String(Math.round(v.prix * 100)) });
  v.priceId = price.id;
  const link = await stripe("POST", "/v1/payment_links", linkSettings(v, price.id, reste));
  v.linkId = link.id; v.lien = link.url;
  v.rupture = reste === 0;
  if (v.epuise || reste === 0) await stripe("POST", `/v1/payment_links/${link.id}`, { active: "false" });
}

// Le lien est-il vendable ? (pas épuisé à la main, stock non nul)
function vendable(v, reste) { return !v.epuise && !v.rupture && (reste == null || reste > 0); }

// Règle le stock d'un lien existant : limite = ventes déjà comptées + stock voulu.
async function setStock(stripe, v, stock) {
  const id = await resolveLink(stripe, v);
  if (!id) throw new UserError("Lien Stripe introuvable pour régler le stock");
  // Une bouteille par paiement : on bloque la quantité réglable si elle était activée.
  const items = await stripe("GET", `/v1/payment_links/${id}/line_items`, { limit: "1" });
  const li = items.data[0];
  if (li && li.adjustable_quantity && li.adjustable_quantity.enabled) {
    await stripe("POST", `/v1/payment_links/${id}`, { "line_items[0][id]": li.id, "line_items[0][quantity]": "1", "line_items[0][adjustable_quantity][enabled]": "false" });
  }
  v.rupture = stock === 0;
  if (stock === null) {
    await stripe("POST", `/v1/payment_links/${id}`, { restrictions: "", inactive_message: INACTIVE_MSG, active: String(vendable(v, null)) });
    return null;
  }
  if (stock === 0) {
    await stripe("POST", `/v1/payment_links/${id}`, { inactive_message: INACTIVE_MSG, active: "false" });
    return 0;
  }
  const cur = await stripe("GET", `/v1/payment_links/${id}`);
  const cs = cur.restrictions && cur.restrictions.completed_sessions;
  let link = await stripe("POST", `/v1/payment_links/${id}`, {
    "restrictions[completed_sessions][limit]": String((cs ? cs.count : 0) + stock),
    inactive_message: INACTIVE_MSG, active: String(vendable(v, stock))
  });
  // Contrôle : si Stripe compte autrement, on recale une fois sur son compteur.
  const ns = link.restrictions && link.restrictions.completed_sessions;
  if (ns && ns.limit - ns.count !== stock) {
    link = await stripe("POST", `/v1/payment_links/${id}`, { "restrictions[completed_sessions][limit]": String(ns.count + stock) });
  }
  return stock;
}

async function deactivate(stripe, v) {
  const id = await resolveLink(stripe, v);
  if (id) await stripe("POST", `/v1/payment_links/${id}`, { active: "false" });
}

// Applique une action de l'administration. Renvoie { data, message }.
export async function applyAction(data, action, stripe, etat = {}) {
  data = clone(data);
  const log = [];

  if (action.type === "add") {
    const errs = validate(action.vin, true);
    if (errs.length) throw new UserError(errs.join(". "));
    const v = {
      ref: nextRef(data, action.vin.sec), sec: action.vin.sec, nom: String(action.vin.nom).trim(),
      annee: action.vin.annee ? String(action.vin.annee) : "", prix: Number(action.vin.prix), code: String(action.vin.code), actif: true
    };
    const stock = normStock(action.vin.stock);
    await createLink(stripe, v, stock);
    data.vins.push(v);
    log.push(`${v.ref} ajoutée, lien de paiement créé` + (stock != null ? `, stock ${stock}` : ""));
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
    let stockDone = false;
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
      const e = etat[v.ref];
      const reste = ch.stock !== undefined ? normStock(ch.stock) : ((e && e.reste != null) ? e.reste : (v.rupture ? 0 : null));
      await createLink(stripe, v, reste);
      stockDone = true;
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
    if (ch.stock !== undefined) {
      const st = normStock(ch.stock);
      if (!stockDone) await setStock(stripe, v, st);
      log.push(st === null ? "suivi du stock arrêté" : st === 0 ? "stock à 0 : épuisé" : `stock réglé à ${st}`);
    }
    if (!log.length) log.push("aucun changement");
    log.unshift(v.ref);
  }

  else if (action.type === "hide" || action.type === "show") {
    const v = data.vins.find(x => x.ref === action.ref);
    if (!v) throw new UserError("Référence introuvable");
    if (action.type === "hide") { await deactivate(stripe, v); v.actif = false; log.push(`${v.ref} retirée de la carte, lien désactivé`); }
    else {
      const id = await resolveLink(stripe, v);
      const e = etat[v.ref];
      if (id) await stripe("POST", `/v1/payment_links/${id}`, { active: String(vendable(v, e ? e.reste : null)) });
      else await createLink(stripe, v);
      v.actif = true; log.push(`${v.ref} remise sur la carte`);
    }
  }

  else if (action.type === "epuise") {
    const v = data.vins.find(x => x.ref === action.ref);
    if (!v) throw new UserError("Référence introuvable");
    const id = await resolveLink(stripe, v);
    if (action.epuise) {
      v.epuise = true;
      if (id) await stripe("POST", `/v1/payment_links/${id}`, { inactive_message: INACTIVE_MSG, active: "false" });
      log.push(`${v.ref} marquée épuisée, paiement fermé`);
    } else {
      const e = etat[v.ref];
      if (v.rupture || (e && e.reste === 0)) throw new UserError("Le stock est à 0 : indiquez d'abord le nouveau stock dans « Modifier »");
      v.epuise = false;
      if (id) await stripe("POST", `/v1/payment_links/${id}`, { active: "true" });
      log.push(`${v.ref} remise en vente`);
    }
  }

  else throw new UserError("Action inconnue");

  data.version = (data.version || 1) + 1;
  data.updatedAt = new Date().toISOString();
  return { data, message: log.join(" – ") };
}

export class UserError extends Error {}

export async function fetchLinks(stripe) {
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
  return all;
}

// Lit l'état de chaque lien (stock restant, ouvert/fermé) et complète les codes manquants.
export function etatFrom(data, links) {
  const etat = {};
  const sansPromo = [];
  let changed = false;
  for (const v of data.vins) {
    const l = links.find(x => (v.linkId && x.id === v.linkId) || (v.lien && x.url === v.lien));
    if (!l) continue;
    if (v.linkId !== l.id) { v.linkId = l.id; changed = true; }
    if (!v.code) {
      const msg = l.after_completion && l.after_completion.hosted_confirmation && l.after_completion.hosted_confirmation.custom_message;
      const m = msg && msg.match(/(\d{3})/);
      if (m) { v.code = m[1]; changed = true; }
    }
    if (l.active && l.allow_promotion_codes === false) sansPromo.push(l.id);
    const cs = l.restrictions && l.restrictions.completed_sessions;
    etat[v.ref] = { reste: cs ? Math.max(0, cs.limit - cs.count) : null, ouvert: !!l.active };
  }
  return { etat, changed, sansPromo };
}

// Compatibilité : ancien nom utilisé par les tests.
export async function backfillCodes(data, stripe) {
  return etatFrom(data, await fetchLinks(stripe)).changed;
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
