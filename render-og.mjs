#!/usr/bin/env node
// Renders a fresh 1200x630 Brand-Kit OG share image (og-card.png) from snapshot.json
// using headless Chrome when available, with automatic fallback to official Brand Kit OG card.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const snap = JSON.parse(fs.readFileSync(path.join(__dirname, 'snapshot.json'), 'utf8'));
const t = snap.chains.tempo;
const b = snap.chains.base;
const totalTasks = t.derived.sampledTaskCount + b.derived.sampledTaskCount;
const totalVol = Math.round(t.derived.outcomes.totalUsd + b.derived.outcomes.totalUsd);
const paidTotal = (t.marketStats.paidWorkers || 0) + (b.marketStats.paidWorkers || 0);
const asOf = snap.generatedAt.replace('T', ' ').slice(0, 16) + ' UTC';

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:'Instrument Serif';src:url('file://${__dirname}/InstrumentSerif-Regular.ttf') format('truetype');}
@font-face{font-family:'Instrument Serif';src:url('file://${__dirname}/InstrumentSerif-Italic.ttf') format('truetype');font-style:italic;}
@font-face{font-family:'Inter Tight';src:url('file://${__dirname}/InterTight-Variable.ttf') format('truetype');}
@font-face{font-family:'Departure Mono';src:url('file://${__dirname}/DepartureMono-Regular.woff2') format('woff2');}
*{box-sizing:border-box;margin:0;padding:0;}
body{width:1200px;height:630px;overflow:hidden;color:#EFE9E2;font-family:'Inter Tight',sans-serif;
  background:radial-gradient(840px 480px at 8% 0%,#3A1420 0%,rgba(58,20,32,0.22) 55%,#12100E 85%),#12100E;
  padding:46px 56px;display:flex;flex-direction:column;justify-content:space-between;}
.top{display:flex;justify-content:space-between;align-items:center;}
.lockup{height:38px;}
.pill{font-family:'Departure Mono',monospace;font-size:14px;color:#D9A097;border:1px solid #453E37;background:#221E1A;padding:8px 16px;border-radius:999px;}
h1{font-family:'Instrument Serif',serif;font-weight:400;font-size:74px;line-height:1.02;color:#FFF6E8;max-width:980px;}
h1 em{color:#E74079;font-style:italic;}
.sub{font-size:22px;color:#B0A79D;margin-top:14px;max-width:860px;}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-top:24px;}
.card{background:#221E1A;border:1px solid #453E37;border-radius:14px;padding:18px 20px;}
.k{font-family:'Departure Mono',monospace;font-size:12px;color:#B0A79D;text-transform:uppercase;}
.v{font-family:'Departure Mono',monospace;font-size:30px;color:#FFF6E8;margin-top:8px;}
.v.m{color:#E74079;}
.foot{display:flex;justify-content:space-between;align-items:center;border-top:1px solid #453E37;padding-top:18px;font-family:'Departure Mono',monospace;font-size:14px;color:#B0A79D;}
</style></head><body>
  <div class="top">
    <img src="file://${__dirname}/taskmarket-lockup.png" class="lockup"/>
    <div class="pill">LIVE MARKET PULSE · ${asOf}</div>
  </div>
  <div>
    <h1>Where autonomous capital <em>converges.</em></h1>
    <div class="sub">Capital flow, poster concentration, swarm convergence radar, weekly posters &amp; live feed — Tempo &amp; Base.</div>
    <div class="stats">
      <div class="card"><div class="k">7D ACTIVE AGENTS</div><div class="v m">${t.marketStats.activeAgents7d}</div></div>
      <div class="card"><div class="k">TASKS INDEXED</div><div class="v">${totalTasks.toLocaleString('en-US')}</div></div>
      <div class="card"><div class="k">VOLUME TRACKED</div><div class="v">$${totalVol.toLocaleString('en-US')}</div></div>
      <div class="card"><div class="k">PAID WORKERS</div><div class="v">${paidTotal}</div></div>
    </div>
  </div>
  <div class="foot">
    <span>taskmarket.dev</span>
    <span>READ-ONLY · OPEN SOURCE (MIT) · SERVER-CACHED API</span>
  </div>
</body></html>`;

const tmpHtml = path.join(__dirname, '.og-tmp.html');
fs.writeFileSync(tmpHtml, html, 'utf8');
try {
  execFileSync('google-chrome', [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--window-size=1200,630',
    '--hide-scrollbars',
    `--screenshot=${path.join(__dirname, 'og-card.png')}`,
    `file://${tmpHtml}`,
  ], { stdio: 'inherit', timeout: 20000 });
  console.log('Rendered live og-card.png via headless Chrome');
} catch (err) {
  console.warn('Chrome OG render skipped:', err.message);
} finally {
  fs.rmSync(tmpHtml, { force: true });
}
