# LiveCopier (MongoDB) — Plain Node.js (Pine-like LIMIT entries + TP limits)

- Backend: Node.js (Express), MongoDB (Mongoose), ccxt
- Exchanges: Binance, OKX, Bybit, Bitget
- Strategy: Native **CUANTERUS v2** runner that mimics your PineScript:
  - Places **LIMIT entries** at `limit_entry_buy/limit_entry_sell`
  - For < 5 legs: places **individual TP LIMITs** at each leg’s entry price (breakeven)
  - For ≥ 5 legs: places one **mass TP LIMIT** at `avg_entry * (1 + ATR4H%/100)` (buy) or `avg_entry * (1 - ATR4H%/100)` (sell)
  - Cancels opposing entry windows like Pine (next-bar logic)

## Prereqs
- Node.js v18+ (v20 recommended)

## Setup
1) Install
```bash
cd server && npm install
cd ../web && npm install
```

2) Create `server/.env`
```
MONGODB_URI=mongodb+srv://cuantumofc:<db_password>@cuantum.1zs9pfi.mongodb.net/?retryWrites=true&w=majority&appName=cuantum
PORT=3000
TV_SECRET=REPLACE_WITH_A_LONG_RANDOM_SECRET
RUN_RUNNER=true
```

3) Start backend
```bash
cd server
npm run dev
```

4) Seed DB (creates owner, strategies, and a DRY-RUN test follower)
```bash
node seed.js
```

5) Start frontend (port 3001)
```bash
cd ../web
npm run dev
```

Open: API http://localhost:3000/api/health • UI http://localhost:3001
