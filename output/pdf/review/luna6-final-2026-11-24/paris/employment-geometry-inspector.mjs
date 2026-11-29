import fs from 'node:fs/promises';
import puppeteer from 'puppeteer';
const url = 'http://localhost:3000/nearby-neighborhood-score?lat=48.829464&lon=2.333974&address=20+avenue+Ren%C3%A9+Coty,+75014+Paris&city=Paris&pdf=1';
const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox','--disable-dev-shm-usage','--enable-webgl','--ignore-gpu-blocklist','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
try {
 const page = await browser.newPage();
 await page.setViewport({width:1100,height:1000,deviceScaleFactor:1});
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
 await page.waitForFunction(()=>document.querySelectorAll('.verdict-pdf--preview [data-verdict-pdf-sheet]').length>0,{timeout:300000});
 await page.waitForFunction(()=>{const f=document.querySelector('.vr-map-figure[data-verdict-map="employment-hubs"]');return f && !f.querySelector('.vr-map-loading')},{timeout:120000});
 await new Promise(r=>setTimeout(r,3000));
 const evidence=await page.$eval('.vr-map-figure[data-verdict-map="employment-hubs"]',figure=>{
  const component=figure.__vueParentComponent; const state=component?.setupState??{}; const unwrap=v=>v&&typeof v==='object'&&'value'in v?v.value:v;
  const features=unwrap(state.employmentRouteFeatures); const hubs=component?.props?.context?.employmentHubs??[];
  const map=unwrap(state.map); let sourceData, layerIds;
  try { sourceData=map?.getSource('verdict-employment-routes')?._data; layerIds=map?.getStyle()?.layers?.filter(l=>l.id.startsWith('verdict-employment-')).map(l=>l.id); } catch(e){}
  return {componentName:component?.type?.__name??null,features:features?.features?.map(f=>({...f.properties,points:f.geometry?.coordinates?.length??0}))??null,sourceFeatures:sourceData?.features?.map(f=>({...f.properties,points:f.geometry?.coordinates?.length??0}))??null,layerIds,hubs:hubs.map(h=>({id:h.id,name:h.name,destination:h.destination,routeGeometryAvailable:h.routeGeometryAvailable,source:h.journey?.source,sections:h.journey?.sections?.map(s=>({mode:s.mode,lineCode:s.lineCode,lineId:s.lineId,from:s.fromName,to:s.toName,geometryPoints:s.geometry?.length??0,provider:s.walkingProvider,timingSource:s.timingSource,access:s.finalLineAccess?.status}))??[]}))};
 });
 const path='output/pdf/review/luna6-final-2026-11-24/paris/employment-geometry-evidence.json';
 await fs.writeFile(path,JSON.stringify({url,evidence},null,2),'utf8');
 process.stdout.write(JSON.stringify(evidence,null,2)+'\n');
} finally { await browser.close(); }
