(function(){
"use strict";

const sliders = ['spd','accel','brake','handl','tarmac','dirt','safety'];
const PRESETS = {
  speed:    {spd:100,accel:100,brake:20,handl:20,tarmac:0,dirt:0,safety:0},
  track:    {spd:70, accel:70, brake:70,handl:80,tarmac:60,dirt:0,safety:10},
  rally:    {spd:50, accel:70, brake:50,handl:70,tarmac:0,dirt:80,safety:20},
  safe:     {spd:30, accel:30, brake:40,handl:40,tarmac:0,dirt:0,safety:100},
  balanced: {spd:60, accel:60, brake:60,handl:60,tarmac:20,dirt:20,safety:20}
};

sliders.forEach(id=>{
  const slider = document.getElementById(`w-${id}`);
  const valSpan = document.getElementById(`val-${id}`);
  slider.addEventListener('input', e=>{ valSpan.textContent = `${e.target.value}%`; schedulePreview(); });
});

document.querySelectorAll('.preset-btn').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    const p = PRESETS[btn.dataset.preset];
    sliders.forEach(id=>{
      document.getElementById(`w-${id}`).value = p[id];
      document.getElementById(`val-${id}`).textContent = `${p[id]}%`;
    });
    schedulePreview();
  });
});

const classSelect = document.getElementById('class-select');
const carSelect = document.getElementById('car-select');

function populateCars(preserveValue){
  const selectedClass = classSelect.value;
  const prior = preserveValue !== undefined ? preserveValue : carSelect.value;
  carSelect.innerHTML = "";

  const anyOpt = document.createElement('option');
  anyOpt.value = "ANY";
  anyOpt.textContent = "\u2728 Auto-Choose Best Car (Any)";
  carSelect.appendChild(anyOpt);

  const filtered = selectedClass === "ALL" ? CARS_DATABASE : CARS_DATABASE.filter(c=>c.cls===selectedClass);
  filtered.forEach(car=>{
    const opt = document.createElement('option');
    opt.value = car.id;
    opt.textContent = `[Class ${car.cls}] ${car.name}`;
    carSelect.appendChild(opt);
  });

  // Preserve the user's car choice across class-filter changes when it's still valid.
  if (prior && [...carSelect.options].some(o=>o.value===prior)) {
    carSelect.value = prior;
  }
}
classSelect.addEventListener('change', ()=>{ populateCars(carSelect.value); schedulePreview(); });
populateCars();

function getWeights(){
  return {
    spd: +document.getElementById('w-spd').value/100,
    accel: +document.getElementById('w-accel').value/100,
    brake: +document.getElementById('w-brake').value/100,
    handl: +document.getElementById('w-handl').value/100,
    tarmac: +document.getElementById('w-tarmac').value/100,
    dirt: +document.getElementById('w-dirt').value/100,
    safety: +document.getElementById('w-safety').value/100
  };
}

// ---------- Core solver ----------
// Builds a weighted-value 0/1-knapsack-with-mutually-exclusive-groups DP.
// Each EXCLUSIVE_SLOTS group contributes exactly one item (including "None")
// per build, which is what actually enforces exclusivity - buying a better
// part in a slot always replaces, never stacks, by construction.
function statVal(item, w){
  return (item.spd*w.spd)+(item.accel*w.accel)+(item.braking*w.brake)+(item.handl*w.handl)+(item.tar*w.tarmac)+(item.dir*w.dirt)+(item.safety*w.safety);
}

function runSolver(maxPts, candidateCars, weights, K){
  const slots = EXCLUSIVE_SLOTS.map(group=>{
    const items = [{name:"None",slot:group[0].slot,pts:0,cost:0,val:0,rawTotal:0,spd:0,accel:0,braking:0,handl:0,tar:0,dir:0,safety:0}];
    group.forEach(item=>{
      const val = statVal(item, weights);
      const rawTotal = (item.spd||0)+(item.accel||0)+(item.braking||0)+(item.handl||0)+(item.tar||0)+(item.dir||0)+(item.safety||0);
      items.push({name:item.name, slot:item.slot, pts:item.pts, cost:item.cost, val, rawTotal,
        spd:item.spd||0, accel:item.accel||0, braking:item.braking||0, handl:item.handl||0, tar:item.tar||0, dir:item.dir||0, safety:item.safety||0});
    });
    return items;
  });

  const memo = new Map();
  function dp(slotIdx, ptsLeft){
    const key = slotIdx+'_'+ptsLeft;
    if (memo.has(key)) return memo.get(key);
    if (slotIdx === slots.length) return [{val:0, negCost:0, rawTotal:0, choices:[]}];

    let allPaths = [];
    for (const item of slots[slotIdx]){
      if (item.pts <= ptsLeft){
        const futures = dp(slotIdx+1, ptsLeft-item.pts);
        for (const f of futures){
          allPaths.push({val:f.val+item.val, negCost:f.negCost-item.cost, rawTotal:f.rawTotal+item.rawTotal, choices:[item, ...f.choices]});
        }
      }
    }
    const uniq = new Map();
    for (const p of allPaths){
      const pk = Math.round(p.val*100)+'_'+p.negCost;
      const existing = uniq.get(pk);
      if (!existing || p.rawTotal > existing.rawTotal) uniq.set(pk, p);
    }
    allPaths = Array.from(uniq.values());
    allPaths.sort((a,b)=> b.val!==a.val ? b.val-a.val : (b.negCost!==a.negCost ? b.negCost-a.negCost : b.rawTotal-a.rawTotal));
    const bestK = allPaths.slice(0, K);
    memo.set(key, bestK);
    return bestK;
  }

  const partsBuilds = dp(0, maxPts);

  // Per-stat ceiling: the best a single build could add for each stat if every
  // slot picked its single-best item for THAT stat alone. This is an upper
  // bound (not always jointly achievable in one build, since e.g. a tarmac-max
  // spring and a dirt-max spring are the same slot) - used only to normalize
  // "how close to maxed" per stat in the bars, never for ranking.
  let ceilSpd=0, ceilAccel=0, ceilBrake=0, ceilHandl=0, ceilTar=0, ceilDir=0, ceilSafety=0;
  EXCLUSIVE_SLOTS.forEach(group=>{
    let sSpd=0,sAccel=0,sBrake=0,sHandl=0,sTar=0,sDir=0,sSafety=0;
    group.forEach(p=>{
      if((p.spd||0)>sSpd) sSpd=p.spd||0;
      if((p.accel||0)>sAccel) sAccel=p.accel||0;
      if((p.braking||0)>sBrake) sBrake=p.braking||0;
      if((p.handl||0)>sHandl) sHandl=p.handl||0;
      if((p.tar||0)>sTar) sTar=p.tar||0;
      if((p.dir||0)>sDir) sDir=p.dir||0;
      if((p.safety||0)>sSafety) sSafety=p.safety||0;
    });
    ceilSpd+=sSpd; ceilAccel+=sAccel; ceilBrake+=sBrake; ceilHandl+=sHandl; ceilTar+=sTar; ceilDir+=sDir; ceilSafety+=sSafety;
  });

  let combined = [];
  candidateCars.forEach(car=>{
    const carBaseWeighted = (car.spd*weights.spd)+(car.accel*weights.accel)+(car.braking*weights.brake)+(car.handl*weights.handl)+(car.tarmac*weights.tarmac)+(car.dirt*weights.dirt)+(car.safety*weights.safety);

    // Realistic per-build ceiling for "Build Match %": the true best possible
    // weighted score achievable for THIS car within the SAME point budget -
    // i.e. rank-1's own value is the actual ceiling when unconstrained further,
    // so we compare each candidate to the best build actually found for that
    // car rather than an unreachable sum-of-per-stat maxima.
    combined.push({car, partsBuilds});
  });

  // First pass: compute raw builds and find each car's own best achievable score
  // (this becomes the fair 100% reference for that car).
  const perCarBest = new Map();
  candidateCars.forEach(car=>{
    const carBaseWeighted = (car.spd*weights.spd)+(car.accel*weights.accel)+(car.braking*weights.brake)+(car.handl*weights.handl)+(car.tarmac*weights.tarmac)+(car.dirt*weights.dirt)+(car.safety*weights.safety);
    let best = -Infinity;
    partsBuilds.forEach(b=>{ const s = carBaseWeighted+b.val; if (s>best) best = s; });
    perCarBest.set(car.id, best);
  });

  let results = [];
  candidateCars.forEach(car=>{
    const carBaseWeighted = (car.spd*weights.spd)+(car.accel*weights.accel)+(car.braking*weights.brake)+(car.handl*weights.handl)+(car.tarmac*weights.tarmac)+(car.dirt*weights.dirt)+(car.safety*weights.safety);
    const carCeilSpd=car.spd+ceilSpd, carCeilAccel=car.accel+ceilAccel, carCeilBrake=car.braking+ceilBrake,
          carCeilHandl=car.handl+ceilHandl, carCeilTar=Math.max(car.tarmac, car.tarmac+ceilTar), carCeilDir=Math.max(car.dirt, car.dirt+ceilDir), carCeilSafety=car.safety+ceilSafety;

    partsBuilds.forEach(build=>{
      const pSpd = build.choices.reduce((s,c)=>s+c.spd,0);
      const pAccel = build.choices.reduce((s,c)=>s+c.accel,0);
      const pBrake = build.choices.reduce((s,c)=>s+c.braking,0);
      const pHandl = build.choices.reduce((s,c)=>s+c.handl,0);
      const pTar = build.choices.reduce((s,c)=>s+c.tar,0);
      const pDir = build.choices.reduce((s,c)=>s+c.dir,0);
      const pSafety = build.choices.reduce((s,c)=>s+c.safety,0);

      const finalSpd=car.spd+pSpd, finalAccel=car.accel+pAccel, finalBrake=car.braking+pBrake, finalHandl=car.handl+pHandl,
            finalTar=car.tarmac+pTar, finalDir=car.dirt+pDir, finalSafety=car.safety+pSafety;

      const totalPowerScore = finalSpd+finalAccel+finalBrake+finalHandl+Math.max(0,finalTar)+Math.max(0,finalDir)+finalSafety;
      const sortScore = carBaseWeighted+build.val;
      const carBest = perCarBest.get(car.id);
      // Build Match % now compares against what's actually achievable for this
      // car+budget combo (rank 1 for that car = 100%), fixing the old bug where
      // the ceiling summed mutually-exclusive per-stat maxima that no single
      // build could ever reach together, making every match % artificially low
      // and not comparable between cars.
      const matchPct = carBest > 0 ? Math.min(100, (sortScore/carBest)*100) : 100;

      results.push({
        car, sortScore, powerScore: totalPowerScore, matchPct, rawTotal: build.rawTotal,
        finalSpd, finalAccel, finalBrake, finalHandl, finalTar, finalDir, finalSafety,
        ceilings: {spd:carCeilSpd, accel:carCeilAccel, brake:carCeilBrake, handl:carCeilHandl, tar:carCeilTar, dir:carCeilDir, safety:carCeilSafety},
        negCost: build.negCost, choices: build.choices, ptsUsed: build.choices.reduce((s,c)=>s+c.pts,0)
      });
    });
  });

  const uniq = new Map();
  results.forEach(item=>{
    const pk = item.car.id+'_'+Math.round(item.sortScore*100)+'_'+item.negCost;
    const existing = uniq.get(pk);
    if (!existing || item.rawTotal > existing.rawTotal) uniq.set(pk, item);
  });
  let finalSorted = Array.from(uniq.values());
  finalSorted.sort((a,b)=> b.sortScore!==a.sortScore ? b.sortScore-a.sortScore : (b.negCost!==a.negCost ? b.negCost-a.negCost : b.rawTotal-a.rawTotal));
  return finalSorted;
}

// ---------- Persistence (last config, so reloading doesn't lose your setup) ----------
const STORAGE_KEY = 'racing-sim-last-config';
function saveConfig(){
  try{
    const cfg = {
      cls: classSelect.value, car: carSelect.value,
      weights: sliders.reduce((o,id)=>{o[id]=document.getElementById(`w-${id}`).value; return o;},{}),
      pts: document.getElementById('pts-input').value
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    const ind = document.getElementById('save-indicator');
    ind.textContent = 'saved';
    clearTimeout(saveConfig._t);
    saveConfig._t = setTimeout(()=>{ ind.textContent=''; }, 1200);
  }catch(e){ /* storage unavailable - fail silently, not critical */ }
}
function loadConfig(){
  try{
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const cfg = JSON.parse(raw);
    if (cfg.cls) classSelect.value = cfg.cls;
    populateCars(cfg.car);
    if (cfg.weights) sliders.forEach(id=>{
      if (cfg.weights[id]!==undefined){
        document.getElementById(`w-${id}`).value = cfg.weights[id];
        document.getElementById(`val-${id}`).textContent = `${cfg.weights[id]}%`;
      }
    });
    if (cfg.pts) document.getElementById('pts-input').value = cfg.pts;
  }catch(e){ /* ignore corrupt/missing config */ }
}
loadConfig();

// ---------- Live points-preview (before running full simulate) ----------
let previewTimer = null;
function schedulePreview(){
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 250);
}
function updatePreview(){
  const maxPts = parseInt(document.getElementById('pts-input').value, 10);
  if (isNaN(maxPts) || maxPts < 1) { document.getElementById('pts-preview').style.display='none'; return; }
  const weights = getWeights();
  const totalWeight = sliders.reduce((s,id)=>s+weights[id==='brake'?'brake':id==='tarmac'?'tarmac':id],0);
  if (Object.values(weights).every(w=>w===0)) { document.getElementById('pts-preview').style.display='none'; return; }

  const carChoice = carSelect.value;
  const selectedClass = classSelect.value;
  let candidateCars = carChoice === "ANY"
    ? (selectedClass==="ALL" ? CARS_DATABASE : CARS_DATABASE.filter(c=>c.cls===selectedClass))
    : CARS_DATABASE.filter(c=>c.id===carChoice);
  if (!candidateCars.length) { document.getElementById('pts-preview').style.display='none'; return; }

  const top = runSolver(maxPts, candidateCars, weights, 6);
  if (!top.length) { document.getElementById('pts-preview').style.display='none'; return; }
  const best = top[0];
  document.getElementById('pts-preview').style.display='block';
  document.getElementById('pts-preview-text').textContent = `${best.ptsUsed} / ${maxPts} pts`;
  document.getElementById('pts-preview-fill').style.width = Math.min(100, (best.ptsUsed/maxPts)*100)+'%';
}
document.getElementById('pts-input').addEventListener('input', ()=>{ schedulePreview(); saveConfig(); });
carSelect.addEventListener('change', ()=>{ schedulePreview(); saveConfig(); });
classSelect.addEventListener('change', saveConfig);
sliders.forEach(id=> document.getElementById(`w-${id}`).addEventListener('change', saveConfig));

// ---------- Compare selection ----------
const compareSet = new Map(); // key -> build snapshot
function updateCompareBar(){
  const bar = document.getElementById('compare-bar');
  const count = compareSet.size;
  document.getElementById('compare-count').textContent = count;
  bar.classList.toggle('active', count > 0);
  document.getElementById('compare-go-btn').disabled = count < 2;
}
document.getElementById('compare-clear-btn').addEventListener('click', ()=>{
  compareSet.clear();
  document.querySelectorAll('.cmp-check input').forEach(cb=>cb.checked=false);
  document.querySelectorAll('.build-card').forEach(c=>c.classList.remove('selected'));
  document.getElementById('compare-output').innerHTML = '';
  updateCompareBar();
});
document.getElementById('compare-go-btn').addEventListener('click', renderCompareTable);

function renderCompareTable(){
  const builds = Array.from(compareSet.values());
  if (builds.length < 2) return;
  const rows = [
    ['Car', b=>b.car.name],
    ['Cost', b=>'$'+(-b.negCost).toLocaleString()],
    ['Points', b=>`${b.ptsUsed}`],
    ['Speed', b=>b.finalSpd],
    ['Accel', b=>b.finalAccel],
    ['Brake', b=>b.finalBrake],
    ['Handling', b=>b.finalHandl],
    ['Tarmac', b=>b.finalTar],
    ['Dirt', b=>b.finalDir],
    ['Safety', b=>b.finalSafety],
    ['Match %', b=>b.matchPct.toFixed(1)+'%']
  ];
  let html = '<div class="compare-table-wrap"><table class="compare-table"><thead><tr><th>Metric</th>';
  builds.forEach((b,i)=> html += `<th>Build ${i+1}</th>`);
  html += '</tr></thead><tbody>';
  rows.forEach(([label, fn])=>{
    html += `<tr><td>${label}</td>`;
    const vals = builds.map(fn);
    vals.forEach(v=> html += `<td>${v}</td>`);
    html += '</tr>';
  });
  html += '</tbody></table></div>';
  document.getElementById('compare-output').innerHTML = html;
  document.getElementById('compare-output').scrollIntoView({behavior:'smooth', block:'start'});
}

// ---------- Rendering ----------
function toggleList(id){
  const el = document.getElementById(id);
  const btn = document.getElementById(`btn-${id}`);
  const showing = el.style.display === 'block';
  el.style.display = showing ? 'none' : 'block';
  btn.textContent = showing ? 'View Parts Breakdown' : 'Hide Parts Breakdown';
}
window.toggleList = toggleList;

function barScale(val, ceiling){
  if (ceiling <= 0) return val > 0 ? 100 : 0;
  return Math.min((Math.max(0, val)/ceiling)*100, 100);
}

document.getElementById('calc-btn').addEventListener('click', ()=>{
  const btn = document.getElementById('calc-btn');
  btn.disabled = true;
  btn.textContent = "Simulating Permutations...";

  setTimeout(()=>{
    const maxPts = parseInt(document.getElementById('pts-input').value, 10);
    const carChoice = carSelect.value;
    const selectedClass = classSelect.value;

    if (isNaN(maxPts) || maxPts < 1){
      alert("Please enter valid points.");
      btn.disabled = false; btn.textContent = "Simulate Best Builds";
      return;
    }

    const weights = getWeights();
    let candidateCars = carChoice === "ANY"
      ? (selectedClass==="ALL" ? CARS_DATABASE : CARS_DATABASE.filter(c=>c.cls===selectedClass))
      : CARS_DATABASE.filter(c=>c.id===carChoice);

    const finalSorted = runSolver(maxPts, candidateCars, weights, 40);
    const top10 = finalSorted.slice(0, 10);

    document.getElementById('results-panel').style.display = 'block';
    const container = document.getElementById('builds-container');
    container.innerHTML = "";
    compareSet.clear();
    document.getElementById('compare-output').innerHTML = '';
    updateCompareBar();

    const totalWeight = Object.values(weights).reduce((a,b)=>a+b,0);
    document.getElementById('results-meta').textContent = candidateCars.length===1
      ? `${candidateCars[0].name} \u00b7 ${maxPts} pts budget`
      : `${candidateCars.length} cars considered \u00b7 ${maxPts} pts budget`;

    if (totalWeight === 0){
      container.innerHTML = `<div class="empty-state">Every stat priority is at 0%, so there's nothing to rank builds by \u2014 results default to the cheapest no-upgrade option. Raise at least one slider above 0% for a real recommendation.</div>`;
    }
    if (!top10.length){
      container.innerHTML += `<div class="empty-state">No cars or builds match the current filters. Try widening the class filter or raising the points budget.</div>`;
      btn.disabled = false; btn.textContent = "Simulate Best Builds";
      return;
    }

    top10.forEach((build, index)=>{
      const totalCost = -build.negCost;
      const ptsUsed = build.ptsUsed;
      const unusedPts = maxPts - ptsUsed;

      let grouped = {};
      CATEGORY_ORDER.forEach(c=> grouped[c]=[]);
      build.choices.forEach(c=>{
        if (c.name !== "None"){
          const macro = UI_CATEGORIES[c.slot] || "Other";
          if (grouped[macro]) grouped[macro].push(c);
        }
      });

      let partsHtml = "";
      let anyParts = false;
      CATEGORY_ORDER.forEach(cat=>{
        if (grouped[cat] && grouped[cat].length){
          anyParts = true;
          const catCost = grouped[cat].reduce((s,i)=>s+i.cost,0);
          partsHtml += `<div class="cat-header"><span>${cat}</span><span>$${catCost.toLocaleString()}</span></div>`;
          grouped[cat].forEach(item=>{
            const statBits = [];
            if(item.spd) statBits.push(`Spd ${item.spd>0?'+':''}${item.spd}`);
            if(item.accel) statBits.push(`Acc ${item.accel>0?'+':''}${item.accel}`);
            if(item.braking) statBits.push(`Brk ${item.braking>0?'+':''}${item.braking}`);
            if(item.handl) statBits.push(`Hdl ${item.handl>0?'+':''}${item.handl}`);
            if(item.tar) statBits.push(`Tar ${item.tar>0?'+':''}${item.tar}`);
            if(item.dir) statBits.push(`Dirt ${item.dir>0?'+':''}${item.dir}`);
            if(item.safety) statBits.push(`Saf ${item.safety>0?'+':''}${item.safety}`);
            partsHtml += `<div class="part-item"><div class="part-name">${item.name}<span class="part-sub">${item.pts} pts \u00b7 ${statBits.join(', ')||'no stat change'}</span></div><div class="part-cost">$${item.cost.toLocaleString()}</div></div>`;
          });
        }
      });
      if (!anyParts) partsHtml = `<div class="part-item"><div class="part-name" style="color:var(--text-muted);">No parts fitted \u2014 stock car only.</div></div>`;

      const rankStr = index===0 ? `\ud83c\udfc6 Rank 1 <span>(Absolute Best)</span>` : `# Rank ${index+1}`;
      const buildKey = `${build.car.id}_${index}_${build.negCost}`;

      const card = document.createElement('div');
      card.className = 'build-card';
      card.innerHTML = `
        <div class="build-header">
          <div class="build-rank">${rankStr}</div>
          <div class="header-right">
            <label class="cmp-check"><input type="checkbox" data-key="${buildKey}"> Compare</label>
            <div class="car-badge">\ud83d\ude97 ${build.car.name} [Class ${build.car.cls}]</div>
          </div>
        </div>
        <div class="build-summary">
          <div class="metrics">
            <div class="metric"><div class="metric-title">Cost</div><div class="metric-val cost-text">$${totalCost.toLocaleString()}</div></div>
            <div class="metric"><div class="metric-title">Points Spent</div><div class="metric-val" style="color:var(--text-main);">${ptsUsed} / ${maxPts}</div></div>
            <div class="metric"><div class="metric-title">Build Match</div><div class="metric-val" style="color:var(--accent);" title="How close this build's weighted score is to the best possible build for this car within the same point budget">${build.matchPct.toFixed(1)}%</div></div>
          </div>
          <div class="unused-pts">${unusedPts>0 ? `<b>${unusedPts}</b> racing points left unspent in this build (no remaining upgrade fit the budget or your priorities)` : 'All available points allocated.'}</div>
          <div class="stats-grid">
            ${statBar('SPD', build.finalSpd, build.ceilings.spd, '#ef5350', weights.spd)}
            ${statBar('ACCEL', build.finalAccel, build.ceilings.accel, '#ab47bc', weights.accel)}
            ${statBar('BRAKE', build.finalBrake, build.ceilings.brake, '#ffa726', weights.brake)}
            ${statBar('HANDL', build.finalHandl, build.ceilings.handl, '#42a5f5', weights.handl)}
            ${statBar('DIRT', build.finalDir, build.ceilings.dir, '#8d6e63', weights.dirt)}
            ${statBar('TARMAC', build.finalTar, build.ceilings.tar, '#78909c', weights.tarmac)}
            <div class="stat-item" style="grid-column:span 2;">
              <span class="stat-name">SAFETY</span>
              <div class="stat-bar-track"><div class="stat-bar-fill" style="width:${barScale(build.finalSafety, build.ceilings.safety)}%;background:#66bb6a;">${build.finalSafety} / ${build.ceilings.safety}</div>${weights.safety>0?'<div class="weight-tag">weighted</div>':''}</div>
            </div>
          </div>
          <button class="toggle-parts" id="btn-list-${index}" onclick="toggleList('list-${index}')">View Parts Breakdown (${build.choices.filter(c=>c.name!=='None').length} parts fitted)</button>
          <div class="parts-list" id="list-${index}">${partsHtml}</div>
        </div>`;
      container.appendChild(card);

      const checkbox = card.querySelector('.cmp-check input');
      checkbox.addEventListener('change', ()=>{
        if (checkbox.checked){
          compareSet.set(buildKey, build);
          card.classList.add('selected');
        } else {
          compareSet.delete(buildKey);
          card.classList.remove('selected');
        }
        updateCompareBar();
      });
    });

    btn.disabled = false;
    btn.textContent = "Simulate Best Builds";
    document.getElementById('results-panel').scrollIntoView({behavior:'smooth'});
    saveConfig();
  }, 30);
});

function statBar(label, val, ceiling, color, weight){
  return `<div class="stat-item">
    <span class="stat-name">${label}</span>
    <div class="stat-bar-track"><div class="stat-bar-fill" style="width:${barScale(val,ceiling)}%;background:${color};">${val} / ${ceiling}</div>${weight>0?'<div class="weight-tag"></div>':''}</div>
  </div>`;
}

schedulePreview();
})();
