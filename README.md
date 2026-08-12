# VANTA — standalone version

A JARVIS-style voice + vision AI assistant you host yourself, with your own Anthropic API key.

Why a server is needed: browsers block API keys from being embedded in client-side code (anyone
viewing the page source could steal it), and the Anthropic API doesn't accept direct calls from
arbitrary websites. So this ships with a tiny Node/Express server that holds your key and proxies
requests. The browser talks to *your* server; your server talks to Anthropic.

## 1. Get an API key

Create one at https://console.anthropic.com/settings/keys (requires an Anthropic account with
billing set up — API usage is billed separately from any Claude.ai subscription).

## 2. Install and configure

```bash
cd vanta-app
npm install
cp .env.example .env
```

Open `.env` and paste your key in:

```
ANTHROPIC_API_KEY=sk-ant-...
```

## 3. Run it locally

```bash
npm start
```

Then open **http://localhost:3000** in Chrome. (Chrome is recommended — the voice-recognition
mic button uses the Web Speech API, which Safari and Firefox don't support. Camera and text chat
work in any modern browser.)

The first time you click the camera or mic buttons, your browser will ask for permission —
allow both.

## 4. Deploying to your own site (so it works outside localhost)

Camera and microphone access require a "secure context" — either `localhost` or `https://`.
Plain `http://yourdomain.com` will NOT work for camera/mic (text chat would still work, though).

Any Node hosting works: Render, Railway, Fly.io, a VPS with Caddy/nginx + Let's Encrypt, etc.
General steps:

1. Push this folder to a git repo (the `.env` file is gitignored — don't commit your key).
2. On your host, set the `ANTHROPIC_API_KEY` environment variable in its dashboard/config
   instead of a `.env` file.
3. Set the start command to `npm start` (or `node server.js`).
4. Make sure the host serves your app over HTTPS (most platforms do this automatically).

## Notes

- Model used: `claude-sonnet-4-6`. Change it in `server.js` if you want a different one.
- Each request sends the last ~8 exchanges of conversation as text, plus the current camera
  frame as a compressed JPEG (not the full video) — this keeps costs and latency reasonable.
- You're billed per API call by Anthropic based on tokens used (text + images). There's no
  built-in usage cap in this code — add one in `server.js` if you want to limit spend.
