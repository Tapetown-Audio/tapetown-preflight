# Deploy Checklist for `prep.tapetownstudio.com`

**HUMAN PUBLISH GATE:** Do NOT run live deploy or touch Cloudflare / Wix DNS until Rasmus gives explicit approval.

Follows the exact same pattern as `sessions.tapetownstudio.com` and `indielabels.tapetownstudio.com`: an asset-only Cloudflare Worker on account `5424c0e3f10e1e38d1033d320c68ff75`, a Cloudflare for SaaS custom hostname on the `tapetownrecords.com` zone, and one CNAME in the Wix DNS zone of `tapetownstudio.com`.

Never modify the existing `artists-origin.tapetownrecords.com` fallback origin, `artists.tapetownstudio.com`, `sessions.tapetownstudio.com`, `indielabels.tapetownstudio.com`, or any other existing DNS record.

---

## 1. Local Pre-Deploy Verification

```sh
cd "/Users/tapetown/Documents/Gemini/Tapetown/Tapetown GEO/repos/tapetown-preflight"
npm test
npm run build
```

Confirm:
- All 21 unit tests in `packages/preflight-core` pass.
- `site/public/core/` is freshly synced from `packages/preflight-core/src/`.
- Local preview verified in browser (`npm run dev` -> `http://127.0.0.1:8788`).

---

## 2. Create Cloudflare for SaaS Custom Hostname (`tapetownrecords.com` zone)

In the Cloudflare dashboard (`francescomesalive@gmail.com`, account `5424c0e3f10e1e38d1033d320c68ff75`):
1. Open zone **tapetownrecords.com** -> **SSL/TLS** -> **Custom Hostnames** -> **Add Custom Hostname**.
2. Hostname: `prep.tapetownstudio.com`
3. Certificate: provided by Cloudflare, **HTTP validation**, default origin server (`artists-origin.tapetownrecords.com`), default minimum TLS.
4. Status will start as `pending` until Step 4's CNAME propagates.

---

## 3. Deploy Cloudflare Worker (`tapetown-preflight`)

```sh
cd "/Users/tapetown/Documents/Gemini/Tapetown/Tapetown GEO/repos/tapetown-preflight/site"
npx wrangler whoami   # Confirm account 5424c0e3f10e1e38d1033d320c68ff75
npx wrangler deploy
```

Confirm Wrangler lists route `prep.tapetownstudio.com/*` on zone `tapetownrecords.com` and the `workers.dev` URL responds `200`.

---

## 4. Add One CNAME in Wix DNS (`tapetownstudio.com`)

1. Take a pre-write JSON snapshot of the Wix DNS zone (`GET https://www.wixapis.com/domains/v1/dns-zones/tapetownstudio.com`).
2. Add one CNAME record:
   - Type: `CNAME`
   - Host: `prep.tapetownstudio.com`
   - Value: `artists-origin.tapetownrecords.com` (matching `sessions.` and `indielabels.`)
3. Wait 1 to 5 minutes for Cloudflare HTTP DCV SSL certificate issuance to flip to `Active`.

---

## 5. Post-Deploy Checks

- `curl -I https://prep.tapetownstudio.com/` -> `HTTP/2 200`
- `curl -I https://prep.tapetownstudio.com/llms.txt` -> `HTTP/2 200`
- `curl -I https://prep.tapetownstudio.com/sitemap.xml` -> `HTTP/2 200`
- `curl -I https://prep.tapetownstudio.com/robots.txt` -> `HTTP/2 200`
- Submit `https://prep.tapetownstudio.com/sitemap.xml` in Google Search Console (`sc-domain:tapetownstudio.com`) and Bing Webmaster Tools.
- Optionally cross-link `prep.tapetownstudio.com` from `tapetownstudio.com` (`/online-mixing`, `/online-mastering`) and sister subdomains once live.
