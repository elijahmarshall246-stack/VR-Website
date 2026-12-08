/* RallyCross "Web" tab reader, shared by the live board (js/rxboard.js), Past
   Events (same board, archived copy) and Stats (js/results-parse.js). The TV
   folder carries an identical copy for rxtv.js — keep the two in step.

   MASTER Streaming RX → "Web" tab (and every archived copy of it) holds three
   tables, each read with gviz JSONP, &headers=1 and its own range, columns
   looked up BY HEADER LABEL so moving a column never breaks anything:
     Qualifying  Round | Heat | Class | No | Driver | Time | P
     Knockouts   Class | Race | Start | GridTime | No | Driver | Time | Finish
     Settings    Setting | Value   (DriversPerHeat, Class1 … ClassN)

   Exposes window.VRRxWeb. */
window.VRRxWeb = (function(){
  /* ===== HELPERS ===== */
  // Spreadsheet error values (#REF!, #N/A, …) read as blank.
  const VR_ERR_RE=/^#(ref|n\/?a|name|value|div\/0|null|num|spill|getting_data)[!?]?$/i;
  const noErr=v=>VR_ERR_RE.test(String(v==null?'':v).trim()) ? '' : v;
  const SENTINEL_MS=30*60000;   // 30:00+ = placeholder / penalty → DNF, never fastest
  const norm=s=>String(s==null?'':s).toLowerCase().replace(/[^a-z0-9]/g,'');
  const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function parseTimeRaw(v){
    if(v==null||v==='') return null;
    if(typeof v==='number'&&!isNaN(v)) return Math.round(v*1000);
    const s=String(v).trim(); if(!s||/^(dnf|dns|dsq|—|-)$/i.test(s)) return null;
    const p=s.split(/[:.]/).map(x=>x.trim());
    if(p.some(x=>x===''||isNaN(x))){ const f=parseFloat(s); return isNaN(f)?null:Math.round(f*1000); }
    const padMs=x=>(String(x)+'000').slice(0,3); let min=0,sec=0,ms=0;
    if(p.length>=3){ min=+p[0]; sec=+p[1]; ms=+padMs(p[2]); }
    else if(p.length===2){ if(/\./.test(s)&&!/:/.test(s)){ sec=+p[0]; ms=+padMs(p[1]); } else { min=+p[0]; sec=+p[1]; } }
    else sec=+p[0];
    return ((min*60)+sec)*1000+ms;
  }
  // A lap can never take zero time: 0:00:000 from a timing fault is no time.
  function parseTime(v){ const n=parseTimeRaw(v); return (typeof n==='number'&&isFinite(n)&&n>0) ? n : null; }
  function fmtTime(ms){ if(ms==null) return '—'; let t=Math.round(ms);
    const m=Math.floor(t/60000); t-=m*60000; const s=Math.floor(t/1000), mm=t-s*1000;
    return String(m).padStart(2,'0')+':'+String(s).padStart(2,'0')+':'+String(mm).padStart(3,'0'); }
  function fmtGap(ms){ const s=Math.floor(ms/1000), mm=ms%1000; return '+'+s+'.'+String(mm).padStart(3,'0'); }
  const isValid=ms=>ms!=null&&ms<SENTINEL_MS;
  // What a time cell shows: a formatted time, DNF for sentinel values, any
  // other text the sheet carries (DNS, DSQ…) as-is, or a dash when not run.
  function timeDisp(txt,ms){
    if(ms!=null&&ms>=SENTINEL_MS) return {text:'DNF', cls:'dnf'};
    if(ms!=null) return {text:fmtTime(ms), cls:''};
    const t=String(txt||'').trim();
    if(t&&!/^[0:.]+$/.test(t)) return {text:t.toUpperCase(), cls:'dnf'};
    return {text:'—', cls:'dnf'};
  }
  const numOr=(v,d)=>{ const n=parseFloat(String(v||'').replace(/[^0-9.]/g,'')); return isNaN(n)?d:n; };
  const isNumeric=v=>/^\s*\d+\s*$/.test(String(v==null?'':v));
  const truthy=v=>/^(yes|true|1|on)$/i.test(String(v||'').trim());

  /* ===== GVIZ (JSONP) =====
     cb(table|null, errorMessage). A private sheet answers with a Google
     sign-in page, which loads as a broken script and never calls back — the
     timeout turns that into a readable error instead of a forever-spinner. */
  let _seq=0;
  function gviz(sheetId, params, cb){
    const cbName='__rxWeb'+(++_seq);
    const s=document.createElement('script');
    let done=false;
    const finish=(table,err)=>{ if(done) return; done=true; clearTimeout(timer);
      window[cbName]=function(){}; setTimeout(()=>{ try{ delete window[cbName]; }catch(e){} },60000);
      s.remove(); cb(table,err); };
    const timer=setTimeout(()=>finish(null,'timeout'),15000);
    window[cbName]=resp=>{
      if(resp&&resp.status==='ok') finish(resp.table||{cols:[],rows:[]},null);
      else finish(null,(resp&&resp.errors&&resp.errors[0]&&(resp.errors[0].detailed_message||resp.errors[0].message))||'sheet error');
    };
    s.onerror=()=>finish(null,'network');
    s.src=`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?${params}&tqx=out:json;responseHandler:${cbName}`;
    document.head.appendChild(s);
  }
  const cellText=(row,i)=>{ const c=row&&row.c&&row.c[i]; return c?String(noErr(c.f!=null?c.f:(c.v!=null?c.v:''))).trim():''; };

  /* Table → [{key:value}] using the header labels. If gviz didn't pick the
     header row up as labels, fall back to reading it from the first row. */
  function records(table, want){
    let rows=(table&&table.rows)||[];
    const keys=Object.keys(want);
    const indexFrom=labels=>{ const idx={}; keys.forEach(k=>{ idx[k]=labels.indexOf(norm(want[k])); }); return idx; };
    const found=idx=>keys.filter(k=>idx[k]>=0).length;
    let idx=indexFrom(((table&&table.cols)||[]).map(c=>norm(c&&c.label)));
    if(found(idx)<keys.length && rows.length){
      const first=rows[0], alt=indexFrom(((first&&first.c)||[]).map((c,i)=>norm(cellText(first,i))));
      if(found(alt)>found(idx)){ idx=alt; rows=rows.slice(1); }
    }
    return rows.map(r=>{ const o={}; keys.forEach(k=>{ o[k]=idx[k]>=0?cellText(r,idx[k]):''; }); return o; });
  }
  // A two-column Key | Value tab read with headers=0 (VR Website Settings).
  function keyValueRows(table){
    const out={};
    ((table&&table.rows)||[]).forEach(r=>{ const k=norm(cellText(r,0)); if(k) out[k]=cellText(r,1); });
    return out;
  }

  /* ===== PARSE ===== */
  // → [{label:'Q1', n:1, heats:[{heat:'1', entries:[…]}]}], rounds with rows only.
  function parseQualifying(recs){
    const runs={};
    recs.forEach((r,i)=>{
      const round=String(r.round||'').toUpperCase().replace(/\s+/g,'');
      const m=round.match(/^Q(\d+)$/); if(!m) return;
      if(!r.driver&&!r.num) return;
      const run=runs[round]||(runs[round]={label:round, n:+m[1], heats:{}});
      const hk=String(r.heat||'').trim()||'—';
      (run.heats[hk]||(run.heats[hk]=[])).push({num:r.num, driver:r.driver, cls:r.cls,
        timeTxt:r.time, ms:parseTime(r.time), p:String(r.p||'').trim(), _i:i});
    });
    return Object.values(runs).sort((a,b)=>a.n-b.n).map(run=>({label:run.label, n:run.n,
      heats:Object.keys(run.heats).sort((a,b)=>numOr(a,1e9)-numOr(b,1e9)||a.localeCompare(b)).map(hk=>{
        const entries=run.heats[hk];
        // Finishing order once positions are in; sheet order until then. Cars
        // with a time but no P yet sit after the placed cars, ahead of unrun ones.
        const rank=e=>isNumeric(e.p)?+e.p:(e.ms!=null?1e6:1e9);
        if(entries.some(e=>isNumeric(e.p)))
          entries.sort((a,b)=>rank(a)-rank(b)||a._i-b._i);
        return {heat:hk, entries:entries.map(({_i,...e})=>e)};
      })}));
  }

  const RACE_ORDER=['QF1','QF2','QF3','QF4','SF1','SF2','BFINAL','AFINAL'];
  function raceName(key, raw){
    let m=key.match(/^QF(\d+)$/); if(m) return 'Quarter-Final '+m[1];
    m=key.match(/^SF(\d+)$/); if(m) return 'Semi-Final '+m[1];
    if(key==='BFINAL') return 'B Final';
    if(key==='AFINAL') return 'A Final';
    return raw||key;
  }
  // → {classOrder:[…], byClass:{cls:[race…]}} with races in running order.
  function parseKnockouts(recs){
    const byClass={}, classOrder=[];
    recs.forEach((r,i)=>{
      const cls=String(r.cls||'').trim(), rawRace=String(r.race||'').trim();
      if(!cls||!rawRace) return;
      if(!r.driver&&!r.num) return;
      if(!byClass[cls]){ byClass[cls]={}; classOrder.push(cls); }
      const key=rawRace.toUpperCase().replace(/\s+/g,'');
      const race=byClass[cls][key]||(byClass[cls][key]={key, name:raceName(key,rawRace), entries:[], _i:i});
      race.entries.push({start:String(r.start||'').trim(), num:r.num, driver:r.driver,
        gridTxt:r.grid, gridMs:parseTime(r.grid), timeTxt:r.time, ms:parseTime(r.time),
        finish:String(r.finish||'').trim(), _i:i});
    });
    const out={};
    classOrder.forEach(cls=>{
      const races=Object.values(byClass[cls]);
      races.sort((a,b)=>{ const ia=RACE_ORDER.indexOf(a.key), ib=RACE_ORDER.indexOf(b.key);
        return (ia<0?99:ia)-(ib<0?99:ib)||a._i-b._i; });
      out[cls]=races.map(race=>{
        const hasFinish=race.entries.some(e=>e.finish);
        const run=hasFinish||race.entries.some(e=>e.ms!=null||String(e.timeTxt||'').trim());
        const finRank=e=>isNumeric(e.finish)?+e.finish:(e.finish?500:1000);
        race.entries.sort(hasFinish
          ? (a,b)=>finRank(a)-finRank(b)||numOr(a.start,1e9)-numOr(b.start,1e9)||a._i-b._i
          : (a,b)=>numOr(a.start,1e9)-numOr(b.start,1e9)||a._i-b._i);
        return {key:race.key, name:race.name, run,
          entries:race.entries.map(({_i,...e})=>Object.assign(e,{winner:isNumeric(e.finish)&&+e.finish===1}))};
      });
    });
    return {classOrder, byClass:out};
  }
  function parseKeyValues(recs){
    const out={};
    (recs||[]).forEach(r=>{ const k=norm(r.k); if(k) out[k]=String(r.v||'').trim(); });
    return out;
  }

  /* ===== LOAD + PARSE ===== */
  const DEFAULT_RANGES={ qualifying:'A1:G', knockouts:'I1:P', settings:'R1:S' };
  function ranges(r){
    r=r||(((window.VR_CONFIG||{}).rx||{}).ranges)||{};
    return { qualifying:r.qualifying||DEFAULT_RANGES.qualifying,
             knockouts:r.knockouts||DEFAULT_RANGES.knockouts,
             settings:r.settings||DEFAULT_RANGES.settings };
  }
  /* Fetch the three Web tables from one tab. `where` picks the tab: 'gid=…'
     for the live sheet, 'sheet=<name>' for an archived copy.
     cb({q,k,s}, error) — error only when neither results table arrived. */
  function load(sheetId, where, rangeCfg, cb){
    const R=ranges(rangeCfg), got={}; let left=3, failed=null;
    const done=()=>{ if(--left) return; cb(got, (!got.q&&!got.k)?(failed||'empty'):null); };
    const one=(key,range)=>gviz(sheetId, `${where}&headers=1&range=${encodeURIComponent(range)}`, (table,err)=>{
      if(table) got[key]=table; else failed=failed||err; done(); });
    one('q', R.qualifying); one('k', R.knockouts); one('s', R.settings);
  }
  /* {q,k,s} tables → {runs, ko, sheet}. A table that didn't arrive keeps the
     value from `prev` (the live boards poll, so one failed read changes nothing). */
  function parse(got, prev){
    prev=prev||{};
    return {
      runs: got.q ? parseQualifying(records(got.q,{round:'Round',heat:'Heat',cls:'Class',num:'No',driver:'Driver',time:'Time',p:'P'}))
                  : (prev.runs||[]),
      ko:   got.k ? parseKnockouts(records(got.k,{cls:'Class',race:'Race',start:'Start',grid:'GridTime',num:'No',driver:'Driver',time:'Time',finish:'Finish'}))
                  : (prev.ko||{classOrder:[],byClass:{}}),
      sheet:got.s ? parseKeyValues(records(got.s,{k:'Setting',v:'Value'}))
                  : (prev.sheet||{}),
    };
  }

  return { SENTINEL_MS, noErr, norm, esc, parseTime, fmtTime, fmtGap, isValid, timeDisp,
    numOr, isNumeric, truthy, gviz, cellText, records, keyValueRows,
    parseQualifying, RACE_ORDER, raceName, parseKnockouts, parseKeyValues, load, parse };
})();
