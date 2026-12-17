import fs from "node:fs";
import path from "node:path";

const dataDir = path.resolve(process.cwd(), "data");
const read = (p) => JSON.parse(fs.readFileSync(path.join(dataDir, p), "utf-8"));

const countries = read("countries.json");
const sources = read("sources.json");
const crimes = read("crimes.json");
const events = read("events.json");
const microEvents = read("micro_events.json");
const ambient = read("ambient_events.json").events;
const passiveData = read("passive_events.json");
const passive = [...passiveData.riskEvents, ...passiveData.benefitEvents];
const seasonal = read("seasonal_events.json").events;
const facts = read("facts.json");

const errors = [];

const checkUniqueIds = (arr, name) => {
  const seen = new Set();
  for (const item of arr) {
    if (seen.has(item.id)) errors.push(`[DUPLICATE] ${name}: ${item.id}`);
    seen.add(item.id);
  }
  return seen;
};

const countryIds = checkUniqueIds(countries, "countries.json");
const sourceIds = checkUniqueIds(sources, "sources.json");
checkUniqueIds(crimes, "crimes.json");
const eventIds = checkUniqueIds(events, "events.json");
checkUniqueIds([...microEvents, ...ambient, ...passive, ...seasonal, ...events], "event catalog");
for (const ev of [...ambient, ...passive, ...seasonal]) {
  for (const clause of [...(ev.conditions?.allOf ?? []), ...(ev.conditions?.anyOf ?? [])]) {
    for (const id of [...(clause.countries ?? []), ...(clause.excludedCountries ?? [])]) {
      if (!countryIds.has(id)) errors.push(`[INVALID COUNTRY] ${ev.id} -> ${id}`);
    }
  }
}
checkUniqueIds(facts, "facts.json");

const countryWeightSum = countries.reduce((s, c) => s + c.gameplayTuning.spawnWeight, 0);
if (countryWeightSum !== 100) errors.push(`countries spawnWeight sum = ${countryWeightSum} (expected 100)`);

const crimeWeightSum = crimes.reduce((s, c) => s + c.spawnWeight, 0);
if (crimeWeightSum !== 100) errors.push(`crimes spawnWeight sum = ${crimeWeightSum} (expected 100)`);

for (const c of countries) {
  for (const evId of c.gameplayTuning.specificEvents) {
    if (!eventIds.has(evId)) errors.push(`[MISSING EVENT] ${c.id}.specificEvents -> ${evId}`);
  }
}

for (const f of facts) {
  if (!countryIds.has(f.countryId)) errors.push(`[INVALID COUNTRY] fact ${f.id} -> ${f.countryId}`);
  if (f.text.length > 220) errors.push(`[TOO LONG] fact ${f.id}: ${f.text.length} chars (>220)`);
  for (const sid of f.sourceIds) {
    if (!sourceIds.has(sid)) errors.push(`[MISSING SOURCE] fact ${f.id} -> ${sid}`);
  }
}

if (errors.length > 0) {
  console.error("Validation FAILED:\n" + errors.join("\n"));
  process.exit(1);
}

console.log(`Validation PASSED! (${countries.length} countries, ${crimes.length} crimes, ${events.length} main events, ${microEvents.length} micro, ${ambient.length} ambient, ${passive.length} passive, ${seasonal.length} seasonal, ${facts.length} facts, ${sources.length} sources)`);
