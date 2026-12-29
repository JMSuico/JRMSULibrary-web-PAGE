# Cloudflare Night & Weekend Standby Failover Setup

This directory contains the Cloudflare Worker that keeps `https://page.jrmsukc-library.online` online 24/7 even when the on-campus library server is turned off (7:00 PM - 7:00 AM and weekends PHT).

- **Live hours:** All requests pass straight through to the campus server (via Cloudflare Tunnel). SSE streaming (`/api/ai/`) and large media downloads (`/media/`) use a TTFB-only timeout and are never cut off mid-stream.
- **After-hours / server offline:** Public pages, static assets, `sitemap.xml`, `robots.txt`, and Google site verification are served with HTTP `200` from Cloudflare Pages, while `/api/*`, `/ws/*`, and `/media/*` return a clean JSON HTTP `503` with `"offline_mode": true`.
- **Admin isolation:** Any `admin.*` hostname bypasses failover immediately and is never altered.

No CLI or Wrangler installation is required. Follow the four Cloudflare Dashboard steps below.

---

## Step 1: Create the Cloudflare Pages Standby Project

1. Open the Cloudflare Dashboard and navigate to **Workers & Pages** -> **Create** -> **Pages** -> **Connect to Git**.
2. Select the `JRMSULibrary-web-PAGE` repository and production branch.
3. Configure the build settings:
   - **Project name:** `jrmsu-library-standby` (or your preferred name)
   - **Root directory:** `frontend`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
4. Under **Environment variables** (Production), add:
   - `VITE_APP_MODE` = `webpage`
5. Click **Save and Deploy**.
6. Once deployed, copy the assigned `*.pages.dev` URL (for example, `https://jrmsu-library-standby.pages.dev`).

Notes:
- `frontend/public/_headers` is copied automatically into `dist/_headers` during `npm run build`.
- Direct visits to `*.pages.dev` include `X-Robots-Tag: noindex, nofollow` to prevent duplicate indexing. When served through the failover Worker on `page.jrmsukc-library.online`, the Worker strips `X-Robots-Tag` so the canonical domain remains fully Google-indexable.

---

## Step 2: Create the Cloudflare Failover Worker & Attach Route

1. In the Cloudflare Dashboard, go to **Workers & Pages** -> **Create** -> **Create Worker**.
2. Name the Worker `jrmsu-library-night-standby` and click **Deploy**.
3. Click **Edit code**, replace the default script with the full contents of `worker.js` from this directory, and click **Deploy**.
4. Configure the standby origin URL using either option:
   - **Option A (Recommended):** Go to the Worker's **Settings** -> **Variables and Secrets** -> **Add** a plain-text variable named `STANDBY_PAGES_ORIGIN` set to your `*.pages.dev` URL from Step 1 (no trailing slash).
   - **Option B:** Update `DEFAULT_STANDBY_ORIGIN` at the top of `worker.js` directly and re-deploy.
5. Attach the route to the `jrmsukc-library.online` zone:
   - Go to **Websites** -> `jrmsukc-library.online` -> **Workers Routes** -> **Add route**.
   - **Route:** `page.jrmsukc-library.online/*`
   - **Worker:** `jrmsu-library-night-standby`
   - Click **Save**.

Do **not** attach this Worker to `admin.jrmsukc-library.online/*`. As an extra precaution, `worker.js` also checks `url.hostname.startsWith('admin.')` and passes traffic straight through untouched.

---

## Step 3: Add a 301 Redirect Rule for the Root Domain

Ensure visitors to the apex domain `jrmsukc-library.online` are always redirected to `page.jrmsukc-library.online`:

1. Go to **Websites** -> `jrmsukc-library.online` -> **Rules** -> **Redirect Rules** -> **Create rule**.
2. **Rule name:** `Redirect root to page subdomain`
3. Under **When incoming requests match**, select **Custom filter expression**:
   - **Field:** `Hostname`
   - **Operator:** `equals`
   - **Value:** `jrmsukc-library.online`
4. Under **Then**:
   - **Type:** `Dynamic`
   - **Expression:** `concat("https://page.jrmsukc-library.online", http.request.uri.path)`
   - **Status code:** `301`
   - **Preserve query string:** Checked
5. Click **Deploy**.

This achieves the `jrmsukc-library.online/*` -> `https://page.jrmsukc-library.online/$1` permanent redirect even when the campus PC is powered off.

---

## Step 4: Verify Failover End-to-End

1. Temporarily stop Docker or shut down the Library PC / Cloudflare Tunnel.
2. Open `https://page.jrmsukc-library.online/` in a browser (DevTools Network tab open):
   - Confirm the document response returns **HTTP 200** with header `X-Library-Standby: 1` and `Cache-Control: no-store, no-cache, must-revalidate`.
   - Confirm `X-Robots-Tag` is **not** present on `page.jrmsukc-library.online` responses.
   - Confirm the **After-Hours Standby Banner** is visible on the page.
   - Confirm **Dr. Rizal AI** is gracefully disabled with the standby notice.
3. Open `https://page.jrmsukc-library.online/api/health/`:
   - Confirm it returns **HTTP 503** with `X-Library-Standby: 1` and JSON body containing `"offline_mode": true` and `"status": "standby"`.
4. Open `https://page.jrmsukc-library.online/sitemap.xml` and `https://page.jrmsukc-library.online/robots.txt`:
   - Confirm both return **HTTP 200** with valid content and no `X-Robots-Tag: noindex`.
5. Restart Docker / the Library PC and refresh `https://page.jrmsukc-library.online/`:
   - Confirm `X-Library-Standby` disappears and live campus data + Dr. Rizal AI resume immediately.
