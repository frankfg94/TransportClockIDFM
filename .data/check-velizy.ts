import {readFileSync} from 'node:fs';
import polygonClipping from 'polygon-clipping';
import {elementAreaSquareMeters} from '../src/services/places/placeSurface';
const data=JSON.parse(readFileSync('.data/place-footprints-overpass.json','utf8'));
const es=data.elements.filter((e:any)=>[150389811,678745793,150380716].includes(e.id));
const polygon=(e:any)=>[e.geometry.map((p:any)=>[p.lon,p.lat])];
const a=es.find((x:any)=>x.id===150389811), b=es.find((x:any)=>x.id===678745793), c=es.find((x:any)=>x.id===150380716);
function area(multi:any) {return multi.reduce((sum:number,poly:any)=>sum+poly.reduce((s:number,ring:any,i:number)=>s+(i?-1:1)*(elementAreaSquareMeters({geometry:ring.map(([lon,lat]:number[])=>({lon,lat}))})??0),0),0)}
console.log(JSON.stringify({areas:es.map((e:any)=>({id:e.id,name:e.tags.name,m2:Math.round(elementAreaSquareMeters(e)??0)})),overlap:Math.round(area(polygonClipping.intersection(polygon(a),polygon(b)))),union:Math.round(area(polygonClipping.union(polygon(a),polygon(b)))),auchanOverlap:Math.round(area(polygonClipping.intersection(polygon(a),polygon(c))))},null,2));
