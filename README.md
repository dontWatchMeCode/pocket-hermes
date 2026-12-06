# Pocket Hermes

A simple web UI for Hermes Agent that works well on phones and uses the official Hermes gateway transport.

![Hermes chat on desktop and mobile, shown side by side](docs/screenshot.png)

Full size: [Desktop](docs/screenshot-desktop.png) · [Mobile](docs/screenshot-mobile.png)

Copy [`.env.example`](.env.example) to `.env`, add your Hermes credentials, and run `pnpm install` then `pnpm dev --host 127.0.0.1`. The app has no login; use Tailscale Serve for remote access and list the tailnet hostname in `NUXT_ALLOWED_HOSTS`.

[MIT](LICENSE) · [Hermes transport license](third_party/hermes/LICENSE)
