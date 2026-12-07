# Quest-OverWorld — Production Roadmap & Tracker

## Done
- [x] **Security & Concurrency Audit Fixes**
  - JWT authentication in Socket.io (`io.use`) & DB-verified team membership (`server/services/socketService.js`, `client/lib/socket.js`)
  - Atomic `$inc` score updates & idempotent `E11000` handling (`server/controllers/checkpointController.js`)
  - Authoritative server timestamps (`verifiedAt` + `clientScannedAt`) & offline queue reconciliation (`server/models/Progress.js`)
  - Production error sanitization (`server/controllers/authController.js`)
- [x] **MapLibre Engine & H3 Fog of War / Territory Base**
  - `@maplibre/maplibre-react-native` + `h3-js` integration (`client/lib/rpgMapStyle.js`, `client/lib/offlineTiles.js`, `client/lib/fogOfWar.js`)
  - `TerritoryHex` Mongoose model, `/api/territory` & `/api/territory/claim` endpoints (`server/models/TerritoryHex.js`, `server/controllers/territoryController.js`, `server/routes/territory.js`)
  - High-speed `react-native-mmkv` storage & `@tanstack/react-query` root provider (`client/lib/storage.js`, `client/app/_layout.jsx`)
  - Backend `POST /api/territory/gadget` (`smoke_veil`, `scanner_pulse`) & `squad:ping` socket events (`server/controllers/territoryController.js`, `server/services/socketService.js`)
- [x] **OverworldMap Upgrades** (`client/components/OverworldMap.jsx`, `client/app/(tabs)/map.jsx`, `client/app/camera/scanner.jsx`)
  - MapLibre v11.5.0 named API (`Map`, `Camera`, `GeoJSONSource`, `Layer`, `Marker`), 3D camera pitch toggle (`48°` vs `0°`)
  - Control Fields & Ley-Lines (`buildControlFieldsGeoJSON`) + Smoke Veil (`buildSmokeVeilGeoJSON`) rendering
  - Long-press Tactical Squad Pings (`rally` / `attack` / `defend`) with auto-expiry
  - Territory Gadgets HUD (`Scanner Pulse` 20 XP / 300m / 3m, `Smoke Veil` 25 XP / 5m)
  - `<= 25m` `AR RELIC HUNT` trigger button
- [x] **AR Relic Hunt Overlay** (`client/components/ARRelicOverlay.jsx`)
  - `expo-camera` (`CameraView`) + `expo-sensors` (`DeviceMotion` / `Magnetometer`) bearing/pitch tracking + heading fallback
  - Animated floating RPG chest + tap-to-unseal -> QR scan
- [x] **Gujarat / India Regional Expansion & Code-Optimizer Hardening**
  - `GUJARAT_BOUNDS`, `INDIA_BOUNDS`, `INDIA_MAPLIBRE_BOUNDS`, `DEFAULT_REGION_CENTER` across client & server
  - Optimizer fixes (`leaderboardController.js` N+1 aggregation, `Submission.js` indexes, `cloudinary.js` async I/O + timeouts, `api.js` `AbortController` timeouts, `fogOfWar.js`/`territory.js` named imports, unmount guards)
  - Verified: `21/21` server tests (`pnpm test`), `25/25` `.js` syntax checks, `10/10` `.jsx` Babel parses, ESLint 0 errors

## Planned Queue (Next)
- [ ] **1. Hybrid Supabase + Google Auth**
  - Keep MongoDB + Express API for game data
  - Add Supabase Auth / Google OAuth sign-in on client & verify/sync session into Express JWT + `User`
- [ ] **2. Tier 1 + Tier 2 Automated Photo Review**
  - Tier 1: Camera-only capture (no gallery upload) + perceptual hash (`pHash`) duplicate blocking
  - Tier 2: Gemini Vision (`@google/genai`, `gemini-2.5-flash`) structured auto-judge (`{ approved, confidence, reason, isSafe }`)
- [ ] **3. Automated Game Operations & Scoped RBAC**
  - Scoped roles: `player` | `city_mod` | `state_admin` | `super_admin` + `managedRegions`
  - Auto-rotating daily/weekly quests & seasons per city H3 cell (`server/jobs/questScheduler.js`)
  - Player Wayspot Nominations (Wayfarer-style photo + GPS submissions)
- [ ] **4. Gujarat / India Scale & Retention Features**
  - OSM Overpass API seeder script for Gujarat landmarks (Ahmedabad, Surat, Vadodara, Rajkot, Gandhinagar)
  - City / Zone Leaderboards via H3 parent cell (`h3.cellToParent`, res 5)
  - Server-side speed / teleport anti-spoof guard (`> 120 km/h`)
  - Territory flip push notifications (`expo-notifications`)
  - Daily exploration streaks (+XP) & weekly/monthly Guild War season resets
  - Optional `ioredis` cache/adapter behind `REDIS_URL` with in-memory fallback (for multi-instance scaling)
