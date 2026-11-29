import { translate, type AppLocale } from "../../i18n";
import type { NeighborhoodFact, NeighborhoodScoreResult } from "./neighborhood/contracts";
import { compareFacts } from "./neighborhood/facts";

export function generateVerdictPdfEnding(input: {
  locale: AppLocale;
  city?: string;
  result: NeighborhoodScoreResult;
  label: (fact: NeighborhoodFact) => string;
}): string[] {
  const { locale, city, result, label } = input;
  const allFacts = result.categories.flatMap(category => [
    ...category.positiveFacts, ...category.negativeFacts, ...category.neutralFacts,
  ]);
  const ranked = [...new Map([...allFacts, ...result.positiveFacts, ...result.negativeFacts, ...result.neutralFacts]
    .map(fact => [fact.id, fact])).values()].sort(compareFacts)
    .map(fact => ({ fact, text: label(fact).replace(/[.!?…]+$/u, "") }))
    .filter(item => item.text);
  const picked: NeighborhoodFact[] = [];
  const pick = (polarity: NeighborhoodFact["polarity"], eligible: (fact: NeighborhoodFact) => boolean = () => true) => {
    const item = ranked.find(({ fact }) => fact.polarity === polarity && eligible(fact)
      && !picked.some(previous => previous.family === fact.family));
    if (item) picked.push(item.fact);
    return item;
  };
  const strength = pick("positive");
  const caution = pick("negative");
  const context = pick("positive", fact => picked.every(previous => previous.category !== fact.category))
    ?? pick("neutral", fact => fact.kind === "addressCanopy" || fact.kind === "cityGreenDensity");
  const nuance = caution && pick("positive", fact => fact.category === caution.fact.category);
  const category = (fact: NeighborhoodFact) => {
    const match = result.categories.find(item => item.id === fact.category);
    return match ? translate(locale, match.labelKey) : "";
  };
  const paragraphs: string[] = [];
  if (strength) paragraphs.push(city
    ? translate(locale, "nearbyStations.neighborhoodScore.pdfReport.closingCityStrength", { city, category: category(strength.fact), fact: strength.text })
    : translate(locale, "nearbyStations.neighborhoodScore.pdfReport.closingStrength", { category: category(strength.fact), fact: strength.text }));
  if (context) paragraphs.push(translate(locale, "nearbyStations.neighborhoodScore.pdfReport.closingOther", {
    category: category(context.fact), fact: context.text,
  }));
  if (caution) paragraphs.push(nuance
    ? translate(locale, "nearbyStations.neighborhoodScore.pdfReport.closingNuance", {
      category: category(caution.fact), strength: nuance.text, caution: caution.text,
    })
    : translate(locale, "nearbyStations.neighborhoodScore.pdfReport.closingCaution", { fact: caution.text }));
  return paragraphs.length ? paragraphs : [translate(locale, "nearbyStations.neighborhoodScore.pdfReport.closingInsufficient")];
}
