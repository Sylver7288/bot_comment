// ============================================================
// platforms/facebook.js — Facebook via Puppeteer automation & Cookies
// ============================================================
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { getBrowser, newPageWithProxy, launchDirectBrowser, closeBrowser, rotateProxySession, isPuppeteerAvailable, getDefaultUserAgent } = require('./browser');

let deadProxyCache = { key: '', until: 0 };

async function preflightCheckProxyForTrending() {
  if (process.env.PROXYLAB_ENABLED !== 'true' || !process.env.PROXYLAB_HOST) {
    return { useProxy: false };
  }
  const host = process.env.PROXYLAB_HOST;
  const port = process.env.PROXYLAB_PORT || '8080';
  const pass = process.env.PROXYLAB_PASSWORD || '';
  const baseKey = `${host}:${port}:${pass}`;

  if (deadProxyCache.key === baseKey && Date.now() < deadProxyCache.until) {
    console.warn(`⚡ Skipping temporarily unreachable proxy (${host}:${port}) for trending discovery (cached cooldown)`);
    return { useProxy: false, fallbackDirect: true };
  }

  const probeOnce = async () => {
    const user = (process.env.PROXYLAB_USERNAME || '').trim();
    const proxyUrl = user && pass
      ? `http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`
      : `http://${host}:${port}`;
    const agent = new HttpsProxyAgent(proxyUrl, { timeout: 3000 });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await Promise.race([
        axios.get('https://www.facebook.com/robots.txt', {
          httpsAgent: agent,
          proxy: false,
          timeout: 3000,
          signal: controller.signal,
          validateStatus: (s) => s < 500 && s !== 407,
          headers: { 'User-Agent': getDefaultUserAgent() },
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Proxy CONNECT timeout (3s)')), 3100)),
      ]);
      return res && res.status < 500;
    } finally {
      clearTimeout(timer);
      try { agent.destroy(); } catch {}
    }
  };

  try {
    if (await probeOnce()) return { useProxy: true };
  } catch (e1) {
    const rotated = rotateProxySession();
    if (rotated) {
      console.warn(`🔄 Proxy preflight failed (${e1.message}) — rotated to "${rotated}" and re-probing (4.5s max)...`);
      await closeBrowser().catch(() => {});
      try {
        if (await probeOnce()) return { useProxy: true };
      } catch (e2) {
        console.warn(`⚠️ Proxy (${host}:${port}) still unreachable after rotation (${e2.message}). Switching trending scrape to direct mode.`);
      }
    }
  }

  deadProxyCache = { key: baseKey, until: Date.now() + 3 * 60 * 1000 };
  return { useProxy: false, fallbackDirect: true };
}

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const META = {
  id:     'facebook',
  name:   'Facebook',
  icon:   '📘',
  color:  '#1877f2',
  accent: '#1877f2',
  supportsTrending: true,
  credentialFields: [
    { key: 'FACEBOOK_EMAIL',    label: 'Email / Phone (Optional)', type: 'text',     placeholder: 'user@example.com' },
    { key: 'FACEBOOK_PASSWORD', label: 'Password (Optional)',      type: 'password', placeholder: '••••••••' },
  ],
};

let lastCookieError = null;

function getCookieFile() {
  return path.join(__dirname, '..', 'tokens', 'facebook_cookies.json');
}

function getAccountsDir() {
  const dir = path.join(__dirname, '..', 'tokens', 'facebook_accounts');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function initAccounts() {
  const dir = getAccountsDir();
  const marker = path.join(dir, '.migrated');
  if (fs.existsSync(marker)) return; // Already migrated once, do not recreate deleted accounts!

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  if (files.length === 0) {
    const legacyFile = getCookieFile();
    if (fs.existsSync(legacyFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
        if (Array.isArray(raw) && raw.length > 0) {
          const accId = 'acc_default';
          const cUser = raw.find(c => c.name === 'c_user');
          const accData = {
            id: accId,
            name: cUser ? `Account (${cUser.value})` : 'Facebook Account 1',
            username: cUser ? cUser.value : '',
            cookies: raw,
            postsCount: 0,
            addedAt: new Date().toISOString(),
            lastUsed: null,
            status: 'active'
          };
          fs.writeFileSync(path.join(dir, `${accId}.json`), JSON.stringify(accData, null, 2), 'utf8');
        }
      } catch {}
    }
  }
  try { fs.writeFileSync(marker, new Date().toISOString(), 'utf8'); } catch {}
}

try { initAccounts(); } catch {}

function getAccountsList() {
  try { initAccounts(); } catch {}
  const dir = getAccountsDir();
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  const list = [];
  for (const f of files) {
    try {
      const fullPath = path.join(dir, f);
      const acc = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      const stat = fs.statSync(fullPath);
      const cookies = Array.isArray(acc.cookies) ? acc.cookies : [];
      const hasAuth = cookies.some(c => c.name === 'c_user' || c.name === 'xs');
      const isExpired = acc.status === 'expired' || !hasAuth;
      list.push({
        id: acc.id || f.replace('.json', ''),
        name: acc.name || 'Facebook Account',
        username: acc.username || '',
        cookieCount: cookies.length,
        postsCount: acc.postsCount || 0,
        addedAt: acc.addedAt || stat.birthtime.toISOString(),
        lastUsed: acc.lastUsed || stat.mtime.toISOString(),
        valid: !isExpired && cookies.length > 0,
        expired: isExpired,
        status: isExpired ? 'expired' : 'active',
        reason: acc.lastError || (isExpired ? 'Session expired or missing c_user' : 'Active'),
      });
    } catch {}
  }
  return list;
}

function saveAccount(name, cookiesData) {
  let parsed;
  if (typeof cookiesData === 'string') {
    parsed = JSON.parse(cookiesData.trim());
  } else {
    parsed = cookiesData;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Invalid cookies format — must be a JSON array of cookie objects from Cookie-Editor');
  }

  const dir = getAccountsDir();
  const id = 'acc_' + Date.now();
  const cUser = parsed.find(c => c.name === 'c_user');
  const count = fs.readdirSync(dir).filter(f => f.endsWith('.json')).length;
  const cleanName = (name || '').trim() || (cUser ? `Account (${cUser.value})` : `Facebook Account ${count + 1}`);

  const accData = {
    id,
    name: cleanName,
    username: cUser ? cUser.value : '',
    cookies: parsed,
    postsCount: 0,
    addedAt: new Date().toISOString(),
    lastUsed: null,
    status: 'active'
  };

  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(accData, null, 2), 'utf8');

  try {
    fs.writeFileSync(getCookieFile(), JSON.stringify(parsed, null, 2), 'utf8');
  } catch {}

  return {
    id,
    name: cleanName,
    cookieCount: parsed.length,
    valid: true,
    status: 'active'
  };
}

function deleteAccount(id) {
  const dir = getAccountsDir();
  const file = path.join(dir, `${id}.json`);
  let deleted = false;
  if (fs.existsSync(file)) {
    fs.unlinkSync(file);
    deleted = true;
  }
  // Ensure legacy cookie file is also deleted so it does not resurrect
  if (id === 'acc_default' || id === 'legacy' || id === 'facebook_cookies' || id === 'default') {
    const legacyFile = getCookieFile();
    if (fs.existsSync(legacyFile)) {
      try { fs.unlinkSync(legacyFile); } catch {}
      deleted = true;
    }
  }
  // If no accounts remain in dir, clear legacy file as well
  try {
    const remaining = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    if (remaining.length === 0) {
      const legacyFile = getCookieFile();
      if (fs.existsSync(legacyFile)) {
        try { fs.unlinkSync(legacyFile); } catch {}
      }
    }
  } catch {}
  return deleted;
}

let currentAccountIndex = 0;

function getNextAccount() {
  try { initAccounts(); } catch {}
  const dir = getAccountsDir();
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  if (files.length === 0) {
    const legacy = loadSavedCookies();
    if (legacy && legacy.length > 0) {
      return { id: 'legacy', name: 'Default Account', cookies: legacy };
    }
    return null;
  }

  const allAccounts = [];
  const activeAccounts = [];
  for (const f of files) {
    try {
      const acc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (acc && Array.isArray(acc.cookies) && acc.cookies.length > 0) {
        allAccounts.push(acc);
        if (acc.status !== 'expired') {
          activeAccounts.push(acc);
        }
      }
    } catch {}
  }

  const pool = activeAccounts.length > 0 ? activeAccounts : allAccounts;
  if (pool.length === 0) return null;
  const account = pool[currentAccountIndex % pool.length];
  currentAccountIndex = (currentAccountIndex + 1) % pool.length;
  return account;
}

function recordAccountPostSuccess(id) {
  const dir = getAccountsDir();
  const file = path.join(dir, `${id}.json`);
  if (fs.existsSync(file)) {
    try {
      const acc = JSON.parse(fs.readFileSync(file, 'utf8'));
      acc.postsCount = (acc.postsCount || 0) + 1;
      acc.lastUsed = new Date().toISOString();
      acc.status = 'active';
      fs.writeFileSync(file, JSON.stringify(acc, null, 2), 'utf8');
    } catch {}
  }
}

function recordAccountExpired(id, reason) {
  const dir = getAccountsDir();
  const file = path.join(dir, `${id}.json`);
  if (fs.existsSync(file)) {
    try {
      const acc = JSON.parse(fs.readFileSync(file, 'utf8'));
      acc.status = 'expired';
      acc.lastError = reason;
      fs.writeFileSync(file, JSON.stringify(acc, null, 2), 'utf8');
    } catch {}
  }
}

function getCookieStatus() {
  const file = getCookieFile();
  const accounts = getAccountsList();
  if (accounts.length > 0) {
    const active = accounts.filter(a => a.valid);
    return {
      hasCookies: true,
      valid: active.length > 0,
      expired: active.length === 0,
      cookieCount: accounts[0].cookieCount,
      accountsCount: accounts.length,
      message: `${active.length} active account(s)`
    };
  }

  if (!fs.existsSync(file)) {
    return { hasCookies: false, valid: false, expired: false, cookieCount: 0, message: 'No cookies found' };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const hasAuth = Array.isArray(raw) && raw.some(c => c.name === 'c_user' || c.name === 'xs');
    return {
      hasCookies: true,
      valid: hasAuth,
      expired: !hasAuth,
      cookieCount: raw.length,
      message: hasAuth ? 'Active session' : 'Missing c_user session cookie'
    };
  } catch (e) {
    return { hasCookies: false, valid: false, expired: true, cookieCount: 0, message: e.message };
  }
}

function saveCookies(cookiesData) {
  return saveAccount('Facebook Account 1', cookiesData);
}

function loadSavedCookies() {
  const file = getCookieFile();
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw;
  } catch {
    return null;
  }
}

function isConfigured() {
  const accounts = getAccountsList().filter(a => a.cookieCount > 0);
  const hasCookies = accounts.length > 0 || !!loadSavedCookies();
  return !!(hasCookies && isPuppeteerAvailable());
}

async function ensureLogin(page, customCookies = null, accountName = 'Facebook Account') {
  const raw = customCookies || loadSavedCookies();
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('No Facebook cookies found. Please paste cookies in Settings or Accounts tab.');
  }

  try {
    const client = await page.target().createCDPSession();
    await client.send('Network.clearBrowserCookies').catch(() => {});

    // 1. Prepare cookies for Puppeteer native page.setCookie (clean domain without leading dot)
    const puppeteerCookies = [];
    for (const c of raw) {
      if (!c.name || c.value === undefined) continue;
      let domain = c.domain ? c.domain.replace(/^\./, '') : 'facebook.com';
      if (domain === 'www.facebook.com') domain = 'facebook.com';

      puppeteerCookies.push({
        name: c.name,
        value: String(c.value),
        domain: domain,
        path: c.path || '/',
        secure: c.secure !== undefined ? Boolean(c.secure) : true,
        httpOnly: Boolean(c.httpOnly),
        sameSite: c.sameSite === 'no_restriction' ? 'None' : (c.sameSite === 'strict' ? 'Strict' : 'Lax'),
      });
    }

    try {
      await page.setCookie(...puppeteerCookies);
    } catch (scErr) {
      console.warn('⚠️ page.setCookie warning:', scErr.message);
    }

    // 2. Prepare cookies for CDP Network.setCookies (using url, without ambiguous domain)
    const cdpCookies = puppeteerCookies.map(c => ({
      name: c.name,
      value: c.value,
      url: 'https://www.facebook.com',
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
    }));

    try {
      await client.send('Network.setCookies', { cookies: cdpCookies });
    } catch (cdpErr) {
      console.warn('⚠️ CDP setCookies warning:', cdpErr.message);
    }

    // 3. Verify cookies in Chrome
    const verified = await page.cookies('https://www.facebook.com');
    const cookieNames = verified.map(c => c.name);
    console.log(`🍪 Applied & verified ${verified.length} Facebook cookies for [${accountName}] (${cookieNames.slice(0, 8).join(', ')})`);

    const hasCUser = cookieNames.includes('c_user');
    const hasXs = cookieNames.includes('xs');
    if (!hasCUser && !hasXs) {
      console.warn(`⚠️ Warning: Neither "c_user" nor "xs" found in verified cookies for [${accountName}].`);
    }

    await page.setExtraHTTPHeaders({
      'Accept-Language': 'en-US,en;q=0.9',
    }).catch(() => {});

    return true;
  } catch (err) {
    console.warn('⚠️ Failed to apply Facebook cookies:', err.message);
    return false;
  }
}

async function dismissOverlays(page) {
  try {
    await page.evaluate(() => {
      // 1. Close "See more on Facebook" modal if present
      const closeButtons = Array.from(document.querySelectorAll('[aria-label="Close" i], [aria-label="close" i], div[role="dialog"] [role="button"], div[role="dialog"] button, svg[aria-label="Close" i]'));
      for (const cb of closeButtons) {
        try { cb.click(); } catch {}
      }

      // 2. Remove common cookie consent modals & dialogs
      const cookieButtons = Array.from(document.querySelectorAll('button, [role="button"], div, span'));
      for (const b of cookieButtons) {
        const t = (b.innerText || b.textContent || '').trim().toLowerCase();
        if (
          t === 'allow essential and optional cookies' ||
          t === 'allow all cookies' ||
          t === 'only allow essential cookies' ||
          t === 'decline optional cookies' ||
          t === 'accept all' ||
          t === 'close'
        ) {
          b.click();
          break;
        }
      }

      // 3. Remove backdrop layers if any
      document.querySelectorAll('[data-testid="cookie-policy-dialog"], [aria-label*="cookie" i]').forEach(el => el.remove());
    });
  } catch {}
}

/**
 * Remove Facebook tracking query params while preserving video/comment identifiers.
 */
function cleanFbTrackingParams(rawUrl) {
  if (!rawUrl) return rawUrl;
  try {
    const u = new URL(rawUrl, 'https://www.facebook.com');
    for (const key of Array.from(u.searchParams.keys())) {
      if (key.startsWith('__cft__') || key === '__tn__' || key === 'mibextid') {
        u.searchParams.delete(key);
      }
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Extract created comment ID / permalink from a Facebook GraphQL mutation response.
 */
function extractCommentInfoFromGraphql(rawText) {
  const result = { commentId: null, commentUrl: null, error: null };
  if (!rawText || typeof rawText !== 'string') return result;

  const walk = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 12) return;
    if (Array.isArray(obj)) {
      for (const item of obj) walk(item, depth + 1);
      return;
    }

    const createNode = obj.comment_create?.feedback_comment_edge?.node || obj.feedback_add_comment?.comment;
    if (createNode && typeof createNode === 'object') {
      if (createNode.legacy_fbid) result.commentId = String(createNode.legacy_fbid);
      if (typeof createNode.url === 'string' && createNode.url.includes('facebook.com')) {
        result.commentUrl = cleanFbTrackingParams(createNode.url);
      } else if (typeof createNode.permalink_url === 'string' && createNode.permalink_url.includes('facebook.com')) {
        result.commentUrl = cleanFbTrackingParams(createNode.permalink_url);
      }
    }

    if (obj.errorDescription && typeof obj.errorDescription === 'string') {
      result.error = obj.errorDescription;
    }

    for (const key of Object.keys(obj)) {
      if (key !== 'extensions' && typeof obj[key] === 'object') {
        walk(obj[key], depth + 1);
      }
    }
  };

  for (const line of rawText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      walk(JSON.parse(trimmed));
    } catch {}
  }
  return result;
}

/**
 * Scan rendered Facebook comments for our newly posted comment and return its permalink if present.
 */
async function extractCommentUrlFromDom(page, comment) {
  try {
    const snippet = String(comment || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!snippet) return null;

    const rawHref = await page.evaluate((textSnippet) => {
      const articles = Array.from(document.querySelectorAll('div[role="article"], ul li, div[aria-label*="Comment by" i]'));
      for (let i = articles.length - 1; i >= 0; i--) {
        const box = articles[i];
        const boxText = (box.innerText || '').replace(/\s+/g, ' ');
        if (!boxText.includes(textSnippet)) continue;
        const link = box.querySelector('a[href*="comment_id="]');
        if (link && link.href) return link.href;
      }
      const allCommentLinks = Array.from(document.querySelectorAll('a[href*="comment_id="]'));
      if (allCommentLinks.length > 0) {
        const lastLink = allCommentLinks[allCommentLinks.length - 1];
        const container = lastLink.closest('div[role="article"]');
        if (container && (container.innerText || '').replace(/\s+/g, ' ').includes(textSnippet)) {
          return lastLink.href;
        }
      }
      return null;
    }, snippet);

    return rawHref ? cleanFbTrackingParams(rawHref) : null;
  } catch {
    return null;
  }
}

async function resolveDirectVideoUrl(page, rawUrl) {
  let cleanUrl = rawUrl.trim();
  if (cleanUrl.includes('facebook.com') && cleanUrl.includes('?')) {
    const [base, query] = cleanUrl.split('?');
    if (cleanUrl.includes('/search')) {
      cleanUrl = rawUrl.trim();
    } else if (base.includes('/watch')) {
      const vParam = new URLSearchParams(query).get('v');
      cleanUrl = vParam ? `${base}?v=${vParam}` : base;
    } else {
      cleanUrl = base;
    }
  }

  const trimmed = cleanUrl.replace(/\/+$/, '');
  const isHubOrFeed = (
    trimmed.endsWith('/watch') ||
    trimmed.endsWith('/reel') ||
    trimmed.endsWith('/reels') ||
    trimmed.includes('/watch/live') ||
    trimmed.includes('/watch/shows') ||
    trimmed.includes('/watch/topic') ||
    trimmed.includes('/search')
  );

  if (!isHubOrFeed) {
    return cleanUrl;
  }

  console.log(`🔍 Hub / Feed URL detected: ${cleanUrl} — extracting top active video...`);
  await page.goto(cleanUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await delay(3000);
  await dismissOverlays(page);

  await page.evaluate(() => window.scrollBy(0, 800));
  await delay(2500);

  const topVideoUrl = await page.evaluate(() => {
    function getFbId(url) {
      if (!url) return null;
      const v = url.match(/[?&]v=(\d+)/);
      if (v) return v[1];
      const r = url.match(/\/(?:reel|reels|videos)\/(\d+)/);
      if (r) return r[1];
      const m = url.match(/\/(\d{8,20})/);
      if (m) return m[1];
      return null;
    }

    const allLinks = Array.from(document.querySelectorAll('a[href]'));
    for (const a of allLinks) {
      const href = a.href || '';
      if (
        href.includes('/search') ||
        href.includes('/topic/') ||
        href.includes('/shows/') ||
        href.includes('/live/') ||
        href.includes('/hashtag/')
      ) continue;

      const vidId = getFbId(href);
      if (vidId) {
        if (href.includes('/reel')) return `https://www.facebook.com/reel/${vidId}`;
        return `https://www.facebook.com/watch/?v=${vidId}`;
      }

      if (href.includes('/watch/?v=') || href.includes('/watch?v=')) {
        return href.split('&')[0];
      }
    }
    return null;
  });

  if (topVideoUrl) {
    console.log(`🎬 Auto-resolved feed URL to direct video: ${topVideoUrl}`);
    return topVideoUrl;
  }

  throw new Error(`The link "${rawUrl}" is a Facebook feed/category page with no playable video found. Please paste a direct Facebook Reel or Video link (e.g. facebook.com/reel/123456789 or facebook.com/watch/?v=123456789).`);
}

async function postComment(postUrl, comment) {
  if (!isConfigured()) throw new Error('Facebook not configured. Please paste session cookies in Settings.');

  const browser = await getBrowser();
  let page = await newPageWithProxy(browser);

  const account = getNextAccount();
  const cookiesToUse = account ? account.cookies : loadSavedCookies();
  const accountName = account ? account.name : 'Facebook Account';

  console.log(`📘 [Facebook Rotation] Selected account: "${accountName}"`);

  try {
    await page.setViewport({ width: 1440, height: 900 }).catch(() => {});
    await page.setUserAgent(getDefaultUserAgent());

    await ensureLogin(page, cookiesToUse, accountName);

    // Auto-resolve feed / category / search URLs to direct video
    let cleanUrl = await resolveDirectVideoUrl(page, postUrl);

    console.log(`🌐 Loading Facebook post: ${cleanUrl}`);
    let gotoErrMsg = '';
    await page.goto(cleanUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => { gotoErrMsg = e.message || ''; });

    const isPostConnFail = () =>
      page.url().startsWith('chrome-error://') ||
      page.url() === 'about:blank' ||
      /ERR_PROXY|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_EMPTY_RESPONSE|ERR_SOCKS/i.test(gotoErrMsg);

    if (isPostConnFail() && process.env.PROXYLAB_ENABLED === 'true') {
      const rotated = rotateProxySession();
      if (rotated) {
        console.warn(`🔄 Facebook proxy session unreachable (${gotoErrMsg || 'chrome-error'}) — rotated to fresh session "${rotated}" and retrying...`);
        await page.close().catch(() => {});
        await closeBrowser();
        const freshBrowser = await getBrowser();
        page = await newPageWithProxy(freshBrowser);
        await page.setViewport({ width: 1440, height: 900 }).catch(() => {});
        await page.setUserAgent(getDefaultUserAgent());
        await ensureLogin(page, cookiesToUse, accountName);
        gotoErrMsg = '';
        await page.goto(cleanUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => { gotoErrMsg = e.message || ''; });
      }
    }

    if (isPostConnFail()) {
      const proxyNote = process.env.PROXYLAB_ENABLED === 'true'
        ? `Proxy (${process.env.PROXYLAB_HOST}:${process.env.PROXYLAB_PORT}) failed (${gotoErrMsg || 'tunnel unreachable'}). Go to Settings → Proxy Configuration and click "🔌 Test Proxy Connection" or "🎲 New Session IP".`
        : `Direct connection failed (${gotoErrMsg || 'unreachable'}).`;
      throw new Error(`Facebook page could not be reached. ${proxyNote}`);
    }

    // Wait for hydration over proxy
    await page.waitForFunction(() => {
      const text = document.body ? document.body.innerText : '';
      return text.length > 50 || document.querySelectorAll('div[role="textbox"], [contenteditable="true"]').length > 0;
    }, { timeout: 20000 }).catch(() => {});

    await delay(2000);
    await dismissOverlays(page);
    await delay(1000);

    // Check if session is logged in or if Facebook is presenting a login wall
    const loginStatus = await page.evaluate(() => {
      const u = window.location.href;
      if (u.includes('/login') || u.includes('/checkpoint')) return 'redirected to login/checkpoint';
      const hasLoginInputs = !!document.querySelector('input[name="email"], input[id="email"]');
      const hasGuestBanner = !!document.querySelector('div[role="dialog"] input[name="email"]');
      const bodyText = document.body ? document.body.innerText.toLowerCase() : '';
      if (hasLoginInputs || hasGuestBanner || bodyText.includes('see more on facebook') || bodyText.includes('log in to facebook') || bodyText.includes('you must log in')) {
        return 'Facebook presented guest login wall (not logged in)';
      }
      return null;
    });

    if (loginStatus) {
      const isProxyOn = process.env.PROXYLAB_ENABLED === 'true';
      const proxyHint = !isProxyOn
        ? ' Note: Your Residential Proxy is currently DISABLED in Settings. Meta/Facebook strictly blocks sessions connecting from AWS datacenter IPs. Please enable your Residential Proxy in Settings!'
        : ' Your cookies may have expired or were logged out in your browser. Please re-export fresh cookies from facebook.com.';
      throw new Error(`Facebook authentication failed: ${loginStatus}.${proxyHint}`);
    }

    // If it's a Reel or Watch page where comments are in a side drawer, try clicking Comment icon
    const isReelOrWatch = cleanUrl.includes('/reel/') || cleanUrl.includes('/watch');
    if (isReelOrWatch) {
      console.log('🎬 Reel/Watch detected — checking for comment drawer button...');
      await page.evaluate(() => {
        const allBtns = Array.from(document.querySelectorAll('[role="button"], button, svg, div'));
        for (const el of allBtns) {
          const aria = (el.getAttribute('aria-label') || '').toLowerCase();
          if (aria === 'comment' || aria === 'comments' || aria.includes('leave a comment')) {
            el.click();
            break;
          }
        }
      });
      await delay(2000);
    }

    // ─── Find Comment Editor ───
    console.log('⏳ Looking for Facebook comment box...');
    let editorCoords = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      await dismissOverlays(page);

      editorCoords = await page.evaluate(() => {
        // 1. Direct editable textbox (Lexical or Draft.js)
        const textboxes = Array.from(document.querySelectorAll(
          'div[contenteditable="true"][role="textbox"], div[data-lexical-editor="true"], div[aria-label*="comment" i], form textarea, div[contenteditable="true"]'
        ));

        for (const tb of textboxes) {
          const r = tb.getBoundingClientRect();
          if (r.width > 30 && r.height > 15 && r.bottom > 0) {
            tb.focus();
            tb.click();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
        }

        // 2. Placeholder box with text "Write a comment..."
        const all = Array.from(document.querySelectorAll('*'));
        for (const el of all) {
          const t = (el.innerText || el.textContent || el.getAttribute('placeholder') || '').trim().toLowerCase();
          if (t.includes('write a comment') || t.includes('write a public comment') || t.includes('comment as')) {
            const r = el.getBoundingClientRect();
            if (r.width > 30 && r.height > 15) {
              el.click();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }
        }
        return null;
      });

      if (editorCoords) break;
      await delay(1500);
    }

    if (editorCoords) {
      console.log(`🎯 Found comment box at (${Math.round(editorCoords.x)}, ${Math.round(editorCoords.y)})`);
      await page.mouse.click(editorCoords.x, editorCoords.y);
      await delay(1000);
    } else {
      throw new Error('Facebook comment box not found. Make sure post is public and comments are enabled.');
    }

    // Type the comment naturally
    console.log(`💬 Typing Facebook comment: "${comment.substring(0, 50)}..."`);
    await page.keyboard.type(comment, { delay: 30 });
    await delay(1000);

    // Save proof of typed comment
    try {
      const editorProof = path.join(__dirname, '..', 'public', 'facebook_typed.png');
      await page.screenshot({ path: editorProof });
    } catch {}

    // Intercept Facebook GraphQL mutation response to capture direct comment link / errors
    const graphqlInfo = { commentId: null, commentUrl: null, error: null };
    const onGraphqlResponse = async (res) => {
      try {
        if (!res.url().includes('/api/graphql')) return;
        const body = await res.text();
        if (!body.includes('comment_create') && !body.includes('feedback_add_comment')) return;
        const parsed = extractCommentInfoFromGraphql(body);
        if (parsed.commentId) graphqlInfo.commentId = parsed.commentId;
        if (parsed.commentUrl) graphqlInfo.commentUrl = parsed.commentUrl;
        if (parsed.error && !graphqlInfo.error) graphqlInfo.error = parsed.error;
      } catch {}
    };
    page.on('response', onGraphqlResponse);

    try {
      // Facebook comments submit on pressing Enter
      console.log('🚀 Submitting comment by pressing Enter...');
      await page.keyboard.press('Enter');
      await delay(1500);

      // Some layouts have an explicit send button (paper airplane icon or "Comment" button)
      await page.evaluate(() => {
        const sendBtn = Array.from(document.querySelectorAll('[role="button"], button')).find(b => {
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          return aria === 'comment' || aria === 'post' || aria === 'send' || aria.includes('submit');
        });
        if (sendBtn) sendBtn.click();
      });

      await delay(5000);
    } finally {
      page.off('response', onGraphqlResponse);
    }

    // Proof screenshot
    try {
      const proofPath = path.join(__dirname, '..', 'public', 'facebook_last_post.png');
      await page.screenshot({ path: proofPath });
      console.log('📸 Saved proof screenshot to public/facebook_last_post.png');
    } catch {}

    const finalPostUrl = cleanFbTrackingParams(page.url() || cleanUrl);
    let resolvedCommentUrl = graphqlInfo.commentUrl || (await extractCommentUrlFromDom(page, comment));
    if (!resolvedCommentUrl && graphqlInfo.commentId) {
      try {
        const u = new URL(finalPostUrl);
        u.searchParams.set('comment_id', graphqlInfo.commentId);
        resolvedCommentUrl = u.toString();
      } catch {}
    }

    if (graphqlInfo.error && !resolvedCommentUrl) {
      console.warn(`⚠️ Facebook GraphQL comment warning: ${graphqlInfo.error}`);
    }

    if (account && account.id) {
      recordAccountPostSuccess(account.id);
    }

    return {
      success: true,
      url: finalPostUrl,
      commentUrl: resolvedCommentUrl || null,
      comment,
      account: accountName,
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (account && account.id && /session expired|login|checkpoint/i.test(err.message)) {
      recordAccountExpired(account.id, err.message);
    }
    try {
      const errPath = path.join(__dirname, '..', 'public', 'facebook_last_error.png');
      await page.screenshot({ path: errPath });
      console.warn('📸 Saved debug screenshot to public/facebook_last_error.png');
    } catch {}
    throw err;
  } finally {
    await page.close();
  }
}

async function testConnection() {
  if (!isPuppeteerAvailable()) return { ok: false, message: 'Puppeteer not installed' };
  const status = getCookieStatus();
  if (status.hasCookies && status.valid) {
    return { ok: true, message: `Connected via session cookies (${status.cookieCount} cookies, ${status.accountsCount || 1} account)` };
  }
  return { ok: false, message: 'No valid Facebook session cookies. Please paste cookies in Settings or Accounts.' };
}

const FALLBACK_TRENDING = {
  IN: [
    { title: 'Bollywood Viral Dance & Music Trends', query: 'bollywood dance viral reels', thumb: 'https://images.unsplash.com/photo-1547153760-18fc86324498?w=600&auto=format&fit=crop&q=80', channel: 'Bollywood Hungama' },
    { title: 'Indian Cricket & IPL Top Match Moments', query: 'cricket highlights viral video', thumb: 'https://images.unsplash.com/photo-1531415074868-836332ff4296?w=600&auto=format&fit=crop&q=80', channel: 'CricTracker' },
    { title: 'Desi Memes & Stand-Up Comedy Viral Clips', query: 'desi comedy memes viral', thumb: 'https://images.unsplash.com/photo-1514306191717-452ec28c7814?w=600&auto=format&fit=crop&q=80', channel: 'Desi Humor' },
    { title: 'Indian Street Food & Culinary Viral Shorts', query: 'indian street food viral reels', thumb: 'https://images.unsplash.com/photo-1601050690597-df0568f70950?w=600&auto=format&fit=crop&q=80', channel: 'Foodie Express India' },
    { title: 'Top Hindi Movie Scenes & Dialogues', query: 'hindi movie scene viral', thumb: 'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=600&auto=format&fit=crop&q=80', channel: 'Filmi Buzz' },
    { title: 'Punjabi Beats & Bhangra Viral Trends', query: 'punjabi song viral reel', thumb: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=600&auto=format&fit=crop&q=80', channel: 'Desi Tunes' },
    { title: 'Daily Breaking News India Viral Coverage', query: 'daily news india viral video', thumb: 'https://images.unsplash.com/photo-1585829365295-ab7cd400c167?w=600&auto=format&fit=crop&q=80', channel: 'India Today News' },
    { title: 'Desi Jugaad & Innovation Viral Videos', query: 'desi jugaad viral video', thumb: 'https://images.unsplash.com/photo-1581092160607-ee22621dd758?w=600&auto=format&fit=crop&q=80', channel: 'Tech Jugaad India' },
    { title: 'Indian Wedding Dance & Celebration Viral Clips', query: 'indian wedding dance reel', thumb: 'https://images.unsplash.com/photo-1583939003579-730e3918a45a?w=600&auto=format&fit=crop&q=80', channel: 'Wedding Bells India' },
    { title: 'Motivational Hindi Speeches & Life Lessons', query: 'hindi motivation viral video', thumb: 'https://images.unsplash.com/photo-1475721027785-f74eccf877e2?w=600&auto=format&fit=crop&q=80', channel: 'Inspire India' },
    { title: 'Indian Bike Stunts & Auto Viral Clips', query: 'india viral bike stunt reels', thumb: 'https://images.unsplash.com/photo-1558981403-c5f9899a28bc?w=600&auto=format&fit=crop&q=80', channel: 'Speed India' },
    { title: 'South Indian Blockbusters Hindi Dubbed Scenes', query: 'south movie hindi dubbed viral', thumb: 'https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=600&auto=format&fit=crop&q=80', channel: 'South Cinema Hindi' },
    { title: 'Viral College Campus & Student Funny Moments', query: 'college funny moments india reel', thumb: 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?w=600&auto=format&fit=crop&q=80', channel: 'Campus Masti' },
    { title: 'Indian Village Life & Rural Culture Stories', query: 'village life india viral video', thumb: 'https://images.unsplash.com/photo-1509099836639-18ba1795216d?w=600&auto=format&fit=crop&q=80', channel: 'Desi Gaon' },
    { title: 'Top Spiritual & Bhakti Viral Bhajans', query: 'bhajan bhakti viral video', thumb: 'https://images.unsplash.com/photo-1545063914-a1a6ec821c88?w=600&auto=format&fit=crop&q=80', channel: 'Bhakti Sagar' },
    { title: 'Indian Talent Show & Reality TV Viral Highlights', query: 'indian talent show viral clip', thumb: 'https://images.unsplash.com/photo-1469488865564-c2de10f69f96?w=600&auto=format&fit=crop&q=80', channel: 'Talent Hunt India' },
    { title: 'Hindi Rap & Hip-Hop Underground Trends', query: 'desi hip hop viral reel', thumb: 'https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=600&auto=format&fit=crop&q=80', channel: 'Gully Beats' },
    { title: 'Fitness, Yoga & Gym Motivation India', query: 'desi fitness gym viral reels', thumb: 'https://images.unsplash.com/photo-1517838277536-f5f99be501cd?w=600&auto=format&fit=crop&q=80', channel: 'Fit India' },
    { title: 'Family Drama & Daily Soap Opera Viral Clips', query: 'daily soap viral drama clip', thumb: 'https://images.unsplash.com/photo-1522869635100-9f4c5e86aa37?w=600&auto=format&fit=crop&q=80', channel: 'Desi Drama' },
    { title: 'Cute Indian Kids & Babies Viral Reels', query: 'cute baby funny video india', thumb: 'https://images.unsplash.com/photo-1516627145497-ae6968895b74?w=600&auto=format&fit=crop&q=80', channel: 'Baby Masti' },
  ],
  ID: [
    { title: 'Berita Viral & Trending Hari Ini Indonesia', query: 'berita viral indonesia hari ini', thumb: 'https://images.unsplash.com/photo-1585829365295-ab7cd400c167?w=600&auto=format&fit=crop&q=80', channel: 'Kompas & Detik Viral' },
    { title: 'Komedi & Meme Lucu Ngakak Indonesia', query: 'video lucu viral indonesia', thumb: 'https://images.unsplash.com/photo-1514306191717-452ec28c7814?w=600&auto=format&fit=crop&q=80', channel: 'Dagelan Humor ID' },
    { title: 'Kuliner & Street Food Nusantara Viral', query: 'kuliner viral indonesia reels', thumb: 'https://images.unsplash.com/photo-1601050690597-df0568f70950?w=600&auto=format&fit=crop&q=80', channel: 'Kuliner Nusantara' },
    { title: 'Musik Dangdut & Pop Hits Viral Indonesia', query: 'musik lagu viral indonesia', thumb: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=600&auto=format&fit=crop&q=80', channel: 'Musik Hits ID' },
    { title: 'Timnas Sepak Bola & Olahraga Viral Indonesia', query: 'timnas indonesia viral video', thumb: 'https://images.unsplash.com/photo-1531415074868-836332ff4296?w=600&auto=format&fit=crop&q=80', channel: 'Garuda Sport ID' },
    { title: 'Gaming, Mobile Legends & Esports Viral Clips', query: 'mobile legends viral indonesia', thumb: 'https://images.unsplash.com/photo-1542751371-adc38448a05e?w=600&auto=format&fit=crop&q=80', channel: 'Esports Arena ID' },
    { title: 'Film, Sinetron & Drama Viral Indonesia', query: 'film sinetron viral indonesia', thumb: 'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=600&auto=format&fit=crop&q=80', channel: 'Layar Drama ID' },
    { title: 'Otomotif, Motor & Modifikasi Viral Indonesia', query: 'motor modifikasi viral indonesia', thumb: 'https://images.unsplash.com/photo-1558981403-c5f9899a28bc?w=600&auto=format&fit=crop&q=80', channel: 'Otomotif Nusantara' },
    { title: 'Wisata Bali & Alam Indah Indonesia', query: 'wisata viral indonesia bali', thumb: 'https://images.unsplash.com/photo-1537996194471-e657df975ab4?w=600&auto=format&fit=crop&q=80', channel: 'Pesona Indonesia' },
    { title: 'Motivasi, Bisnis & Inspirasi Sukses', query: 'motivasi sukses viral indonesia', thumb: 'https://images.unsplash.com/photo-1475721027785-f74eccf877e2?w=600&auto=format&fit=crop&q=80', channel: 'Inspirasi Sukses ID' },
  ],
  DEFAULT: [
    { title: 'Top Viral Reels Today', query: 'viral reels trending', thumb: 'https://images.unsplash.com/photo-1611162617213-7d7a39e9b1d7?w=600&auto=format&fit=crop&q=80', channel: 'Facebook Viral' },
    { title: 'Trending Comedy & Humor Clips', query: 'funny comedy video', thumb: 'https://images.unsplash.com/photo-1514306191717-452ec28c7814?w=600&auto=format&fit=crop&q=80', channel: 'Comedy Central' },
    { title: 'World Breaking News & Top Stories', query: 'breaking news today', thumb: 'https://images.unsplash.com/photo-1585829365295-ab7cd400c167?w=600&auto=format&fit=crop&q=80', channel: 'Global News' },
    { title: 'Viral Music Videos & Hits', query: 'music video viral', thumb: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=600&auto=format&fit=crop&q=80', channel: 'Music Trends' },
  ]
};

const FACEBOOK_REGION_DISCOVERY = {
  IN: {
    label: 'India',
    locale: 'hi_IN',
    acceptLang: 'hi-IN,hi;q=0.95,en-IN;q=0.85,en;q=0.7',
    queries: [
      'hindi viral video india',
      'india trending reels hindi',
      'bollywood cricket desi viral video',
      'indian comedy street food viral reels',
    ],
    publicFeeds: [
      'https://www.facebook.com/ndtv/videos/',
      'https://www.facebook.com/aajtak/videos/',
      'https://www.facebook.com/IndiaToday/videos/',
      'https://www.facebook.com/tseriesmusic/videos/',
      'https://www.facebook.com/zeemusiccompany/videos/',
      'https://www.facebook.com/CricTracker/videos/',
      'https://www.facebook.com/watch/?locale=hi_IN',
    ],
  },
  'IN-HG': {
    label: 'India',
    locale: 'en_IN',
    acceptLang: 'en-IN,hi-IN;q=0.9,en;q=0.8',
    queries: [
      'india viral reels desi',
      'bollywood cricket desi memes viral india',
      'indian trending video today',
      'desi comedy viral reels india',
    ],
    publicFeeds: [
      'https://www.facebook.com/ndtv/videos/',
      'https://www.facebook.com/IndiaToday/videos/',
      'https://www.facebook.com/aajtak/videos/',
      'https://www.facebook.com/tseriesmusic/videos/',
      'https://www.facebook.com/zeemusiccompany/videos/',
      'https://www.facebook.com/CricTracker/videos/',
      'https://www.facebook.com/watch/?locale=hi_IN',
    ],
  },
  ID: {
    label: 'Indonesia',
    locale: 'id_ID',
    acceptLang: 'id-ID,id;q=0.95,en;q=0.7',
    queries: ['video viral indonesia terbaru', 'reels viral indonesia hari ini'],
    publicFeeds: [
      'https://www.facebook.com/kompascom/videos/',
      'https://www.facebook.com/detikcom/videos/',
      'https://www.facebook.com/watch/?locale=id_ID',
    ],
  },
  PK: {
    label: 'Pakistan',
    acceptLang: 'ur-PK,ur;q=0.9,en-PK;q=0.8,en;q=0.7',
    queries: ['pakistan viral video urdu', 'pakistani trending reels'],
  },
  BD: {
    label: 'Bangladesh',
    acceptLang: 'bn-BD,bn;q=0.9,en;q=0.7',
    queries: ['bangladesh bangla viral video', 'bangla trending reels'],
  },
  PH: {
    label: 'Philippines',
    acceptLang: 'tl-PH,fil;q=0.9,en-PH;q=0.85,en;q=0.7',
    queries: ['philippines pinoy viral video', 'tagalog trending reels'],
  },
  MY: {
    label: 'Malaysia',
    acceptLang: 'ms-MY,ms;q=0.9,en-MY;q=0.8,en;q=0.7',
    queries: ['video viral malaysia terkini', 'malaysia trending reels'],
  },
  TH: {
    label: 'Thailand',
    acceptLang: 'th-TH,th;q=0.95,en;q=0.7',
    queries: ['คลิปไวรัล ประเทศไทย', 'thai viral video'],
  },
  VN: {
    label: 'Vietnam',
    acceptLang: 'vi-VN,vi;q=0.95,en;q=0.7',
    queries: ['video viral viet nam moi nhat', 'vietnam trending reels'],
  },
  BR: {
    label: 'Brazil',
    acceptLang: 'pt-BR,pt;q=0.95,en;q=0.7',
    queries: ['videos virais brasil', 'reels virais brasil hoje'],
  },
  MX: {
    label: 'Mexico',
    acceptLang: 'es-MX,es;q=0.95,en;q=0.7',
    queries: ['videos virales mexico hoy', 'reels virales mexico'],
  },
  ES: {
    label: 'Spain',
    acceptLang: 'es-ES,es;q=0.95,en;q=0.7',
    queries: ['videos virales espana', 'tendencias videos espana'],
  },
  TR: {
    label: 'Turkey',
    acceptLang: 'tr-TR,tr;q=0.95,en;q=0.7',
    queries: ['turkiye viral videolar', 'kesfet viral video turkce'],
  },
  SA: {
    label: 'Saudi Arabia',
    acceptLang: 'ar-SA,ar;q=0.95,en;q=0.7',
    queries: ['فيديو ترند السعودية', 'viral video arabic'],
  },
  AE: {
    label: 'UAE',
    acceptLang: 'ar-AE,ar;q=0.9,en-AE;q=0.85,en;q=0.7',
    queries: ['dubai uae viral video', 'فيديو ترند الامارات'],
  },
  EG: {
    label: 'Egypt',
    acceptLang: 'ar-EG,ar;q=0.95,en;q=0.7',
    queries: ['فيديو ترند مصر', 'egypt viral video'],
  },
  NG: {
    label: 'Nigeria',
    acceptLang: 'en-NG,en;q=0.9',
    queries: ['nigeria naija viral video', 'lagos trending comedy reels'],
  },
  GB: {
    label: 'UK',
    acceptLang: 'en-GB,en;q=0.9',
    queries: ['uk viral videos trending', 'british viral reels'],
  },
  US: {
    label: 'USA',
    acceptLang: 'en-US,en;q=0.9',
    queries: ['viral reels trending today', 'trending funny viral videos'],
  },
};

async function getTrending(regionCode = 'US', maxResults = 20) {
  const rawCode = (regionCode || 'US').toUpperCase().trim();
  const baseCode = rawCode.split('-')[0];
  const max = Math.min(Number(maxResults) || 20, 50);

  const regionCfg =
    FACEBOOK_REGION_DISCOVERY[rawCode] ||
    FACEBOOK_REGION_DISCOVERY[baseCode] || {
      label: baseCode,
      acceptLang: 'en-US,en;q=0.9',
      queries: [`${baseCode} viral videos trending`, 'viral reels trending today'],
    };

  const regionPopularBadge = `🔥 Popular in ${regionCfg.label}`;

  // 1. Try Live Puppeteer Scraping if available (strictly bounded under 33s to stay well below Nginx 60s HTTP 504 gateway timeout)
  const startedAt = Date.now();
  const HARD_DEADLINE_MS = 32000;

  if (isPuppeteerAvailable()) {
    let browser = null;
    let page = null;
    let directBrowserRef = null;
    try {
      const proxyCheck = await preflightCheckProxyForTrending();
      const usingDirectFallback = Boolean(proxyCheck.fallbackDirect);

      if (usingDirectFallback) {
        const direct = await launchDirectBrowser();
        directBrowserRef = direct.directBrowser;
        page = direct.page;
      } else {
        browser = await getBrowser();
        page = await newPageWithProxy(browser);
      }

      await page.setViewport({ width: 1440, height: 900 }).catch(() => {});
      await page.setUserAgent(getDefaultUserAgent());

      // Authenticate using active rotated Facebook account only when NOT on an unproxied fallback
      const account = getNextAccount();
      const cookiesToUse = account ? account.cookies : loadSavedCookies();
      const hasSessionCookies = !usingDirectFallback && Array.isArray(cookiesToUse) && cookiesToUse.some(c => c.name === 'c_user' || c.name === 'xs');
      if (hasSessionCookies) {
        await ensureLogin(page, cookiesToUse, account ? account.name : 'Facebook Account').catch(() => {});
      }

      // Apply target region's Accept-Language AFTER ensureLogin so Facebook prioritizes regional content
      await page.setExtraHTTPHeaders({
        'Accept-Language': regionCfg.acceptLang,
      }).catch(() => {});

      const queries = regionCfg.queries || ['viral video'];
      const startIdx = Math.floor(Math.random() * queries.length);
      const q1 = queries[startIdx];
      const q2 = queries[(startIdx + 1) % queries.length];

      const candidateUrls = [];
      if (hasSessionCookies) {
        candidateUrls.push(`https://www.facebook.com/watch/search/?q=${encodeURIComponent(q1)}`);
        if (q2 && q2 !== q1) {
          candidateUrls.push(`https://www.facebook.com/watch/search/?q=${encodeURIComponent(q2)}`);
        }
      }
      if (Array.isArray(regionCfg.publicFeeds) && regionCfg.publicFeeds.length > 0) {
        candidateUrls.push(...regionCfg.publicFeeds);
      } else {
        const locQuery = regionCfg.locale ? `?locale=${regionCfg.locale}` : '';
        candidateUrls.push(`https://www.facebook.com/watch/${locQuery}`);
      }

      const collected = [];
      const seenVideoIds = new Set();
      const seenTitles = new Set();
      let consecutiveLoginRedirects = 0;
      let capturedDebugShot = false;

      for (let idx = 0; idx < candidateUrls.length; idx++) {
        if (collected.length >= max) break;
        const remainingMs = HARD_DEADLINE_MS - (Date.now() - startedAt);
        if (remainingMs < 3500) {
          console.log(`⏱️ Reached time budget with ${collected.length} live videos — returning promptly before Nginx timeout.`);
          break;
        }

        const targetUrl = candidateUrls[idx];
        console.log(`🌐 Scraping Facebook [${rawCode}] videos from: ${targetUrl}`);
        let gotoErrMsg = '';
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(8500, remainingMs) }).catch((e) => {
          gotoErrMsg = e.message || '';
        });

        const isConnFailure =
          page.url().startsWith('chrome-error://') ||
          page.url() === 'about:blank' ||
          /ERR_PROXY|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_EMPTY_RESPONSE|ERR_SOCKS|Navigation timeout/i.test(gotoErrMsg);

        if (isConnFailure) {
          console.warn(`⚠️ Skipping unreachable feed ${targetUrl} (${gotoErrMsg || 'connection error'})`);
          if (idx === 0 && !usingDirectFallback && process.env.PROXYLAB_ENABLED !== 'true') {
            throw new Error(`Network unreachable while loading Facebook (${gotoErrMsg || 'chrome-error'})`);
          }
          continue;
        }

        await page.waitForFunction(() => {
          return document.querySelectorAll('a[href*="/watch"], a[href*="/reel"], a[href*="/videos/"]').length > 1;
        }, { timeout: 4000 }).catch(() => {});

        await delay(700);
        await dismissOverlays(page);

        // Check if redirected to /login or /checkpoint
        const isHardLoginRedirect = await page.evaluate(() => {
          const u = window.location.href;
          return u.includes('/login') || u.includes('/checkpoint');
        }).catch(() => false);

        if (isHardLoginRedirect) {
          consecutiveLoginRedirects++;
          console.warn(`⚠️ Facebook redirected ${targetUrl} to login (${consecutiveLoginRedirects}/2)...`);
          if (consecutiveLoginRedirects >= 2) {
            console.warn('⚠️ Meta blocked direct datacenter IP on public pages — returning curated regional feeds before timeout.');
            break;
          }
          continue;
        }
        consecutiveLoginRedirects = 0;

        // Fast 2-step scroll to trigger lazy loading within time budget
        for (let s = 0; s < 2; s++) {
          if (Date.now() - startedAt > HARD_DEADLINE_MS) break;
          await page.evaluate(() => window.scrollBy(0, 1800)).catch(() => {});
          await delay(550);
          await dismissOverlays(page);
        }

        if (!capturedDebugShot) {
          capturedDebugShot = true;
          await page.screenshot({ path: path.join(__dirname, '..', 'public', 'facebook_trending_debug.png') }).catch(() => {});
        }

        const pageFallbackChannel = (() => {
          const m = targetUrl.match(/facebook\.com\/([^/?#]+)\/videos/i);
          return m ? m[1] : '';
        })();

        const batch = await page.evaluate((limit, defaultChannel) => {
          const items = [];
          const pageTitleClean = (document.title || '').replace(/\s*\|\s*Facebook.*$/i, '').replace(/\s*-\s*Videos.*$/i, '').trim();
          const UI_NOISE = new Set([
            'watch', 'home', 'live', 'reels', 'shows', 'explore', 'saved videos',
            'your videos', 'log in', 'sign up', 'facebook', 'video', 'videos',
            'all videos', 'most popular', 'playlists', 'see all', 'more',
            'सबसे लोकप्रिय', 'सभी वीडियो', 'प्लेलिस्ट', 'रील', 'लाइव',
          ]);

          function getFbId(url) {
            if (!url) return null;
            const v = url.match(/[?&]v=(\d{6,25})/);
            if (v) return v[1];
            const r = url.match(/\/(?:reel|reels|videos)\/(\d{6,25})/);
            if (r) return r[1];
            return null;
          }

          const links = Array.from(
            document.querySelectorAll('a[href*="/watch"], a[href*="/reel/"], a[href*="/reels/"], a[href*="/videos/"]')
          );

          for (const a of links) {
            if (items.length >= limit) break;
            const rawHref = a.href || '';
            if (!rawHref) continue;

            // Skip comment permalink sub-links and sidebar navigation hubs
            if (
              rawHref.includes('comment_id=') ||
              rawHref.includes('/search') ||
              rawHref.includes('/topic/') ||
              rawHref.includes('/shows') ||
              rawHref.includes('/live') ||
              rawHref.includes('/saved') ||
              rawHref.includes('/hashtag/') ||
              rawHref.includes('/login')
            ) continue;

            // Strictly require a real numeric Facebook Video or Reel ID
            const vidId = getFbId(rawHref);
            if (!vidId) continue;

            const card = a.closest('div[role="article"]') || a.closest('div[role="feed"] > div') || a.parentElement?.parentElement || a.parentElement;

            // Extract meaningful caption/title (skip duration badges like "0:45" or single-word nav labels)
            let title = '';
            const textNodes = card
              ? Array.from(card.querySelectorAll('div[dir="auto"], span[dir="auto"], h2, h3, span'))
              : [a];
            for (const node of textNodes) {
              const txt = (node.innerText || '').trim().replace(/\s+/g, ' ');
              if (!txt || txt.length < 8) continue;
              if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(txt)) continue;
              if (/^[\d.,]+[KMB]?\s*(views|likes|comments|shares)?$/i.test(txt)) continue;
              if (UI_NOISE.has(txt.toLowerCase())) continue;
              if (pageTitleClean && txt.toLowerCase() === pageTitleClean.toLowerCase()) continue;
              title = txt;
              break;
            }
            if (!title) {
              const fallbackTxt = (a.getAttribute('aria-label') || a.innerText || '').trim().replace(/\s+/g, ' ');
              if (fallbackTxt.length >= 8 && !UI_NOISE.has(fallbackTxt.toLowerCase())) {
                title = fallbackTxt;
              }
            }

            const img = (a.querySelector('img') || (card ? card.querySelector('img[src*="fbcdn"], img[src*="scontent"], img') : null));
            const thumb = img && img.src && img.src.startsWith('http') ? img.src : '';

            const authorEl = card ? card.querySelector('strong, h3 span, a[role="link"] span') : null;
            const authorTxt = (authorEl ? authorEl.innerText : '').trim().replace(/\s+/g, ' ');
            const channel = (authorTxt && authorTxt.length < 50 && !UI_NOISE.has(authorTxt.toLowerCase()) && !/^\d{1,2}:\d{2}$/.test(authorTxt))
              ? authorTxt
              : (pageTitleClean || defaultChannel || '');

            const isReel = rawHref.includes('/reel/') || rawHref.includes('/reels/');
            const cleanHref = isReel
              ? `https://www.facebook.com/reel/${vidId}`
              : `https://www.facebook.com/watch/?v=${vidId}`;

            items.push({
              vidId,
              title,
              url: cleanHref,
              thumbnail: thumb,
              channel,
              isReel,
            });
          }
          return items;
        }, max * 2, pageFallbackChannel);

        for (const item of batch) {
          if (collected.length >= max) break;
          if (seenVideoIds.has(item.vidId)) continue;
          if (item.title && seenTitles.has(item.title.toLowerCase())) continue;

          seenVideoIds.add(item.vidId);
          if (item.title) seenTitles.add(item.title.toLowerCase());

          collected.push({
            id: `fb_${item.vidId}`,
            title: item.title
              ? item.title.slice(0, 110)
              : `${regionCfg.label} Facebook ${item.isReel ? 'Reel' : 'Video'} #${collected.length + 1}`,
            url: item.url,
            thumbnail: item.thumbnail || 'https://images.unsplash.com/photo-1611162617213-7d7a39e9b1d7?w=600&auto=format&fit=crop&q=80',
            channel: item.channel ? `${item.channel} • Facebook ${baseCode}` : `Facebook ${regionCfg.label}`,
            views: `🔥 Live • ${regionCfg.label}`,
          });
        }
      }

      if (collected.length > 0) {
        console.log(`✅ Scraped ${collected.length} unique live Facebook [${rawCode}] videos/reels!`);
        if (collected.length >= max) {
          return collected.slice(0, max);
        }
        // Top up remaining slots only if fewer than max live videos were found
        const fallbackPool = FALLBACK_TRENDING[baseCode] || FALLBACK_TRENDING.DEFAULT;
        const fallbacks = fallbackPool.map((item, i) => ({
          id: `fb_fallback_${baseCode}_${i}`,
          title: item.title,
          url: `https://www.facebook.com/search/videos/?q=${encodeURIComponent(item.query)}`,
          thumbnail: item.thumb,
          channel: `${item.channel} • Facebook ${baseCode}`,
          views: regionPopularBadge,
        }));
        for (const fb of fallbacks) {
          if (collected.length >= max) break;
          if (!collected.some(c => c.title === fb.title)) {
            collected.push(fb);
          }
        }
        return collected;
      }
    } catch (scrapeErr) {
      console.warn(`⚠️ Puppeteer Facebook [${rawCode}] scrape fallback: ${scrapeErr.message}`);
    } finally {
      if (page) await page.close().catch(() => {});
      if (directBrowserRef) await directBrowserRef.close().catch(() => {});
    }
  }

  // 2. Curated Regional Search Topics Fallback (auto-resolved to direct video by resolveDirectVideoUrl on post)
  const list = FALLBACK_TRENDING[baseCode] || FALLBACK_TRENDING.DEFAULT;
  return list.slice(0, max).map((item, i) => ({
    id: `fb_${baseCode}_${i}`,
    title: item.title,
    url: `https://www.facebook.com/search/videos/?q=${encodeURIComponent(item.query)}`,
    thumbnail: item.thumb,
    channel: `${item.channel} • Facebook ${baseCode}`,
    views: regionPopularBadge,
  }));
}

module.exports = {
  ...META,
  isConfigured,
  testConnection,
  postComment,
  getTrending,
  getCookieStatus,
  saveCookies,
  getAccountsList,
  saveAccount,
  deleteAccount,
  getNextAccount,
};
