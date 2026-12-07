# Phase 2 integration environment

Runs the real `worker.js` on Node with its **own SQLite file as D1** (never Cloudflare or production D1),
real Ed25519 wallet keys for sign-in, and a stand-in Klever chain. No real KLV is moved.

    node worker/integration/server.mjs                 # worker :8787, Klever stand-in :8788
    node worker/integration/concurrency.mjs            # simultaneous purchases, duplicate hashes
    python3 worker/integration/browser_flow.py <path to index.html from the Pages branch>

Settings used here only: shop enabled, test prices 1/2/3 KLV, MINING_BONUS_DAILY_CAP=30.
Delete `test-d1.sqlite` and `test-wallets.json` to start from zero.
