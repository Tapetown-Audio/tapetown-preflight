# tapetown-preflight

Pre-Flight reads the WAV or AIFF files you are about to send for mixing or mastering and lists what will cause trouble: mixed sample rates, tracks of different length, clipping, dual-mono files, DC offset and silent tracks. Use it at [prep.tapetownstudio.com](https://prep.tapetownstudio.com/).

Browser-local **Multitrack & Master Pre-Flight Checker** (`prep.tapetownstudio.com`) and reusable `@tapetown/preflight-core` analysis library for `artists.tapetownstudio.com`.

## Repository layout

- `packages/preflight-core/` - Zero-dependency ESM WAV/AIFF header and streaming PCM analyzer with full TypeScript declarations (`src/index.d.ts`) and automated unit tests (`test/preflight-core.test.js`).
- `site/` - Static asset-only Cloudflare Worker serving `prep.tapetownstudio.com` (`site/public/` + `site/wrangler.jsonc`).
- `INTEGRATION_ARTISTS_APP.md` - Copy-paste integration guide for Gustav Scheel to embed `@tapetown/preflight-core` in `artists.tapetownstudio.com`.
- `DEPLOY_CHECKLIST.md` - Step-by-step Cloudflare Workers, Cloudflare for SaaS custom hostname, and Wix DNS CNAME checklist (gated on Rasmus's approval).

## Local commands

```sh
# 1. Run automated unit tests (Node built-in test runner, zero dependencies)
npm test

# 2. Sync preflight-core ESM modules into site/public/core/
npm run build

# 3. Preview locally in browser at http://127.0.0.1:8788
npm run dev
```

## Privacy and architecture

- Audio files never leave the user's browser.
- WAV (`RIFF`, `RF64`, `BW64`, `WAVE_FORMAT_EXTENSIBLE`) and AIFF/AIFC files are read in 4 MB streaming slices (`Blob.prototype.slice`) so large 24-bit and 32-bit float multitrack sessions run safely without exhausting browser memory.
- Zero external runtime dependencies, zero tracking cookies, zero analytics scripts.
