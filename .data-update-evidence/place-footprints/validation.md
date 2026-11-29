# Validation des contours OSM — 31 octobre 2026

- Pack IDF publié dans `public/data/place-footprints/` : 44 103 emprises fermées.
- Catégories : 661 supermarchés, 233 centres commerciaux, 5 334 parcs,
  11 566 jardins, 19 219 forêts et 7 090 bois.
- 44 119 objets surfaciques observés ; 16 sans emprise fermée exploitable.
  Les lieux OSM ponctuels restent utilisables par le fournisseur existant,
  sans contour inventé.
- Validation exhaustive : checksums SHA-256, effectifs, catégories,
  coordonnées finies et anneaux fermés (`dataset-validation.json`).
- Construction Cloudflare Pages réussie dans `.output-footprints/` ; les
  checksums de tous les morceaux du pack dans cette sortie correspondent
  aux fichiers sources validés.
- Inventaire complet de cette sortie : **12 115 fichiers / 20 000**, aucun
  fichier au-dessus de **25 MiB**. Plus gros fichier : 25 166 115 octets.
  Voir `pages-assets.json`. Le contrôle est également ajouté au `postbuild`.
- Typecheck réussi. Suite ciblée : 96 tests réussis, puis cinq nouveaux cas
  de clic/sélection/surface réussis pour les catégories du pack.

## Preuves dans Navigateur

Clics physiques dans les surfaces, suivis de l'inspection de la fiche et du
contour visible dans NearbyStationsMap sur l'application locale :

| Lieu | Identifiant OSM | Emprise affichée | Capture |
|---|---|---:|---|
| Parc de Sceaux | relation:2768926 | 1 712 043 m² | parc-de-sceaux.png |
| Westfield Vélizy 2 | way:150389811 | 43 244 m² | velizy-2.png |
| Auchan Vélizy | way:150380716 | 6 658 m² | auchan-velizy.png |
| Aldi Meudon | way:155222966 | 1 004 m² | aldi-meudon.png |

Les emprises représentent les géométries OSM au sol, pas des surfaces de vente.
Ces changements et données sont locaux ; aucune publication distante n'a été effectuée.
