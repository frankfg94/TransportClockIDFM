
import fs from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer";
const scenarios = {
  chatenay: "lat=48.764151&lon=2.267785&address=277+avenue+de+la+division+leclerc+chatenay+malabry&city=Ch%C3%A2tenay-Malabry",
  paris: "lat=48.829464&lon=2.333974&address=20+avenue+Ren%C3%A9+Coty,+75014+Paris&city=Paris",
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const b = await puppeteer.launch({headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--enable-webgl","--ignore-gpu-blocklist","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
let failed = false;
try {
  for (const id of process.argv.slice(2)) {
    const dir=path.resolve("output/pdf/review/report-detail-2026-11-24","woodland-callouts-final",id);
    const downloads=path.join(dir,"downloads");
    await fs.mkdir(downloads,{recursive:true});
    const page=await b.newPage();
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{ if(m.type()==="error" && m.text().includes("Verdict PDF")) errors.push(m.text()); });
    try {
      await page.setViewport({width:1200,height:1000,deviceScaleFactor:1});
      const cdp=await page.target().createCDPSession();
      await cdp.send("Page.setDownloadBehavior",{behavior:"allow",downloadPath:downloads});
      const url="http://localhost:3000/nearby-neighborhood-score?"+scenarios[id];
      await page.goto(url,{waitUntil:"domcontentloaded",timeout:60000});
      const selector='[data-testid="verdict-export-pdf"]';
      await page.waitForSelector(selector,{timeout:90000});
      console.log(id,"page Verdict ouverte");
      for(const deadline=Date.now()+510000;;) {
        const state=await page.evaluate(s=>({ready:document.querySelector(s)?.disabled===false,alerts:[...document.querySelectorAll('main [role="status"]')].map(x=>x.innerText.trim()).filter(Boolean).slice(0,7)}),selector);
        if(state.ready)break;
        console.log(id,JSON.stringify(state));
        if(Date.now()>deadline)throw Error("Sources en attente");
        await sleep(20000);
      }
      const before = await page.evaluate(()=>({
        score: document.querySelector(".nearby-neighborhood-score-card__score strong")?.textContent,
        scope: document.querySelector(".verdict-scope")?.innerText,
        reference: [...document.querySelectorAll("main input[type=time]")].map(el=>el.value),
        estate: document.querySelector(".nearby-real-estate-verdict")?.innerText
      }));
      await page.evaluate(()=>{
        window.verdictCaptureQA = null;
        const selector=".verdict-pdf:not(.verdict-pdf--preview)";
        const observer=new MutationObserver(()=>{
          const root=document.querySelector(selector);
          if(!root)return;
          const sheets=[...root.querySelectorAll("[data-verdict-pdf-sheet]")];
          if(!sheets.length || root.querySelector(".vr-map-loading"))return;
          window.verdictCaptureQA=sheets.map((sheet,i)=>{
            const body=sheet.querySelector("[data-pdf-body]");
            return {page:i+1,id:sheet.dataset.verdictPdfSheet,title:sheet.querySelector("h2")?.innerText,
              text:sheet.innerText,bodyHeight:body?.clientHeight,flowHeight:body?.firstElementChild?.offsetHeight,
              maps:[...sheet.querySelectorAll("[data-verdict-map]")].map(map=>({ kind:map.dataset.verdictMap,
                raster:!!map.querySelector(".vr-map-image"), arc:map.querySelector("textPath")?.textContent, labels:[...map.querySelectorAll(".vr-map-park-name")].map(node=>node.textContent), badges:map.querySelectorAll(".line-icon-badge").length, gauge:map.querySelector(".vr-map-canopy-gauge strong")?.textContent, dimensions:[map.querySelector(".vr-map-image")?.clientWidth,map.querySelector(".vr-map-image")?.clientHeight] })),
              callouts:[...sheet.querySelectorAll(".vr-map-target")].map(target=>({text:target.innerText, left:target.style.left, top:target.style.top})),
              badges:sheet.querySelectorAll(".mini-travel-display .line-icon-badge").length,
              links:[...sheet.querySelectorAll("a[href]")].map(a=>a.href)};
          });
        });
        observer.observe(document.body,{subtree:true,childList:true,characterData:true});
      });
      const clicked=Date.now();
      await page.click(selector);
      let file;
      let loggedStatus = "";
      let auditWritten = false;
      for(const deadline=Date.now()+420000;;) {
        const entries=await fs.readdir(downloads);
        for(const name of entries.filter(s=>s.endsWith(".pdf"))) {
          const candidate=path.join(downloads,name);
          if((await fs.stat(candidate)).mtimeMs>=clicked-1000)file=candidate;
        }
        if(file)break;
        const status=await page.$eval('[data-testid="verdict-pdf-export-status"]',e=>({role:e.getAttribute("role"),text:e.innerText})).catch(()=>null);
        const phase = await page.evaluate(() => ({ status: document.querySelector("[data-testid=verdict-pdf-export-status]")?.innerText,
          capture: document.querySelectorAll(".verdict-pdf:not(.verdict-pdf--preview) [data-verdict-pdf-sheet]").length,
          pending: document.querySelectorAll(".verdict-pdf:not(.verdict-pdf--preview) .vr-map-loading").length }));
        const phaseText = JSON.stringify(phase);
        if(phaseText !== loggedStatus) { console.log(id,"export",phaseText); loggedStatus = phaseText; }
        if(!auditWritten && phase.capture && !phase.pending) {
          const pages = await page.evaluate(() => window.verdictCaptureQA);
          if(pages) { await fs.writeFile(path.join(dir,"audit-pending.json"),JSON.stringify({url,before,pages,errors},null,2)); auditWritten = true; }
        }
        if(status?.role==="alert" || Date.now()>deadline)throw Error(JSON.stringify({status,errors}));
        await sleep(1200);
      }
      const pages=await page.evaluate(()=>window.verdictCaptureQA);
      await fs.writeFile(path.join(dir,"audit.json"),JSON.stringify({url,before,file,pages,errors},null,2));
      console.log("DOWLOAD",id,file,pages?.length,errors);
    } catch (e) {
      failed=true;
      const diagnosis=await page.evaluate(()=>({url:location.href,text:document.body.innerText.slice(0,1500)})).catch(()=>null);
      await fs.writeFile(path.join(dir,"failure.json"),JSON.stringify({message:e.message,errors,diagnosis},null,2));
      console.log("FAIL",id,e.message,JSON.stringify(diagnosis));
    } finally {await page.close()}
  }
} finally {await b.close()}
process.exitCode=failed ? 1 : 0;

