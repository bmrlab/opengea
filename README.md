# OpenGEA

Build, evaluate and improve an Agent with [GEA Agent Builder](https://musegea.com/developers).

The repository includes two complete code-first examples:

1. **[Desk Research](examples/desk-research/)**: a product innovation assistant researching breakfast opportunities for commuting office workers.
   - [Quick Start（中文）](examples/desk-research/QUICKSTART.md) / [English](examples/desk-research/QUICKSTART.en.md): follow the canonical developer walkthrough, from Project creation to evaluation-driven development.
   - [Exa quality iterations](examples/desk-research/iterations/README.md): fixed cases and judges, actual trajectories, and a baseline plus two focused iterations (results first, then traces).
   - [Validation](examples/desk-research/VALIDATION.md): local checks and remaining live acceptance.
2. **[Product Innovation](examples/product-innovation/)**: an end-to-end recursive Agent development example (`v1 → v2 → v3`) combining standalone GEA Agents + domain Skills, binary `0/1` Benchmark Judges, and a React + Node OAuth business chat app with inline per-step tool annotations and an OTLP Trace drawer.

Start in `examples/desk-research`. Use Node 24.16.0, pnpm 12.8.1 and a compatible GEA CLI/Runtime. Dependencies and lockfile are independent of any private repository. Real research requires model access and an authorized Exa research-search Connection. No research findings or Eval scores are fabricated.

The workbench is a complete local development frontend, not a multi-user public deployment. Follow its README for credentials and data boundaries.

Older examples are retained in Git history. Do not copy their retired SDK or private Worker invocation patterns into new applications.

## Contributing

Keep the example reproducible using public packages. Maintain both tutorials and the runnable example together. Run type checks, tests, Agent validation and packaging; separately record live model, evaluation and channel acceptance. Keep credentials, `.gea/`, dependencies and generated Agent artifacts out of Git.

Licensed under Apache-2.0.

## Repository consolidation

The previous 11 examples and their workflows were retired in favor of this complete research workflow; their source remains in Git history. The separate [Eval Simulator proposal #32](https://github.com/bmrlab/opengea/pull/32) is superseded by the multi-turn benchmark here. Its backpack scenario and historical evidence remain on that PR branch; they are not presented as Desk Research results.
