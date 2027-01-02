// ============================================================
// platforms/browser.js — Shared Puppeteer browser manager
// ============================================================
const fs = require('fs');
const path = require('path');
let puppeteer;

try {
  // Use native Puppeteer v22+ directly with modern evaluateOnNewDocument stealth evasions
  // (avoids puppeteer-extra-plugin-stealth@2.11 "Requesting main frame too early!" & TargetCloseError crashes on Node 20+/24+)
  puppeteer = require('puppeteer');
  console.log('✅ Puppeteer loaded with native stealth evasions');
} catch {
  try {
    puppeteer = require('puppeteer-extra');
    console.log('✅ Puppeteer-extra loaded');
  } catch {
    puppeteer = null;
    console.warn('⚠️ Puppeteer not installed — TikTok/Instagram/Facebook disabled');
  }
}

let browser = null;
let lastUsed = 0;
let currentProxyKey = '';
const IDLE_TIMEOUT = 10 * 60 * 1000; // close after 10 min idle

async function getBrowser() {
  if (!puppeteer) throw new Error('Puppeteer not installed. Run: npm install puppeteer');

  const proxyKey = `${process.env.PROXYLAB_ENABLED}:${process.env.PROXYLAB_HOST}:${process.env.PROXYLAB_PORT}:${process.env.PROXYLAB_USERNAME}:${process.env.PROXYLAB_PASSWORD || ''}`;

  if (browser) {
    try {
      if (currentProxyKey !== proxyKey) {
        console.log('🔄 Proxy settings changed — restarting browser with new proxy...');
        await browser.close().catch(() => {});
        browser = null;
      } else if (browser.isConnected() && (Date.now() - lastUsed) < IDLE_TIMEOUT) {
        lastUsed = Date.now();
        return browser;
      }
    } catch {}
    try { await browser.close(); } catch {}
    browser = null;
  }

  currentProxyKey = proxyKey;

  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1280,800',
  ];

  // If proxy is enabled in .env, route Puppeteer through proxy (vital for TikTok in restricted regions like India)
  if (process.env.PROXYLAB_ENABLED === 'true' && process.env.PROXYLAB_HOST) {
    const port = process.env.PROXYLAB_PORT || '8080';
    args.push(`--proxy-server=http://${process.env.PROXYLAB_HOST}:${port}`);
    console.log(`🛡️ Puppeteer using proxy: ${process.env.PROXYLAB_HOST}:${port}`);
  }

  const isHeadless = process.env.PUPPETEER_HEADLESS !== 'false';
  const launchOptions = {
    headless: isHeadless,
    args,
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: { width: 1280, height: 800 },
  };

  const exe = resolveChromeExecutable();
  if (exe) launchOptions.executablePath = exe;

  browser = await puppeteer.launch(launchOptions);
  lastUsed = Date.now();
  return browser;
}

function resolveChromeExecutable() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH && fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  // Dynamically scan Linux Puppeteer cache directories for any installed Chrome version (newest first)
  for (const cacheRoot of ['/root/.cache/puppeteer/chrome', '/home/ubuntu/.cache/puppeteer/chrome']) {
    try {
      if (fs.existsSync(cacheRoot)) {
        const versions = fs.readdirSync(cacheRoot).sort().reverse();
        for (const ver of versions) {
          const bin = path.join(cacheRoot, ver, 'chrome-linux64', 'chrome');
          if (fs.existsSync(bin)) return bin;
        }
      }
    } catch {}
  }

  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch {}
  }
  return undefined;
}

async function launchDirectBrowser() {
  if (!puppeteer) throw new Error('Puppeteer not installed. Run: npm install puppeteer');
  const launchOptions = {
    headless: process.env.PUPPETEER_HEADLESS !== 'false',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,800',
    ],
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: { width: 1280, height: 800 },
  };
  const exe = resolveChromeExecutable();
  if (exe) launchOptions.executablePath = exe;
  const directBrowser = await puppeteer.launch(launchOptions);
  const page = await directBrowser.newPage();
  await applyStealthEvasions(page);
  return { directBrowser, page };
}

async function applyStealthEvasions(page) {
  try {
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      if (!window.chrome) {
        window.chrome = { runtime: {}, loadTimes: () => ({}), csi: () => ({}) };
      }
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
      Object.defineProperty(navigator, 'plugins', {
        get: () => [
          { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer' },
          { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai' },
          { name: 'Native Client', filename: 'internal-nacl-plugin' },
        ],
      });
    });
  } catch {}
}

async function newPageWithProxy(browserInstance) {
  const page = await browserInstance.newPage();
  await applyStealthEvasions(page);
  if (process.env.PROXYLAB_ENABLED === 'true' && process.env.PROXYLAB_USERNAME && process.env.PROXYLAB_PASSWORD) {
    let uname = (process.env.PROXYLAB_USERNAME || '').trim();
    if (uname.includes('session-') && !uname.includes('_life-')) {
      uname += '_life-120';
      process.env.PROXYLAB_USERNAME = uname;
    }
    await page.authenticate({
      username: uname,
      password: (process.env.PROXYLAB_PASSWORD || '').trim(),
    });
  }
  return page;
}

async function closeBrowser() {
  if (browser) {
    try { await browser.close(); } catch {}
    browser = null;
  }
}

function rotateProxySession() {
  const currentUsername = (process.env.PROXYLAB_USERNAME || '').trim();
  if (!currentUsername) return null;

  const randSuffix = 's' + Math.random().toString(36).substring(2, 8);
  let updatedUsername;
  if (currentUsername.includes('session-')) {
    if (currentUsername.includes('_life-')) {
      updatedUsername = currentUsername.replace(/session-[^_]+/, `session-${randSuffix}`);
    } else {
      updatedUsername = currentUsername.replace(/session-[^_]+/, `session-${randSuffix}`) + '_life-120';
    }
  } else {
    updatedUsername = `${currentUsername}_session-${randSuffix}_life-120`;
  }

  process.env.PROXYLAB_USERNAME = updatedUsername;

  // Persist to .env if present
  try {
    const cleanUpdated = String(updatedUsername).replace(/[\r\n]+/g, '');
    const envPath = path.join(__dirname, '..', '.env');
    if (fs.existsSync(envPath)) {
      let content = fs.readFileSync(envPath, 'utf8');
      if (content.includes('PROXYLAB_USERNAME=')) {
        content = content.replace(/^PROXYLAB_USERNAME=.*/gm, () => `PROXYLAB_USERNAME=${cleanUpdated}`);
        fs.writeFileSync(envPath, content, 'utf8');
      }
    }
  } catch {}

  console.log(`🔄 Rotated proxy session: new username is "${updatedUsername}"`);
  return updatedUsername;
}

function isPuppeteerAvailable() {
  return puppeteer !== null;
}

function getDefaultUserAgent() {
  return process.platform === 'win32'
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
}

module.exports = { getBrowser, newPageWithProxy, launchDirectBrowser, closeBrowser, rotateProxySession, isPuppeteerAvailable, getDefaultUserAgent };
