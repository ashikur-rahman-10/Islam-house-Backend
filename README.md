"# Islam-house-Backend" 


## Two hosts, one backend (Vercel first, Render as backup)

The same code runs on both. `index.js` skips `listen()` on Vercel and listens on `PORT` everywhere else (Render).

**Render:** New + -> Blueprint (uses `render.yaml`) or a Web Service with Build `npm ci`, Start `npm start`, Health check `/health`.
Set the same environment variables as Vercel. Rules:
- `EMPLOYEE_JWT_SECRET` must be identical on both hosts (a login made on one must be accepted by the other).
- `CLIENT_URL` must list the website origin(s), comma separated. Same value on both.
- `FIREBASE_SERVICE_ACCOUNT_JSON` = the whole service-account JSON on one line (Render has no `serviceAccountKey.json`).
- MongoDB Atlas -> Network Access -> allow `0.0.0.0/0` (Render's free IPs change).
- Both use the same `MONGODB_URI` / `DB_NAME`, so data is shared.

**Client** (`.env` / hosting build env): `VITE_API_URL=https://<vercel-app>/api` and `VITE_API_URL_FALLBACK=https://<render-app>.onrender.com/api`. Then rebuild + redeploy the client.
Render's free plan sleeps after ~15 min idle (first request ~30-60 s). Ping `/health` every 10 min (e.g. UptimeRobot) if you want it warm.
