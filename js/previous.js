(function(){
  var CFG  = (window.VR_CONFIG && window.VR_CONFIG.previous) || {};
  var COLS = CFG.indexColumns || {};
  var WB   = CFG.workbookId || '';
  var configured = WB && !/^TODO/i.test(WB);

  var SENTINEL = 30*60000;
  var SHOW_WINNER = true;

  var el = function(id){ return document.getElementById(id); };
  var board = el('vrPrevBoard'), back = el('vrBack');
  // RallyCross events render on the RallyCross board (js/rxboard.js), which
  // reads a saved copy of the RX "Web" tab by header label.
  var rxBoard = el('rxPrevBoard'), detailRx = false;
  // Event types that use the RallyCross results format (config.js → rx.eventTypes).
  var RX_TYPES = (((window.VR_CONFIG||{}).rx||{}).eventTypes||['RallyCross']).map(function(t){ return norm(t); });
  function isRx(ev){ return RX_TYPES.indexOf(norm(ev&&ev.type))>=0 && !!rxBoard && !!window.VRRxBoard; }
  var listView = el('vrPrevList'), typeFilter = el('vrTypeFilter'), yearFilter = el('vrYearFilter'), eventList = el('vrEventList');
  var CANON_TYPES = ['RallySprint','RallyCross','Stage Rally'];
  var loading = el('vrPrevLoading'), empty = el('vrPrevEmpty'), error = el('vrPrevError');
  var list = el('lbList'), grid = el('lbHeatGrid');
  var pdfWrap = el('vrPdfWrap'), pdfLink = el('vrPdfLink');

  var events = [], cache = {}, knockoutData = [], _seq = 0;
  var activeType = '__all', activeYear = '__all', activeClass = '__all';
  var classMap = {}, classList = [];

  function esc(s){ return String(s).replace(/[&<>]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c];}); }
  // Spreadsheet error values leak out of the sheet as ordinary text; read them
  // as blank so #REF! / #N/A never render as a driver, class or event.
  var ERR_RE = /^#(ref|n\/?a|name|value|div\/0|null|num|spill|getting_data)[!?]?$/i;
  var cellVal = function(c){
    var v = c ? (c.f!=null ? String(c.f) : (c.v!=null ? String(c.v) : '')) : '';
    return ERR_RE.test(v.trim()) ? '' : v;
  };
  function norm(s){ return String(s||'').toLowerCase().replace(/[^a-z0-9]/g,''); }

  /* ===== Per-event URLs =====
     Each event gets a shareable path like /past-events/reverse-rallysprint-020526
     ( slug = title-ddmmyy ). Deep links 404 on GitHub Pages, so 404.html bounces
     /past-events/<slug> to /past-events?event=<slug>, which we restore below. */
  var BASE_PATH='/past-events';
  function pad2(n){ return String(n).padStart(2,'0'); }
  function slugify(s){ return String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,''); }
  function eventSlug(ev){
    var base=slugify(ev.name);
    if(ev && !isNaN(ev.dateMs)){ var d=new Date(ev.dateMs);
      return base+'-'+pad2(d.getDate())+pad2(d.getMonth()+1)+pad2(d.getFullYear()%100); }
    return base;
  }
  function findBySlug(slug){
    slug=String(slug||'').toLowerCase();
    if(!slug) return null;
    for(var i=0;i<events.length;i++){ if(eventSlug(events[i]).toLowerCase()===slug) return events[i]; }
    return null;
  }
  function requestedSlug(){
    var m=location.pathname.match(/\/past-events\/([^\/?#]+)/i);
    if(m) return decodeURIComponent(m[1]);
    var q=(location.search.match(/[?&]event=([^&]+)/)||[])[1];
    return q?decodeURIComponent(q):'';
  }
  function setUrl(path, replace){
    if(location.pathname+location.search===path) return;
    try{ history[replace?'replaceState':'pushState']({}, '', path); }catch(e){}
  }
  function routeFromUrl(){
    var ev=findBySlug(requestedSlug());
    if(ev){ selectEvent(ev, true); }
    else { showOnly('list'); setUrl(BASE_PATH, true); }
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
  function fmtGap(ms){ var s=Math.floor(ms/1000), mm=ms%1000; return '+'+s+'.'+String(mm).padStart(3,'0'); }


  function gviz(tab, range, cb){
    var base='https://docs.google.com/spreadsheets/d/'+WB+'/gviz/tq?sheet='+encodeURIComponent(tab)+
             (range?'&range='+range:'')+'&headers=0';
    var cbName='__vrPrev'+(++_seq);
    var s=document.createElement('script');
    window[cbName]=function(resp){ delete window[cbName]; s.remove();
      cb(resp&&resp.status==='ok'?((resp.table&&resp.table.rows)||[]):null); };
    s.onerror=function(){ delete window[cbName]; s.remove(); cb(null); };
    s.src=base+'&tqx=out:json;responseHandler:'+cbName;
    document.head.appendChild(s);
  }

  function classOf(driver){ return classMap[norm(driver)]||''; }


  function renderOverall(rows){
    var leaderMs=rows.length?rows[0].ms:null, html='';
    rows.forEach(function(d,idx){
      var pos=idx+1, cls='lb__row'+(pos===1?' p1':pos===2?' p2':pos===3?' p3':'');
      var gap=d.ms===leaderMs?'FASTEST':fmtGap(d.ms-leaderMs);
      var roundShort=d.round?'QF'+((d.round.match(/\d+/)||[''])[0]):'';
      var roundLbl=roundShort?'<span class="lb__round">'+roundShort+'</span>':'';
      // A row's own class first: one name can run two cars in two classes.
      var clazz=d['class']||classOf(d.driver);
      var classLbl=clazz?'<span class="lb__rowclass">'+esc(clazz)+'</span>':'';
      html+='<div class="'+cls+'" data-id="'+esc(d.id)+'" data-cls="'+esc(clazz)+'">'+
        '<div class="lb__pos">'+pos+'</div><div class="lb__num">'+esc(String(d.num))+'</div>'+
        '<div class="lb__who"><div style="min-width:0"><div class="lb__name">'+esc(d.driver)+'</div>'+classLbl+'</div></div>'+
        '<div class="lb__end"><span class="lb__trend same">–</span>'+
        '<div class="lb__time'+(d.ms===leaderMs?' best':'')+'">'+fmtTime(d.ms)+'<small>'+gap+'</small></div>'+roundLbl+'</div>'+
        '</div>';
    });
    list.innerHTML=html || '<div style="padding:18px;color:var(--muted);font-family:var(--font-mono);font-size:12px;">No qualifying times for this event.</div>';
  }
  function renderHeats(runs){
    grid.innerHTML='';
    // Column count follows the runs that actually have data (3 or 4).
    grid.style.setProperty('--hcols', String(Math.max(1, runs.length)));
    runs.forEach(function(run){
      var runBest=Infinity; run.heats.forEach(function(h){h.entries.forEach(function(e){ if(e.ms!=null&&e.ms<SENTINEL&&e.ms<runBest) runBest=e.ms; });});
      var col=document.createElement('div'); col.className='lb__hcol';
      var html='<div class="lb__hcolhead"><span>'+esc(run.label)+'</span><span class="t">Time</span></div>';
      run.heats.forEach(function(h){
        html+='<div class="lb__heat"><div class="lb__heatno">'+esc(h.heat)+'</div><div class="lb__hpair">';
        var heatBest=h.entries.reduce(function(b,e){return (e.ms!=null&&e.ms<SENTINEL&&(b===null||e.ms<b))?e.ms:b;}, null);
        h.entries.forEach(function(e){
          var dnf=e.ms==null||e.ms>=SENTINEL;
          var isHeatFastest=!dnf&&heatBest!==null&&e.ms===heatBest;
          var cls=dnf?'dnf':(e.ms===runBest?'best':'');
          html+='<div class="lb__hentry'+(isHeatFastest?' heat-best':'')+'" data-cls="'+esc(e.cls||'')+'"><span class="lb__hnum">'+esc(String(e.num))+'</span>'+
            '<span class="lb__hdrv">'+esc(e.driver)+'</span><span class="lb__htime '+cls+'">'+(dnf?'—':fmtTime(e.ms))+'</span></div>';
        });
        html+='</div></div>';
      });
      col.innerHTML=html; grid.appendChild(col);
    });
  }

  function makeSlot(slot, adv){
    var isBye=slot.car==='Bye'||slot.driver==='Bye'||(!slot.driver&&(slot.car===''||slot.car==='?'));
    var isTbd=!slot.driver&&!isBye;
    var cls='lb__bslot'+(slot.winner?' winner':isBye?' bye':isTbd?' tbd':'');
    var timeDisp=slot.time&&slot.time!==''?'<span class="lb__btime">'+esc(slot.time)+'</span>':'';
    var advBadge=adv?'<span class="lb__badv">ADV</span>':'';
    return '<div class="'+cls+'"><span class="lb__bnum">'+esc(slot.car||'')+'</span><span class="lb__bname">'+
      esc(slot.driver||'TBD')+'</span>'+advBadge+'<span class="lb__bfill"></span>'+timeDisp+'</div>';
  }
  function renderBracket(catData){
    var bracket=el('lbBracket');
    if(!catData||!Object.keys(catData.rounds).length){
      bracket.innerHTML='<div class="lb__bempty">No knockout data for this class.</div>'; return; }
    var ROUND_LABELS={R32:'Round of 32',R16:'Round of 16',QF:'Quarter-Finals',SF:'Semi-Finals',F:'Finals'};
    var ROUNDS=['R32','R16','QF','SF','F'], html='';
    ROUNDS.forEach(function(rk){
      var matches=catData.rounds[rk]||[]; if(!matches.length) return;
      html+='<div class="lb__bround"><div class="lb__broundhead">'+(ROUND_LABELS[rk]||rk)+'</div><div class="lb__bmatches">';
      function mkMatch(m){
        var h='<div class="lb__bmatchlabel">'+(rk==='F'?'Final':rk+'#'+m.match)+'</div>';
        var adv1=false, adv2=false;
        if(rk!=='F'){
          var s1Active=!!(m.slot1.car||m.slot1.driver), s2Active=!!(m.slot2.car||m.slot2.driver);
          var s1Absent=!s1Active||m.slot1.car==='Bye'||m.slot1.driver==='Bye';
          var s2Absent=!s2Active||m.slot2.car==='Bye'||m.slot2.driver==='Bye';
          if(s1Active&&s2Absent){ adv1=true; }
          else if(s2Active&&s1Absent){ adv2=true; }
          else{ var t1=parseTime(m.slot1.time),t2=parseTime(m.slot2.time); if(t1!=null&&t2!=null){ adv1=t1<=t2; adv2=!adv1; } }
        }
        return h+makeSlot(m.slot1,adv1)+makeSlot(m.slot2,adv2);
      }
      for(var pi=0; pi<matches.length; pi+=2){
        var m1=matches[pi], m2=matches[pi+1]; if(!m1) continue;
        var hasPair=!!m2;
        html+='<div class="lb__bpair'+(hasPair?'':' single')+'">';
        html+='<div class="lb__bmatch">'+mkMatch(m1)+'</div>';
        if(hasPair) html+='<div class="lb__bmatch">'+mkMatch(m2)+'</div>';
        html+='</div>';
      }
      html+='</div></div>';
    });
    var fm=catData.rounds['F'];
    if(SHOW_WINNER&&fm&&fm.length){
      var f=fm[0];
      var winnerSlot=f.slot1.winner?f.slot1:(f.slot2.winner?f.slot2:null);
      var displaySlot=winnerSlot||{car:'?',driver:'TBD',time:''};
      html+='<div class="lb__bwinner"><div class="lb__bwinnerlabel">Winner</div>';
      html+='<div class="lb__bwinnerslot">'+makeSlot({car:displaySlot.car,driver:displaySlot.driver,time:displaySlot.time,winner:!!winnerSlot})+'</div></div>';
    }
    bracket.innerHTML=html;
  }
  function buildCatButtons(){
    var wrap=el('lbKcatBtns');
    wrap.innerHTML=knockoutData.map(function(c,i){
      return '<button class="lb__kcatbtn'+(i===0?' active':'')+'" data-cat="'+i+'">'+esc(c.name)+'</button>'; }).join('');
    Array.prototype.forEach.call(wrap.children, function(b){ b.onclick=function(){ setCat(+b.dataset.cat); }; });
  }
  function setCat(i){
    Array.prototype.forEach.call(el('lbKcatBtns').children, function(b){ b.classList.toggle('active',+b.dataset.cat===i); });
    renderBracket(knockoutData[i]);
  }

  function buildClassFilter(){
    var bar=el('vrClassFilter'); if(!bar) return;
    if(!classList.length){ bar.classList.remove('is-on'); bar.innerHTML=''; return; }
    var html='<span class="vr-filterlabel">Filter:</span>'+
             '<button class="vr-chip is-active" data-class="__all">All Classes</button>';
    classList.forEach(function(c){ html+='<button class="vr-chip" data-class="'+esc(c)+'">'+esc(c)+'</button>'; });
    bar.innerHTML=html; bar.classList.add('is-on'); activeClass='__all';
    Array.prototype.forEach.call(bar.querySelectorAll('.vr-chip'), function(b){
      b.onclick=function(){
        activeClass=b.dataset.class;
        Array.prototype.forEach.call(bar.querySelectorAll('.vr-chip'), function(x){ x.classList.toggle('is-active', x===b); });
        applyClassFilter();
      };
    });
  }
  function applyClassFilter(){
    document.querySelectorAll('#lbList .lb__row').forEach(function(row){
      var n=row.querySelector('.lb__name');
      var rc=row.dataset.cls!=null&&row.dataset.cls!=='' ? row.dataset.cls : classOf(n?n.textContent:'');
      var ok=activeClass==='__all'||rc===activeClass;
      row.style.display=ok?'':'none';
    });
    document.querySelectorAll('#lbHeatGrid .lb__hentry').forEach(function(ent){
      var n=ent.querySelector('.lb__hdrv');
      var ec=ent.dataset.cls ? ent.dataset.cls : classOf(n?n.textContent:'');
      var ok=activeClass==='__all'||ec===activeClass;
      ent.style.display=ok?'':'none';
    });
  }

  function setView(i){
    Array.prototype.forEach.call(el('lbTabs').children, function(b){ b.classList.toggle('active',+b.dataset.view===i); });
    el('lbQualifying').classList.toggle('hide', i!==0);
    el('lbKnockouts').classList.toggle('hide', i!==1);
    el('lbTitleSub').textContent = i===1 ? '· Knockouts' : '· Qualifying';
  }
  Array.prototype.forEach.call(el('lbTabs').children, function(b){ b.addEventListener('click',function(){ setView(+b.dataset.view); }); });

  /* An archived copy of the RallySprint "Web" tab (js/rsweb.js), read by
     header label. */
  function renderWeb(data){
    classMap={}; Object.keys(data.classMap||{}).forEach(function(k){ classMap[k]=data.classMap[k]; });
    classList=(data.classList||[]).slice().sort(function(a,b){ return a.localeCompare(b); });
    renderOverall(window.VRRsWeb.overall(data.runs));
    renderHeats(data.runs);
    knockoutData=(data.knockouts||[]).map(function(ko){
      return { name:ko.name, rounds:window.VRRsWeb.shapeRounds(ko.rounds,{live:false}) };
    }).filter(function(c){ return Object.keys(c.rounds).length; });
    showKnockouts();
  }

  function showKnockouts(){
    buildCatButtons();
    var anyKO=knockoutData.length>0;
    var koTab=el('lbTabs').querySelector('[data-view="1"]');
    if(koTab) koTab.style.display = anyKO ? '' : 'none';
    setCat(0);
    setView(0);

    buildClassFilter();
    applyClassFilter();
  }

  function showOnly(which){
    loading.classList.toggle('is-on', which==='loading');
    empty.classList.toggle('is-on',  which==='empty');
    error.classList.toggle('is-on',  which==='error');
    listView.style.display = which==='list'   ? '' : 'none';
    board.style.display    = which==='detail' && !detailRx ? '' : 'none';
    if(rxBoard) rxBoard.style.display = which==='detail' && detailRx ? '' : 'none';
    back.style.display     = which==='detail' ? '' : 'none';
    if(which!=='detail' && pdfWrap) pdfWrap.style.display='none';
    window.scrollTo({top:0, behavior:'auto'});
  }

  function buildSelect(label, opts, onChange){
    var html='<span class="vr-filterlabel">'+esc(label)+'</span><select>';
    opts.forEach(function(o){ html+='<option value="'+esc(String(o.value))+'">'+esc(o.text)+'</option>'; });
    html+='</select>';
    return { html:html, wire:function(host){
      var sel=host.querySelector('select');
      sel.onchange=function(){ onChange(sel.value); };
    } };
  }
  function buildTypeFilter(){
    // Always offer the three race types (RallySprint, Rallycross, Stage Rally),
    // then append any other type that turns up in the data.
    var types=CANON_TYPES.slice();
    events.forEach(function(e){
      if(e.type && !types.some(function(t){ return norm(t)===norm(e.type); })) types.push(e.type);
    });
    var opts=[{value:'__all', text:'All Types'}].concat(types.map(function(t){ return {value:t, text:t}; }));
    var s=buildSelect('Type', opts, function(v){ activeType=v; renderEventList(); });
    typeFilter.innerHTML=s.html; typeFilter.style.display=''; s.wire(typeFilter);
  }
  function buildYearFilter(){
    var years=[];
    events.forEach(function(e){ if(e.year && years.indexOf(e.year)===-1) years.push(e.year); });
    years.sort(function(a,b){ return b-a; });
    if(!years.length){ yearFilter.style.display='none'; yearFilter.innerHTML=''; return; }
    var opts=[{value:'__all', text:'All Years'}].concat(years.map(function(y){ return {value:y, text:y}; }));
    var s=buildSelect('Year', opts, function(v){ activeYear=v; renderEventList(); });
    yearFilter.innerHTML=s.html; yearFilter.style.display=''; s.wire(yearFilter);
  }
  function renderEventList(){
    var html='';
    events.forEach(function(ev,i){
      if(activeType!=='__all' && norm(ev.type)!==norm(activeType)) return;
      if(activeYear!=='__all' && String(ev.year)!==String(activeYear)) return;
      html+='<button class="vr-eventcard" type="button" data-i="'+i+'">'+
        '<span class="vr-eventcard__main"><span class="vr-eventcard__name">'+esc(ev.name)+'</span>'+
        (ev.date?'<span class="vr-eventcard__date">'+esc(ev.date)+'</span>':'')+'</span>'+
        '<span class="vr-eventcard__right">'+
          (ev.type?'<span class="vr-eventtype">'+esc(ev.type)+'</span>':'')+
          '<span class="vr-eventcard__go" aria-hidden="true">→</span>'+
        '</span></button>';
    });
    eventList.innerHTML = html || '<div class="vr-state__msg" style="text-align:center;padding:30px 0">No events match these filters.</div>';
    Array.prototype.forEach.call(eventList.querySelectorAll('.vr-eventcard'), function(b){
      b.onclick=function(){ selectEvent(events[+b.dataset.i]); };
    });
  }

  function enterDetail(ev){
    if(!detailRx){ el('lbTitleName').textContent=ev.name; el('lbDate').textContent=ev.date||''; }
    showOnly('detail');
    if(pdfWrap){ if(ev.pdf){ pdfLink.href=ev.pdf; pdfWrap.style.display=''; } else pdfWrap.style.display='none'; }
  }
  function selectEvent(ev, replaceUrl){
    setUrl(BASE_PATH+'/'+eventSlug(ev), replaceUrl);
    detailRx = isRx(ev);
    if(detailRx){
      showOnly('loading');
      window.VRRxBoard.load(WB, ev.tab, {title:ev.name, date:ev.date}, function(ok){
        if(!ok){ detailRx=false; showOnly('error'); return; }
        enterDetail(ev);
      });
      return;
    }
    var c=cache[ev.tab];
    if(c){ renderWeb(c); enterDetail(ev); return; }
    showOnly('loading');
    // Every RallySprint archive tab is a saved copy of the Web tab, read by header label.
    if(!window.VRRsWeb){ showOnly('error'); return; }
    window.VRRsWeb.load(WB, {sheet:ev.tab}, function(got){
      if(!got || !window.VRRsWeb.isWeb(got.q)){ showOnly('error'); return; }
      var data=window.VRRsWeb.parse(got);
      cache[ev.tab]=data; renderWeb(data); enterDetail(ev);
    });
  }

  var MONTHS={jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
  // The Index "Date" column is human-written text ("2nd May, 2026"), which
  // Date.parse chokes on because of the ordinal suffix. Parse it properly so
  // event slugs get their -ddmmyy and the list sorts by real dates.
  function parseDateText(s){
    s=String(s==null?'':s).trim(); if(!s) return NaN;
    var m=s.match(/^Date\((\d+),(\d+),(\d+)/);              // gviz typed date (month already 0-based)
    if(m) return new Date(+m[1],+m[2],+m[3]).getTime();
    var t=s.replace(/(\d+)(st|nd|rd|th)/gi,'$1');           // "2nd May, 2026" -> "2 May, 2026"
    m=t.match(/(\d{1,2})[\s\/.-]+([A-Za-z]{3,})[,\s\/.-]+(\d{4})/);   // 2 May 2026 / 02/May/2026
    if(m){ var d1=MONTHS[m[2].slice(0,3).toLowerCase()];
      if(d1!=null) return new Date(+m[3],d1,+m[1]).getTime(); }
    m=t.match(/([A-Za-z]{3,})[\s\/.-]+(\d{1,2})[,\s\/.-]+(\d{4})/);   // May 2, 2026
    if(m){ var d2=MONTHS[m[1].slice(0,3).toLowerCase()];
      if(d2!=null) return new Date(+m[3],d2,+m[2]).getTime(); }
    m=t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);              // 2026-05-02
    if(m) return new Date(+m[1],+m[2]-1,+m[3]).getTime();
    m=t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/);  // 02/05/2026 (day first)
    if(m){ var y=+m[3]; if(y<100) y+=2000; return new Date(y,+m[2]-1,+m[1]).getTime(); }
    var p=Date.parse(t); return isNaN(p)?NaN:p;
  }
  function dateMs(cell){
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
  function loadIndex(){
    showOnly('loading');
    gviz(CFG.indexTabName||'Index', '', function(rows){
      if(rows===null){ showOnly('error'); return; }
      if(!rows.length){ showOnly('empty'); return; }
      var header=(rows[0].c||[]).map(function(c){ return norm(cellVal(c)); });
      var idx=function(n){ return header.indexOf(norm(n)); };
      var iName=idx(COLS.eventName||'EventName'), iType=idx(COLS.eventType||'EventType'),
          iDate=idx(COLS.date||'Date'), iTab=idx(COLS.tabName||'TabName'), iPdf=idx(COLS.pdfUrl||'PdfUrl');
      if(iName<0||iTab<0){ showOnly('error'); return; }
      events=[];
      for(var r=1;r<rows.length;r++){
        var c=rows[r].c||[];
        var name=cellVal(c[iName]).trim(), tab=cellVal(c[iTab]).trim();
        if(!name||!tab) continue;
        var dm = iDate>=0?dateMs(c[iDate]):NaN;
        if(isNaN(dm)) dm = scanDate(c);
        var dstr = iDate>=0?cellVal(c[iDate]).trim():'';
        var yr = !isNaN(dm) ? new Date(dm).getFullYear()
                            : (dstr.match(/\b(?:19|20)\d{2}\b/)||[null])[0];
        if(yr!=null) yr=+yr;
        events.push({ name:name, tab:tab,
          type: iType>=0?cellVal(c[iType]).trim():'',
          date: dstr,
          dateMs: dm,
          year: yr,
          pdf: iPdf>=0?cellVal(c[iPdf]).trim():'' });
      }
      if(!events.length){ showOnly('empty'); return; }
      events.sort(function(a,b){ if(isNaN(a.dateMs)&&isNaN(b.dateMs))return 0; if(isNaN(a.dateMs))return 1; if(isNaN(b.dateMs))return -1; return b.dateMs-a.dateMs; });
      activeType='__all'; activeYear='__all';
      buildTypeFilter();
      buildYearFilter();
      renderEventList();
      routeFromUrl();
    });
  }

  back.addEventListener('click', function(){ showOnly('list'); setUrl(BASE_PATH); });
  window.addEventListener('popstate', function(){ if(events.length) routeFromUrl(); });
  var retry=el('vrPrevRetry'); if(retry) retry.addEventListener('click', loadIndex);
  if(!configured){ showOnly('empty'); return; }
  loadIndex();
})();
