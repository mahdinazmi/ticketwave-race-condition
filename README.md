# TicketWave Backend

| Phase | Doc | Status |
|-------|-----|--------|
| 1 Naive purchase | [docs/phase-1.md](docs/phase-1.md) | done |
| 2 Put under pressure | [docs/phase-2.md](docs/phase-2.md) | done |
| 3 Distributed lock | [docs/phase-3.md](docs/phase-3.md) | done |
| 4 Queue fallback | [docs/phase-4.md](docs/phase-4.md) | **current** |

```bash
docker compose up -d
npm i
npm run seed
npm run dev          # API + purchase worker
npm run pressure     # expect SAFE after queue drains
```
