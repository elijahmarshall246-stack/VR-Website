/* Class filter chips + class labels on the live RallySprint board.
   Classes come from the board itself (js/board.js reads the Web tab's
   qualifying table and announces driver → class with a "vr:rsclasses" event),
   so there is no separate class tab to fetch. */
(function(){
  var CFG = (window.VR_CONFIG && window.VR_CONFIG.live && window.VR_CONFIG.live.classFilter) || {};
  var bar = document.getElementById('vrClassFilter');
  if (!bar) return;
  if (CFG.enabled === false){ return; }

  var driverToClass = {};
  var activeClass = '__all';
  var chipsKey = '';

  function norm(s){ return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }

  function buildChips(classes){
    var html = '<span class="vr-filterlabel">Filter:</span>';
    html += '<button class="vr-chip' + (activeClass === '__all' ? ' is-active' : '') + '" data-class="__all">' +
            esc(CFG.allLabel || 'All') + '</button>';
    classes.forEach(function(c){
      html += '<button class="vr-chip' + (activeClass === c ? ' is-active' : '') + '" data-class="' + esc(c) + '">' + esc(c) + '</button>';
    });
    bar.innerHTML = html;
    bar.classList.add('is-on');
    var chips = bar.querySelectorAll('.vr-chip');
    Array.prototype.forEach.call(chips, function(btn){
      btn.addEventListener('click', function(){
        activeClass = btn.dataset.class;
        Array.prototype.forEach.call(chips, function(b){
          b.classList.toggle('is-active', b === btn);
        });
        applyFilter();
      });
    });
  }

  function classOf(driver){ return driverToClass[norm(driver)] || ''; }

  function stampClasses(){
    document.querySelectorAll('#lbList .lb__row').forEach(function(row){
      var nameEl = row.querySelector('.lb__name'); if (!nameEl) return;
      var holder = nameEl.parentNode;  // the min-width:0 wrapper under .lb__who
      var cls = classOf(nameEl.textContent);
      var tag = holder.querySelector('.lb__rowclass');
      if (cls){
        if (!tag){ tag = document.createElement('span'); tag.className = 'lb__rowclass'; holder.appendChild(tag); }
        if (tag.textContent !== cls) tag.textContent = cls;
      } else if (tag){ tag.remove(); }
    });
  }

  function matches(driver){
    if (activeClass === '__all') return true;
    return classOf(driver) === activeClass;
  }
  function applyFilter(){
    document.querySelectorAll('#lbList .lb__row').forEach(function(row){
      var nameEl = row.querySelector('.lb__name');
      row.style.display = matches(nameEl ? nameEl.textContent : '') ? '' : 'none';
    });
    document.querySelectorAll('#lbHeatGrid .lb__hentry').forEach(function(ent){
      var nameEl = ent.querySelector('.lb__hdrv');
      ent.style.display = matches(nameEl ? nameEl.textContent : '') ? '' : 'none';
    });
  }

  var watching = false;
  function watch(){
    if (watching) return; watching = true;
    var targets = ['lbList','lbHeatGrid'].map(function(id){ return document.getElementById(id); }).filter(Boolean);
    if (!targets.length) return;
    var pending = false, obs;
    function connect(){ targets.forEach(function(t){ obs.observe(t, {childList:true, subtree:true}); }); }
    function run(){ pending = false; obs.disconnect(); stampClasses(); if (activeClass !== '__all') applyFilter(); connect(); }
    obs = new MutationObserver(function(){ if (pending) return; pending = true; requestAnimationFrame(run); });
    connect();
    run();
  }

  function use(data){
    if (!data) return;
    var map = {};
    Object.keys(data.map || {}).forEach(function(k){ map[k] = data.map[k]; });
    driverToClass = map;
    var classes = (data.list || []).filter(Boolean).slice().sort(function(a,b){ return a.localeCompare(b); });
    if (!classes.length) return;
    var key = classes.join('|');
    if (key !== chipsKey){
      chipsKey = key;
      if (activeClass !== '__all' && classes.indexOf(activeClass) < 0) activeClass = '__all';
      buildChips(classes);
    }
    stampClasses();
    applyFilter();
    watch();
  }

  document.addEventListener('vr:rsclasses', function(e){ use(e.detail); });
  if (window.VRRsClasses) use(window.VRRsClasses);
})();
