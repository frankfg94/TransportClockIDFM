import type { NearbyJourneyRequest } from "../../../nearbyHeavyTransports";

export type AirportPassengerAccess = NearbyJourneyRequest["destination"] & {
  id: string;
  name: string;
  idfmStopId: string;
};

export interface RegionalAirport {
  id: string;
  name: string;
  department: string;
  directRegionalLink?: string;
  annualPassengers: number;
  scheduledPassengerService: string;
  accesses: readonly AirportPassengerAccess[];
}

export const AIRPORT_CATALOGUE = {
  reviewedOn: "2026-11-29",
  trafficYear: 2025,
  trafficSource: "https://www.ecologie.gouv.fr/sites/default/files/documents/Bulletin_Statistiques_transport_aerien_2025.pdf",
  accessSource: "https://transport.data.gouv.fr/datasets/reseau-urbain-et-interurbain-dile-de-france-mobilites",
  accessReferenceFeed: "2026-11-17",
};

const IDF_DEPARTMENTS = new Set(["75", "77", "78", "91", "92", "93", "94", "95"]);
const PARIS_AIRPORTS_REPORT = "https://www.parisaeroport.fr/docs/default-source/groupe-fichiers/finance/information-r%C3%A9glement%C3%A9e-amf/documents-de-r%C3%A9f%C3%A9rence/2026/adp-deu-2025-vf.pdf";
const BEAUVAIS_SHUTTLES = "https://transport.data.gouv.fr/datasets/navettes-aeroport-paris-beauvais-aerobus";

// Coordinates are published passenger entrances or stops, not the stop-area centroid.
const AIRPORTS: readonly RegionalAirport[] = [
  {
    id: "ORY",
    name: "Paris-Orly",
    department: "94",
    annualPassengers: 34_927_304,
    scheduledPassengerService: PARIS_AIRPORTS_REPORT,
    accesses: [
      { id: "ory-123", name: "Orly 1-2-3", idfmStopId: "IDFM:StopPlaceEntrance:50149981", lat: 48.72778439394146, lon: 2.362063392034954 },
      { id: "ory-4", name: "Orly 4", idfmStopId: "IDFM:StopPlaceEntrance:50148686", lat: 48.72881281141917, lon: 2.3694062421642137 },
    ],
  },
  {
    id: "CDG",
    name: "Paris-Charles de Gaulle",
    department: "95",
    annualPassengers: 72_039_807,
    scheduledPassengerService: PARIS_AIRPORTS_REPORT,
    accesses: [
      { id: "cdg-2", name: "Terminal 2 – Gare", idfmStopId: "IDFM:497054", lat: 49.00433562199358, lon: 2.571327007208968 },
      { id: "cdg-3", name: "Terminal 3 – Roissypôle", idfmStopId: "IDFM:2272", lat: 49.00999903551533, lon: 2.560932604571692 },
      { id: "cdg-1", name: "Terminal 1", idfmStopId: "IDFM:22539", lat: 49.0148957578784, lon: 2.5430100542751717 },
    ],
  },
  {
    id: "BVA",
    name: "Paris-Beauvais",
    department: "60",
    directRegionalLink: BEAUVAIS_SHUTTLES,
    annualPassengers: 6_676_328,
    scheduledPassengerService: "https://www.aeroportparisbeauvais.com/",
    accesses: [
      { id: "bva-terminal-coaches", name: "Gare routière de l’aéroport", idfmStopId: "IDFM:461912", lat: 49.459332212020975, lon: 2.1128770092598583 },
    ],
  },
];

export function selectRegionalAirports(catalogue = AIRPORTS): RegionalAirport[] {
  return catalogue.filter(airport => airport.annualPassengers > 0 && airport.scheduledPassengerService
    && (IDF_DEPARTMENTS.has(airport.department) || airport.directRegionalLink));
}
