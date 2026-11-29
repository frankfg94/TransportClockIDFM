import {readFile,writeFile} from 'node:fs/promises';
const data=JSON.parse(await readFile('.data/place-footprints-overpass.json','utf8'));
const ids=data.elements.filter(e=>e.type==='way'&&['mall','shopping_centre'].includes(e.tags?.shop)).map(e=>e.id);
const query=`[out:json][timeout:90];way(id:${ids.join(',')})->.malls;rel(bw.malls)["type"="building"];out body geom qt;`;
const response=await fetch('https://overpass-api.de/api/interpreter',{method:'POST',headers:{accept:'application/json','content-type':'application/x-www-form-urlencoded;charset=UTF-8','user-agent':'TransportClockGPT/0.1'},body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(120000)});
if(!response.ok)throw Error(`Overpass HTTP ${response.status}`);
const result=await response.json();if(!Array.isArray(result.elements)||result.remark)throw Error('Incomplete grouping response');
await writeFile('.data/place-footprint-building-relations.json',JSON.stringify(result));
console.log(JSON.stringify(result.elements.map(e=>({id:e.id,name:e.tags?.name,members:e.members?.map(m=>({type:m.type,ref:m.ref,role:m.role}))})),null,2));
