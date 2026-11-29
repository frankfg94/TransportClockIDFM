
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const oldRoot = "output/pdf/review/luna6-final-2026-11-24";
const newRoot = "output/pdf/review/ssot-2026-11-24";
const poppler = process.argv[2];
const results = [];
for (const city of (process.argv.length > 3 ? process.argv.slice(3) : ["chatenay","paris"])) {
  const oldDir = path.join(oldRoot,city+"-final");
  const newDir = path.join(newRoot,city);
  const old = JSON.parse(fs.readFileSync(path.join(oldDir,"preview-pages.json"),"utf8"));
  const latest = JSON.parse(fs.readFileSync(path.join(newDir,"audit.json"),"utf8"));
  const meta = file => execFileSync(path.join(poppler,"pdfinfo.exe"),[file],{encoding:"utf8"});
  const urls = file => execFileSync(path.join(poppler,"pdfinfo.exe"),["-url",file],{encoding:"utf8"})
    .split(/\r?\n/u).filter(line=>line.includes("Annotation")).length;
  const previousFile = path.join(oldDir,"downloads",fs.readdirSync(path.join(oldDir,"downloads")).find(name=>name.endsWith(".pdf")));
  const physicalCount = Number(meta(latest.file).match(/^Pages:\s*(\d+)/mu)?.[1]);
  assert.equal(physicalCount, latest.pages.length);
  assert.match(meta(latest.file), /Page size:.*\(A4\)/u);
  assert.equal(latest.pages.filter(p=>p.flowHeight>p.bodyHeight+1).length,0);
  assert.equal(latest.pages.filter(p=>!p.text.trim()).length,0);
  const normalize = text=>text.replace(/\s+/gu," ").trim();
  const read = (pages,id) => normalize(pages.find(p=>p.id===id)?.text ?? "");
  const pages = latest.pages;
  const missing = old.pages.map(p=>p.id).filter(id=>!id.startsWith("contents") && !pages.some(p=>p.id===id));
  assert.deepEqual(missing,[]);
  const overview=read(pages,"overview");
  assert.ok(overview.includes(latest.before.score+" / 10"));
  const sources=pages.filter(p=>p.id.startsWith("sources")).map(p=>normalize(p.text)).join(" ");
  assert.ok(!sources.includes("Catégories non notées faute de données suffisantes"));
  assert.ok(latest.before.reference.every(time=>sources.includes(time)));
  const cityMap=read(pages,"commune-commerce-map-overview");
  const localMap=read(pages,"commune-commerce-map");
  const totals=city==="chatenay"?[85,"171"]:[1785,"48 121"];
  assert.ok(cityMap.includes(totals[1]));
  assert.ok(localMap.includes(totals[0].toLocaleString("fr-FR").replace(/\s/u," ")));
  const estate=read(pages,"real-estate-charts");
  if (city==="chatenay") {
    for(const label of ["4 332","5 358","114","147","6,4 %","23 €/m²/mois"])assert.ok(estate.includes(label),label);
  } else {
    const greenery=read(pages,"greenery-map");
    const greensList=pages.filter(p=>p.id.startsWith("green-access-details-")).map(p=>normalize(p.text)).join(" ");
    assert.match(greenery,/Jardinets De L'Avenue Rene Coty/iu);
    assert.match(greensList,/Jardinets De L'Avenue Rene Coty/iu);
  }
  assert.equal(urls(previousFile),0);
  assert.ok(urls(latest.file)>0);
  results.push({city,oldPages:old.pages.length,pages:physicalCount,score:latest.before.score,
    additions:pages.filter(p=>!old.pages.some(g=>g.id===p.id)).map(p=>({page:p.page,title:p.title})),
    urls:urls(latest.file),file:latest.file,oldFile:previousFile,sourcePage:pages.find(p=>p.id==="sources").page});
}
fs.writeFileSync(path.join(newRoot,"regression-summary.json"),JSON.stringify(results,null,2));
console.log(JSON.stringify(results,null,2));

