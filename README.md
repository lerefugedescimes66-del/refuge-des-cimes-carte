# Le Refuge des Cimes – site

- `/` : carte des vins (lit la liste en direct sur `/api/vins`)
- `/guide/` : guide du séjour (FR · ES · EN)
- `/docs/` : imprimés, charte et logos
- `/admin/` : gestion de la carte (mot de passe)

Variables Netlify nécessaires :
- `STRIPE_SECRET_KEY` : clé **restreinte** Stripe (Products, Prices, Payment Links en écriture)
- `ADMIN_PASSWORD` : mot de passe de la page de gestion (8 caractères minimum)

Aucun code ni clé dans ce dépôt : les codes des bouchons sont relus dans les liens Stripe, les clés sont dans les variables Netlify.
