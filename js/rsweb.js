/* RallySprint "Web" tab reader — shared by the live board (js/board.js), the
   class filter, Past Events (js/previous.js) and the stats pages
   (js/results-parse.js). Exposes window.VRRsWeb.

   The Web tab (MASTER Streaming RS, and the values-only copies archived after
   each event) holds three tables, each read with &headers=1 and its own range,
   columns looked up BY HEADER LABEL so moving a column never breaks the site:
     Qualifying  Round | Heat | Class | No | Driver | Time            (A1:F)
     Knockouts   Class | Round | Match | Slot | No | Driver | Time | Result   (H1:O)
     Settings    Setting | Value                                     (Q1:R)
   Round is Q1…Q4 for qualifying and R32/R16/QF/SF/F for knockouts; Result is
   WIN on the final slot that won. Every value is text. */
window.VRRsWeb = (function(){
  var ERR_RE=/^#(ref|n\/?a|name|value|div\/0|null|num|spill|getting_data)[!?]?$/i;
  function noErr(v){ return ERR_RE.test(String(v==null?'':v).trim()) ? '' : v; }
  function cellVal(c){ return String(noErr(c ? (c.f!=null ? c.f : (c.v!=null ? c.v : '')) : '')); }
  function norm(s){ return String(s==null?'':s).toLowerCase().replace(/[^a-z0-9]/g,''); }

  var SENTINEL=30*60000;   // times of 30:00 or more mean "no time" (DNF etc.)
  function parseTimeRaw(v){
    if(v==null||v==='') return null;
    if(typeof v==='number'&&!isNaN(v)) return Math.round(v*1000);
    var s=String(v).trim(); if(!s||/^(dnf|dns|dsq|—|-)$/i.test(s)) return null;
    var p=s.split(/[:.]/).map(function(x){ return x.trim(); });
    if(p.some(function(x){ return x===''||isNaN(x); })){ var f=parseFloat(s); return isNaN(f)?null:Math.round(f*1000); }
    var padMs=function(x){ return (String(x)+'000').slice(0,3); }, min=0, sec=0, ms=0;
    if(p.length>=3){ min=+p[0]; sec=+p[1]; ms=+padMs(p[2]); }
    else if(p.length===2){ if(/\./.test(s)&&!/:/.test(s)){ sec=+p[0]; ms=+padMs(p[1]); } else { min=+p[0]; sec=+p[1]; } }
    else sec=+p[0];
    return ((min*60)+sec)*1000+ms;
  }
  // A faulted timer writes 0:00:000 — never a real time.
  function parseTime(v){ var n=parseTimeRaw(v); return (typeof n==='number'&&isFinite(n)&&n>0) ? n : null; }
  function isZeroTime(v){ var s=String(v==null?'':v).trim(); return /^[0:.]+$/.test(s) && s.indexOf('0')>=0; }

  /* ---- Fetching ---------------------------------------------------------- */
  var _seq=0;
  // where: {gid:'…'} for the live sheet, {sheet:'tab name'} for an archive tab.
  function gvizTable(sheetId, where, range, cb){
    var cbName='__vrRsWeb'+(++_seq), s=document.createElement('script'), done=false;
    function finish(t){ if(done) return; done=true; delete window[cbName]; s.remove(); cb(t); }
    window[cbName]=function(resp){ finish(resp&&resp.status==='ok' ? (resp.table||null) : null); };
    s.onerror=function(){ finish(null); };
    s.src='https://docs.google.com/spreadsheets/d/'+sheetId+'/gviz/tq?'+
      (where.gid!=null ? 'gid='+encodeURIComponent(where.gid) : 'sheet='+encodeURIComponent(where.sheet))+
      '&headers=1&range='+encodeURIComponent(range)+'&tqx=out:json;responseHandler:'+cbName;
    document.head.appendChild(s);
  }
  function ranges(){
    var r=(((window.VR_CONFIG||{}).rs||{}).ranges)||{};
    return { qualifying:r.qualifying||'A1:F', knockouts:r.knockouts||'H1:O', settings:r.settings||'Q1:R' };
  }
  // load(sheetId, where, cb) -> cb({q, k, s}) with each table or null.
  function load(sheetId, where, cb){
    var R=ranges(), got={}, left=3;
    function one(key, range){ gvizTable(sheetId, where, range, function(t){ got[key]=t; if(!--left) cb(got); }); }
    one('q', R.qualifying); one('k', R.knockouts); one('s', R.settings);
  }

  /* ---- Reading by header label ------------------------------------------- */
  // Table -> [{key:value}]. Falls back to the first data row for the labels
  // when gviz didn't treat row 1 as a header.
  function records(table, want){
    var rows=(table&&table.rows)||[], keys=Object.keys(want);
    function indexFrom(labels){ var idx={}; keys.forEach(function(k){ idx[k]=labels.indexOf(norm(want[k])); }); return idx; }
    function found(idx){ return keys.filter(function(k){ return idx[k]>=0; }).length; }
    var idx=indexFrom(((table&&table.cols)||[]).map(function(c){ return norm(c&&c.label); }));
    if(found(idx)<keys.length && rows.length){
      var alt=indexFrom(((rows[0]&&rows[0].c)||[]).map(function(c){ return norm(cellVal(c)); }));
      if(found(alt)>found(idx)){ idx=alt; rows=rows.slice(1); }
    }
    if(!found(idx)) return [];
    return rows.map(function(r){ var o={}, c=r.c||[];
      keys.forEach(function(k){ o[k]=idx[k]>=0 ? cellVal(c[idx[k]]).trim() : ''; }); return o; });
  }
  var Q_COLS={round:'Round', heat:'Heat', cls:'Class', num:'No', driver:'Driver', time:'Time'};
  var K_COLS={cls:'Class', round:'Round', match:'Match', slot:'Slot', num:'No', driver:'Driver', time:'Time', result:'Result'};

  // True when a qualifying table is in Web format (an archive tab in the old
  // layout answers the same range with something else).
  function isWeb(qTable){
    if(!qTable) return false;
    var labels=((qTable.cols)||[]).map(function(c){ return norm(c&&c.label); });
    var first=((((qTable.rows)||[])[0]||{}).c||[]).map(function(c){ return norm(cellVal(c)); });
    function has(l){ return ['round','heat','driver','time'].every(function(x){ return l.indexOf(x)>=0; }); }
    return has(labels)||has(first);
  }

  /* ---- Parsing ------------------------------------------------------------ */
  var ROUND_KEYS=['R32','R16','QF','SF','F'];
  function roundKey(v){
    var s=String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
    if(/^(R32|ROUNDOF32|RND32|PREQUALS?)$/.test(s)) return 'R32';
    if(/^(R16|ROUNDOF16|RND16)$/.test(s)) return 'R16';
    if(/^(QF|QUARTERFINALS?)$/.test(s)) return 'QF';
    if(/^(SF|SEMIFINALS?)$/.test(s)) return 'SF';
    if(/^(F|FINALS?)$/.test(s)) return 'F';
    return '';
  }

  /* parse({q,k,s}) -> {
       settings: {normalisedKey: value},
       runs: [{key:'Q1', label:'Qualifying 1', heats:[{heat:'1', entries:[{num, driver, ms, cls}]}]}],
       classList: classes in the order they first appear in qualifying,
       classOf(driver) -> class,
       knockouts: [{name, rounds:{R32?,R16?,QF?,SF?,F?: [{match, slot1, slot2}]}}]
     }  Slots are {car, driver, time, winner?}. Knockout rounds are as the sheet
     has them — use shapeRounds() for what a bracket should show. */
  function parse(got){
    got=got||{};
    var settings={};
    records(got.s,{k:'Setting',v:'Value'}).forEach(function(r){ if(r.k) settings[norm(r.k)]=r.v; });

    // Qualifying: heats keep the sheet's own numbering and order.
    var runByKey={}, runOrder=[], classMap={}, classList=[];
    records(got.q,Q_COLS).forEach(function(r){
      var m=/^Q\s*(\d+)$/i.exec(r.round.replace(/\s+/g,'')) || /qualifying\s*(\d+)/i.exec(r.round);
      if(!m || (!r.driver && !r.num)) return;
      var key='Q'+m[1];
      var run=runByKey[key]; if(!run){ run=runByKey[key]={key:key, label:'Qualifying '+m[1], heats:[], _h:{}}; runOrder.push(run); }
      var hn=r.heat||'1', heat=run._h[hn]; if(!heat){ heat=run._h[hn]={heat:hn, entries:[]}; run.heats.push(heat); }
      heat.entries.push({num:r.num, driver:r.driver, ms:parseTime(r.time), cls:r.cls});
      if(r.driver && r.cls){
        if(!classMap[norm(r.driver)]) classMap[norm(r.driver)]=r.cls;
        if(classList.indexOf(r.cls)<0) classList.push(r.cls);
      }
    });
    runOrder.sort(function(a,b){ return parseInt(a.key.slice(1),10)-parseInt(b.key.slice(1),10); });
    runOrder.forEach(function(r){ delete r._h; });

    // Knockouts: one bracket per class, rounds in the sheet's match order.
    var byClass={}, koOrder=[];
    records(got.k,K_COLS).forEach(function(r){
      var rk=roundKey(r.round); if(!r.cls || !rk) return;
      var ko=byClass[r.cls]; if(!ko){ ko=byClass[r.cls]={name:r.cls, rounds:{}, _m:{}}; koOrder.push(ko); }
      var list=ko.rounds[rk]||(ko.rounds[rk]=[]);
      var mk=rk+'|'+r.match, match=ko._m[mk];
      if(!match){ match=ko._m[mk]={match:+r.match||r.match, slot1:{car:'',driver:'',time:''}, slot2:{car:'',driver:'',time:''}}; list.push(match); }
      var slot={car:r.num, driver:r.driver, time:isZeroTime(r.time)?'':r.time};
      if(/^win/i.test(r.result)) slot.winner=true;
      if(String(r.slot)==='2') match.slot2=slot; else match.slot1=slot;
    });
    koOrder.forEach(function(ko){
      delete ko._m;
      var fm=ko.rounds.F;
      if(fm&&fm.length){ var f=fm[0];
        // No WIN marked yet (final still running): the faster finished time wins.
        if(!f.slot1.winner && !f.slot2.winner){
          var t0=parseTime(f.slot1.time), t1=parseTime(f.slot2.time);
          if(t0!=null&&t1!=null){ f.slot1.winner=t0<=t1; f.slot2.winner=!f.slot1.winner; }
          else if(t0!=null) f.slot1.winner=true; else if(t1!=null) f.slot2.winner=true;
        }
      }
    });

    return {
      settings:settings, runs:runOrder, classList:classList, classMap:classMap,
      classOf:function(driver){ return classMap[norm(driver)]||''; },
      knockouts:koOrder,
    };
  }

  /* Which rounds a bracket shows. Rounds before the first one carrying data are
     skipped (an 8-car field has no Round of 16); every round from there on is
     shown in full, empty slots included, so the columns keep lining up.
     Round of 32 slots come pre-filled with "Bye", so it only counts as running
     when a match has a real driver on BOTH sides. While it runs the board shows
     just Round of 32 + Round of 16; once a Round of 16 time lands it drops out.
     opts.live=false (archives) keeps a Round of 32 that ran alongside the rest. */
  function shapeRounds(all, opts){
    opts=opts||{}; all=all||{};
    var real=function(s){ return !!(s.car||s.driver) && s.car!=='Bye' && s.driver!=='Bye'; };
    var hasData=function(rk){ return (all[rk]||[]).some(function(m){
      return rk==='R32' ? real(m.slot1)&&real(m.slot2) : (m.slot1.car||m.slot1.driver||m.slot2.car||m.slot2.driver); }); };
    var first=-1; for(var i=0;i<ROUND_KEYS.length;i++){ if(hasData(ROUND_KEYS[i])){ first=i; break; } }
    var rounds={};
    if(first>=0) ROUND_KEYS.slice(first).forEach(function(rk){ if(all[rk]&&all[rk].length) rounds[rk]=all[rk]; });
    if(rounds.R32 && opts.live!==false){
      var r16Started=(rounds.R16||[]).some(function(m){ return parseTime(m.slot1.time)!=null||parseTime(m.slot2.time)!=null; });
      if(r16Started) delete rounds.R32;
      else Object.keys(rounds).forEach(function(rk){ if(rk!=='R32'&&rk!=='R16') delete rounds[rk]; });
    }
    return rounds;
  }

  // Best valid qualifying time per car across every run, fastest first.
  function overall(runs, classOf){
    var best={};
    (runs||[]).forEach(function(run){ run.heats.forEach(function(h){ h.entries.forEach(function(e){
      if(e.ms==null||e.ms>=SENTINEL) return; var k=String(e.num||e.driver);
      if(!best[k]||e.ms<best[k].ms) best[k]={num:e.num, driver:e.driver, ms:e.ms, round:run.label, heat:h.heat, cls:e.cls};
    }); }); });
    return Object.keys(best).map(function(k){ var d=best[k];
      return {id:String(k), num:d.num, driver:d.driver, ms:d.ms, round:d.round, heat:d.heat,
        'class': d.cls || (classOf?classOf(d.driver):'')}; })
      .sort(function(a,b){ return a.ms-b.ms; });
  }

  return { load:load, parse:parse, isWeb:isWeb, shapeRounds:shapeRounds, overall:overall,
    records:records, parseTime:parseTime, roundKey:roundKey, ROUND_KEYS:ROUND_KEYS, SENTINEL:SENTINEL };
})();
