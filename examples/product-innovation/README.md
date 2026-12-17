# Product Innovation — Recursive Agent Development Example

A complete, runnable **GEA Worker + Business Chat UI + Evolving Benchmark (`v1 → v2 → v3`)** example demonstrating annotation-driven recursive Agent development with [GEA Agent Builder](https://musegea.com/developers).

Built around an FMCG new-product concept innovation assistant (e.g., convenience-store zero-sugar sparkling tea, low-sugar electrolyte water, and office high-protein crisps), this example walks through how human annotations captured directly inside a business chat app grow a 2D Benchmark matrix (`Cases × Binary 0/1 Judges`) and drive concrete Agent upgrades across three standalone versions.

## What's Inside

```text
examples/product-innovation/
├── worker.ts                       # GEA Worker entrypoint (registers v1 / v2 / v3 agents)
├── agent.ts & instructions.ts      # Main agent export + versioned instruction helpers
├── versions/
│   ├── v1/                         # Baseline: webSearch only, no internal Skills or sandbox
│   ├── v2/                         # + Source URL discipline & food-compliance-redlines SKILL.md
│   └── v3/                         # + cvs-channel-benchmarks SKILL.md, bash(python3) sandbox & Prompt Cache fix
├── skills/                         # Reusable domain Skills (GB food compliance & CVS channel economics)
├── benchmarks/
│   ├── v1/                         # Minimal 2-judge baseline (evidence-citation, basic-structure)
│   ├── v2/                         # Expanded compliance cases & food-compliance binary judge
│   └── v3/                         # Full 4-judge suite (+ cvs-unit-economics quantitative judge)
├── app/                            # Standalone React + Node BFF business chat app
│   ├── server.ts                   # OAuth 2.1 + PKCE proxy for GEA Sessions/Runs, Traces & Annotations
│   └── src/                        # /v1, /v2, /v3 chat routes, inline per-step tool annotations & OTLP Trace drawer
├── eval/                           # Local offline benchmark runner, judge calibration & comparison scripts
├── lib/                            # GEA Open API client, OTLP trace parser, structured annotation helpers
├── scripts/dev.mjs                 # Local `gea agent dev` (+ optional `--with-app`) launcher
└── tests/                          # Automated unit & integration tests (node:test)
```

## Version Progression (`v1 → v2 → v3`)

| Version | Tools & Skills | What Changed |
| :--- | :--- | :--- |
| **`versions/v1`** | `webSearch` | Minimal baseline prompt. Produces structured proposals, but drops verifiable source URLs and lacks ordinary-food compliance checks. |
| **`versions/v2`** | `webSearch` + `loadSkill` (`food-compliance-redlines`) | Enforces `[Title](URL)` citations, separates verified facts from assumptions, and extracts China GB 7718 / GB 28050 & Advertising Law redlines into a maintainable Skill. |
| **`versions/v3`** | `webSearch` + `loadSkill` (2 Skills) + `bash` (`python3` sandbox) | Adds `cvs-channel-benchmarks` Skill and sandboxed Python unit-economics modeling (price-band gross margin & break-even math), disables `toolOutputOffload` and stabilizes static prefixes to recover Prompt Caching hit rates. |

All Judges under `benchmarks/v1..v3/judges/*.judge.md` use explicit binary **`1` (Pass) vs `0` (Fail / Veto)** criteria with a structured JSON verdict schema (`{ score, evidence, reason }`).

## Quick Start

### Prerequisites

- Node.js `>=24.16.0 <25` and `pnpm`
- GEA CLI (`@gea-ai/cli`) signed in via `gea auth login`
- A GEA OAuth App (`Agent Builder → OAuth apps`) for the interactive web app (`Redirect URI: http://127.0.0.1:4321/api/auth/callback`)

### 1. Install & Validate Agents

```bash
cd examples/product-innovation
pnpm install

# Static validation on all three standalone Agent versions
gea agent validate versions/v1 --json
gea agent validate versions/v2 --json
gea agent validate versions/v3 --json
```

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in your own GEA OAuth app credentials and optional workspace / project IDs:

```bash
cp .env.example .env
```

Key environment variables (never commit `.env`):

- `GEA_BASE_URL` / `GEA_APP_URL` — GEA platform URL (defaults to `https://musegea.com`)
- `GEA_OAUTH_CLIENT_ID` / `GEA_OAUTH_CLIENT_SECRET` — confidential OAuth 2.1 + PKCE client credentials
- `GEA_WORKSPACE` — optional workspace slug (leave blank to select on the GEA OAuth consent screen)
- `GEA_PROJECT_ID` — optional Agent Builder Project UUID for deep links (`?tab=traces&otelTraceId=...`)

### 3. Run Locally (`gea agent dev` + Business Chat App)

```bash
# Terminal 1 (or single command with --with-app):
pnpm dev:all
```

- Local Worker Runtime gateway: `http://127.0.0.1:8788`
- Business Chat & Inline Annotation UI: `http://127.0.0.1:4321` (supports `/v1`, `/v2`, `/v3`)

### 4. Deploy to GEA Worker (Optional)

```bash
pnpm app:build
gea worker deploy .
```

## Verification & Local Tests

```bash
pnpm type-check        # TypeScript strict check
pnpm app:build         # Vite production bundle for the React business UI
pnpm test              # Full unit & BFF integration test suite
pnpm demo:closed-loop  # Offline deterministic closed-loop benchmark & comparison demo
```
