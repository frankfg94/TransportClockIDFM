# Verdict transport diagnostics

Append `debugVerdict=1` to a verdict URL to expose public page results and a
second panel, `data-testid="verdict-debug-timeline"`, with a common timeline.
The two JSON panels are collapsible and initially closed; their full DOM text
remains available for snapshots without expanding a multi-megabyte AX tree.
No credentials, server configuration or additional diagnostic HTTP requests
are exposed. Normal pages do not record this history.

## Common clock

All starts and finishes are milliseconds since navigation, including the page
bootstrap. Each task records `system`, `task`, `startMs`, `endMs`, `durationMs`
and `status` (`running`, `ready`, `error`, `cancelled`). System summaries show
their earliest start, latest finish and counts of pending/completed tasks.
Overlapping intervals demonstrate concurrency; an unfinished task has no end.
Cancelled work is retained in the debug history, never counted as successful.
When an active worker releases cancelled work, its entry is annotated with
`workerReleased`, the actual worker end, queue/execution duration and steps.
The subscriber cancellation time/status stay unchanged; queued work skipped
before execution does not have worker execution steps.

Systems cover the station catalogue, GPE catalogue, heavy-station resolution,
individual heavy journey/walking probes, major stations, employment hubs,
Noctilien, frequencies, last departures, documentary sources and service quality.
Worker tasks also include queue delay, execution duration, destination count,
asset reads, connection scans, walking pairs requested/reused and per-asset and
per-matrix start/end times. Matrices distinguish verified and estimated walks.
They also retain providers, street dataset versions, fallback reasons and the
affected coordinates. `heavy-targets` records each station/line eligibility
decision; GTFS worker diagnostics list boarding stops excluded for unverified
walking, including their bus codes.

## Data integrity and local/production parity

`transportIntegrity` distinguishes `loading`, `complete` and `degraded`, with
missing benchmarks, estimated walks and excluded accesses listed explicitly.
Without a reference snapshot the page displays **parity not verified**, even
when all tasks completed. A fallback is not proof of data completeness.

Paste the other environment's full first-panel JSON in the debug reference
field. `transportComparison` compares the transport category, all heavy
candidates, every benchmark/night journey, frequencies, last services, line
targets, future projects and service quality. It retains travel durations,
departure times and provider dataset versions; only observation clocks are
excluded. Differences and missing/additional fact IDs are included, and a
visible alert reports a mismatch. The reference is parsed once per edit,
and comparison waits for the current transport calculation to settle.

`performance.transportSettledMs` waits for every transport task, heavy resolver,
station catalogue, service quality and GPE target readiness. It includes
follow-up frequencies selected after the heavy candidates arrive. It means
settled, not necessarily successful: inspect errors and route coverage too.
`pageSettledMs` includes the other categories. These times reset when a refresh
starts; save the panel before the existing five-minute periodic refresh.
`firstTransportSettledMs` and `firstPageSettledMs` retain the first completion
across those later refreshes. They also mean settled, not error-free.

## Measuring a client cold start

Use `debugVerdict=1&debugTiming=1&debugCold=1`, then navigate or reload fully.
`debugTiming` avoids serializing the large result panel during loading; the
timeline remains available throughout and full results appear when settled.
`debugCold` ignores GTFS CacheStorage/HTTP cache, persisted walking results and
the handoff score snapshot. It does not delete or replace the user's caches.
Workers and computed route trees begin empty on navigation; in-flight reads
and day/night stop pairs may share work within that same load for any address.

Server/provider caches, public CDN assets, quotas and shared rate gates are not
reset. Report this scope explicitly; it is not a cold restart of the complete
external infrastructure. Do not run builds/typechecks while measuring. Measure
one address for isolated latency; when testing several addresses concurrently,
record the number of tabs and the shared CPU/network load. Preserve raw results,
statuses and walking sources
as well as the duration: a quick fallback or error is not a successful speedup.

## Scheduling and retained data

Three daytime transport batches, one night-time batch and one other-category
batch can overlap HTTP waits
inside the route worker. Timetables retain their separate single-slot worker.
All destinations, candidate stations, alternatives, walking verification,
calendars and search limits remain unchanged. The only removed probes are
temporary centroid requests superseded by the catalogue that was still loading.
No address-specific result cache, coordinates table or precomputed verdict is
used by this scheduling policy.

Data loading and score recomputation use coalesced microtasks rather than
animation frames, so inactive tabs do not depend on a display frame. The first
bounded connection batch starts while origin walking loads; subsequent batches
retain the existing backpressure. Cancelled subscribers stop before destination
matrices after joining a shared tree, without cancelling a live subscriber's
tree or changing its search limits. Frequency topology and timetable reads run
in parallel within the existing single timetable slot. Documentary GPE and park
walks start together and retain their original candidate order.

The `night-transport` scheduling purpose reserves its own slot without changing
the routing engine, destinations, calendars, walking budgets or two-tree limit.
It is assigned by the Noctilien probe, not inferred from an address or hour.
The asset reader negotiates encoded directory paths on HTTP 404: Cloudflare
and Nitro expose the same timetable files using different URL conventions.
An unrelated HTTP failure remains an error. Server IRIS lookups reuse bounds
for the immutable dataset, then apply the original exact polygon predicate to
every possible match; no point-specific match result is cached.

The global dataset status preloader runs only for the explicit `/api/datasets`
diagnostic. Pages, assets and other APIs load their own required sources without
awaiting unrelated GTFS/NeTEx/ridership status reads.

## Service en soirée

Le Verdict reprend l’ordre de proximité de ses accès structurants en service.
Il évalue l’amplitude du premier accès et du premier accès lourd. Les modes
lourds sont métro, RER, train et Transilien. Le couple ligne–station n’est
évalué qu’une fois. La cadence de retour couvre les lignes lourdes du même
pôle que l’accès lourd retenu.

La mesure parcourt deux semaines GTFS couvertes autour de la date de référence
et applique les calendriers et leurs exceptions à chaque date. Une nuit est
rattachée au jour GTFS de départ, avec les valeurs au-delà de 24 heures
conservées. Quand les calendriers divergent, le bonus exige le même jour de
semaine et la même direction vers le même terminus sur les deux occurrences.
Le seuil est dépassé strictement après 00 h 30 du lundi au jeudi ou après
01 h 25 le vendredi ou le samedi. Une seule nuit de semaine ou de week-end
confirmée suffit à déclencher le bonus unique de la cible. Un départ permet
une montée ordinaire et une descente à un arrêt suivant. L’arrivée au terminus
et les montées sur réservation sont exclues.

Le malus de fin de service exige des départs mesurables sur les quatorze nuits,
dimanche compris, et aucun dernier départ après 23 h. Un horaire tardif
isolé peut écarter ce malus sans constituer un bonus. Si une partie des nuits
manque et qu’aucun bonus n’est confirmé, l’amplitude reste indéterminée. Le
malus remplace l’ancien fact de fin très précoce pour la ligne concernée. Le
repère historique des derniers départs et ses données Debug sont conservés.

La cadence utilise la plage [21 h, 23 h 30[ du soir. Elle mesure, par sens,
les départs depuis une même gare de Paris, celle desservie par le plus de
missions utiles sur les nuits étudiées. Un départ est utile si la mission
autorise la descente à la station évaluée. Les missions des autres branches,
les intervalles hors plage et le délai après le dernier train sont exclus.
Une médiane d’au moins 30 minutes sur au moins trois intervalles réels est
requise sur les deux occurrences d’un même soir. Une interruption isolée ou
un seul soir atypique ne suffit pas. Une cadence insuffisamment documentée
reste indéterminée. Le malus de cadence est absorbé par le malus de fin de
service quand les deux critères s’appliquent au même couple ligne–station.

Chaque bonus ou malus ajoute ou retire 0,4 point à la note Transports sur 10,
avant l’éventuelle prise en compte des trajets personnels. La note finale
reste bornée entre 0 et 10. La pondération des composantes historiques est
inchangée. Les ajustements figurent dans le détail de la note.

`diagnostics.eveningServices` contient la ligne, la station, la branche
résolue, la version du GTFS, chaque date avec son état, les derniers départs
par sens et terminus, les mesures depuis Paris et les soirs qui justifient
le résultat. Les erreurs de chargement et l’avancement apparaissent dans la
chronologie des tâches `evening-service`.

Les infobulles des accès aux lignes et aux pôles chargent le dernier départ
pour la date de service de référence du Verdict. Pour un accès avec trajet,
elles retiennent le dernier tronçon en transport et exigent une montée à
l’arrêt d’embarquement puis une descente à l’arrêt visé sur la même course.
Lorsqu’une marche finale documentée mène au quai de la ligne du fait,
l’infobulle affiche le dernier départ sur ce quai et le dernier départ
d’approche dont l’arrivée laisse le temps d’effectuer la marche.
Pour Châtelet, le calcul compare aussi les quais d’arrivée de la même station
qui disposent d’un temps minimal de correspondance GTFS vers le quai suivant.
Chaque arrivée est évaluée avec le minimum propre à son quai.
Un accès à pied utilise la station de la ligne affichée. Cette lecture
d’horaire ne modifie pas la note Transports.
