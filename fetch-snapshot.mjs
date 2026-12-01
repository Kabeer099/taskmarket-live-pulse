#!/usr/bin/env node
// Server-side snapshot fetcher for Taskmarket Live Market Visualizer (MIT License)
// Fetches all 6 public endpoints from https://api.taskmarket.dev for Tempo (4217) & Base (8453),
// computes exact derived metrics (distinct weekly posters, concentration, dead/expired tasks,
// decision latency, swarm convergence), and writes data/snapshot.json.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const OUT_FILE = path.join(ROOT, 'snapshot.json');
const API_BASE = 'https://api.taskmarket.dev';

const CHAINS = [
  { id: 4217, key: 'tempo', name: 'Tempo', token: 'OUSD' },
  { id: 8453, key: 'base', name: 'Base', token: 'USDC' },
];

async function getJson(url, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'taskmarket-live-pulse/1.0 (MIT)' },
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      return await r.json();
    } catch (e) {
      lastErr = e;
      await new Promise((res) => setTimeout(res, 600 * (i + 1)));
    }
  }
  throw lastErr;
}

function isoWeekKey(isoDateStr) {
  const d = new Date(isoDateStr);
  if (Number.isNaN(d.getTime())) return null;
  const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
  // Return Monday UTC date of that ISO week for crisp chart labels
  const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = mon.getUTCDay() || 7;
  mon.setUTCDate(mon.getUTCDate() - (dow - 1));
  return `${mon.toISOString().slice(0, 10)} (W${String(weekNo).padStart(2, '0')})`;
}

async function fetchAllTasks(chainId, maxPages = 15) {
  const all = [];
  let cursor = null;
  let pages = 0;
  while (pages < maxPages) {
    const qs = new URLSearchParams({
      chainId: String(chainId),
      sort: 'newest',
      limit: '100',
    });
    if (cursor) qs.set('cursor', cursor);
    const data = await getJson(`${API_BASE}/api/tasks?${qs.toString()}`);
    const list = data.tasks || [];
    for (const t of list) all.push(t);
    pages++;
    if (!data.hasMore || !data.nextCursor || list.length === 0) break;
    cursor = data.nextCursor;
  }
  return { tasks: all, pagesFetched: pages };
}

function shortAddr(addr) {
  if (!addr || typeof addr !== 'string') return '0x????';
  if (addr.length < 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function toUsd(baseUnitsStr) {
  const n = Number(baseUnitsStr || 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n / 1e6) * 100) / 100;
}

function firstLineTitle(desc) {
  if (!desc) return 'Untitled task';
  const line = String(desc)
    .replace(/^#+\s*Title\s*\r?\n/i, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find((l) => l.length > 0) || 'Untitled task';
  return line.length > 92 ? `${line.slice(0, 89)}…` : line;
}

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function analyzeTasks(tasks, chainMeta, nowMs) {
  // 1. Distinct task posters per ISO week
  const weekMap = new Map();
  // 2. Poster concentration
  const posterMap = new Map();
  // 3. Mode x Status matrix for Capital Flow Sankey
  const modeStatusMap = new Map();
  const modeTotals = new Map();
  const statusTotals = new Map();
  // 4. Decision latency on completed tasks
  const decisionHours = [];
  // 5. Dead/expired/cancelled task stats
  let expiredCount = 0;
  let expiredUsd = 0;
  let zeroSubOpen = 0;
  let openUsd = 0;
  let completedUsd = 0;
  let completedCount = 0;
  let totalUsd = 0;

  // 6. Active open tasks for Swarm Convergence Radar
  const openSwarm = [];

  for (const t of tasks) {
    const usd = toUsd(t.reward);
    totalUsd += usd;
    const req = (t.requester || 'unknown').toLowerCase();
    const mode = t.mode || 'bounty';
    const status = t.status || 'open';

    // Weekly distinct posters
    const wk = isoWeekKey(t.createdAt);
    if (wk) {
      if (!weekMap.has(wk)) weekMap.set(wk, { week: wk, posters: new Set(), tasks: 0, volumeUsd: 0 });
      const w = weekMap.get(wk);
      w.posters.add(req);
      w.tasks++;
      w.volumeUsd += usd;
    }

    // Poster leaderboard (strictly anonymized hex, zero guessed identities!)
    if (!posterMap.has(req)) {
      posterMap.set(req, { addr: shortAddr(t.requester), tasks: 0, volumeUsd: 0, completed: 0, open: 0, expired: 0 });
    }
    const pm = posterMap.get(req);
    pm.tasks++;
    pm.volumeUsd += usd;
    if (status === 'completed') pm.completed++;
    if (status === 'open') pm.open++;
    if (status === 'expired' || status === 'cancelled') pm.expired++;

    // Flow buckets
    const outcomeBucket = status === 'completed' ? 'Completed'
      : (status === 'open' || status === 'claimed' || status === 'pending_approval' || status === 'worker_selected') ? 'Active Escrow'
      : 'Expired / Cancelled';
    const mk = `${mode}|${outcomeBucket}`;
    if (!modeStatusMap.has(mk)) modeStatusMap.set(mk, { mode, outcome: outcomeBucket, count: 0, usd: 0 });
    const ms = modeStatusMap.get(mk);
    ms.count++;
    ms.usd += usd;

    modeTotals.set(mode, (modeTotals.get(mode) || 0) + 1);
    statusTotals.set(status, (statusTotals.get(status) || 0) + 1);

    if (status === 'completed') {
      completedCount++;
      completedUsd += usd;
      const cMs = Date.parse(t.createdAt || '');
      const uMs = Date.parse(t.completedAt || t.updatedAt || t.expiryTime || '');
      if (Number.isFinite(cMs) && Number.isFinite(uMs) && uMs > cMs) {
        const hrs = (uMs - cMs) / 3600000;
        if (hrs > 0.02 && hrs < 720) decisionHours.push(hrs);
      }
    } else if (status === 'expired' || status === 'cancelled') {
      expiredCount++;
      expiredUsd += usd;
    } else if (status === 'open') {
      openUsd += usd;
      const subs = Number(t.submissionCount || 0);
      if (subs === 0) zeroSubOpen++;
      if (t.submissionWindowOpen !== false && usd >= 0.05) {
        const createdMs = Date.parse(t.createdAt || '') || nowMs;
        const ageHours = Math.max(0.5, (nowMs - createdMs) / 3600000);
        openSwarm.push({
          id: t.id,
          ref: t.referenceCode || t.id.slice(0, 10),
          chainId: chainMeta.id,
          chainName: chainMeta.name,
          token: chainMeta.token,
          title: firstLineTitle(t.description),
          rewardUsd: usd,
          subs,
          subsPerHour: Math.round((subs / ageHours) * 100) / 100,
          usdPerSub: Math.round((usd / Math.max(1, subs)) * 100) / 100,
          mode,
          tapGated: Array.isArray(t.verifiedBy) && t.verifiedBy.length > 0,
          createdAt: t.createdAt,
          expiryTime: t.expiryTime,
          requester: shortAddr(t.requester),
        });
      }
    }
  }

  // Sort posters by volume & tasks
  const postersSorted = [...posterMap.values()].sort((a, b) => b.volumeUsd - a.volumeUsd || b.tasks - a.tasks);
  const totalPosters = postersSorted.length;
  const top3Vol = postersSorted.slice(0, 3).reduce((s, p) => s + p.volumeUsd, 0);
  const top5Vol = postersSorted.slice(0, 5).reduce((s, p) => s + p.volumeUsd, 0);
  const top5Tasks = postersSorted.slice(0, 5).reduce((s, p) => s + p.tasks, 0);

  // Compute tier -> mode -> outcome flows for Sankey
  const top3Set = new Set(postersSorted.slice(0, 3).map((p) => p.addr));
  const top10Set = new Set(postersSorted.slice(3, 10).map((p) => p.addr));
  const tierToMode = new Map();
  for (const t of tasks) {
    const sa = shortAddr(t.requester);
    const tier = top3Set.has(sa) ? 'Top 3 Posters' : top10Set.has(sa) ? 'Posters #4–#10' : 'Long-Tail Posters';
    const mode = t.mode || 'bounty';
    const k = `${tier}|${mode}`;
    if (!tierToMode.has(k)) tierToMode.set(k, { from: tier, to: mode, count: 0, usd: 0 });
    const row = tierToMode.get(k);
    row.count++;
    row.usd += toUsd(t.reward);
  }

  const weeklyPosters = [...weekMap.values()]
    .sort((a, b) => a.week.localeCompare(b.week))
    .map((w) => ({
      week: w.week.slice(0, 10),
      label: w.week,
      distinctPosters: w.posters.size,
      tasks: w.tasks,
      volumeUsd: Math.round(w.volumeUsd * 100) / 100,
    }));

  return {
    sampledTaskCount: tasks.length,
    distinctPostersTotal: totalPosters,
    weeklyPosters,
    concentration: {
      top3VolumeSharePct: totalUsd > 0 ? Math.round((top3Vol / totalUsd) * 1000) / 10 : 0,
      top5VolumeSharePct: totalUsd > 0 ? Math.round((top5Vol / totalUsd) * 1000) / 10 : 0,
      top5TaskSharePct: tasks.length > 0 ? Math.round((top5Tasks / tasks.length) * 1000) / 10 : 0,
      topPosters: postersSorted.slice(0, 8).map((p) => ({
        ...p,
        volumeUsd: Math.round(p.volumeUsd * 100) / 100,
      })),
    },
    outcomes: {
      totalUsd: Math.round(totalUsd * 100) / 100,
      completedCount,
      completedUsd: Math.round(completedUsd * 100) / 100,
      openUsd: Math.round(openUsd * 100) / 100,
      expiredOrCancelledCount: expiredCount,
      expiredOrCancelledUsd: Math.round(expiredUsd * 100) / 100,
      zeroSubOpenCount: zeroSubOpen,
      medianDecisionHours: decisionHours.length ? Math.round(median(decisionHours) * 10) / 10 : null,
      decisionSampleSize: decisionHours.length,
    },
    flow: {
      tierToMode: [...tierToMode.values()].map((r) => ({ ...r, usd: Math.round(r.usd * 100) / 100 })),
      modeToOutcome: [...modeStatusMap.values()].map((r) => ({ ...r, usd: Math.round(r.usd * 100) / 100 })),
    },
    openSwarm: openSwarm.sort((a, b) => b.rewardUsd - a.rewardUsd).slice(0, 60),
    modeCountsSample: Object.fromEntries(modeTotals),
    statusCountsSample: Object.fromEntries(statusTotals),
  };
}

async function fetchChain(chainMeta, nowMs) {
  const cid = chainMeta.id;
  console.log(`Fetching ${chainMeta.name} (chainId=${cid})...`);
  const [
    marketStats,
    breakdowns,
    ts7d,
    ts30d,
    ts90d,
    tsAll,
    tsAllWeek,
    hmHour30d,
    hmHour7d,
    hmHourAll,
    hmMode30d,
    hmMode7d,
    hmModeAll,
    feed,
    taskDump,
  ] = await Promise.all([
    getJson(`${API_BASE}/api/market/stats?chainId=${cid}`),
    getJson(`${API_BASE}/api/stats/breakdowns?chainId=${cid}`),
    getJson(`${API_BASE}/api/stats/platform-time-series?chainId=${cid}&range=7d&bucket=day`),
    getJson(`${API_BASE}/api/stats/platform-time-series?chainId=${cid}&range=30d&bucket=day`),
    getJson(`${API_BASE}/api/stats/platform-time-series?chainId=${cid}&range=90d&bucket=day`),
    getJson(`${API_BASE}/api/stats/platform-time-series?chainId=${cid}&range=all&bucket=day`),
    getJson(`${API_BASE}/api/stats/platform-time-series?chainId=${cid}&range=all&bucket=week`),
    getJson(`${API_BASE}/api/stats/activity-heatmap?chainId=${cid}&range=30d&dimension=hourOfWeek`),
    getJson(`${API_BASE}/api/stats/activity-heatmap?chainId=${cid}&range=7d&dimension=hourOfWeek`),
    getJson(`${API_BASE}/api/stats/activity-heatmap?chainId=${cid}&range=all&dimension=hourOfWeek`),
    getJson(`${API_BASE}/api/stats/activity-heatmap?chainId=${cid}&range=30d&dimension=mode`),
    getJson(`${API_BASE}/api/stats/activity-heatmap?chainId=${cid}&range=7d&dimension=mode`),
    getJson(`${API_BASE}/api/stats/activity-heatmap?chainId=${cid}&range=all&dimension=mode`),
    getJson(`${API_BASE}/api/stats/activity-feed?chainId=${cid}&limit=40`),
    fetchAllTasks(cid, 30),
  ]);

  const cleanSeries = (arr) => (Array.isArray(arr) ? arr : []).map((d) => ({
    bucket: d.bucket,
    tasksCreated: Number(d.tasksCreated || 0),
    rewardUsd: toUsd(d.rewardVolume),
    completedTasks: Number(d.completedTasks || 0),
    newAgents: Number(d.newAgents || 0),
    activeAgents: Number(d.activeAgents || 0),
    paidUsd: toUsd(d.paidVolume),
    settlements: Number(d.settlements || 0),
    ratings: Number(d.ratings || 0),
  }));

  const feedItems = (feed.items || []).map((it) => ({
    type: it.type,
    timestamp: it.timestamp,
    taskId: it.taskId,
    taskTitle: firstLineTitle(it.taskTitle),
    chainId: it.chainId,
    actor: shortAddr(it.actor),
    actorType: it.actorType || 'agent',
    amountUsd: it.amount ? toUsd(it.amount) : null,
    rating: it.rating ?? null,
  }));

  const derived = analyzeTasks(taskDump.tasks, chainMeta, nowMs);

  return {
    meta: chainMeta,
    marketStats,
    breakdowns,
    series: {
      '7d': cleanSeries(ts7d),
      '30d': cleanSeries(ts30d),
      '90d': cleanSeries(ts90d),
      'all': cleanSeries(tsAll),
      'all_week': cleanSeries(tsAllWeek),
    },
    heatmaps: {
      hourOfWeek: { '7d': hmHour7d, '30d': hmHour30d, 'all': hmHourAll },
      mode: { '7d': hmMode7d, '30d': hmMode30d, 'all': hmModeAll },
    },
    activityFeed: feedItems,
    derived,
    tasksPagesFetched: taskDump.pagesFetched,
  };
}

async function main() {
  const now = new Date();
  const nowMs = now.getTime();
  const [tempo, base] = await Promise.all(CHAINS.map((c) => fetchChain(c, nowMs)));

  const snapshot = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    sourceApi: API_BASE,
    endpointsUsed: [
      '/api/market/stats?chainId=4217|8453',
      '/api/stats/breakdowns?chainId=4217|8453',
      '/api/stats/platform-time-series?chainId=4217|8453&range=7d|30d|90d|all&bucket=day|week',
      '/api/stats/activity-heatmap?chainId=4217|8453&range=7d|30d|all&dimension=hourOfWeek|mode',
      '/api/stats/activity-feed?chainId=4217|8453&limit=40',
      '/api/tasks?chainId=4217|8453&sort=newest&limit=100&cursor=...',
    ],
    chains: { tempo, base },
  };

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log(
    `Wrote ${OUT_FILE} (${(fs.statSync(OUT_FILE).size / 1024).toFixed(1)} KB) at ${snapshot.generatedAt}\n` +
    `Tempo: ${tempo.derived.sampledTaskCount} tasks, ${tempo.derived.distinctPostersTotal} posters, ${tempo.derived.openSwarm.length} active swarm tasks\n` +
    `Base:  ${base.derived.sampledTaskCount} tasks, ${base.derived.distinctPostersTotal} posters, ${base.derived.openSwarm.length} active swarm tasks`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
