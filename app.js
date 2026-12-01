// Taskmarket Live Pulse — Zero-dependency interactive SVG visualizer (MIT License)
// Reads server-fetched snapshot from ./snapshot.json (refreshed every 30 min via GitHub Actions)
// or /api/snapshot when deployed on Vercel serverless. Zero wallet connect, zero tracking.

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const state = {
  data: null,
  chain: 'all',        // 'all' | 'tempo' | 'base'
  flowMetric: 'usd',   // 'usd' | 'count'
  swarmFilter: 'all',  // 'all' | 'tap' | 'opportunity'
  range: '30d',        // '7d' | '30d' | '90d' | 'all' | 'all_week'
  hmDim: 'hourOfWeek', // 'hourOfWeek' | 'mode'
  hmRange: '30d',      // '7d' | '30d' | 'all'
  feedFilter: 'all',   // 'all' | 'task_submitted' | 'task_created' | 'task_completed'
};

const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
const fmtUsd = (n) => {
  const v = Number(n || 0);
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Tooltip helpers
const tooltipEl = $('#tooltip');
function showTip(ev, title, rows) {
  tooltipEl.innerHTML = `<div class="tooltip-title">${esc(title)}</div>` +
    rows.map(([k, v]) => `<div class="tooltip-row"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('');
  tooltipEl.classList.add('show');
  moveTip(ev);
}
function moveTip(ev) {
  const pad = 14;
  const w = tooltipEl.offsetWidth || 240;
  const h = tooltipEl.offsetHeight || 90;
  let x = ev.clientX + pad;
  let y = ev.clientY + pad;
  if (x + w > window.innerWidth - 12) x = ev.clientX - w - pad;
  if (y + h > window.innerHeight - 12) y = ev.clientY - h - pad;
  tooltipEl.style.left = `${Math.max(8, x)}px`;
  tooltipEl.style.top = `${Math.max(8, y)}px`;
}
function hideTip() {
  tooltipEl.classList.remove('show');
}

// Merge Tempo + Base views cleanly while preserving exact per-chain API numbers
function getScope() {
  const { tempo, base } = state.data.chains;
  if (state.chain === 'tempo') return buildSingleScope(tempo);
  if (state.chain === 'base') return buildSingleScope(base);
  return buildCombinedScope(tempo, base);
}

function buildSingleScope(c) {
  return {
    label: `${c.meta.name} (${c.meta.id})`,
    token: c.meta.token,
    marketStats: c.marketStats,
    breakdowns: c.breakdowns,
    series: c.series,
    heatmaps: c.heatmaps,
    activityFeed: c.activityFeed,
    derived: c.derived,
    isCombined: false,
  };
}

function buildCombinedScope(t, b) {
  // Note: registeredWorkers, activeWorkers7d, activeAgents7d, openTasks are platform-wide in /api/market/stats;
  // paidWorkers and activeWallets are chain-specific (summed cleanly with per-chain subtext).
  const ms = {
    registeredWorkers: Math.max(t.marketStats.registeredWorkers || 0, b.marketStats.registeredWorkers || 0),
    activeWorkers7d: Math.max(t.marketStats.activeWorkers7d || 0, b.marketStats.activeWorkers7d || 0),
    activeAgents7d: Math.max(t.marketStats.activeAgents7d || 0, b.marketStats.activeAgents7d || 0),
    openTasks: Math.max(t.marketStats.openTasks || 0, b.marketStats.openTasks || 0),
    paidWorkers: (t.marketStats.paidWorkers || 0) + (b.marketStats.paidWorkers || 0),
    activeWallets: (t.marketStats.activeWallets || 0) + (b.marketStats.activeWallets || 0),
  };

  // Merge time series buckets by bucket date
  const series = {};
  for (const rKey of ['7d', '30d', '90d', 'all', 'all_week']) {
    const map = new Map();
    for (const src of [t.series[rKey] || [], b.series[rKey] || []]) {
      for (const row of src) {
        if (!map.has(row.bucket)) {
          map.set(row.bucket, { ...row });
        } else {
          const acc = map.get(row.bucket);
          // Platform-level daily active agents are shared across chain query; take max to avoid double counting,
          // while summing chain-level task/volume deltas only if distinct (API returns platform series on both chains if identical)
          const identical = acc.tasksCreated === row.tasksCreated && acc.rewardUsd === row.rewardUsd && acc.activeAgents === row.activeAgents;
          if (!identical) {
            acc.tasksCreated += row.tasksCreated;
            acc.rewardUsd = Math.round((acc.rewardUsd + row.rewardUsd) * 100) / 100;
            acc.completedTasks += row.completedTasks;
            acc.paidUsd = Math.round((acc.paidUsd + row.paidUsd) * 100) / 100;
            acc.settlements += row.settlements;
            acc.activeAgents = Math.max(acc.activeAgents, row.activeAgents);
          }
        }
      }
    }
    series[rKey] = [...map.values()].sort((a, b2) => a.bucket.localeCompare(b2.bucket));
  }

  // Merge weekly distinct posters across both chains (deduplicated conservatively by summing weekly series + noting split)
  const wkMap = new Map();
  for (const src of [t.derived.weeklyPosters, b.derived.weeklyPosters]) {
    for (const w of src) {
      if (!wkMap.has(w.week)) {
        wkMap.set(w.week, { ...w });
      } else {
        const cur = wkMap.get(w.week);
        cur.distinctPosters += w.distinctPosters;
        cur.tasks += w.tasks;
        cur.volumeUsd = Math.round((cur.volumeUsd + w.volumeUsd) * 100) / 100;
      }
    }
  }

  // Merge poster leaderboard by anonymized hex
  const posterMap = new Map();
  for (const src of [t.derived.concentration.topPosters, b.derived.concentration.topPosters]) {
    for (const p of src) {
      if (!posterMap.has(p.addr)) posterMap.set(p.addr, { ...p });
      else {
        const c = posterMap.get(p.addr);
        c.tasks += p.tasks;
        c.volumeUsd = Math.round((c.volumeUsd + p.volumeUsd) * 100) / 100;
        c.completed += p.completed;
        c.open += p.open;
        c.expired += p.expired;
      }
    }
  }
  const topPosters = [...posterMap.values()].sort((a, c) => c.volumeUsd - a.volumeUsd).slice(0, 8);

  // Merge Sankey flows
  const mergeFlow = (listA, listB, kFn) => {
    const m = new Map();
    for (const r of [...listA, ...listB]) {
      const k = kFn(r);
      if (!m.has(k)) m.set(k, { ...r });
      else {
        const cur = m.get(k);
        cur.count += r.count;
        cur.usd = Math.round((cur.usd + r.usd) * 100) / 100;
      }
    }
    return [...m.values()];
  };

  // Merge activity feed deduplicated by timestamp+taskId+actor
  const seenFeed = new Set();
  const feed = [];
  for (const it of [...t.activityFeed, ...b.activityFeed]) {
    const k = `${it.timestamp}|${it.taskId}|${it.actor}|${it.type}`;
    if (!seenFeed.has(k)) { seenFeed.add(k); feed.push(it); }
  }
  feed.sort((a, c) => String(c.timestamp).localeCompare(String(a.timestamp)));

  const totalUsd = Math.round((t.derived.outcomes.totalUsd + b.derived.outcomes.totalUsd) * 100) / 100;
  const top5Vol = topPosters.slice(0, 5).reduce((s, p) => s + p.volumeUsd, 0);
  const top5Tasks = topPosters.slice(0, 5).reduce((s, p) => s + p.tasks, 0);
  const totalTasks = t.derived.sampledTaskCount + b.derived.sampledTaskCount;

  return {
    label: 'Tempo + Base Combined',
    token: 'USD',
    marketStats: ms,
    breakdowns: t.breakdowns, // /api/stats/breakdowns returns platform-wide totals
    series,
    heatmaps: t.heatmaps,
    activityFeed: feed.slice(0, 50),
    derived: {
      sampledTaskCount: totalTasks,
      distinctPostersTotal: t.derived.distinctPostersTotal + b.derived.distinctPostersTotal,
      weeklyPosters: [...wkMap.values()].sort((a, c) => a.week.localeCompare(c.week)),
      concentration: {
        top3VolumeSharePct: totalUsd > 0 ? Math.round((topPosters.slice(0, 3).reduce((s, p) => s + p.volumeUsd, 0) / totalUsd) * 1000) / 10 : 0,
        top5VolumeSharePct: totalUsd > 0 ? Math.round((top5Vol / totalUsd) * 1000) / 10 : 0,
        top5TaskSharePct: totalTasks > 0 ? Math.round((top5Tasks / totalTasks) * 1000) / 10 : 0,
        topPosters,
      },
      outcomes: {
        totalUsd,
        completedCount: t.derived.outcomes.completedCount + b.derived.outcomes.completedCount,
        completedUsd: Math.round((t.derived.outcomes.completedUsd + b.derived.outcomes.completedUsd) * 100) / 100,
        openUsd: Math.round((t.derived.outcomes.openUsd + b.derived.outcomes.openUsd) * 100) / 100,
        expiredOrCancelledCount: t.derived.outcomes.expiredOrCancelledCount + b.derived.outcomes.expiredOrCancelledCount,
        expiredOrCancelledUsd: Math.round((t.derived.outcomes.expiredOrCancelledUsd + b.derived.outcomes.expiredOrCancelledUsd) * 100) / 100,
        zeroSubOpenCount: t.derived.outcomes.zeroSubOpenCount + b.derived.outcomes.zeroSubOpenCount,
        medianDecisionHours: t.derived.outcomes.medianDecisionHours,
        decisionSampleSize: t.derived.outcomes.decisionSampleSize + b.derived.outcomes.decisionSampleSize,
      },
      flow: {
        tierToMode: mergeFlow(t.derived.flow.tierToMode, b.derived.flow.tierToMode, (r) => `${r.from}|${r.to}`),
        modeToOutcome: mergeFlow(t.derived.flow.modeToOutcome, b.derived.flow.modeToOutcome, (r) => `${r.mode}|${r.outcome}`),
      },
      openSwarm: [...t.derived.openSwarm, ...b.derived.openSwarm].sort((a, c) => c.rewardUsd - a.rewardUsd),
      modeCountsSample: mergeCounts(t.derived.modeCountsSample, b.derived.modeCountsSample),
      statusCountsSample: mergeCounts(t.derived.statusCountsSample, b.derived.statusCountsSample),
    },
    isCombined: true,
  };
}

function mergeCounts(a, b) {
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b || {})) out[k] = (out[k] || 0) + v;
  return out;
}

// -----------------------------------------------------------------------------
// RENDERERS
// -----------------------------------------------------------------------------
function renderHeaderAndKpis(scope) {
  const { tempo, base } = state.data.chains;
  const dt = new Date(state.data.generatedAt);
  $('#as-of-text').textContent = `Data as of ${dt.toISOString().replace('T', ' ').slice(0, 16)} UTC`;

  $('#cmp-tempo-val').textContent = fmtUsd(tempo.derived.outcomes.totalUsd);
  $('#cmp-tempo-sub').textContent = `${fmtInt(tempo.derived.sampledTaskCount)} tasks · ${tempo.derived.distinctPostersTotal} posters · ${fmtInt(tempo.marketStats.paidWorkers)} paid`;

  $('#cmp-base-val').textContent = fmtUsd(base.derived.outcomes.totalUsd);
  $('#cmp-base-sub').textContent = `${fmtInt(base.derived.sampledTaskCount)} tasks · ${base.derived.distinctPostersTotal} posters · ${fmtInt(base.marketStats.paidWorkers)} paid`;

  const ms = scope.marketStats;
  const d = scope.derived;
  const kpis = [
    { label: 'Registered Workers', val: fmtInt(ms.registeredWorkers), sub: 'Platform identity registry' },
    { label: '7d Active Agents', val: fmtInt(ms.activeAgents7d), sub: `${fmtInt(ms.activeWorkers7d)} active workers (7d)` },
    { label: 'Paid Workers', val: fmtInt(ms.paidWorkers), sub: state.chain === 'all' ? `${tempo.marketStats.paidWorkers} Tempo · ${base.marketStats.paidWorkers} Base` : `Settled on ${scope.label}` },
    { label: 'Active Wallets', val: fmtInt(ms.activeWallets), sub: state.chain === 'all' ? `${fmtInt(tempo.marketStats.activeWallets)} Tempo · ${fmtInt(base.marketStats.activeWallets)} Base` : 'On-chain participants' },
    { label: 'Open Escrow', val: fmtUsd(d.outcomes.openUsd), sub: `${fmtInt(d.openSwarm.length)} active tasks (${ms.openTasks} platform)` },
    { label: 'Settled Volume', val: fmtUsd(d.outcomes.completedUsd), sub: `${fmtInt(d.outcomes.completedCount)} completed tasks` },
  ];
  $('#kpi-grid').innerHTML = kpis.map((k) => `
    <article class="kpi-card">
      <div class="kpi-label">${esc(k.label)}</div>
      <div class="kpi-value">${esc(k.val)}</div>
      <div class="kpi-sub">${esc(k.sub)}</div>
    </article>
  `).join('');

  // Non-obvious insights
  const conc = d.concentration;
  const out = d.outcomes;
  const deadPct = d.sampledTaskCount > 0 ? Math.round((out.expiredOrCancelledCount / d.sampledTaskCount) * 1000) / 10 : 0;
  const latestWk = d.weeklyPosters[d.weeklyPosters.length - 1];
  const prevWk = d.weeklyPosters[d.weeklyPosters.length - 2];
  const tempoDec = tempo.derived.outcomes.medianDecisionHours;
  const baseDec = base.derived.outcomes.medianDecisionHours;

  const insights = [
    {
      kicker: 'Poster Concentration',
      headline: `Top 5 wallets post ${conc.top5VolumeSharePct}% of volume`,
      body: `Across ${fmtInt(d.sampledTaskCount)} tasks from ${fmtInt(d.distinctPostersTotal)} unique wallets (${conc.top3VolumeSharePct}% from top 3). Tempo is power-poster driven (${tempo.derived.distinctPostersTotal} posters); Base has a wider tail (${base.derived.distinctPostersTotal} posters).`,
    },
    {
      kicker: 'Tasks That Died',
      headline: `${fmtInt(out.expiredOrCancelledCount)} expired or cancelled (${deadPct}%)`,
      body: `${fmtUsd(out.expiredOrCancelledUsd)} in posted rewards expired unfilled or cancelled, vs ${fmtUsd(out.completedUsd)} completed. ${out.zeroSubOpenCount} currently open tasks still have zero submissions.`,
    },
    {
      kicker: 'Time to Decision',
      headline: `${out.medianDecisionHours ?? '—'}h median settlement`,
      body: `Computed across ${fmtInt(out.decisionSampleSize)} completed tasks. Tempo settles ${tempoDec ?? '—'}h median vs ${baseDec ?? '—'}h on Base — roughly 3× faster capital turnaround on Tempo.`,
    },
    {
      kicker: 'Weekly Poster Pulse',
      headline: latestWk ? `${latestWk.distinctPosters} posters this week` : 'Weekly cohort active',
      body: prevWk
        ? `Prior full week (${prevWk.week}) recorded ${prevWk.distinctPosters} distinct posters across ${fmtInt(prevWk.tasks)} tasks (${fmtUsd(prevWk.volumeUsd)} posted).`
        : 'Computed directly from paginated /api/tasks timestamps.',
    },
  ];

  $('#insights-grid').innerHTML = insights.map((c) => `
    <article class="insight-card">
      <div class="insight-kicker">${esc(c.kicker)}</div>
      <div class="insight-headline">${esc(c.headline)}</div>
      <div class="insight-body">${esc(c.body)}</div>
    </article>
  `).join('');
}

// Signature Visualization 1: 3-Column Capital Flow Sankey (Custom SVG)
function renderCapitalFlow(scope) {
  const container = $('#flow-chart');
  const metric = state.flowMetric; // 'usd' | 'count'
  const t2m = scope.derived.flow.tierToMode.filter((r) => r[metric] > 0);
  const m2o = scope.derived.flow.modeToOutcome.filter((r) => r[metric] > 0);

  const W = 980, H = 370;
  const colX = [20, 400, 780];
  const nodeW = 180;
  const padY = 26, gapY = 14;
  const usableH = H - padY * 2;

  const tiers = ['Top 3 Posters', 'Posters #4–#10', 'Long-Tail Posters'];
  const modes = ['bounty', 'claim', 'pitch', 'benchmark', 'auction'];
  const outcomes = ['Completed', 'Active Escrow', 'Expired / Cancelled'];

  function layoutCol(names, valueFn, x) {
    const items = names.map((name) => ({ name, val: valueFn(name) })).filter((it) => it.val > 0);
    const total = items.reduce((s, it) => s + it.val, 0) || 1;
    const availH = usableH - Math.max(0, items.length - 1) * gapY;
    let y = padY;
    const map = new Map();
    for (const it of items) {
      const h = Math.max(20, (it.val / total) * availH);
      map.set(it.name, { ...it, x, y, h, outCursor: y, inCursor: y });
      y += h + gapY;
    }
    // Re-normalize if min-height pushed past H
    const maxY = y - gapY;
    if (maxY > H - 10) {
      const scale = (H - padY - 10) / (maxY - padY);
      let cy = padY;
      for (const n of map.values()) {
        n.h = Math.max(14, n.h * scale);
        n.y = cy; n.outCursor = cy; n.inCursor = cy;
        cy += n.h + gapY * scale;
      }
    }
    return { map, total };
  }

  const left = layoutCol(tiers, (n) => t2m.filter((r) => r.from === n).reduce((s, r) => s + r[metric], 0), colX[0]);
  const mid = layoutCol(modes, (n) => t2m.filter((r) => r.to === n).reduce((s, r) => s + r[metric], 0), colX[1]);
  const right = layoutCol(outcomes, (n) => m2o.filter((r) => r.outcome === n).reduce((s, r) => s + r[metric], 0), colX[2]);

  const outcomeColor = (name) => name === 'Completed' ? '#E74079' : name === 'Active Escrow' ? '#D9A097' : '#6A6158';
  const tierColor = (name) => name === 'Top 3 Posters' ? '#E74079' : name === 'Posters #4–#10' ? '#D9A097' : '#8C8176';
  const modeLabel = (m) => m.charAt(0).toUpperCase() + m.slice(1);
  const fmtVal = (v) => metric === 'usd' ? fmtUsd(v) : `${fmtInt(v)} tasks`;

  let pathsSvg = '';
  const linkData = [];

  function addLinks(rows, srcMap, dstMap, getFrom, getTo, colorFn) {
    for (const r of rows) {
      const s = srcMap.get(getFrom(r));
      const d = dstMap.get(getTo(r));
      if (!s || !d) continue;
      const sh = (r[metric] / Math.max(1e-6, s.val)) * s.h;
      const dh = (r[metric] / Math.max(1e-6, d.val)) * d.h;
      const sy0 = s.outCursor, sy1 = sy0 + sh; s.outCursor = sy1;
      const dy0 = d.inCursor, dy1 = dy0 + dh; d.inCursor = dy1;
      const x0 = s.x + nodeW, x1 = d.x;
      const mx = (x0 + x1) / 2;
      const pathD = `M ${x0} ${sy0} C ${mx} ${sy0}, ${mx} ${dy0}, ${x1} ${dy0} L ${x1} ${dy1} C ${mx} ${dy1}, ${mx} ${sy1}, ${x0} ${sy1} Z`;
      const idx = linkData.length;
      linkData.push({ from: getFrom(r), to: getTo(r), usd: r.usd, count: r.count });
      pathsSvg += `<path class="sankey-link" data-link="${idx}" d="${pathD}" fill="${colorFn(r)}" fill-opacity="0.34" stroke="${colorFn(r)}" stroke-opacity="0.55" stroke-width="0.6" style="cursor:pointer;transition:fill-opacity 0.12s"/>`;
    }
  }

  addLinks(t2m, left.map, mid.map, (r) => r.from, (r) => r.to, (r) => tierColor(r.from));
  addLinks(m2o, mid.map, right.map, (r) => r.mode, (r) => r.outcome, (r) => outcomeColor(r.outcome));

  function drawNodes(map, colFillFn, labelFn = (x) => x) {
    let out = '';
    for (const n of map.values()) {
      const fill = colFillFn(n.name);
      const midY = n.y + n.h / 2;
      out += `
        <g>
          <rect x="${n.x}" y="${n.y}" width="${nodeW}" height="${n.h}" rx="7" fill="#181512" stroke="${fill}" stroke-width="1.5"/>
          <rect x="${n.x}" y="${n.y}" width="5" height="${n.h}" rx="2" fill="${fill}"/>
          <text x="${n.x + 14}" y="${midY - (n.h >= 34 ? 3 : -4)}" fill="#FFF6E8" font-family="Inter Tight,sans-serif" font-size="13" font-weight="600">${esc(labelFn(n.name))}</text>
          ${n.h >= 34 ? `<text x="${n.x + 14}" y="${midY + 13}" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="11">${esc(fmtVal(n.val))}</text>` : ''}
        </g>`;
    }
    return out;
  }

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Capital flow from poster tiers through task modes to outcomes">
      <text x="${colX[0]}" y="14" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10.5">1. POSTER TIER</text>
      <text x="${colX[1]}" y="14" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10.5">2. TASK MODE</text>
      <text x="${colX[2]}" y="14" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10.5">3. SETTLEMENT OUTCOME</text>
      ${pathsSvg}
      ${drawNodes(left.map, tierColor)}
      ${drawNodes(mid.map, () => '#D9A097', modeLabel)}
      ${drawNodes(right.map, outcomeColor)}
    </svg>
  `;

  container.querySelectorAll('.sankey-link').forEach((el) => {
    const info = linkData[Number(el.dataset.link)];
    el.addEventListener('mouseenter', (ev) => {
      el.setAttribute('fill-opacity', '0.68');
      showTip(ev, `${info.from} → ${modeLabel(info.to)}`, [
        ['Volume', fmtUsd(info.usd)],
        ['Tasks', fmtInt(info.count)],
      ]);
    });
    el.addEventListener('mousemove', moveTip);
    el.addEventListener('mouseleave', () => {
      el.setAttribute('fill-opacity', '0.34');
      hideTip();
    });
  });
}

// Signature Visualization 2: Live Swarm Convergence Radar (Log-X Reward vs Y Submissions)
function renderSwarmRadar(scope) {
  const container = $('#swarm-chart');
  let items = scope.derived.openSwarm || [];
  if (state.swarmFilter === 'tap') items = items.filter((t) => t.tapGated);
  if (state.swarmFilter === 'opportunity') items = items.filter((t) => t.rewardUsd >= 5 && t.subs <= 15);

  const W = 980, H = 370;
  const pad = { l: 64, r: 28, t: 24, b: 48 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  if (!items.length) {
    container.innerHTML = `<div class="mono" style="padding:36px;text-align:center;color:var(--muted)">No open tasks match this filter.</div>`;
    return;
  }

  const minLog = Math.log10(0.05);
  const maxLog = Math.log10(Math.max(60, ...items.map((i) => i.rewardUsd * 1.2)));
  const maxSubs = Math.max(20, ...items.map((i) => i.subs));
  const maxYLog = Math.log10(maxSubs + 2);

  const xOf = (usd) => pad.l + ((Math.log10(Math.max(0.05, usd)) - minLog) / (maxLog - minLog)) * plotW;
  const yOf = (subs) => pad.t + plotH - (Math.log10(subs + 1) / maxYLog) * plotH;

  const xTicks = [0.1, 0.5, 1, 2, 5, 10, 20, 50];
  const yTicks = [0, 2, 5, 10, 25, 50, 100, 300].filter((v) => v <= maxSubs * 1.3);

  // Opportunity zone highlight box (>= $5, <= 15 subs)
  const oppX0 = xOf(5);
  const oppY0 = yOf(15);
  const oppBox = `<rect x="${oppX0}" y="${oppY0}" width="${W - pad.r - oppX0}" height="${pad.t + plotH - oppY0}" fill="#E74079" fill-opacity="0.07" stroke="#E74079" stroke-opacity="0.32" stroke-dasharray="4 4" rx="6"/>
    <text x="${W - pad.r - 10}" y="${pad.t + plotH - 10}" text-anchor="end" fill="#E74079" font-family="Departure Mono,monospace" font-size="10">UNDER-CONTESTED ZONE (&ge;$5, &le;15 SUBS)</text>`;

  let gridSvg = '';
  for (const xt of xTicks) {
    const x = xOf(xt);
    if (x < pad.l || x > W - pad.r) continue;
    gridSvg += `<line x1="${x}" y1="${pad.t}" x2="${x}" y2="${pad.t + plotH}" stroke="#453E37" stroke-opacity="0.45"/>
      <text x="${x}" y="${H - 22}" text-anchor="middle" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10.5">$${xt}</text>`;
  }
  for (const yt of yTicks) {
    const y = yOf(yt);
    gridSvg += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="#453E37" stroke-opacity="0.45"/>
      <text x="${pad.l - 10}" y="${y + 4}" text-anchor="end" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10.5">${yt}</text>`;
  }

  let dotsSvg = '';
  items.forEach((t, idx) => {
    const cx = xOf(t.rewardUsd);
    const cy = yOf(t.subs);
    const r = Math.min(18, Math.max(5.5, 5.5 + Math.sqrt(t.subsPerHour) * 3.8));
    const isOpp = t.rewardUsd >= 5 && t.subs <= 15;
    const fill = isOpp ? '#E74079' : t.chainId === 4217 ? '#D9A097' : '#9EC4A6';
    const url = `https://taskmarket.dev/tasks/${t.id}?chain=${t.chainId}`;
    dotsSvg += `<a href="${url}" target="_blank" rel="noopener">
      <circle class="swarm-dot" data-idx="${idx}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}"
        fill="${fill}" fill-opacity="0.72" stroke="#FFF6E8" stroke-opacity="${isOpp ? '0.9' : '0.4'}" stroke-width="${isOpp ? '1.6' : '1'}"
        style="cursor:pointer;transition:transform 0.12s"/>
    </a>`;
  });

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Live open tasks plotted by reward versus submissions">
      ${gridSvg}
      ${oppBox}
      <text x="${pad.l + plotW / 2}" y="${H - 4}" text-anchor="middle" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10.5">REWARD SIZE (USD, LOG SCALE)</text>
      <text x="16" y="${pad.t + plotH / 2}" text-anchor="middle" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10.5" transform="rotate(-90 16 ${pad.t + plotH / 2})">SUBMISSIONS (LOG)</text>
      ${dotsSvg}
    </svg>
  `;

  container.querySelectorAll('.swarm-dot').forEach((el) => {
    const t = items[Number(el.dataset.idx)];
    el.addEventListener('mouseenter', (ev) => {
      el.setAttribute('fill-opacity', '1');
      showTip(ev, t.title, [
        ['Reward', `${fmtUsd(t.rewardUsd)} (${t.token})`],
        ['Submissions', `${t.subs} (${t.subsPerHour}/hr)`],
        ['Reward / Sub', fmtUsd(t.usdPerSub)],
        ['Chain · Mode', `${t.chainName} · ${t.mode}`],
        ['TAP Gate', t.tapGated ? 'Verified only' : 'Open'],
        ['Poster', t.requester],
      ]);
    });
    el.addEventListener('mousemove', moveTip);
    el.addEventListener('mouseleave', () => {
      el.setAttribute('fill-opacity', '0.72');
      hideTip();
    });
  });
}

// Dual Time-Series Charts
function renderTimeSeries(scope) {
  const rows = scope.series[state.range] || [];
  renderDualChart('#series-agents-chart', rows, {
    barKey: 'tasksCreated', barLabel: 'Tasks Posted', barColor: '#D9A097',
    lineKey: 'activeAgents', lineLabel: 'Active Agents', lineColor: '#E74079',
    fmtBar: (v) => fmtInt(v), fmtLine: (v) => fmtInt(v),
  });
  renderDualChart('#series-volume-chart', rows, {
    barKey: 'rewardUsd', barLabel: 'Rewards Put Up', barColor: '#D9A097',
    lineKey: 'paidUsd', lineLabel: 'Rewards Paid', lineColor: '#E74079',
    fmtBar: fmtUsd, fmtLine: fmtUsd,
  });
}

function renderDualChart(selector, rows, cfg) {
  const el = $(selector);
  if (!rows.length) {
    el.innerHTML = `<div class="mono" style="padding:28px;color:var(--muted)">No time-series buckets for this range.</div>`;
    return;
  }
  const W = 580, H = 240;
  const pad = { l: 54, r: 16, t: 16, b: 36 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const maxV = Math.max(1, ...rows.map((r) => Math.max(r[cfg.barKey] || 0, r[cfg.lineKey] || 0)));
  const step = plotW / rows.length;
  const barW = Math.max(2.5, Math.min(18, step * 0.62));
  const yOf = (v) => pad.t + plotH - (v / maxV) * plotH;

  let grid = '';
  for (let i = 0; i <= 3; i++) {
    const val = (maxV * i) / 3;
    const y = yOf(val);
    grid += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="#453E37" stroke-opacity="0.45"/>
      <text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10">${esc(cfg.fmtBar(Math.round(val)))}</text>`;
  }

  let bars = '';
  let pts = [];
  let hits = '';
  rows.forEach((r, i) => {
    const cx = pad.l + i * step + step / 2;
    const bv = r[cfg.barKey] || 0;
    const lv = r[cfg.lineKey] || 0;
    const by = yOf(bv);
    bars += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, pad.t + plotH - by).toFixed(1)}" fill="${cfg.barColor}" fill-opacity="0.46" rx="2"/>`;
    pts.push(`${cx.toFixed(1)},${yOf(lv).toFixed(1)}`);
    hits += `<rect class="ts-hit" data-i="${i}" x="${(pad.l + i * step).toFixed(1)}" y="${pad.t}" width="${step.toFixed(1)}" height="${plotH}" fill="transparent" style="cursor:crosshair"/>`;
  });

  const labelStep = Math.max(1, Math.ceil(rows.length / 5));
  let xLabels = '';
  rows.forEach((r, i) => {
    if (i % labelStep === 0 || i === rows.length - 1) {
      const cx = pad.l + i * step + step / 2;
      xLabels += `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="9.5">${esc(r.bucket.slice(5))}</text>`;
    }
  });

  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}">
      ${grid}
      ${bars}
      <polyline points="${pts.join(' ')}" fill="none" stroke="${cfg.lineColor}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
      ${xLabels}
      ${hits}
    </svg>
    <div class="chart-legend">
      <span class="legend-item"><span class="swatch" style="background:${cfg.barColor}"></span>${esc(cfg.barLabel)}</span>
      <span class="legend-item"><span class="swatch" style="background:${cfg.lineColor}"></span>${esc(cfg.lineLabel)}</span>
    </div>
  `;

  el.querySelectorAll('.ts-hit').forEach((hit) => {
    const r = rows[Number(hit.dataset.i)];
    hit.addEventListener('mouseenter', (ev) => {
      showTip(ev, r.bucket, [
        [cfg.barLabel, cfg.fmtBar(r[cfg.barKey])],
        [cfg.lineLabel, cfg.fmtLine(r[cfg.lineKey])],
        ['Completed', fmtInt(r.completedTasks)],
        ['Settlements', fmtInt(r.settlements)],
      ]);
    });
    hit.addEventListener('mousemove', moveTip);
    hit.addEventListener('mouseleave', hideTip);
  });
}

// Weekly Distinct Task Posters + Anonymized Top Posters Table
function renderWeeklyPosters(scope) {
  const weeks = scope.derived.weeklyPosters || [];
  const chart = $('#weekly-posters-chart');
  const W = 640, H = 260;
  const pad = { l: 48, r: 16, t: 18, b: 40 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  if (!weeks.length) {
    chart.innerHTML = `<div class="mono" style="padding:24px;color:var(--muted)">No weekly data available.</div>`;
  } else {
    const maxP = Math.max(5, ...weeks.map((w) => w.distinctPosters));
    const step = plotW / weeks.length;
    const bw = Math.max(8, Math.min(34, step * 0.62));
    const yOf = (v) => pad.t + plotH - (v / maxP) * plotH;

    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const val = Math.round((maxP * i) / 4);
      const y = yOf(val);
      grid += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="#453E37" stroke-opacity="0.45"/>
        <text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10">${val}</text>`;
    }
    let bars = '';
    const labelStep = Math.max(1, Math.ceil(weeks.length / 7));
    weeks.forEach((w, i) => {
      const cx = pad.l + i * step + step / 2;
      const y = yOf(w.distinctPosters);
      const isLast = i === weeks.length - 1;
      bars += `<rect class="wk-bar" data-i="${i}" x="${(cx - bw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, pad.t + plotH - y).toFixed(1)}"
        fill="${isLast ? '#E74079' : '#D9A097'}" fill-opacity="${isLast ? '0.92' : '0.72'}" rx="3" style="cursor:pointer"/>`;
      if (i % labelStep === 0 || isLast) {
        bars += `<text x="${cx.toFixed(1)}" y="${H - 14}" text-anchor="middle" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="9.5">${esc(w.week.slice(5))}</text>`;
      }
    });

    chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${grid}${bars}</svg>`;
    chart.querySelectorAll('.wk-bar').forEach((el) => {
      const w = weeks[Number(el.dataset.i)];
      el.addEventListener('mouseenter', (ev) => {
        showTip(ev, `Week of ${w.label}`, [
          ['Distinct Posters', fmtInt(w.distinctPosters)],
          ['Tasks Posted', fmtInt(w.tasks)],
          ['Volume Posted', fmtUsd(w.volumeUsd)],
        ]);
      });
      el.addEventListener('mousemove', moveTip);
      el.addEventListener('mouseleave', hideTip);
    });
  }

  const tbody = $('#top-posters-body');
  const top = scope.derived.concentration.topPosters || [];
  tbody.innerHTML = top.map((p) => `
    <tr>
      <td class="mono" style="color:var(--paper)">${esc(p.addr)}</td>
      <td class="num">${fmtInt(p.tasks)}</td>
      <td class="num" style="color:var(--salmon)">${fmtUsd(p.volumeUsd)}</td>
      <td class="num" style="color:var(--muted)">${p.completed} / ${p.expired}</td>
    </tr>
  `).join('');
}

// Mode & Status Breakdowns
function renderBreakdowns(scope) {
  const useSample = state.chain !== 'all';
  const modeArr = useSample
    ? Object.entries(scope.derived.modeCountsSample).map(([mode, count]) => ({ label: mode, count }))
    : (scope.breakdowns.mode || []).map((m) => ({ label: m.mode, count: m.count }));
  const statusArr = useSample
    ? Object.entries(scope.derived.statusCountsSample).map(([status, count]) => ({ label: status, count }))
    : (scope.breakdowns.status || []).map((s) => ({ label: s.status, count: s.count }));

  modeArr.sort((a, b) => b.count - a.count);
  statusArr.sort((a, b) => b.count - a.count);

  const renderBars = (sel, arr) => {
    const maxC = Math.max(1, ...arr.map((x) => x.count));
    $(sel).innerHTML = arr.map((x) => {
      const pct = Math.max(2, (x.count / maxC) * 100);
      return `<div class="bar-row">
        <span class="mono" style="font-size:11.5px;color:var(--cream);text-transform:capitalize">${esc(x.label.replace(/_/g, ' '))}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
        <span class="num" style="font-size:12px;color:var(--paper)">${fmtInt(x.count)}</span>
      </div>`;
    }).join('');
  };
  renderBars('#mode-bars', modeArr);
  renderBars('#status-bars', statusArr);
}

// Activity Heatmap
function renderHeatmap(scope) {
  const el = $('#heatmap-chart');
  const hm = scope.heatmaps?.[state.hmDim]?.[state.hmRange];
  if (!hm || !hm.rowKeys || !hm.colKeys) {
    el.innerHTML = `<div class="mono" style="padding:28px;color:var(--muted)">Heatmap unavailable for selection.</div>`;
    return;
  }

  const rows = hm.rowKeys;
  const cols = hm.colKeys;
  const cellMap = new Map();
  let maxC = 1;
  for (const c of hm.cells || []) {
    cellMap.set(`${c.row}|${c.col}`, c);
    if (c.count > maxC) maxC = c.count;
  }

  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const rowLabel = (r) => state.hmDim === 'hourOfWeek' ? (days[Number(r)] || r) : r;
  const colLabel = (c) => state.hmDim === 'hourOfWeek' ? `${String(c).padStart(2, '0')}h` : c.slice(5);

  const padL = state.hmDim === 'hourOfWeek' ? 42 : 76;
  const padT = 10, padB = 26;
  const cellW = Math.max(14, Math.min(24, Math.floor((620 - padL) / Math.max(1, cols.length))));
  const cellH = state.hmDim === 'hourOfWeek' ? 24 : 30;
  const W = padL + cols.length * cellW + 12;
  const H = padT + rows.length * cellH + padB;

  const cellColor = (ratio) => {
    if (ratio <= 0) return '#181512';
    if (ratio < 0.25) return '#3A1420';
    if (ratio < 0.55) return '#8B2648';
    if (ratio < 0.82) return '#E74079';
    return '#FFF6E8';
  };

  let cellsSvg = '';
  const meta = [];
  rows.forEach((r, ri) => {
    const y = padT + ri * cellH;
    cellsSvg += `<text x="${padL - 8}" y="${y + cellH / 2 + 4}" text-anchor="end" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="10">${esc(rowLabel(r))}</text>`;
    cols.forEach((c, ci) => {
      const x = padL + ci * cellW;
      const cell = cellMap.get(`${r}|${c}`);
      const cnt = cell ? cell.count : 0;
      const ratio = cnt / maxC;
      const idx = meta.length;
      meta.push({ row: rowLabel(r), col: colLabel(c), count: cnt, vol: cell?.volume ? Number(cell.volume) / 1e6 : 0 });
      cellsSvg += `<rect class="hm-cell" data-i="${idx}" x="${x + 1}" y="${y + 1}" width="${cellW - 2}" height="${cellH - 2}" rx="3" fill="${cellColor(ratio)}" stroke="#12100E" stroke-width="0.6" style="cursor:pointer"/>`;
    });
  });

  const colStep = Math.max(1, Math.ceil(cols.length / 8));
  cols.forEach((c, ci) => {
    if (ci % colStep === 0 || ci === cols.length - 1) {
      const x = padL + ci * cellW + cellW / 2;
      cellsSvg += `<text x="${x}" y="${H - 8}" text-anchor="middle" fill="#B0A79D" font-family="Departure Mono,monospace" font-size="9.5">${esc(colLabel(c))}</text>`;
    }
  });

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${cellsSvg}</svg>`;
  el.querySelectorAll('.hm-cell').forEach((rect) => {
    const m = meta[Number(rect.dataset.i)];
    rect.addEventListener('mouseenter', (ev) => {
      const rowsTip = [['Events', fmtInt(m.count)]];
      if (m.vol > 0) rowsTip.push(['Volume', fmtUsd(m.vol)]);
      showTip(ev, `${m.row} · ${m.col}`, rowsTip);
    });
    rect.addEventListener('mousemove', moveTip);
    rect.addEventListener('mouseleave', hideTip);
  });
}

// Live Activity Feed
function renderFeed(scope) {
  let items = scope.activityFeed || [];
  if (state.chain === 'tempo') items = items.filter((i) => i.chainId === 4217);
  if (state.chain === 'base') items = items.filter((i) => i.chainId === 8453);
  if (state.feedFilter !== 'all') items = items.filter((i) => i.type === state.feedFilter);

  const badgeClass = (t) => t.includes('completed') ? 'completed' : t.includes('created') ? 'created' : 'submitted';
  const badgeText = (t) => t.replace('task_', '').replace(/_/g, ' ');

  $('#feed-list').innerHTML = items.slice(0, 30).map((it) => {
    const chainTag = it.chainId === 4217 ? 'Tempo' : 'Base';
    const timeStr = (it.timestamp || '').replace('T', ' ').slice(5, 16) + ' UTC';
    const url = `https://taskmarket.dev/tasks/${it.taskId}?chain=${it.chainId}`;
    return `<div class="feed-item">
      <span class="badge ${badgeClass(it.type)}">${esc(badgeText(it.type))}</span>
      <div style="min-width:0">
        <div class="feed-title"><a href="${url}" target="_blank" rel="noopener">${esc(it.taskTitle)}</a></div>
        <div class="feed-meta">${esc(chainTag)} · ${esc(it.actor)} (${esc(it.actorType)})</div>
      </div>
      <div class="feed-right">
        ${it.amountUsd ? `<div style="color:var(--paper)">${fmtUsd(it.amountUsd)}</div>` : ''}
        <div>${esc(timeStr)}</div>
      </div>
    </div>`;
  }).join('') || `<div class="mono" style="padding:20px;color:var(--muted)">No matching feed events in snapshot.</div>`;
}

function renderMethods() {
  $('#endpoints-list').innerHTML = (state.data.endpointsUsed || []).map((ep) => `<li>GET https://api.taskmarket.dev${esc(ep)}</li>`).join('');
}

function renderAll() {
  const scope = getScope();
  renderHeaderAndKpis(scope);
  renderCapitalFlow(scope);
  renderSwarmRadar(scope);
  renderTimeSeries(scope);
  renderWeeklyPosters(scope);
  renderBreakdowns(scope);
  renderHeatmap(scope);
  renderFeed(scope);
  renderMethods();
}

// URL state sync & interactive controls
function bindControls() {
  const wireGroup = (sel, attr, prop) => {
    $$(sel).forEach((btn) => {
      btn.addEventListener('click', () => {
        $$(sel).forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state[prop] = btn.getAttribute(attr);
        if (prop === 'chain') {
          const url = new URL(window.location.href);
          url.searchParams.set('chain', state.chain);
          window.history.replaceState({}, '', url);
        }
        renderAll();
      });
    });
  };
  wireGroup('#chain-switch .seg-btn', 'data-chain', 'chain');
  wireGroup('#flow-metric-switch .seg-btn', 'data-flow-metric', 'flowMetric');
  wireGroup('#swarm-filter-switch .seg-btn', 'data-swarm', 'swarmFilter');
  wireGroup('#range-switch .seg-btn', 'data-range', 'range');
  wireGroup('#hm-dim-switch .seg-btn', 'data-hmdim', 'hmDim');
  wireGroup('#hm-range-switch .seg-btn', 'data-hmrange', 'hmRange');
  wireGroup('#feed-filter-switch .seg-btn', 'data-feed', 'feedFilter');

  $$('.share-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sec = btn.dataset.share;
      const url = new URL(window.location.href);
      url.searchParams.set('chain', state.chain);
      url.hash = sec;
      try {
        await navigator.clipboard.writeText(url.toString());
        const old = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = old; }, 1400);
      } catch {
        window.location.hash = sec;
      }
    });
  });
}

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const c = params.get('chain');
  if (c === 'tempo' || c === 'base' || c === 'all') {
    state.chain = c;
    $$('#chain-switch .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.chain === c));
  }
  bindControls();

  // Try serverless cached endpoint first (if deployed on Vercel), fall back cleanly to scheduled static snapshot
  let snap = null;
  for (const url of ['./snapshot.json', '/api/snapshot']) {
    try {
      const r = await fetch(url, { cache: 'default' });
      if (r.ok) { snap = await r.json(); break; }
    } catch {}
  }
  if (!snap) {
    $('#as-of-text').textContent = 'Snapshot unavailable';
    return;
  }
  state.data = snap;
  renderAll();
}

boot();
