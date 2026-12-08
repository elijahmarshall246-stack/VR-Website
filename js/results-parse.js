/* Shared results loader for the archived Vaucluse Raceway events, used by the
   stats pages. RallySprint tabs are saved copies of the Web tab, read through
   js/rsweb.js; RallyCross/RallyChase tabs are read by header label below.
   Exposes window.VRResults. */
window.VRResults = (function(){
  var SENTINEL = 30*60000;

  // Spreadsheet error values (#REF!, #N/A, …) leak out of the sheet as ordinary
  // text and would otherwise show up as drivers, classes and event names.
  // Read them as blank everywhere. Car numbers like "#12" are left alone.
  var ERR_RE=/^#(ref|n\/?a|name|value|div\/0|null|num|spill|getting_data)[!?]?$/i;
  function isErrText(s){ return ERR_RE.test(String(s==null?'':s).trim()); }

  function cellVal(c){
    var v = c ? (c.f!=null ? String(c.f) : (c.v!=null ? String(c.v) : '')) : '';
    return isErrText(v) ? '' : v;
  }
  function norm(s){ return String(s||'').toLowerCase().replace(/[^a-z0-9]/g,''); }

  /* ===== Driver identity =====================================================
     The sheets carry the same competitor under more than one spelling — a stray
     leading or middle initial ("M Jason Downey" vs "Jason Downey", "G Allan
     Kinch" vs "Allan Kinch") would otherwise split one driver into two on every
     leaderboard. Key drivers on their name minus single-letter tokens, but only
     while a first + last name survives, so a genuine "J Downey" is never
     collapsed into a different Downey. */
  function nameTokens(name){
    return String(name||'').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  }
  function coreTokens(name){
    var t=nameTokens(name);
    if(t.length<3) return t;
    var kept=t.filter(function(x){ return x.length>1; });
    return kept.length>=2 ? kept : t;
  }
  function driverKey(name){ return isErrText(name) ? '' : coreTokens(name).join(''); }

  // Which spelling to show for a merged driver: the one carrying no stray
  // initials, then the one that isn't shouting, then whichever we saw first.
  function betterName(cur, next){
    if(!cur) return next;
    if(!next) return cur;
    var dc=nameTokens(cur).length-coreTokens(cur).length,
        dn=nameTokens(next).length-coreTokens(next).length;
    if(dn!==dc) return dn<dc ? next : cur;
    var lcCur=/[a-z]/.test(cur), lcNext=/[a-z]/.test(next);
    if(lcNext&&!lcCur) return next;
    return cur;
  }

  function parseTimeRaw(v){
    if(v==null||v==='') return null;
    if(typeof v==='number'&&!isNaN(v)) return Math.round(v*1000);
    var s=String(v).trim(); if(!s||/^(dnf|dns|dsq|—|-)$/i.test(s)) return null;
    var p=s.split(/[:.]/).map(function(x){return x.trim();});
    if(p.some(function(x){return x===''||isNaN(x);})){ var f=parseFloat(s); return isNaN(f)?null:Math.round(f*1000); }
    var padMs=function(x){return (String(x)+'000').slice(0,3);}; var min=0,sec=0,ms=0;
    if(p.length>=3){ min=+p[0]; sec=+p[1]; ms=+padMs(p[2]); }
    else if(p.length===2){ if(/\./.test(s)&&!/:/.test(s)){ sec=+p[0]; ms=+padMs(p[1]); } else { min=+p[0]; sec=+p[1]; } }
    else sec=+p[0];
    return ((min*60)+sec)*1000+ms;
  }
  /* A lap can never take zero time. When the timing gear faults it writes
     0:00:000, which would otherwise sort straight to the top of the leaderboard
     and stand as the fastest lap on record. Treat any non-positive result as no
     time at all; every caller already handles null, so this one guard covers
     sorting, records, personal bests and the bracket winner comparisons. */
  function parseTime(v){ var n=parseTimeRaw(v); return (typeof n==='number'&&isFinite(n)&&n>0) ? n : null; }
  function fmtTime(ms){ if(ms==null) return '—'; var t=Math.round(ms);
    var m=Math.floor(t/60000); t-=m*60000; var s=Math.floor(t/1000), mm=t-s*1000;
    return String(m).padStart(2,'0')+':'+String(s).padStart(2,'0')+':'+String(mm).padStart(3,'0'); }

  /* ===== Event index loading =================================================
     Reads the Index tab, then every event tab, and hands back fully parsed
     events. Shared by the stats pages so they agree on dates, slugs and
     parsing. */
  var _seq = 0;

  function gviz(wb, tab, range, cb){
    var base='https://docs.google.com/spreadsheets/d/'+wb+'/gviz/tq?sheet='+encodeURIComponent(tab)+
             (range?'&range='+range:'')+'&headers=0';
    var cbName='__vrRes'+(++_seq);
    var s=document.createElement('script');
    window[cbName]=function(resp){ delete window[cbName]; s.remove();
      cb(resp&&resp.status==='ok'?((resp.table&&resp.table.rows)||[]):null); };
    s.onerror=function(){ delete window[cbName]; s.remove(); cb(null); };
    s.src=base+'&tqx=out:json;responseHandler:'+cbName;
    document.head.appendChild(s);
  }

  var MONTHS={jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
  // The Index "Date" column is human-written text ("2nd May, 2026"), which
  // Date.parse chokes on because of the ordinal suffix.
  function parseDateText(s){
    s=String(s==null?'':s).trim(); if(!s) return NaN;
    var m=s.match(/^Date\((\d+),(\d+),(\d+)/);              // gviz typed date (month already 0-based)
    if(m) return new Date(+m[1],+m[2],+m[3]).getTime();
    var t=s.replace(/(\d+)(st|nd|rd|th)/gi,'$1');           // "2nd May, 2026" -> "2 May, 2026"
    m=t.match(/(\d{1,2})[\s\/.-]+([A-Za-z]{3,})[,\s\/.-]+(\d{4})/);
    if(m){ var d1=MONTHS[m[2].slice(0,3).toLowerCase()];
      if(d1!=null) return new Date(+m[3],d1,+m[1]).getTime(); }
    m=t.match(/([A-Za-z]{3,})[\s\/.-]+(\d{1,2})[,\s\/.-]+(\d{4})/);
    if(m){ var d2=MONTHS[m[1].slice(0,3).toLowerCase()];
      if(d2!=null) return new Date(+m[3],d2,+m[2]).getTime(); }
    m=t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if(m) return new Date(+m[1],+m[2]-1,+m[3]).getTime();
    m=t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/);  // day first
    if(m){ var y=+m[3]; if(y<100) y+=2000; return new Date(y,+m[2]-1,+m[1]).getTime(); }
    var p=Date.parse(t); return isNaN(p)?NaN:p;
  }
  function dateMsOf(cell){
    if(!cell) return NaN;
    var byVal=parseDateText(cell.v);
    return isNaN(byVal) ? parseDateText(cell.f) : byVal;
  }
  // Fallback: the sheet's real date column has a blank header, so it can't be
  // found by name — pick up any cell in the row holding a typed gviz date.
  function scanDate(cells){
    for(var i=0;i<(cells||[]).length;i++){
      var v=cells[i]&&cells[i].v;
      if(typeof v==='string'&&/^Date\(\d+,\d+,\d+/.test(v)) return parseDateText(v);
    }
    return NaN;
  }

  function pad2(n){ return String(n).padStart(2,'0'); }
  function slugify(s){ return String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,''); }
  // Must match js/previous.js exactly — these slugs are the /past-events links.
  function eventSlug(ev){
    var base=slugify(ev.name);
    if(ev && !isNaN(ev.dateMs)){ var d=new Date(ev.dateMs);
      return base+'-'+pad2(d.getDate())+pad2(d.getMonth()+1)+pad2(d.getFullYear()%100); }
    return base;
  }

  // Event types reported by the stats pages. Each key must equal the normalised
  // EventType from the Index sheet.
  var DISCIPLINES = [
    { key:'rallysprint',        label:'RallySprint'         },
    { key:'reverserallysprint', label:'Reverse RallySprint' },
    { key:'rallycross',         label:'RallyCross'          },
    { key:'rallychase',         label:'RallyChase'          },
    { key:'stagerally',         label:'Stage Rally'         },
  ];

  // loadIndex(cb) -> cb(events|null): the Index tab only, newest first, no
  // per-event fetches. Each event: {name, tab, type, date, dateMs, year, slug}
  function loadIndex(cb){
    var CFG=(window.VR_CONFIG&&window.VR_CONFIG.previous)||{};
    var COLS=CFG.indexColumns||{}, WB=CFG.workbookId||"";
    if(!WB||/^TODO/i.test(WB)){ cb(null); return; }

    gviz(WB, CFG.indexTabName||"Index", "", function(rows){
      if(rows===null||!rows.length){ cb(rows===null?null:[]); return; }
      var header=(rows[0].c||[]).map(function(c){ return norm(cellVal(c)); });
      var idx=function(n){ return header.indexOf(norm(n)); };
      var iName=idx(COLS.eventName||"EventName"), iType=idx(COLS.eventType||"EventType"),
          iDate=idx(COLS.date||"Date"), iTab=idx(COLS.tabName||"TabName");
      if(iName<0||iTab<0){ cb(null); return; }

      var events=[];
      for(var r=1;r<rows.length;r++){
        var c=rows[r].c||[];
        var name=cellVal(c[iName]).trim(), tab=cellVal(c[iTab]).trim();
        if(!name||!tab) continue;
        var dm = iDate>=0?dateMsOf(c[iDate]):NaN;
        if(isNaN(dm)) dm = scanDate(c);
        var dstr = iDate>=0?cellVal(c[iDate]).trim():"";
        var yr = !isNaN(dm) ? new Date(dm).getFullYear()
                            : (dstr.match(/\b(?:19|20)\d{2}\b/)||[null])[0];
        if(yr!=null) yr=+yr;
        var ev={ name:name, tab:tab,
          type: iType>=0?cellVal(c[iType]).trim():"",
          date: dstr, dateMs: dm, year: yr };
        ev.slug=eventSlug(ev);
        events.push(ev);
      }
      events.sort(function(a,b){
        if(isNaN(a.dateMs)&&isNaN(b.dateMs)) return 0;
        if(isNaN(a.dateMs)) return 1; if(isNaN(b.dateMs)) return -1;
        return b.dateMs-a.dateMs;
      });
      cb(events);
    });
  }

  /* ===== RallyCross-format events (RallyCross, RallyChase) ===================
     Their archive tabs are copies of the RX "Web" tab: a Qualifying table and a
     Knockouts table, read by header label. They are parsed into the same
     {overall, knockouts} shape as a RallySprint event so the stats code can
     treat both alike. Each knockout is {name:<class>, format:'rx', races:[…],
     rounds:{}} — races hold any number of cars, so the two-slot `rounds` stays
     empty and the helpers below (koEntrants, finalResult, finalPlace, koRuns)
     handle both shapes. Read with js/rxweb.js, the same reader as the live board. */
  function rxTypes(){ return (((window.VR_CONFIG||{}).rx||{}).eventTypes||['RallyCross','RallyChase']).map(norm); }
  function isRxEvent(ev){ return rxTypes().indexOf(norm(ev&&ev.type))>=0; }
  var RX_STAGE = { QF:{order:1,label:'QF'}, SF:{order:2,label:'SF'}, BFINAL:{order:2.5,label:'B Final'},
                   AFINAL:{order:3,label:'A Final'}, FINAL:{order:3,label:'Final'} };
  function rxStage(key){ return RX_STAGE[key] || RX_STAGE[key.replace(/\d+$/,'')] || {order:0,label:key}; }
  function isNumText(v){ return /^\s*\d+\s*$/.test(String(v==null?'':v)); }

  // A RallyCross Web tab read by js/rxweb.js ({runs, ko}) → the stats shape.
  function parseRxEvent(data){
    // Qualifying → each car's best valid time across every round.
    var best={};
    (data.runs||[]).forEach(function(run){ run.heats.forEach(function(h){ h.entries.forEach(function(e){
      if(!e.driver || e.ms==null || e.ms>=SENTINEL) return;
      var k=e.num||e.driver;
      if(!best[k]||e.ms<best[k].ms) best[k]={id:String(k), num:e.num, driver:e.driver, ms:e.ms, round:run.label, 'class':e.cls};
    }); }); });
    var overall=Object.keys(best).map(function(k){ return best[k]; }).sort(function(a,b){ return a.ms-b.ms; });

    // Knockouts → one entry per class, races in running order.
    var ko=data.ko||{classOrder:[],byClass:{}};
    var knockouts=ko.classOrder.map(function(cls){
      var races=ko.byClass[cls].map(function(race){
        return { key:race.key, name:race.name, entries:race.entries.map(function(e){
          return { car:e.num, driver:e.driver, time:e.timeTxt, ms:e.ms, finish:e.finish }; }) };
      });
      return { name:cls, format:'rx', races:races, rounds:{} };
    });
    var classList=[];
    overall.forEach(function(d){ if(d['class']&&classList.indexOf(d['class'])<0) classList.push(d['class']); });
    return { overall:overall, knockouts:knockouts, classList:classList.sort() };
  }

  /* A Web-format RallySprint event (js/rsweb.js parse) → the
     {overall, knockouts, classList} shape the stats pages use. Brackets keep
     every round the sheet ran, Round of 32 included, minus slots nobody raced. */
  function parseWebEvent(data){
    var overall=window.VRRsWeb.overall(data.runs, data.classOf);
    var knockouts=(data.knockouts||[]).map(function(ko){
      var rounds={};
      RS_ROUNDS.forEach(function(rk){
        var l=(ko.rounds[rk]||[]).filter(function(m){
          return m.slot1.car||m.slot1.driver||m.slot2.car||m.slot2.driver; });
        if(l.length) rounds[rk]=l;
      });
      return { name:ko.name, rounds:rounds };
    }).filter(function(c){ return Object.keys(c.rounds).length; });
    return { overall:overall, knockouts:knockouts,
      classList:(data.classList||[]).slice().sort(function(a,b){ return a.localeCompare(b); }) };
  }
  // RallySprint bracket rounds, earliest first, with how deep each one is.
  var RS_ROUNDS=['R32','R16','QF','SF','F'];
  var RS_ORDER={R32:-1, R16:0, QF:1, SF:2, F:3};

  /* Everyone who took part in a knockout → [{car, driver, order, label, final}].
     `order` says how far into the bracket that slot is (higher = later);
     `final` marks the deciding race (RallySprint F, RallyCross A Final). */
  function koEntrants(ko){
    var out=[];
    if(ko&&ko.format==='rx'){
      (ko.races||[]).forEach(function(race){ var st=rxStage(race.key);
        race.entries.forEach(function(e){ out.push({car:e.car, driver:e.driver, order:st.order, label:st.label, final:st.order===3}); });
      });
      return out;
    }
    RS_ROUNDS.forEach(function(rk){
      ((((ko||{}).rounds)||{})[rk]||[]).forEach(function(m){
        [m.slot1, m.slot2].forEach(function(s){ if(s) out.push({car:s.car, driver:s.driver||'', order:RS_ORDER[rk], label:rk, final:rk==='F', slot:s}); });
      });
    });
    return out;
  }
  function rxFinalRace(ko){
    var races=(ko&&ko.races)||[];
    for(var i=races.length-1;i>=0;i--) if(rxStage(races[i].key).order===3) return races[i];
    return null;
  }
  // Finishing place in the deciding race for a driver key, or null if unknown.
  function finalPlace(ko, key){
    if(ko&&ko.format==='rx'){
      var f=rxFinalRace(ko); if(!f) return null;
      for(var i=0;i<f.entries.length;i++){ var e=f.entries[i];
        if(driverKey(e.driver)===key) return isNumText(e.finish)?+e.finish:null; }
      return null;
    }
    var res=finalResult(ko);
    if(!res) return null;
    return driverKey(res.winner.driver||res.winner.car||'')===key ? 1 : 2;
  }

  // loadEvents({onProgress:fn(done,total)}, cb) -> cb(events|null)
  // Each event: {name, tab, type, date, dateMs, year, slug, parsed}
  function loadEvents(opts, cb){
    opts=opts||{};
    var WB=(((window.VR_CONFIG||{}).previous)||{}).workbookId||"";
    loadIndex(function(events){
      if(!events){ cb(events); return; }
      var total=events.length, got=0;
      if(!total){ cb(events); return; }
      if(opts.onProgress) opts.onProgress(0,total);
      events.forEach(function(ev){
        function done(){
          got++; if(opts.onProgress) opts.onProgress(got,total);
          if(got===total) cb(events);
        }
        if(isRxEvent(ev)){
          // RallyCross-format tab: an archived copy of the RX Web tab (js/rxweb.js).
          ev.format='rx';
          if(!window.VRRxWeb){ ev.parsed={ overall:[], knockouts:[], classList:[] }; done(); return; }
          window.VRRxWeb.load(WB, 'sheet='+encodeURIComponent(ev.tab), null, function(got){
            ev.parsed=parseRxEvent(window.VRRxWeb.parse(got)); done(); });
          return;
        }
        // RallySprint tab: an archived copy of the Web tab, read by header
        // label (js/rsweb.js). A tab that can't be read counts as empty.
        var EMPTY={ overall:[], knockouts:[], classList:[] };
        if(!window.VRRsWeb){ ev.parsed=EMPTY; done(); return; }
        window.VRRsWeb.load(WB, {sheet:ev.tab}, function(got){
          ev.format='web';
          ev.parsed = got && window.VRRsWeb.isWeb(got.q) ? parseWebEvent(window.VRRsWeb.parse(got)) : EMPTY;
          done();
        });
      });
    });
  }

  /* Every timed run inside a knockout bracket → [{driver,car,ms,round}].
     Bracket slots carry the same raw time strings qualifying does, so lap
     records can draw on them too. Byes/placeholders, slots where the sheet
     never named a driver, and the 30-minute non-time sentinel are skipped. */
  function koRuns(ko){
    var out=[];
    if(ko&&ko.format==='rx'){
      // RallyCross race times count towards records like qualifying times do.
      (ko.races||[]).forEach(function(race){
        race.entries.forEach(function(e){
          var name=String(e.driver||'').trim();
          if(!name || /^(bye|tbd|\?|—|-)$/i.test(name) || isErrText(name)) return;
          if(e.ms==null || e.ms<=0 || e.ms>=SENTINEL) return;
          out.push({ driver:name, car:e.car||'', ms:e.ms, round:rxStage(race.key).label });
        });
      });
      return out;
    }
    RS_ROUNDS.forEach(function(rk){
      ((((ko||{}).rounds)||{})[rk]||[]).forEach(function(m){
        [m.slot1, m.slot2].forEach(function(s){
          if(!s) return;
          var name=String(s.driver||'').trim();
          if(!name || /^(bye|tbd|\?|—|-)$/i.test(name) || isErrText(name)) return;
          var ms=parseTime(s.time);
          if(ms==null || ms<=0 || ms>=SENTINEL) return;
          out.push({ driver:name, car:s.car||'', ms:ms, round:rk });
        });
      });
    });
    return out;
  }

  /* Result of a knockout's deciding race, or null if undecided:
     {winner, runnerUp, podium:[1st, 2nd(, 3rd)]}. A RallySprint final has two
     cars, so its podium is the two finalists; a RallyCross A Final's is the top 3. */
  function finalResult(ko){
    if(ko&&ko.format==='rx'){
      var f=rxFinalRace(ko); if(!f) return null;
      var at=function(p){ for(var i=0;i<f.entries.length;i++) if(isNumText(f.entries[i].finish)&&+f.entries[i].finish===p) return f.entries[i]; return null; };
      var w=at(1); if(!w) return null;
      var pod=[w, at(2), at(3)].filter(Boolean);
      return { winner:w, runnerUp:at(2), podium:pod };
    }
    var fm = ko.rounds && ko.rounds['F'];
    if(!fm || !fm.length) return null;
    var f = fm[0];
    var winner = f.slot1.winner ? f.slot1 : (f.slot2.winner ? f.slot2 : null);
    if(!winner) return null;
    var runnerUp = f.slot1.winner ? f.slot2 : f.slot1;
    return { winner: winner, runnerUp: runnerUp, podium: [winner, runnerUp] };
  }

  return {
    finalResult: finalResult,
    koRuns: koRuns,
    parseTime: parseTime,
    fmtTime: fmtTime,
    cellVal: cellVal,
    norm: norm,
    isErrText: isErrText,
    driverKey: driverKey,
    betterName: betterName,
    loadEvents: loadEvents,
    loadIndex: loadIndex,
    eventSlug: eventSlug,
    isRxEvent: isRxEvent,
    parseRxEvent: parseRxEvent,
    koEntrants: koEntrants,
    finalPlace: finalPlace,
    DISCIPLINES: DISCIPLINES,
  };
})();
