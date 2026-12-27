// Carte initiale (utilisée une seule fois, tant que rien n'est enregistré).
// Aucun code ici : ils sont relus dans les messages de confirmation Stripe au premier accès.
export const SEED = {
  version: 1,
  vins: [
    { ref: "B1", sec: "blanc", nom: "Château La Sauvageonne, Grand Vin", annee: "2024", prix: 29, code: "", lien: "https://buy.stripe.com/bJe00lfzi7ga1Es2KKd3i00", actif: true },
    { ref: "B2", sec: "blanc", nom: "Château Cigalus", annee: "2024", prix: 32, code: "", lien: "https://buy.stripe.com/5kQaEZdra0RMgzm5WWd3i01", actif: true },
    { ref: "B3", sec: "blanc", nom: "Art de Vivre", annee: "", prix: 15, code: "", lien: "https://buy.stripe.com/eVqfZj0Eoasmere5WWd3i02", actif: true },
    { ref: "R1", sec: "rouge", nom: "Cuvée Sextant", annee: "", prix: 28, code: "", lien: "https://buy.stripe.com/dRmeVf4UEcAu82Q2KKd3i03", actif: true },
    { ref: "R2", sec: "rouge", nom: "La Forge", annee: "2023", prix: 55, code: "", lien: "https://buy.stripe.com/8x2bJ372M1VQ0Ao998d3i04", actif: true },
    { ref: "R3", sec: "rouge", nom: "Le Viala", annee: "", prix: 55, code: "", lien: "https://buy.stripe.com/9B6fZjbj2fMG3MAadcd3i05", actif: true },
    { ref: "C1", sec: "champ", nom: "Ruinart", annee: "", prix: 85, code: "", lien: "https://buy.stripe.com/3cI28t1Is43Yfvi4SSd3i06", actif: true },
    { ref: "C2", sec: "champ", nom: "Veuve Clicquot", annee: "", prix: 65, code: "", lien: "https://buy.stripe.com/cNieVffzieIC4QE4SSd3i07", actif: true }
  ]
};
