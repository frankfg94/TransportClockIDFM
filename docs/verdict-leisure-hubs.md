# Verdict de quartier — Grands pôles de loisirs

## Inventaire et périmètre

La compilation sélectionne des objets OpenStreetMap par les clés `leisure`, `tourism`, `sport` et leurs valeurs, à partir des extraits Géofabrik Île-de-France et Picardie. Le second couvre notamment Plailly (Oise). Les noms servent à l’affichage et au rapprochement de représentations identiques dans un même lieu. Les aires de jeux ordinaires, cinémas, centres commerciaux, casinos et attractions internes ne constituent pas des pôles.

Les extraits du 27 novembre 2026 à 21 h 21 UTC produisent 182 pôles repérés, dont 38 salles d’arcade, 95 lieux de loisirs en intérieur, 14 complexes multiactivités et 35 parcs à thème.

Le Verdict calcule automatiquement les trajets vers un maximum de six salles et complexes dans un rayon de 12 km, et huit parcs dans un rayon de 65 km. La liste « Autres lieux de loisirs » permet de rechercher les autres destinations du catalogue dans un rayon maximal de 20 km à vol d’oiseau. Son ouverture lance les calculs par lots. La fermeture met en pause les lots suivants. La liste se réordonne au fur et à mesure selon la durée la plus courte disponible, à pied ou en transports. Les lieux dont la durée est encore inconnue restent en fin de liste, par distance à vol d’oiseau.

- [Géofabrik Île-de-France](https://download.geofabrik.de/europe/france/ile-de-france.html)
- [Géofabrik Picardie](https://download.geofabrik.de/europe/france/picardie.html)
- [OpenStreetMap et sa licence ODbL](https://www.openstreetmap.org/copyright)
- [Tags OpenStreetMap](https://wiki.openstreetmap.org/wiki/Map_features)

## Contrôles de couverture

- Les salles de Paris Opéra et de La Défense possèdent deux objets `leisure=amusement_arcade` distincts. À Opéra, l’exploitant affiche 1 500 m². À La Défense, l’exploitant indique plus de 3 900 m² et le bailleur publie 3 700 m². La valeur de l’exploitant est retenue comme déclaration sourcée, avec son qualificatif. [Opéra](https://latetedanslesnuages.com/centres/parisopera/) · [La Défense](https://latetedanslesnuages.com/centres/paris-les-4-temps-la-defense/) · [Westfield Les 4 Temps](https://www.westfield.com/fr/france/les4temps/divertissement/la-tete-dans-les-nuages/80266)
- Smile World Gaîté Montparnasse est cartographié comme salle d’arcade et son exploitant annonce 2 000 m². À Montigny, les tags `sport=10pin;laser_tag` documentent deux activités dans le même lieu. [Smile World Gaîté Montparnasse](https://www.smile-world.fr/nos-parcs-a-paris-region-parisienne/paris-gaite-montparnasse)
- Disneyland Paris, Parc Disneyland et Disney Adventure World ont des contours `tourism=theme_park` et des accès cartographiés. La surface d’un complexe de parcs prend l’union des emprises de ses parcs identifiés. Les autres équipements du complexe restent hors de cette mesure. [Disneyland Paris dans OSM](https://www.openstreetmap.org/way/205732748)
- Le Parc Astérix est cartographié dans l’Oise avec des caisses sur son site. L’exploitant propose une navette à réservation depuis Roissypôle les jours d’ouverture. L’itinéraire du Verdict dépend des horaires et services présents dans son jeu de données. [Parc Astérix dans OSM](https://www.openstreetmap.org/way/19627882) · [Venir au Parc Astérix](https://www.parcasterix.fr/venir-au-parc)

Les surfaces intérieures déclarées concernent l’établissement. Un contour de pièce OSM représente une emprise cartographiée. Pour un parc, l’emprise au sol correspond au contour enregistré dans OSM et peut comprendre ses dépendances. En l’absence d’une mesure attribuable au lieu, l’interface indique que la superficie est non renseignée. Le catalogue conserve 156 pôles avec une superficie inconnue et 61 pôles sans point d’accès voyageurs exploitable.

## Accès et état du critère

Chaque ligne indique la distance à vol d’oiseau depuis l’adresse analysée, jusqu’à l’accès cartographié le plus proche ou jusqu’au point du lieu si aucun accès n’est cartographié.

Le Verdict appelle son calculateur avec l’adresse et le départ actifs. Il essaie le worker GTFS en premier. Après 15 secondes sur un accès ou si le worker échoue, le reste du calcul emprunte la version HTTP du même moteur, par petits lots. Une couverture GTFS insuffisante reste signalée séparément. Le temps affiché inclut l’attente initiale, les correspondances et les segments à pied. Les calculs à pied se limitent aux accès à 2,5 km à vol d’oiseau et retiennent une marche sur le réseau piéton. Les coordonnées de salles en étage restent celles du point cartographié. Le trajet vers la salle peut donc encore nécessiter un parcours intérieur.

L’état du critère, son chronométrage et les détails par destination distinguent l’inventaire vide, les accès sans itinéraire, la couverture insuffisante et une erreur de chargement.

## Régénération du catalogue

Le compilateur hors ligne utilise Python 3.10 ou plus récent, ainsi que les paquets `osmium` et `shapely`. Les sources d’enrichissement sont rattachées à un identifiant OSM déjà retenu par la catégorisation. Le domaine du site cartographié doit correspondre à celui de la déclaration de superficie.

```powershell
py scripts/places/compile-leisure-hubs.py --idf C:/extraits/ile-de-france.osm.pbf --picardie C:/extraits/picardie.osm.pbf --evidence scripts/places/leisure-hub-surfaces.json --out public/data/leisure-hubs.json
```

## Vérifications locales

Le composant a été contrôlé dans Chromium en largeur mobile et bureau, avec les réponses du calculateur GTFS local pour le 25 novembre 2026 à 9 h. Depuis la rue de la Paix, les durées brutes du calculateur et du composant concordent pour Opéra (8 min 06 s, métro 8) et Disney Adventure World (59 min 35 s, RER A). Le composant signale les segments estimés ou partiellement documentés. Le calculateur n’a fourni aucun trajet dans sa fenêtre de recherche vers les caisses du Parc Astérix à ce départ.

Le contrôle retrouve aussi un trajet vers Smile World Gaîté-Montparnasse et la marche vers Opéra et La Défense sur le réseau IGN BD TOPO. Les tests à réponses contrôlées vérifient la publication progressive, la superficie inconnue, le catalogue vide, la couverture insuffisante et l’erreur HTTP.

Dans la page Verdict complète, Chromium a retrouvé Opéra, Disneyland Paris et Astérix depuis Paris, La Défense depuis Puteaux et Smile World depuis Montigny-le-Bretonneux. Pour le départ du 26 novembre à 9 h depuis la rue de la Paix, neuf trajets sont apparus progressivement, dont sept via le calculateur serveur. Opéra (8 min 06 s) et Disneyland Paris (59 min 35 s) concordent à la seconde avec un appel direct au calculateur pour le même départ. Le rapport conserve les quatre parcs sans entrée exploitable et le cas Astérix sans trajet dans la fenêtre testée. Le rejeu a utilisé une configuration de test locale qui désactive la découverte automatique des dépendances Vite, après un échec de cette optimisation sous Windows.
