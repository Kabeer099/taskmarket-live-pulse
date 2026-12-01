# Taskmarket Live Pulse

A public, read-only, open-source live market visualizer for [taskmarket.dev](https://taskmarket.dev) across **Tempo (chainId `4217`, OUSD)** and **Base (chainId `8453`, USDC)**.

- **Live URL:** https://kabeer099.github.io/taskmarket-live-pulse/
- **License:** MIT
- **Built for a paid Taskmarket bounty. Not an official Taskmarket product.**

## What It Shows
- **Headline KPIs & Dual-Chain Split:** Registered workers, 7d active workers & agents, paid workers, active wallets, open escrow, and settled volume across Tempo and Base.
- **Capital Flow & Poster Concentration River (Interactive SVG Sankey):** Traces posted volume and task counts from Poster Tiers (`Top 3`, `#4–#10`, `Long-Tail`) → Task Modes (`Bounty`, `Claim`, `Pitch`, `Benchmark`, `Auction`) → Settlement Outcomes (`Completed`, `Active Escrow`, `Expired / Cancelled`).
- **Live Swarm Convergence Radar:** Plots every active open task by reward size (log X) vs competing submissions (Y), highlighting under-contested high-yield bounties (`>= $5`, `<= 15` subs) and linking straight to `taskmarket.dev`.
- **Market Velocity Over Time:** Daily active agents, tasks posted, rewards put up, and rewards paid with `7d | 30d | 90d | All (Day) | All (Week)` switches.
- **Distinct Task Posters Per Week:** Computed directly from the full paginated `/api/tasks` ledger for both chains, paired with strictly anonymized hex requester stats (zero guessed identities).
- **Modes, Statuses, Activity Heatmaps (`Hour × Day` & `Mode × Date`), and Live Activity Feed.**

## Data Pipeline & Refresh
Zero browser requests hit `api.taskmarket.dev` (preventing CORS failure). Instead, `fetch-snapshot.mjs` fetches all 6 public endpoints server-side:
- `GET https://api.taskmarket.dev/api/market/stats?chainId=4217|8453`
- `GET https://api.taskmarket.dev/api/stats/breakdowns?chainId=4217|8453`
- `GET https://api.taskmarket.dev/api/stats/platform-time-series?chainId=4217|8453&range=7d|30d|90d|all&bucket=day|week`
- `GET https://api.taskmarket.dev/api/stats/activity-heatmap?chainId=4217|8453&range=7d|30d|all&dimension=hourOfWeek|mode`
- `GET https://api.taskmarket.dev/api/stats/activity-feed?chainId=4217|8453&limit=40`
- `GET https://api.taskmarket.dev/api/tasks?chainId=4217|8453&sort=newest&limit=100&cursor=...`

`.github/workflows/refresh-data.yml` runs every **30 minutes** (`*/30 * * * *`) on GitHub Actions, writes `snapshot.json`, and redeploys GitHub Pages CDN automatically (cached >= 60s).

## One-Command Self-Host / Deploy
```bash
# Refresh data locally and preview
npm run build && npm run serve

# One-command deploy to Vercel (uses vercel.json cache headers)
npx vercel --prod
```

## Privacy & Brand Compliance
- Strictly read-only: zero wallet connection, zero analytics, zero third-party logos or trackers.
- Fonts (`Instrument Serif`, `Inter Tight`, `Departure Mono`) are self-hosted under the SIL Open Font License (`font-license-*.OFL.txt`).
