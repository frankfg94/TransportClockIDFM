# Validation du regroupement de Vélizy 2

## Décision : correction conservée

Le groupe utilise la relation OpenStreetMap `3595109` de type `building`.
Ses deux membres `outline` sont `way:150389811` et `way:678745793`.
Les relations d'étage, les parties intérieures et les commerces voisins ne
servent pas à élargir cette emprise. Les données ne sont pas regroupées par nom.

Le compilateur récupère désormais les relations parentes des emprises OSM.
L'union géométrique des contours fournit une emprise de **55 376 m²** aux deux
identifiants, après élimination des recouvrements. L'identifiant du groupe
est conservé dans `footprintGroupId`. Auchan reste indépendant à **6 658 m²**.

## Vérifications dans Navigateur

Sur l'application locale `localhost:3000`, sélection normale au clavier des
marqueurs accessibles, puis observation de la carte et des fiches :

- Avant : le point nord affichait seulement **12 132 m²** (`velizy-before.png`).
- Après : le même point nord affiche toute l'emprise et **55 376 m²**
  (`velizy-north-grouped.png`, `velizy-final.png`).
- Le point principal affiche la même emprise et la même surface
  (`velizy-main-grouped.png`).
- La sélection d'Auchan affiche seulement son polygone et **6 658 m²**
  (`auchan-independent.png`).
- Après fermeture de la fiche : aucun panneau de lieu et aucun contour
  `[data-place-footprint-id]` restant dans le DOM.

## Contrôles automatiques

- Typecheck réussi.
- 96 tests ciblés réussis dans trois fichiers, dont la réunion des contours,
  le chevauchement, la conservation des magasins indépendants, le refus des
  relations partielles et l'absence de double contour sur survol d'un autre membre.
- Validation exhaustive du pack réussie : 44 103 emprises, un groupe explicite
  de deux membres. Les checksums, anneaux fermés et plafonds de taille du
  compilateur restent vérifiés. Toujours deux morceaux de données.

Cette correction est conservée localement. Elle n'a pas été publiée ni ajoutée à un nouvel APK.
