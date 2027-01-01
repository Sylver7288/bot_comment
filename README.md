# NexusFlow — Multi-Platform AI Comment Automation Suite

Web-based multi-platform social comment automation & trending discovery console (`server.js` + `public/`) with a companion Telegram CLI bot (`index.js`).

## Supported Platforms

| Platform | Auth & Transport | Capabilities |
| :--- | :--- | :--- |
| **YouTube** (`platforms/youtube.js`) | Google OAuth 2.0 (`tokens/*.json`) + Data API v3 | Multi-account comment blasts, token auto-refresh, regional trending discovery |
| **TikTok** (`platforms/tiktok.js`) | Puppeteer Stealth + Session Cookies (`tokens/tiktok_accounts/`) | Multi-account rotation, Draft.js editor typing, publish API verification, tag discovery |
| **Facebook** (`platforms/facebook.js`) | Puppeteer Stealth + Session Cookies (`tokens/facebook_accounts/`) | Multi-account rotation, feed/watch/reel auto-resolver, GraphQL permalink capture |
| **Instagram** (`platforms/instagram.js`) | Puppeteer Stealth + Cookies / Credentials (`tokens/instagram_accounts/`) | Multi-account rotation, tag/post comment submission |
| **Twitter / X** (`platforms/twitter.js`) | Official X API v2 (`tokens/twitter_accounts/`) | Multi-account API v2 reply rotation, Trends24 regional discovery |
| **Reddit** (`platforms/reddit.js`) | Snoowrap OAuth Script Apps (`tokens/reddit_accounts/`) | Multi-account thread replies, regional subreddit hot feed discovery |
| **Telegram SEO** (`platforms/telegram.js`, `telegram_seo.js`) | Telegram Bot API + Public Preview Scraper | Public supergroup/channel vetting, traffic scoring, bot notifications & messaging |

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure environment:**
   Copy `.env.example` to `.env` and set `ADMIN_PASSWORD`, `OPENAI_API_KEY`, and your desired platform/proxy settings (most settings can also be managed live in the web dashboard under **Settings**).
3. **Run the Admin Console:**
   ```bash
   npm start
   ```
   Open `http://localhost:4000` (or your configured `ADMIN_PORT`).
4. **(Optional) Run the Standalone Telegram CLI Bot:**
   ```bash
   npm run bot
   ```

## Security Notes
- Never commit `.env` or anything inside `tokens/` (all OAuth tokens, session cookies, and runtime proof screenshots are git-ignored).
- Always set a strong `ADMIN_PASSWORD` in `.env` before exposing the dashboard publicly behind Nginx / HTTPS.
