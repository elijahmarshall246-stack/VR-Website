(function(){
  /* Spreadsheet error values leak out of the sheet as ordinary text; read them
     as blank so #REF! / #N/A never render on the board. */
  const VR_ERR_RE = /^#(ref|n\/?a|name|value|div\/0|null|num|spill|getting_data)[!?]?$/i;
  const noErr = v => VR_ERR_RE.test(String(v==null?'':v).trim()) ? '' : v;

  /* =================================================================
     CONFIG
     Results come from the RallySprint "Web" tab (config.js → rs), read by
     header label through js/rsweb.js — qualifying, every class's bracket and
     the knockout classes all from one poll. No cell addresses live here.
     ================================================================= */
  const RS = (window.VR_CONFIG && window.VR_CONFIG.rs) || {};
  const CONFIG = {
    sheetId: RS.sheetId || '1KmJvICKMVe44DewudUdgdW9AhC_Rif83u6CwELpvZls',
    webGid:  RS.gid || '119230625',
    pollSeconds: 10,

    qfTvSideBySide: true,
    qfTvCycleMs: 12000,
    eventsSheetId: '1ghHvvVe4kNnkVUbYTsBHxrfB2MLH-erhOCvlOBbU3Uc',
    eventsGid:   '1914616841',
    settingsGid: '1288723697',
    knockouts: {
      showWinner: false,
      hidden: {},   // normalised class name -> true, from "Show <Class> = No"
    },
  };
  const VRW = window.VRRsWeb;
  const SENTINEL_MS = 30*60000;   

  /* ===== TIME HELPERS ===== */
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
  /* A lap can never take zero time. When the timing gear faults it writes
     0:00:000, which would otherwise sort straight to the top of the leaderboard
     and stand as the fastest lap on record — it did exactly that at one event.
     Treat any non-positive result as no time at all; every caller already
     handles null, so this one guard covers sorting, records, personal bests and
     the bracket ADV/winner comparisons at once. */
  function parseTime(v){ const n=parseTimeRaw(v); return (typeof n==='number'&&isFinite(n)&&n>0) ? n : null; }
  /* The raw cell text is rendered verbatim in brackets, so a zero time has to be
     recognised there too — "0:00:000", "00:00.000", "0". Kept separate from
     parseTime so genuine DNF/DNS text still shows. */
  function fmtTime(ms){ if(ms==null) return '—'; let t=Math.round(ms);
    const m=Math.floor(t/60000); t-=m*60000; const s=Math.floor(t/1000), mm=t-s*1000;
    return String(m).padStart(2,'0')+':'+String(s).padStart(2,'0')+':'+String(mm).padStart(3,'0'); }
  function fmtGap(ms){ const s=Math.floor(ms/1000), mm=ms%1000; return '+'+s+'.'+String(mm).padStart(3,'0'); }

  /* ===== STATE ===== */
  let _gvizSeq=0; 
  let activeView=0, lastChange=Date.now(), lastDataStr='', tvOn=false;
  let prevPos={}, prevOverallMs={}, prevHeatMs={};
  const el=id=>document.getElementById(id), root=el('lb'), list=el('lbList'), grid=el('lbHeatGrid');

  [...el('lbTabs').children].forEach(b=>b.onclick=()=>setView(+b.dataset.view));
  function setView(i){ activeView=i; [...el('lbTabs').children].forEach(b=>b.classList.toggle('active',+b.dataset.view===i));
    el('lbQualifying').classList.toggle('hide',i!==0); el('lbKnockouts').classList.toggle('hide',i!==1);
    el('lbTitleSub').textContent = i===1 ? '· Knockouts' : '· Qualifying'; }

  function avatarColor(n){let h=0;for(let i=0;i<n.length;i++)h=n.charCodeAt(i)+((h<<5)-h);return`hsl(${Math.abs(h)%360} 70% 62%)`;}
  function initials(n){return n.split(/\s+/).map(w=>w[0]).slice(0,2).join('').toUpperCase();}

  /* ===== DERIVE OVERALL FROM HEATS ===== */
  function deriveOverall(runs){
    const best={};
    runs.forEach(run=> run.heats.forEach(h=> h.entries.forEach(e=>{
      if(e.ms==null||e.ms>=SENTINEL_MS) return; const k=String(e.num);
      if(!best[k]||e.ms<best[k].ms) best[k]={num:e.num,driver:e.driver,ms:e.ms,round:run.label,heat:h.heat};
    })));
    const rows=Object.values(best).map(d=>({id:String(d.num),num:d.num,driver:d.driver,ms:d.ms,round:d.round,heat:d.heat,
      _changed: prevOverallMs[String(d.num)]!=null && prevOverallMs[String(d.num)]!==d.ms}));
    rows.sort((a,b)=>a.ms-b.ms);
    rows.forEach(r=> prevOverallMs[String(r.num)]=r.ms);
    return rows;
  }

  /* ===== RENDER OVERALL (with FLIP) ===== */
  function renderOverall(rows){
    list.style.zoom=''; 
    const first={}; [...list.children].forEach(r=> first[r.dataset.id]=r.getBoundingClientRect().top);
    const leaderMs=rows[0]?.ms ?? null;
    list.innerHTML='';
    rows.forEach((d,idx)=>{
      const pos=idx+1, prev=prevPos[d.id];
      let trend='same', sym='–';
      if(prev!=null&&prev>pos){trend='up'; sym='▲'+(prev-pos);} else if(prev!=null&&prev<pos){trend='down'; sym='▼'+(pos-prev);}
      const row=document.createElement('div');
      row.className='lb__row'+(pos===1?' p1':pos===2?' p2':pos===3?' p3':''); row.dataset.id=d.id;
      const gap=d.ms===leaderMs?'FASTEST':fmtGap(d.ms-leaderMs);
      const roundShort=d.round?'QF'+((d.round.match(/\d+/)||[''])[0]):'';
      const roundLbl=roundShort?`<span class="lb__round">${roundShort}</span>`:'';
      row.innerHTML=`<div class="lb__pos">${pos}</div><div class="lb__num">${d.num}</div>`+
        `<div class="lb__who"><div style="min-width:0"><div class="lb__name">${d.driver}</div></div></div>`+
        `<div class="lb__end"><span class="lb__trend ${trend}">${sym}</span>`+
        `<div class="lb__time${d.ms===leaderMs?' best':''}">${fmtTime(d.ms)}<small>${gap}</small></div>${roundLbl}</div>`;
      list.appendChild(row);
      if(d._changed) row.classList.add('flash');
      prevPos[d.id]=pos;
    });
    [...list.children].forEach((r,i)=>{ const f=first[r.dataset.id];
      if(f!=null){ const dy=f-r.getBoundingClientRect().top; if(dy){ r.style.transform=`translateY(${dy}px)`; r.style.transition='none';
        requestAnimationFrame(()=>{ r.style.transition='transform .55s cubic-bezier(.2,.8,.2,1)'; r.style.transform=''; }); } }
      else { r.style.opacity='0'; r.style.transform='translateY(8px)';
        requestAnimationFrame(()=>{ r.style.transition='all .4s ease '+(i*0.03)+'s'; r.style.opacity=''; r.style.transform=''; }); }
    });
    if(tvOn) scaleTvList();
  }

  /* ===== RENDER HEATS GRID ===== */
  function renderHeats(runs){
    grid.innerHTML='';
    // Column count follows the runs that actually have data (3 or 4).
    grid.style.setProperty('--hcols', String(Math.max(1,runs.length)));
    runs.forEach(run=>{
      let runBest=Infinity; run.heats.forEach(h=>h.entries.forEach(e=>{ if(e.ms!=null&&e.ms<SENTINEL_MS&&e.ms<runBest) runBest=e.ms; }));
      const col=document.createElement('div'); col.className='lb__hcol';
      let html=`<div class="lb__hcolhead"><span>${run.label}</span><span class="t">Time</span></div>`;
      run.heats.forEach(h=>{
        html+=`<div class="lb__heat"><div class="lb__heatno">${h.heat}</div><div class="lb__hpair">`;
        const heatBest=h.entries.reduce((b,e)=>(e.ms!=null&&e.ms<SENTINEL_MS&&(b===null||e.ms<b))?e.ms:b, null);
        h.entries.forEach(e=>{
          const key=run.label+'|'+e.num, changed=prevHeatMs[key]!=null&&prevHeatMs[key]!==e.ms; prevHeatMs[key]=e.ms;
          const dnf=e.ms==null||e.ms>=SENTINEL_MS;
          const isHeatFastest=!dnf&&heatBest!==null&&e.ms===heatBest;
          const cls=dnf?'dnf':(e.ms===runBest?'best':'');
          html+=`<div class="lb__hentry${changed?' flash':''}${isHeatFastest?' heat-best':''}"><span class="lb__hnum">${e.num}</span>`+
            `<span class="lb__hdrv">${e.driver}</span><span class="lb__htime ${cls}">${dnf?'—':fmtTime(e.ms)}</span></div>`;
        });
        html+=`</div></div>`;
      });
      col.innerHTML=html; grid.appendChild(col);
    });
  }

  function hideLoading(){
    const s=el('lbSpinner'); if(s) s.classList.add('done');
    const v=el('lbViews'); if(v) v.classList.remove('loading');
  }

  function markUpdated(ok,dataChanged){
    if(dataChanged){ lastChange=Date.now(); const u=el('lbUpdated'); u.classList.add('flash'); setTimeout(()=>u.classList.remove('flash'),350); }
    el('lbErr').style.display=ok?'none':'block'; }
  setInterval(()=>{ const s=Math.round((Date.now()-lastChange)/1000);
    let txt; if(s<2) txt='just now'; else if(s<60) txt='updated '+s+'s ago';
    else { const m=Math.floor(s/60), r=s%60; txt='updated '+m+'m'+(r?' '+r+'s':'')+' ago'; }
    el('lbUpdatedTxt').textContent=txt; },1000);

  /* ===== LIVE: one read of the Web tab feeds qualifying AND knockouts ===== */
  function loadLive(cb){
    VRW.load(CONFIG.sheetId, {gid:CONFIG.webGid}, got=>{
      if(!got.q && !got.k){
        el('lbErr').textContent='Could not read the results sheet — check the "Web" tab is shared ("Anyone with link") and published to the web.';
        hideLoading(); markUpdated(false,false); return;
      }
      const data=VRW.parse(got);
      /* Every run needs rows to earn a column. Qualifying 4 and later
         additionally need at least one actual time: the sheet is usually
         pre-loaded with the full entry list, so at an event that only runs three
         rounds Q4 had names in it from the start and rendered as a permanently
         blank column. Q1-Q3 show as soon as they have rows, so a round that is
         staging or part-way through its first heat is never hidden. Live board
         only — past events and stats keep the rows-only rule. */
      data.runs=data.runs.filter(run=>run.heats.length &&
        (parseInt(run.key.slice(1),10)<4 || run.heats.some(h=>h.entries.some(e=>e.ms!=null))));
      cb(data);
    });
  }
  /* Driver → class from the Web tab's qualifying table, handed to
     js/classfilter.js (filter chips + class labels on Overall rows). */
  function publishClasses(data){
    const map={}; Object.keys(data.classMap||{}).forEach(k=>{ map[k]=data.classMap[k]; });
    window.VRRsClasses={map:map, list:(data.classList||[]).slice(), classOf:data.classOf};
    document.dispatchEvent(new CustomEvent('vr:rsclasses', {detail:window.VRRsClasses}));
  }

  /* ===== EVENTS / SETTINGS SHEET  ===== */
 
  function gvizRows(gid, cb){
    const base=`https://docs.google.com/spreadsheets/d/${CONFIG.eventsSheetId}/gviz/tq?gid=${gid}&headers=0`;
    const cbName='__gvizCfg'+(++_gvizSeq);
    const script=document.createElement('script');
    window[cbName]=function(resp){ delete window[cbName]; script.remove();
      cb(resp&&resp.status==='ok'?((resp.table&&resp.table.rows)||[]):null); };
    script.onerror=function(){ delete window[cbName]; script.remove(); cb(null); };
    script.src=base+'&tqx=out:json;responseHandler:'+cbName;
    document.head.appendChild(script);
  }
  const cellVal=c=>noErr(c?(c.f!=null?c.f:(c.v!=null?String(c.v):'')):'');


  function loadLiveStatus(){
    gvizRows(CONFIG.eventsGid, rows=>{
      if(!rows){ el('lbLive').style.display='none'; el('lbUpdated').style.display='none'; return; }
      const headers=(rows[0]&&rows[0].c||[]).map(c=>String(cellVal(c)).trim().toLowerCase());
      const liveIdx=headers.indexOf('live'); const typeIdx=headers.indexOf('type'); let live=false;
      if(liveIdx>=0) for(let r=1;r<rows.length;r++){
        const cells=rows[r].c||[];
        const isLive=String(cellVal(cells[liveIdx])).trim().toLowerCase()==='yes';
        const isRallySprint=typeIdx>=0 && String(cellVal(cells[typeIdx])).trim().toLowerCase()==='rallysprint';
        if(isLive&&isRallySprint){ live=true; break; }
      }
      el('lbLive').style.display=live?'':'none';
      el('lbUpdated').style.display=live?'':'none';
    });
  }

  function loadSettings(cb){
    gvizRows(CONFIG.settingsGid, rows=>{
      const out={};
      if(rows) rows.forEach(r=>{
        const cells=r.c||[]; const k=String(cellVal(cells[0])).trim();
        if(k) out[k.toLowerCase().replace(/[^a-z0-9]/g,'')]=String(cellVal(cells[1])).trim();
      });
      cb(out);
    });
  }
  function applySettings(s){
    const truthy=v=>/^(yes|true|1|on)$/i.test(String(v||'').trim());
    if(s.title){ const t=el('lbTitleName'); if(t) t.textContent=s.title; }
    if(s.date){ const d=el('lbDate'); if(d) d.textContent=s.date; }
    if('showwinner' in s) CONFIG.knockouts.showWinner=truthy(s.showwinner);
    if('qftvsidebyside' in s) CONFIG.qfTvSideBySide=truthy(s.qftvsidebyside);

    // "Show <Class> = No" hides that class's knockout button. Classes come from
    // the Web tab, so any class can be hidden, not just the original four.
    const hidden={};
    Object.keys(s).forEach(k=>{ if(/^show./.test(k) && !truthy(s[k])) hidden[k.slice(4)]=true; });
    CONFIG.knockouts.hidden=hidden;
  }

  /* ===== ORCHESTRATION ===== */
  function cycle(isInit){
    const done=data=>{
      const runs=data.runs;
      const str=JSON.stringify(runs.map(r=>r.heats.map(h=>h.entries.map(e=>[e.num,e.driver,e.ms]))));
      const changed=str!==lastDataStr; lastDataStr=str;
      publishClasses(data);
      // Only re-render when the data actually changed — otherwise the 10s poll
      // rebuilds the list every time and re-triggers the row animation ("jump").
      if(changed||isInit){ renderHeats(runs); renderOverall(deriveOverall(runs)); }
      applyKnockouts(data);
      hideLoading();
      if(!isInit) markUpdated(true,changed);
    };
    loadLive(done);
  }
  function start(){ cycle(true); markUpdated(true,true); loadLiveStatus();
    setInterval(()=>{ cycle(false); loadLiveStatus(); }, CONFIG.pollSeconds*1000); }

  /* ===== TV "OVERALL FASTEST" AUTO-FIT =====
      */
  function scaleTvList(){
    list.style.zoom='';
    list.classList.remove('tvcols');
    list.style.removeProperty('height');
    list.style.removeProperty('--tvcols');
    if(!tvOn) return;
    requestAnimationFrame(()=>{
      const listRect=list.getBoundingClientRect();
 
      const credit=root.querySelector('.lb__credit');
      const limitBottom=credit?credit.getBoundingClientRect().top-8
                              :el('lbViews').getBoundingClientRect().bottom-4;
      const availH=limitBottom-listRect.top;
      const listH=list.scrollHeight;
      if(!(listH>availH&&availH>0)) return;  
      if(root.classList.contains('tvsolo')){
        const cols=Math.max(2, Math.ceil(listH/availH));
        list.style.setProperty('--tvcols', cols);
        list.style.height=availH+'px';
        list.classList.add('tvcols');
      } else {
        list.style.zoom=String(Math.max(0.55,availH/listH).toFixed(3));
      }
    });
  }

  /* ===== TV MODE (both views) ===== */
  let tvHideTimer=null, tvQfCat=0, tvQfInterval=null;
  const tvExit=el('lbTvExit');
  function showTvExit(){ tvExit?.classList.add('show'); clearTimeout(tvHideTimer); tvHideTimer=setTimeout(()=>tvExit?.classList.remove('show'),3000); }

  function setTvQf(i){ tvQfCat=i;
    el('lbOverall').classList.toggle('qf-hidden', i!==0);
    el('lbHeats').classList.toggle('qf-hidden', i!==1);
    if(i===0 && tvOn) requestAnimationFrame(scaleTvList); }
  function startQfCycle(){
    root.classList.add('tvsolo'); setTvQf(0);
    clearInterval(tvQfInterval);
    tvQfInterval=setInterval(()=>setTvQf((tvQfCat+1)%2), CONFIG.qfTvCycleMs);
  }
  function stopQfCycle(){
    clearInterval(tvQfInterval); tvQfInterval=null;
    root.classList.remove('tvsolo');
    el('lbOverall').classList.remove('qf-hidden'); el('lbHeats').classList.remove('qf-hidden');
  }
  function enterTV(){ tvOn=true; root.classList.add('tv'); el('lbTitleSub').textContent='· Qualifying';
    if(CONFIG.qfTvSideBySide) stopQfCycle(); else startQfCycle();
    showTvExit(); requestAnimationFrame(scaleTvList); if(root.requestFullscreen) root.requestFullscreen().catch(()=>{}); }
  function exitTV(keepFs){ tvOn=false; root.classList.remove('tv'); stopQfCycle(); list.style.zoom=''; clearTimeout(tvHideTimer); tvExit?.classList.remove('show'); if(!keepFs && document.fullscreenElement) document.exitFullscreen().catch(()=>{}); }
  document.addEventListener('mousemove',()=>{ if(tvOn||ktvOn) showTvExit(); });

  { const b=el('lbTvBtn'); if(b) b.onclick=enterTV; }
  if(tvExit) tvExit.onclick=()=>{ exitTV(); exitKnockoutTV(); };
  /* Enter toggles between Qualifying TV and Knockout TV without leaving fullscreen */
  function toggleTvMode(){
    if(tvOn){ exitTV(true); enterKnockoutTV(); }
    else if(ktvOn){ exitKnockoutTV(true); setView(0); enterTV(); }
  }
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){ exitTV(); exitKnockoutTV(); }
    else if(e.key==='Enter' && (tvOn||ktvOn)){ e.preventDefault(); toggleTvMode(); }
  });

  /* ===== KNOCKOUTS ===== */
  let activeCat=0, knockoutData=null, lastKnockoutStr='';
  let ktvOn=false, ktvCat=0, ktvInterval=null;

  /* Brackets come from the Web tab's knockout table, one per class in the
     order the sheet lists them. js/rsweb.js shapeRounds decides which rounds
     show: it skips the rounds before the first with data, keeps every slot of
     the rest (so columns stay lined up), and runs the two-stage Round of 32
     (R32 + R16 only until the first Round of 16 time lands). */
  const classKey=n=>String(n||'').toLowerCase().replace(/[^a-z0-9]/g,'');
  function koFromData(data){
    return (data.knockouts||[])
      .filter(ko=>!CONFIG.knockouts.hidden[classKey(ko.name)])
      .map(ko=>({name:ko.name, rounds:VRW.shapeRounds(ko.rounds,{live:true})}));
  }


  function makeSlot(slot, adv){
    const isBye=slot.car==='Bye'||slot.driver==='Bye'||(!slot.driver&&(slot.car===''||slot.car==='?'));
    const isTbd=!slot.driver&&!isBye;
    let cls='lb__bslot'+(slot.winner?' winner':isBye?' bye':isTbd?' tbd':'');
    const carDisp=slot.car||'';
    const nameDisp=slot.driver||'TBD';
    const timeDisp=slot.time&&slot.time!==''?`<span class="lb__btime">${slot.time}</span>`:'';
    const advBadge=adv?`<span class="lb__badv">ADV</span>`:'';
    return `<div class="${cls}"><span class="lb__bnum">${carDisp}</span><span class="lb__bname">${nameDisp}</span>${advBadge}<span class="lb__bfill"></span>${timeDisp}</div>`;
  }


  function renderBracket(catData){
    const bracket=el('lbBracket');
    const note=msg=>{ bracket.innerHTML=`<div class="lb__bempty">${msg}</div>`; };
    if(!catData){ note('No knockout data yet.'); return; }
    const ROUND_LABELS={R32:'Round of 32', R16:'Round of 16', QF:'Quarter-Finals', SF:'Semi-Finals', F:'Finals'};
    const ROUNDS=['R32','R16','QF','SF','F'];
    let html='';
    ROUNDS.forEach(rk=>{
      const matches=catData.rounds[rk]||[];
      if(!matches.length) return;
      html+=`<div class="lb__bround"><div class="lb__broundhead">${ROUND_LABELS[rk]||rk}</div><div class="lb__bmatches">`;
      function mkMatch(m){
        let h=`<div class="lb__bmatchlabel">${rk==='F'?'Final':`${rk}#${m.match}`}</div>`;
        let adv1=false, adv2=false;
        if(rk!=='F'){
          const s1Active=!!(m.slot1.car||m.slot1.driver);
          const s2Active=!!(m.slot2.car||m.slot2.driver);
          const s1Absent=!s1Active||m.slot1.car==='Bye'||m.slot1.driver==='Bye';
          const s2Absent=!s2Active||m.slot2.car==='Bye'||m.slot2.driver==='Bye';
          if(s1Active&&s2Absent){ adv1=true; }
          else if(s2Active&&s1Absent){ adv2=true; }
          else{ const t1=parseTime(m.slot1.time),t2=parseTime(m.slot2.time);
            if(t1!=null&&t2!=null){ adv1=t1<=t2; adv2=!adv1; } }
        }
        return h+makeSlot(m.slot1,adv1)+makeSlot(m.slot2,adv2);
      }
      for(let pi=0; pi<matches.length; pi+=2){
        const m1=matches[pi], m2=matches[pi+1];
        if(!m1) continue;
        const hasPair=!!m2;
        html+=`<div class="lb__bpair${hasPair?'':' single'}">`;
        html+=`<div class="lb__bmatch">${mkMatch(m1)}</div>`;
        if(hasPair) html+=`<div class="lb__bmatch">${mkMatch(m2)}</div>`;
        html+=`</div>`;
      }
      html+=`</div></div>`;
    });
    if(!html){ note('Bracket not started yet.'); return; }

    // Winner column
    const finalsMatches=catData.rounds['F'];
    if(CONFIG.knockouts.showWinner&&finalsMatches&&finalsMatches.length){
      const final=finalsMatches[0];
      const winnerSlot=final.slot1.winner?final.slot1:(final.slot2.winner?final.slot2:null);
      const displaySlot=winnerSlot||{car:'?',driver:'TBD',time:''};
      html+=`<div class="lb__bwinner"><div class="lb__bwinnerlabel">Winner</div>`;
      html+=`<div class="lb__bwinnerslot">${makeSlot({...displaySlot,winner:!!winnerSlot})}</div></div>`;
    }
    bracket.innerHTML=html;
  }

 
  function setCat(i){
    activeCat=i;
    [...el('lbKcatBtns').children].forEach(b=>b.classList.toggle('active',+b.dataset.cat===i));
    if(knockoutData) renderBracket(knockoutData[i]);
  }

  let catNamesStr='';
  function buildCatButtons(){
    const wrap=el('lbKcatBtns');
    const cats=knockoutData||[];
    if(activeCat>=cats.length) activeCat=0;
    wrap.innerHTML=cats.map((cat,i)=>
      `<button class="lb__kcatbtn${i===activeCat?' active':''}" data-cat="${i}">${cat.name}</button>`).join('');
    [...wrap.children].forEach(b=>b.onclick=()=>setCat(+b.dataset.cat));
  }

  // Called on every poll with the freshly parsed Web tab.
  function applyKnockouts(data){
    const cats=koFromData(data);
    const names=JSON.stringify(cats.map(c=>c.name));
    const str=JSON.stringify(cats);
    const changed=str!==lastKnockoutStr; lastKnockoutStr=str;
    knockoutData=cats;
    if(names!==catNamesStr){ catNamesStr=names; buildCatButtons(); }
    if(changed){
      if(ktvOn) renderBracket(knockoutData[ktvCat]);
      else renderBracket(knockoutData[activeCat]);
    }
  }


  function setKtvCat(i){
    const label=el('lbKtvLabel');
    label.style.opacity='0';
    setTimeout(()=>{
      ktvCat=i;
      if(knockoutData&&knockoutData[i]) renderBracket(knockoutData[i]);
      label.textContent=(knockoutData&&knockoutData[i])?knockoutData[i].name:'';
      label.style.opacity='1';
    },300);
  }
  function enterKnockoutTV(){
    ktvOn=true;
    setView(1);
    root.classList.add('ktv');
    setKtvCat(0);
    showTvExit();
    ktvInterval=setInterval(()=>{
      const next=(ktvCat+1)%((knockoutData&&knockoutData.length)||1);
      setKtvCat(next);
    },12000);
    if(root.requestFullscreen) root.requestFullscreen().catch(()=>{});
  }
  function exitKnockoutTV(keepFs){
    if(!ktvOn) return;
    ktvOn=false;
    clearInterval(ktvInterval); ktvInterval=null;
    root.classList.remove('ktv');
    el('lbKtvLabel').style.opacity='0';
    clearTimeout(tvHideTimer); tvExit?.classList.remove('show');
    if(!keepFs && document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  }
  { const b=el('lbKtvBtn'); if(b) b.onclick=enterKnockoutTV; }

  /* ===== BOOT: load settings first, apply, then start everything ===== */
  function boot(){
    start();
  }
  const bootRallySprint=()=>loadSettings(s=>{ applySettings(s); boot(); });
  /* RallyCross routing (js/shell.js → window.VRRoute): while the RallyCross
     board owns /happening-now, RallySprint doesn't poll at all. It starts the
     first time the route is anything else — straight away on a normal day. */
  if(window.VRRoute){
    let rsStarted=false;
    window.VRRoute.on(route=>{ if(route!=='rx'&&!rsStarted){ rsStarted=true; bootRallySprint(); } });
  } else bootRallySprint();
})();