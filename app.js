"use strict";
const $=id=>document.getElementById(id),day=86400000,iso=t=>new Date(t).toISOString().slice(0,10);
$("start").value=iso(Date.now()-6*day);$("end").value=iso(Date.now());$("start").max=$("end").max=iso(Date.now());
let results=[],controller=null,ranking=[],searchOffice="MOB",cwaLayer=null,cwaRequest=0;

function localToday(){const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");}
function dateError(start,end,today){
 if(!start||!end)return "Enter both start and end dates.";
 const a=Date.parse(start+"T00:00:00Z"),b=Date.parse(end+"T00:00:00Z");
 if(!Number.isFinite(a)||!Number.isFinite(b))return "Enter valid calendar dates.";
 if(a>b)return "Start date ("+start+") must be on or before end date ("+end+").";
 if(end>today)return "End date ("+end+") is after today ("+today+").";
 return "";
}
function normalizedSection(body,credits){
 let text=body.text.replace(/^[^\n]*\n?/,"").replace(/^[ \t]*Issued at[^\n]*$/gmi,"").trim();
 for(const [,credit] of credits){
 const token=credit.trim().replace(/^\/+|\/+$/g,"");
 if(!token)continue;
 const end=text.toUpperCase().lastIndexOf(token.toUpperCase());
 if(end>=0&&/^[\s/]*$/.test(text.slice(end+token.length))&&(!end||/[\s/.!?]/.test(text[end-1])))text=text.slice(0,end).replace(/\/\s*$/,"").trim();
 }
 return text.replace(/\s+/g," ").trim();
}
function dedupeAFDs(records,section,names,mode,keyword){
 const previous=new Map(),output=[];let removed=0,sectionsRemoved=0;
 for(const r of [...records].sort((a,b)=>a.issued.localeCompare(b.issued))){
 const candidates=r.bodies.filter(b=>(!section||b.name===section)&&(!names.length||(mode==="signature"?r.matched.some(c=>c[0]===b.name):matchName(b.text,names)))&&(!keyword||b.text.toLowerCase().includes(keyword)));
 // Preserve products without a parseable matching body rather than silently dropping them.
 if(!candidates.length){output.push(r);continue;}
 const fresh=[];
 for(const b of candidates){
 const credits=r.credits.filter(c=>c[0]===b.name);
 const authors=credits.flatMap(c=>c[1].toUpperCase().split("/").map(x=>x.trim()).filter(Boolean)).sort().join("/");
 const key=r.product+"|"+b.name+"|"+authors,content=normalizedSection(b,credits);
 if(!content){fresh.push(b);continue;}
 const prior=previous.get(key);
 // Suppress identical consecutive matching sections, including across request chunks.
 // A gap over 48 hours can represent a genuinely new forecast with the same wording.
 if(prior&&prior.content===content&&Date.parse(r.issued)-prior.time<=2*86400000){sectionsRemoved++;}
 else fresh.push(b);
 previous.set(key,{content,time:Date.parse(r.issued)});
 }
 if(!fresh.length){removed++;continue;}
 const keep=new Set(fresh.map(b=>b.name));
 output.push({...r,uniqueBodies:fresh,matched:r.matched.filter(c=>keep.has(c[0])),sections:[...keep].join(", ")});
 }
 return {records:output,removed,sectionsRemoved};
}

const labels=new Set("UPDATE|SYNOPSIS|NEAR TERM|SHORT TERM|LONG TERM|AVIATION|MARINE|HYDROLOGY|FIRE WEATHER|DISCUSSION|BEACH|CLIMATE|FORECAST|TROPICAL|KEY MESSAGES|PUBLIC|SHORT/LONG TERM|NEAR/SHORT TERM|MESOSCALE|PREV DISCUSSION".split("|"));

let warningTab=false;
const warningTypes=["TOR","SVR","FFW","SMW","FLW","SVS","FFS","MWS","FLS"];
const warningColors={"TO.W":"#ff0000","SV.W":"#ffa500","FF.W":"#8b0000","FL.W":"#00ff00","MA.W":"#ffa500"};
const productHazard={TOR:"TO.W",SVR:"SV.W",FFW:"FF.W",FLW:"FL.W",SMW:"MA.W",FFS:"FF.W",FLS:"FL.W",MWS:"MA.W"};
function parsePolygons(text,prefix){
 const output=[];
 for(const segment of text.split(/^[ \t]*\$\$[ \t]*$/m)){
 const codes=[...segment.matchAll(/\/[OTEX]\.([A-Z]{3})\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\./g)];
 const hazards=[...new Set(codes.map(m=>m[3]+"."+m[4]))];
 const hazard=hazards.length===1?hazards[0]:hazards.length?null:productHazard[prefix];
 const actions=[...new Set(codes.map(m=>m[1]))];
 const lines=segment.split("\n");
 for(let i=0;i<lines.length;i++){
 const m=lines[i].match(/^\s*LAT\s*\.{3}\s*LON\s*(.*)$/i);if(!m)continue;
 let tokens=m[1].trim()?m[1].trim().split(/\s+/):[];
 while(i+1<lines.length&&/^\s*\d{4,5}(?:\s+\d{4,5})+\s*$/.test(lines[i+1]))tokens.push(...lines[++i].trim().split(/\s+/));
 if(tokens.length<6||tokens.length%2||tokens.some(t=>!/^\d{4,5}$/.test(t)))continue;
 const points=[];
 for(let j=0;j<tokens.length;j+=2){
 const lat=Number(tokens[j])/100;let lon=Number(tokens[j+1])/100;
 // NWS legacy encoding omits the leading 1 for western US longitudes.
 if(tokens[j+1].length===4&&lon<40)lon+=100;
 if(lat>90||lon>180){points.length=0;break;}points.push([lat,-lon]);
 }
 if(points.length>=3)output.push({points,hazard:hazard||"Unknown/mixed",actions,color:warningColors[hazard]||"#8795a7"});
 }}
 return output;
}

let warningMap=null, warningLayers=null, warningTiles=null, lastWarning=null;
function loadCWA(){
 const seq=++cwaRequest;if(cwaLayer){cwaLayer.remove();cwaLayer=null;}
 const office=searchOffice;
 const url="https://api.weather.gov/zones/cwa/"+encodeURIComponent(office);
 fetch(url).then(r=>{if(!r.ok)throw Error("CWA unavailable");return r.json();}).then(data=>{
 if(seq!==cwaRequest||!warningTab||!warningMap)return;
 if(!data.geometry)throw Error("No boundary geometry");
 cwaLayer=L.geoJSON(data,{style:{color:"#64748b",weight:2,dashArray:"5 4",fill:false},interactive:false}).addTo(warningMap);
 cwaLayer.bringToBack();fitWarningMap();
 }).catch(()=>{if(seq===cwaRequest&&warningTab)$("mapNotice").textContent+=" CWA boundary unavailable; fitting available polygons.";});
}
function fitWarningMap(){
 if(!warningMap)return;
 const bounds=L.latLngBounds([]);
 if(cwaLayer)bounds.extend(cwaLayer.getBounds());
 if(warningLayers&&warningLayers.getLayers().length)bounds.extend(warningLayers.getBounds());
 if(bounds.isValid())warningMap.fitBounds(bounds,{padding:[24,24],maxZoom:13});
}
function showGeographicMap(r,polys){
 const target=$("geoMap"),svg=$("mapSvg"),message=$("mapNotice");
 if(!target||!window.L){
 if(target)target.hidden=true;
 if(message)message.textContent=polys.length?"Geographic map unavailable; showing coordinate sketch.":"";
 svg.hidden=false;
 if(warningLayers)warningLayers.clearLayers();
 return false;
 }
 try{
 target.hidden=false;svg.hidden=true;message.textContent="";
 if(!warningMap){
 warningMap=L.map(target,{scrollWheelZoom:false}).setView([30.7,-88],7);
 const street=L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'});
 const light=L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",{maxZoom:19,attribution:"Tiles &copy; Esri and contributors"});
 warningTiles=street.addTo(warningMap);
 for(const tiles of [street,light]){
 tiles.on("tileerror",()=>{if(!warningMap.hasLayer(tiles))return; message.textContent="Background tiles could not load. Try the other basemap or use the coordinate sketch below.";svg.hidden=false;});
 }
 warningMap.on("baselayerchange",()=>{message.textContent="";svg.hidden=true;});
 L.control.layers({"Street map (OpenStreetMap)":street,"Topographic map (Esri)":light},null,{position:"topright"}).addTo(warningMap);
 L.control.scale({imperial:true,metric:true}).addTo(warningMap);
 warningLayers=L.featureGroup().addTo(warningMap);
 $("recenterMap").onclick=fitWarningMap;
 }
 warningLayers.clearLayers();
 for(const p of polys){
 const shape=L.polygon(p.points,{color:p.color,fillColor:p.color,fillOpacity:.24,weight:3,dashArray:p.actions.length&&!p.actions.includes("NEW")?"8 5":null});
 const rec=p.record||r;
 const tip=document.createElement("div");tip.textContent=rec.product+" · "+p.hazard+" · "+(p.actions.join("/")||"Unknown action");
 const popup=document.createElement("div"),heading=document.createElement("strong"),details=document.createElement("p"),button=document.createElement("button");
 heading.textContent=rec.product+" · "+p.hazard;details.textContent=rec.issued+" | "+rec.sections+" | "+rec.credits.map(c=>c[1]).join(", ");
 button.textContent="Read full warning";button.onclick=()=>{showRecord(rec);$("viewer").scrollIntoView({block:"nearest"});};
 popup.append(heading,details,button);shape.bindTooltip(tip);shape.bindPopup(popup);warningLayers.addLayer(shape);
 }
 warningMap.invalidateSize({pan:false});
 fitWarningMap();loadCWA();
 requestAnimationFrame(()=>{if(!target.hidden&&warningLayers.getLayers().length)warningMap.invalidateSize({pan:false});});
 return true;
 }catch(err){
 target.hidden=true;svg.hidden=false;message.textContent="Map initialization failed; showing coordinate sketch.";return false;
 }
}

function plotWarning(r){
 const wrap=$("mapWrap"),svg=$("mapSvg");wrap.hidden=!warningTab||!r;svg.replaceChildren();
 if(!warningTab||!r){if(warningLayers)warningLayers.clearLayers();return;}
 const polys=results.flatMap(rec=>(rec.polygons||[]).map(p=>({...p,record:rec})));
 $("mapMeta").textContent=searchOffice+" • "+polys.length+" polygons from "+results.filter(x=>x.polygons?.length).length+" of "+results.length+" matching products. Click a polygon for details.";
 const mapped=showGeographicMap(r,polys);
 svg.hidden=mapped||!polys.length;
 if(!polys.length)return;
 const pts=polys.flatMap(p=>p.points),lat0=(Math.min(...pts.map(p=>p[0]))+Math.max(...pts.map(p=>p[0])))/2,cos=Math.max(.05,Math.cos(lat0*Math.PI/180));
 const xs=pts.map(p=>p[1]*cos),ys=pts.map(p=>p[0]),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys);
 const scale=Math.min(510/Math.max(.03,xmax-xmin),250/Math.max(.03,ymax-ymin));
 const xy=p=>[300+(p[1]*cos-(xmin+xmax)/2)*scale,155-(p[0]-lat0)*scale];
 const el=(tag,attrs)=>{const e=document.createElementNS("http://www.w3.org/2000/svg",tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);svg.append(e);return e;};
 for(let x=40;x<600;x+=40)el("line",{x1:x,y1:12,x2:x,y2:298,class:"polyGrid"});
 for(let y=35;y<300;y+=35)el("line",{x1:12,y1:y,x2:588,y2:y,class:"polyGrid"});
 for(const p of polys){
 el("polygon",{points:p.points.map(q=>xy(q).join(",")).join(" "),fill:p.color,"fill-opacity":".24",stroke:p.color,"stroke-width":"2.6","stroke-linejoin":"round","stroke-dasharray":p.actions.length&&!p.actions.includes("NEW")?"8 5":"none"});
 }
 const north=el("text",{x:570,y:28,class:"polyLabel","text-anchor":"middle"});north.textContent="↑ N";
 const bounds=el("text",{x:15,y:305,class:"polyLabel"});bounds.textContent="Latitude "+ymin.toFixed(2)+"–"+ymax.toFixed(2)+"° N · Longitude "+Math.abs(Math.min(...pts.map(p=>p[1]))).toFixed(2)+"–"+Math.abs(Math.max(...pts.map(p=>p[1]))).toFixed(2)+"° W";
}

function sectionName(s){return s.trim().toUpperCase().replace(/\s+/g," ");}
function sectionBodies(text){
 const heads=[...text.matchAll(/^[ \t]*\.([A-Z][A-Z0-9 /&()-]{1,65})\.{3,}[ \t]*$/gmi)];
 return heads.map((h,i)=>({name:sectionName(h[1]),text:text.slice(h.index,heads[i+1]?.index??text.length).split(/^[ \t]*(?:&&|\$\$)[ \t]*$/m)[0].trim()}));
}
function signatureMatch(credit,names){
 const normalize=x=>x.trim().replace(/^\/+|\/+$/g,"").trim().toUpperCase();
 const c=normalize(credit),tokens=c.split(/\s*\/\s*/);
 return names.some(n=>{n=normalize(n);return !!n&&(c===n||tokens.includes(n));});
}
function creditAtEnd(line){
 const excluded=/^(?:VFR|MVFR|IFR|LIFR|CWA|TAF|SFC|GFS|NAM|NBM|CAPE|UTC|CDT|CST|EST|EDT|PST|PDT|QPF|POP|RH|SST|AM|PM|NNNN)$/i;
 const atom="(?:[A-Z0-9]{1,12}|[A-Z][a-z]{1,30})";
 const chain=atom+"(?:[ \\t]*/[ \\t]*"+atom+")*";
 const standalone=new RegExp("^/?("+chain+")/?$");
 const slash=new RegExp("/[ \\t]*("+chain+")/?$");
 const inline=new RegExp("[.!?][ \\t]+/?("+chain+")/?$");
 const m=line.trim().match(standalone)||line.trim().match(slash)||line.trim().match(inline);
 if(!m||excluded.test(m[1]))return "";
 // A slash attached to prose is a common MOB credit; avoid obvious numeric fractions.
 if(!line.trim().match(standalone)&&/\d\/\d+$/.test(line.trim()))return "";
 return m[1];
}
function warningCredits(text){
 const out=[];
 for(const segment of text.split(/^[ \t]*\$\$[ \t]*$/m).slice(1)){
 const lines=segment.split("\n").map(l=>l.trim()).filter(Boolean);
 for(const line of lines.slice(0,3)){
 if(/^NNNN$/.test(line))continue;
 const credit=creditAtEnd(line);
 if(credit&&!/^(?:LAT|LON|UTC|NNNN|NONE|END|TOR|SVR|FFW|SMW|FLW)$/.test(credit))out.push(["WARNING",credit]);
 break;
 }}
 return out;
}
function vtecActions(text){return [...new Set([...text.matchAll(/\/[OTEX]\.([A-Z]{3})\.[A-Z]{4}\.[A-Z]{2}\.[A-Z]\.\d{4}\./g)].map(m=>m[1]))];}
function setTab(w){
 if(controller)return;warningTab=w;
 $("afdTab").setAttribute("aria-pressed",String(!w));$("warnTab").setAttribute("aria-pressed",String(w));
 $("afdTab").style.background=w?"":"var(--accent)";$("afdTab").style.color=w?"":"white";
 $("warnTab").style.background=w?"var(--accent)":"";$("warnTab").style.color=w?"white":"";
 $("productLabel").hidden=w;$("warningLabel").hidden=!w;$("sectionLabel").hidden=w||$("product").value!=="AFD";$("dedupLabel").hidden=w||$("product").value!=="AFD";
 $("breakdownTitle").textContent=w?"Matches by warning product":"Matches by section";
 results=[];ranking=[];renderRanking();render();$("scanned").textContent=$("unsigned").textContent="—";$("status").textContent="Select search settings to begin."; $("fallback").hidden=true;
}
for(const n of labels){const o=document.createElement("option");o.value=n;o.textContent=n;$("sectionFilter").append(o);}
$("afdTab").onclick=()=>setTab(false);$("warnTab").onclick=()=>setTab(true);
$("product").onchange=()=>{$("sectionLabel").hidden=$("dedupLabel").hidden=$("product").value!=="AFD";};

function signatures(text){
 const found=[], add=(section,credit)=>{section=section.trim().toUpperCase();credit=credit.trim();if(credit&&!found.some(c=>c[0]===section&&c[1]===credit))found.push([section,credit]);};
 for(const line of text.split("\n").slice(-40)){
 const m=line.match(/^\s*([A-Z][A-Z /&-]{1,35})\s*\.{2,}\s*(\/?[A-Za-z0-9][A-Za-z0-9 /&.,'-]{0,75})\s*$/i);
 if(m&&labels.has(m[1].trim().toUpperCase()))add(m[1],m[2]);
 }
 const heads=[...text.matchAll(/^[ \t]*\.([A-Z][A-Z0-9 /&()-]{1,65})\.{3,}[ \t]*$/gmi)];
 for(let i=0;i<heads.length;i++){
 const section=heads[i][1].trim().toUpperCase();
 if(!labels.has(section)&&!/^(?:SHORT|LONG|NEAR) TERM\b/.test(section))continue;
 const body=text.slice(heads[i].index+heads[i][0].length,heads[i+1]?.index??text.length).split(/^[ \t]*(?:&&|\$\$)[ \t]*$/m)[0].trim();
 const last=body.split("\n").filter(l=>l.trim()).pop()?.trim()||"";
 const credit=creditAtEnd(last);
 if(credit)add(section,credit);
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
if(!dates.length)return [];return [{issued:new Date(dates[0]+hh*3600000+mm*60000).toISOString(),product:pil,text,credits:pil.startsWith("AFD")?signatures(text):warningCredits(text),bodies:pil.startsWith("AFD")?sectionBodies(text):[],actions:vtecActions(text),polygons:pil.startsWith("AFD")?[]:parsePolygons(text,pil.slice(0,3))}];});}
function archiveUrl(pil,a,b){return "https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?"+new URLSearchParams({fmt:"text",pil,limit:"9999",sdate:iso(a),edate:iso(b)});}

function buildRanking(records,section,keyword,dedup){
 const counts=new Map(),previous=new Map();
 for(const r of [...records].sort((a,b)=>a.issued.localeCompare(b.issued))){
 const sections=new Set(r.credits.map(c=>c[0]));
 for(const name of sections){
 if(section&&name!==section)continue;
 const body=r.bodies.find(b=>b.name===name);
 if(keyword&&!(body?.text||"").toLowerCase().includes(keyword))continue;
 const credits=r.credits.filter(c=>c[0]===name);
 const ids=[...new Set(credits.flatMap(c=>c[1].toUpperCase().split(/\s*[/&,]\s*/).map(x=>x.trim()).filter(x=>/^[A-Z0-9][A-Z0-9 '-]{0,30}$/.test(x))))];
 for(const id of ids){
 const key=r.product+"|"+name+"|"+id,content=body?normalizedSection(body,credits):"",time=Date.parse(r.issued),prior=previous.get(key);
 previous.set(key,{content,time});
 if(dedup&&content&&prior?.content===content&&time-prior.time<=2*day)continue;
 if(!counts.has(id))counts.set(id,{id,total:0,sections:{}});
 const row=counts.get(id);row.total++;row.sections[name]=(row.sections[name]||0)+1;
 }}
 }
 return [...counts.values()].sort((a,b)=>b.total-a.total||a.id.localeCompare(b.id));
}
function renderRanking(names=[]){
 const panel=$("rankPanel");panel.hidden=warningTab||!ranking.length;
 const tbody=$("rankRows");tbody.replaceChildren();
 let rank=0,last=-1;
 ranking.forEach((r,i)=>{if(r.total!==last){rank=i+1;last=r.total;}const tr=document.createElement("tr");if(signatureMatch(r.id,names))tr.style.background="var(--bg)";
 for(const value of [rank,r.id,r.total,Object.entries(r.sections).sort((a,b)=>b[1]-a[1]).map(([k,v])=>k+": "+v).join(" · ")]){
 const td=document.createElement("td");td.textContent=value;tr.append(td);}
 tbody.append(tr);});
}

function render(){
 $("count").textContent=results.length;$("rows").replaceChildren();
 const counts=new Map();
 for(const r of results){
 const keys=warningTab?[r.product.slice(0,3)]:[...new Set(r.matched.map(c=>c[0]))];
 for(const k of keys)counts.set(k,(counts.get(k)||0)+1);
 const tr=document.createElement("tr");
 for(const value of [r.issued.replace("T"," ").slice(0,16),r.product,r.sections,r.credits.map(c=>c.join("...")).join("; ")]){
 const td=document.createElement("td");td.textContent=value;tr.append(td);}
 const td=document.createElement("td"),b=document.createElement("button");b.textContent=warningTab?"View warning":"View";b.onclick=()=>{showRecord(r);if(warningTab&&warningMap&&r.polygons?.length)warningMap.fitBounds(L.latLngBounds(r.polygons.flatMap(p=>p.points)),{padding:[30,30],maxZoom:13});};td.append(b);tr.append(td);$("rows").append(tr);
 }
 $("breakdown").replaceChildren();
 for(const [k,n] of [...counts].sort((a,b)=>b[1]-a[1])){const p=document.createElement("p");p.textContent=k+" — "+n+" matching products";$("breakdown").append(p);}
 $("csv").disabled=$("json").disabled=$("csvFull").disabled=!results.length;$("csv").textContent=warningTab?"Export warning text (CSV)":"Export all discussions (CSV)";$("csvFull").hidden=warningTab;
 if(results.length){showRecord(results[0]);if(warningTab)plotWarning(results[0]);}else{$("viewer").textContent="No matching products.";$("fullToggle").hidden=true;plotWarning(null);}
}
function showRecord(r){
 if(!warningTab)plotWarning(r);
 const bodies=r.uniqueBodies||r.bodies.filter(b=>r.matched.some(c=>c[0]===b.name));
 const selected=bodies.map(b=>b.text).join("\n\n────────────────────\n\n");
 $("viewerTitle").textContent=selected?"Matching forecast sections":"Full product";
 $("viewer").textContent=selected||r.text;$("fullToggle").hidden=!selected;$("fullToggle").textContent="Show full product";
 $("fullToggle").onclick=()=>{const full=$("viewer").textContent===r.text;$("viewer").textContent=full?selected:r.text;$("fullToggle").textContent=full?"Show full product":"Show matching sections";};
}

$("search").addEventListener("submit",async e=>{
e.preventDefault();if(controller)return;
const from=Date.parse($("start").value),to=Date.parse($("end").value)+day;
const validation=dateError($("start").value,$("end").value,iso(Date.now()));if(validation){$("status").textContent=validation;return;}
const suffix=$("wfo").value.trim().toUpperCase(),types=warningTab?($("warningProduct").value==="ALL"?warningTypes:[$("warningProduct").value]):[$("product").value],pils=types.map(t=>t+suffix),section=warningTab||types[0]!=="AFD"?"":$("sectionFilter").value,names=$("names").value.split(",").map(s=>s.trim()).filter(Boolean),keyword=$("keyword").value.trim().toLowerCase(),mode=$("mode").value,pasted=$("paste").value.trim();
searchOffice=suffix;ranking=[];renderRanking();$("errorDetails").hidden=true;$("errorList").textContent="";const allAFDs=[];let emptyWeeks=0;const dedup=!warningTab&&types[0]==="AFD"&&$("dedup").checked;let scanned=0,unsigned=0,failures=[],seen=new Set();results=[];render();$("fallback").hidden=true;$("go").disabled=true;$("cancel").disabled=false;$("progress").hidden=false;$("progress").value=0;controller=new AbortController();
function ingest(raw,a,b,pil){if(/^\s*<(?:!doctype|html)/i.test(raw))throw Error("Archive returned HTML.");const records=parse(raw,pil,a,b);if(!records.length&&!pasted){const plain=raw.replace(/[\x00-\x03]/g,"").trim();if(!plain||/^(?:no\s+(?:matching\s+)?(?:products|data|results|text|records)|0\s+(?:products|records)|nothing found)/i.test(plain)||/^[-=\s]+$/.test(plain)){emptyWeeks++;return;}if(!/^[A-Z]{4}\d{2}[ \t]+[A-Z]{4}/m.test(plain)&&warningTab&&plain.length<100&&!/error|denied|exception|failed/i.test(plain)){emptyWeeks++;return;}throw Error("Unrecognized archive response or product outside requested dates");}for(const r of records){if(seen.has(r.text))continue;seen.add(r.text);scanned++;if(!r.credits.length)unsigned++;if(pil.startsWith("AFD"))allAFDs.push(r);const hits=r.credits.filter(c=>(!section||c[0]===section)&&(!names.length||signatureMatch(c[1],names)));const scoped=section?r.bodies.filter(b=>b.name===section).map(b=>b.text).join("\n"):r.text;if(section&&!scoped&&!hits.length)continue;if((names.length||section)&&mode==="signature"&&!hits.length&&!(section&&!names.length&&scoped))continue;if(names.length&&mode==="text"&&!matchName(scoped,names))continue;if(keyword&&!scoped.toLowerCase().includes(keyword))continue;results.push({...r,matched:hits,sections:warningTab?(r.actions.join(", ")||"VTEC action unknown"):[...new Set(hits.map(c=>c[0]))].join(", ")||section});}}
try{if(pasted){for(const pil of pils)ingest(pasted,from,to,pil);$("progress").value=100;}else for(const [pi,pil] of pils.entries())for(let a=from;a<to;a+=7*day){if(controller.signal.aborted)break;const b=Math.min(a+7*day,to),url=archiveUrl(pil,a,b);$("status").textContent="Retrieving "+pil+" • "+iso(a)+" to "+iso(b-day);try{const response=await fetch(url,{signal:controller.signal});if(!response.ok)throw Error("HTTP "+response.status);ingest(await response.text(),a,b,pil);}catch(err){if(controller.signal.aborted)break;failures.push(pil+" "+iso(a)+": "+err.message);if(err instanceof TypeError){$("archiveLink").href=archiveUrl(pil,from,to);$("fallback").hidden=false;break;}}$("progress").value=100*(pi+(b-from)/(to-from))/pils.length;}}
catch(err){failures.push(err.message);}
finally{const cancelled=controller.signal.aborted;controller=null;$("go").disabled=false;$("cancel").disabled=true;const cleaned=dedup?dedupeAFDs(results,section,names,mode,keyword):{records:results,removed:0,sectionsRemoved:0};results=cleaned.records;if(!warningTab&&types[0]==="AFD"){ranking=buildRanking(allAFDs,section,keyword,dedup);renderRanking(names);}results.sort((a,b)=>b.issued.localeCompare(a.issued));render();$("scanned").textContent=scanned;$("unsigned").textContent=unsigned;$("status").textContent=(cancelled?"Cancelled — partial results. ":failures.length?"Incomplete search. ":"Search complete. ")+results.length+" matches from "+scanned+" products."+(dedup?" "+cleaned.removed+" carried-over products hidden; "+cleaned.sectionsRemoved+" repeated sections removed.":"")+(emptyWeeks?" "+emptyWeeks+" empty archive windows.":"")+(failures.length?" "+failures.length+" archive windows need review.":"")+(names.length&&mode==="signature"&&!warningTab&&types[0]!=="AFD"?" Signature matching is designed for AFDs.":"");$("errorDetails").hidden=!failures.length;$("errorList").textContent=failures.join("\n");}});
$("cancel").onclick=()=>controller?.abort();
function download(text,name,type){const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$("json").onclick=()=>download(JSON.stringify(results,null,2),"nws_products.json","application/json");
function csv(v){v=String(v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';}
function exportDiscussionRows(records){
 const rows=[["issued_utc","product","section","signature","discussion_text"]];
 for(const r of records){
 const bodies=r.uniqueBodies||r.bodies.filter(b=>r.matched.some(c=>c[0]===b.name)||(!r.matched.length&&r.sections===b.name));
 if(!bodies.length){rows.push([r.issued,r.product,r.sections||"Full product",r.matched.map(c=>c[1]).join("; "),r.text]);continue;}
 for(const b of bodies){
 const credits=r.credits.filter(c=>c[0]===b.name).map(c=>c[1]);
 rows.push([r.issued,r.product,b.name,[...new Set(credits)].join("; "),b.text]);
 }}
 return rows;
}
function exportFullRows(records){return [["issued_utc","product","matching_sections","signatures","full_product_text"],...records.map(r=>[r.issued,r.product,r.sections,r.credits.map(c=>c.join("...")).join("; "),r.text])];}
function saveCsv(rows,name){download("\ufeff"+rows.map(row=>row.map(csv).join(",")).join("\r\n"),name,"text/csv;charset=utf-8");}
$("csv").onclick=()=>saveCsv(warningTab?exportFullRows(results):exportDiscussionRows(results),warningTab?"nws_warnings_full_text.csv":"nws_matching_discussions.csv");
$("csvFull").onclick=()=>saveCsv(exportFullRows(results),"nws_full_products.csv");
$("theme").onclick=()=>document.documentElement.classList.toggle("dark");
setTab(false);
