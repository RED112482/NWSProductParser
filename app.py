from datetime import date, timedelta, datetime, timezone
from pathlib import Path
import re, hashlib, json, csv, io
from urllib.request import urlopen, Request
from urllib.parse import urlencode
import streamlit as st

CACHE = Path(__file__).resolve().parent / "cache"
HEADER = re.compile(r"(?m)^[A-Z]{4}\d{2}\s+[A-Z]{4}\s+(\d{6})(?:\s+[A-Z]{3})?[ \t]*$")
SIGN = re.compile(r"(?im)^[ \t]*([A-Z][A-Z /&-]{1,35})[ \t]*\.{2,}[ \t]*([A-Za-z0-9][A-Za-z0-9 /&.,'-]{0,75})[ \t]*$")
SECTIONS = {"UPDATE","SYNOPSIS","NEAR TERM","SHORT TERM","LONG TERM","AVIATION","MARINE","HYDROLOGY","FIRE WEATHER","DISCUSSION","BEACH","CLIMATE","FORECAST","PREV DISCUSSION","TROPICAL","KEY MESSAGES","PUBLIC","SHORT/LONG TERM","NEAR/SHORT TERM"}

def signatures(text):
    # Only recognize known section labels in the final signature area.
    # Some offices use no dollar separator before their credits.
    tail = "\n".join(text.splitlines()[-40:])
    return [(m[1].strip().upper(), m[2].strip()) for m in SIGN.finditer(tail)
            if m[1].strip().upper() in SECTIONS]

def matches_author(credit, names):
    return any(re.search(r"(?<!\w)"+re.escape(n)+r"(?!\w)", credit, re.I) for n in names)

def split_products(raw, pil, start, stop):
    raw = raw.replace("\r", "").replace("\x01","").replace("\x03","")
    heads = list(HEADER.finditer(raw))
    for i, h in enumerate(heads):
        text = raw[h.start():heads[i+1].start() if i+1<len(heads) else len(raw)].strip()
        if not re.search(r"(?m)^"+re.escape(pil)+r"\s*$",text):
            continue
        stamp = h[1]
        # Resolve WMO day/time using dates in the requested UTC interval.
        candidates = [start+timedelta(days=n) for n in range((stop-start).days)
                      if (start+timedelta(days=n)).day==int(stamp[:2])]
        # Prefer the calendar date printed in the product when available.
        m = re.search(r"\b(?:MON|TUE|WED|THU|FRI|SAT|SUN)\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+(\d{1,2})\s+(\d{4})\b",text,re.I)
        if m:
            try:
                local = datetime.strptime(" ".join(m.groups()),"%b %d %Y").date()
                candidates.sort(key=lambda d:abs((d-local).days))
            except ValueError:
                pass
        if not candidates: continue
        try:
            issued = datetime.combine(candidates[0],datetime.strptime(stamp[2:],"%H%M").time(),timezone.utc)
        except ValueError: continue
        yield issued.isoformat(),text

def fetch(pil,start,stop,refresh=False):
    CACHE.mkdir(exist_ok=True)
    path=CACHE/f"{pil}_{start}_{stop}.txt"
    if path.exists() and not refresh and stop <= date.today():
        return path.read_text(encoding="utf-8")
    params=urlencode(dict(fmt="text",pil=pil,center="",limit=9999,sdate=start,edate=stop))
    with urlopen(Request("https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?"+params,
                         headers={"User-Agent":"NWSProductParser/0.1"}),timeout=60) as response:
        raw=response.read().decode("utf-8",errors="replace")
        if "html" in response.headers.get("Content-Type","").lower() or raw.lstrip().lower().startswith(("<html","<!doctype")):
            raise ValueError("Archive returned HTML rather than text.")
    if HEADER.search(raw):
        path.write_text(raw,encoding="utf-8")
    elif raw.strip():
        raise ValueError("Unrecognized archive response; no WMO headers found.")
    return raw

def run_search(pil,start,end,names,keyword,mode,refresh,progress):
    rows=[]; seen=set(); cursor=start; failures=[]; scanned=0; unsigned=0
    total=(end-start).days+1
    while cursor<=end:
        # Weekly chunks make WMO day resolution unambiguous and avoid archive limits.
        stop=min(cursor+timedelta(days=7),end+timedelta(days=1))
        try:
            raw=fetch(pil,cursor,stop,refresh)
            for issued,text in split_products(raw,pil,cursor,stop):
                key=hashlib.sha256(text.encode()).hexdigest()
                if key in seen: continue
                seen.add(key); scanned+=1
                credits=signatures(text)
                if not credits: unsigned+=1
                hits=[(s,a) for s,a in credits if not names or matches_author(a,names)]
                name_ok=not names or (bool(hits) if mode=="Signature only" else matches_author(text,names))
                if not name_ok or (keyword and keyword.casefold() not in text.casefold()): continue
                rows.append(dict(issued=issued,product=pil,sections=", ".join(s for s,a in hits),
                                 credits="; ".join(s+"..."+a for s,a in credits),text=text))
        except Exception as exc:
            failures.append(f"{cursor} to {stop-timedelta(days=1)}: {exc}")
        cursor=stop
        progress.progress(min(1,(cursor-start).days/total),text=f"Processed through {cursor-timedelta(days=1)}")
    return sorted(rows,key=lambda r:r["issued"],reverse=True),failures,scanned,unsigned

def main():
    st.set_page_config(page_title="NWS Product Parser",page_icon="🌦️",layout="wide")
    st.title("🌦️ NWS Product Parser")
    st.caption("Historical NWS text products • IEM archive • Research and training")
    with st.sidebar:
        st.header("Search settings")
        wfo=st.text_input("WFO / product suffix","MOB").strip().upper()
        product=st.selectbox("Product",["AFD","PNS","LSR","HWO","SPS","Other"])
        if product=="Other": product=st.text_input("Three-character product prefix","AFD").strip().upper()
        start=st.date_input("Start date (UTC)",date.today()-timedelta(days=7),min_value=date(1983,1,1))
        end=st.date_input("End date (UTC)",date.today(),min_value=date(1983,1,1))
        names=[n.strip() for n in st.text_input("Forecaster names / aliases (comma separated)").split(",") if n.strip()]
        keyword=st.text_input("Optional keyword")
        mode=st.radio("Name matching",["Signature only","Anywhere in product"])
        refresh=st.checkbox("Refresh cached data")
        go=st.button("Search archive",type="primary",use_container_width=True)
    if go:
        if not re.fullmatch(r"[A-Z0-9]{3}",wfo) or not re.fullmatch(r"[A-Z0-9]{3}",product):
            st.error("Enter valid three-character product and office identifiers."); return
        if start>end or end>date.today() or (end-start).days>366:
            st.error("Choose a valid date range of up to 367 days, ending no later than today."); return
        if names and mode=="Signature only" and product!="AFD":
            st.warning("Signature parsing is designed for AFDs; use Anywhere in product for other formats.")
        bar=st.progress(0)
        st.session_state.result=run_search(product+wfo,start,end,names,keyword,mode,refresh,bar)
        st.session_state.query=f"{product+wfo} • {start} to {end} UTC"
        bar.empty()
    if "result" not in st.session_state:
        st.info("Choose a WFO, date range and optional forecaster name to begin.")
        return
    rows,failures,scanned,unsigned=st.session_state.result
    st.subheader(st.session_state.query)
    a,b,c=st.columns(3)
    a.metric("Products scanned",scanned); b.metric("Matches",len(rows)); c.metric("No recognized signature",unsigned)
    if failures:
        st.warning("Partial results: some archive requests failed.")
        with st.expander("Failed date ranges"): st.write(failures)
    if not rows:
        st.info("No matching products found. Try another alias or Anywhere in product.")
        return
    cols=["issued","product","sections","credits","text"]
    buf=io.StringIO(); writer=csv.DictWriter(buf,fieldnames=cols); writer.writeheader()
    # Prevent spreadsheet formula interpretation of user/remote text.
    for row in rows:
        writer.writerow({k:("'"+v if v.startswith(("=","+","-","@","\t","\r")) else v) for k,v in row.items()})
    st.download_button("Export CSV",buf.getvalue(),"nws_products.csv","text/csv")
    st.download_button("Export JSON",json.dumps(rows,indent=2),"nws_products.json","application/json")
    st.dataframe([{k:r[k] for k in cols[:-1]} for r in rows],use_container_width=True,hide_index=True)
    idx=st.selectbox("View full product",range(len(rows)),format_func=lambda i: f"{rows[i]['issued']} | {rows[i]['sections'] or 'No matching section'}")
    st.code(rows[idx]["text"],language=None)
    st.caption("Signature matches are heuristic, not verified authorship. Reissued or carried-over sections may recur. IEM data may be incomplete; not for operational decisions.")

if __name__=="__main__":
    main()
