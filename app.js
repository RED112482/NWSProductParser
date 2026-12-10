"use strict";
const $=id=>document.getElementById(id),day=86400000,iso=t=>new Date(t).toISOString().slice(0,10);
$("start").value=iso(Date.now()-6*day);$("end").value=iso(Date.now());$("start").max=$("end").max=iso(Date.now());
let results=[],controller=null;
const labels=new Set("UPDATE|SYNOPSIS|NEAR TERM|SHORT TERM|LONG TERM|AVIATION|MARINE|HYDROLOGY|FIRE WEATHER|DISCUSSION|BEACH|CLIMATE|FORECAST|TROPICAL|KEY MESSAGES|PUBLIC|SHORT/LONG TERM|NEAR/SHORT TERM|MESOSCALE|PREV DISCUSSION".split("|"));
function signatures(text){
 const found=[], add=(section,credit)=>{section=section.trim().toUpperCase();credit=credit.trim();if(credit&&!found.some(c=>c[0]===section&&c[1]===credit))found.push([section,credit]);};
 for(const line of text.split("\n").slice(-40)){
 const m=line.match(/^\s*([A-Z][A-Z /&-]{1,35})\s*\.{2,}\s*([A-Za-z0-9][A-Za-z0-9 /&.,'-]{0,75})\s*$/i);
 if(m&&labels.has(m[1].trim().toUpperCase()))add(m[1],m[2]);
 }
 const heads=[...text.matchAll(/^[ \t]*\.([A-Z][A-Z0-9 /&()-]{1,65})\.{3,}[ \t]*$/gmi)];
 for(let i=0;i<heads.length;i++){
 const section=heads[i][1].trim().toUpperCase();
 if(!labels.has(section)&&!/^(?:SHORT|LONG|NEAR) TERM\b/.test(section))continue;
 const body=text.slice(heads[i].index+heads[i][0].length,heads[i+1]?.index??text.length).split(/^[ \t]*(?:&&|\$\$)[ \t]*$/m)[0].trim();
 const last=body.split("\n").filter(l=>l.trim()).pop()?.trim()||"";
 const standalone=last.match(/^\/?((?:[A-Z]{2,5}|\d{1,3}|[A-Z][a-z]+)(?:\s*\/\s*(?:[A-Z]{2,5}|\d{1,3}|[A-Z][a-z]+))*)\/?$/);
 const inline=last.match(/[.!?][ \t]+\/?((?:[A-Z]{2,5}|\d{1,3}|[A-Z][a-z]+)(?:\s*\/\s*(?:[A-Z]{2,5}|\d{1,3}|[A-Z][a-z]+))*)\/?$/);
 const credit=(standalone||inline)?.[1];
 if(credit&&!/^(?:VFR|MVFR|IFR|LIFR|CWA|TAF|SFC|GFS|NAM|NBM|CAPE|UTC|CDT|CST|EST|EDT|PST|PDT|QPF|PoP|RH|SST|AM|PM)$/.test(credit))add(section,credit);
 }
 return found;
}
function matchName(text,names){const lower=text.toLowerCase();return names.some(n=>{n=n.toLowerCase();let i=-1;while((i=lower.indexOf(n,i+1))!==-1){if(!/[\p{L}\p{N}_]/u.test(lower[i-1]||"")&&!/[\p{L}\p{N}_]/u.test(lower[i+n.length]||""))return true;}return false;});}
function parse(raw,pil,from,to){
raw=raw.replace(/\r|\x01|\x03/g,"");
const heads=[...raw.matchAll(/^[A-Z]{4}\d{2}[ \t]+[A-Z]{4}[ \t]+(\d{6})(?:[ \t]+[A-Z]{3})?[ \t]*$/gm)];
return heads.flatMap((h,i)=>{const text=raw.slice(h.index,heads[i+1]?.index??raw.length).trim();
if(!text.split("\n").some(l=>l.trim()===pil))return [];
const s=h[1],d=+s.slice(0,2),hh=+s.slice(2,4),mm=+s.slice(4,6);if(hh>23||mm>59)return [];
const dates=[];for(let t=from;t<to;t+=day)if(new Date(t).getUTCDate()===d)dates.push(t);
if(dates.length>1){const m=text.match(/\b(?:MON|TUE|WED|THU|FRI|SAT|SUN)\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+(\d{1,2})\s+(\d{4})\b/i);if(!m)return [];const target=Date.parse(m[1]+" "+m[2]+" "+m[3]+" UTC");dates.sort((a,b)=>Math.abs(a-target)-Math.abs(b-target));}
if(!dates.length)return [];return [{issued:new Date(dates[0]+hh*3600000+mm*60000).toISOString(),product:pil,text,credits:signatures(text)}];});}
function archiveUrl(pil,a,b){return "https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?"+new URLSearchParams({fmt:"text",pil,limit:"9999",sdate:iso(a),edate:iso(b)});}
function render(){$("count").textContent=results.length;$("rows").replaceChildren();for(const r of results){const tr=document.createElement("tr");for(const value of [r.issued.replace("T"," ").slice(0,16),r.product,r.sections,r.credits.map(c=>c.join("...")).join("; ")]){const td=document.createElement("td");td.textContent=value;tr.append(td);}const td=document.createElement("td"),b=document.createElement("button");b.textContent="View";b.onclick=()=>{$("viewer").textContent=r.text;$("viewer").scrollIntoView({block:"nearest"});};td.append(b);tr.append(td);$("rows").append(tr);}$("csv").disabled=$("json").disabled=!results.length;$("viewer").textContent=results[0]?.text??"No matching products.";}
$("search").addEventListener("submit",async e=>{
e.preventDefault();if(controller)return;
const from=Date.parse($("start").value),to=Date.parse($("end").value)+day;
if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>367*day||to>Date.parse(iso(Date.now()))+day){$("status").textContent="Choose a valid range of up to 367 days ending no later than today.";return;}
const pil=$("product").value+$("wfo").value.trim().toUpperCase(),names=$("names").value.split(",").map(s=>s.trim()).filter(Boolean),keyword=$("keyword").value.trim().toLowerCase(),mode=$("mode").value,pasted=$("paste").value.trim();
let scanned=0,unsigned=0,failures=[],seen=new Set();results=[];render();$("fallback").hidden=true;$("go").disabled=true;$("cancel").disabled=false;$("progress").hidden=false;$("progress").value=0;controller=new AbortController();
function ingest(raw,a,b){if(/^\s*<(?:!doctype|html)/i.test(raw))throw Error("Archive returned HTML.");const records=parse(raw,pil,a,b);if(!records.length&&raw.trim()&&!/no (?:products|data|results|text)/i.test(raw))throw Error("No recognizable product headers or matching dates.");for(const r of records){if(seen.has(r.text))continue;seen.add(r.text);scanned++;if(!r.credits.length)unsigned++;const hits=r.credits.filter(c=>!names.length||matchName(c[1],names));if(names.length&&!(mode==="signature"?hits.length:matchName(r.text,names)))continue;if(keyword&&!r.text.toLowerCase().includes(keyword))continue;results.push({...r,sections:hits.map(c=>c[0]).join(", ")});}}
try{if(pasted){ingest(pasted,from,to);$("progress").value=100;}else for(let a=from;a<to;a+=7*day){if(controller.signal.aborted)break;const b=Math.min(a+7*day,to),url=archiveUrl(pil,a,b);$("status").textContent="Retrieving "+pil+" • "+iso(a)+" to "+iso(b-day);try{const response=await fetch(url,{signal:controller.signal});if(!response.ok)throw Error("HTTP "+response.status);ingest(await response.text(),a,b);}catch(err){if(controller.signal.aborted)break;failures.push(iso(a)+": "+err.message);if(err instanceof TypeError){$("archiveLink").href=archiveUrl(pil,from,to);$("fallback").hidden=false;break;}}$("progress").value=100*(b-from)/(to-from);}}
catch(err){failures.push(err.message);}
finally{const cancelled=controller.signal.aborted;controller=null;$("go").disabled=false;$("cancel").disabled=true;results.sort((a,b)=>b.issued.localeCompare(a.issued));render();$("scanned").textContent=scanned;$("unsigned").textContent=unsigned;$("status").textContent=(cancelled?"Cancelled — partial results. ":failures.length?"Incomplete search. ":"Search complete. ")+results.length+" matches from "+scanned+" products."+(failures.length?" Errors: "+failures.join(" | "):"")+(names.length&&mode==="signature"&&!pil.startsWith("AFD")?" Signature matching is designed for AFDs.":"");}});
$("cancel").onclick=()=>controller?.abort();
function download(text,name,type){const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$("json").onclick=()=>download(JSON.stringify(results,null,2),"nws_products.json","application/json");
function csv(v){v=String(v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';}
$("csv").onclick=()=>download(["issued,product,sections,credits,text",...results.map(r=>[r.issued,r.product,r.sections,r.credits.map(c=>c.join("...")).join("; "),r.text].map(csv).join(","))].join("\r\n"),"nws_products.csv","text/csv");
$("theme").onclick=()=>document.documentElement.classList.toggle("dark");
