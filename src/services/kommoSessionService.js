require('dotenv').config();
const puppeteer = require('puppeteer');
const KommoSession = require('../models/KommoSession');

const SESSION_TTL_MS = 48 * 60 * 60 * 1000; // 48 horas

// Refrescos en curso por subdominio, para que llamadas concurrentes reutilicen
// el mismo browser en vez de lanzar uno cada una (causaba EAGAIN por falta de recursos)
const pendingRefreshes = new Map();

// Un navegador a la vez por proceso, con cooldown y diagnóstico de recursos.
const { createBrowserManager } = require('../utils/kommoBrowser');
const browserManager = createBrowserManager({
  launch: () => puppeteer.launch({
    headless: true,
    timeout: 30000,
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--disable-gpu', '--no-zygote', '--disable-extensions',
      '--disable-background-networking', '--disable-default-apps',
      '--disable-sync', '--disable-translate', '--mute-audio', '--no-first-run',
    ],
  }),
});

// Verifica si las cookies en DB son válidas (menos de 48h)
async function isSessionValid(subdominio) {
  await KommoSession.ready;
  const record = await KommoSession.findOne({ where: { domain: subdominio } });
  return sessionIsUsable(record);
}

function sessionIsUsable(record) {
  if (!record?.cookie_header || !record.user_agent || !record.session_id || !record.csrf_token) return false;
  const age = Date.now() - new Date(record.obtained_at).getTime();
  const expires = new Date(record.expires_at).getTime();
  return Number.isFinite(age) && age >= 0 && age < SESSION_TTL_MS && expires > Date.now();
}

function refreshKommoSession(subdominio) {
  if (pendingRefreshes.has(subdominio)) {
    return pendingRefreshes.get(subdominio);
  }

  const promise = browserManager.runExclusive(() => doRefreshKommoSession(subdominio)).finally(() => {
    pendingRefreshes.delete(subdominio);
  });
  pendingRefreshes.set(subdominio, promise);
  return promise;
}

// Lanza Puppeteer, hace login y guarda las cookies en DB
async function doRefreshKommoSession(subdominio) {
  await KommoSession.ready;
  console.log(`[KommoSession] Iniciando sesión en Kommo con Puppeteer (subdominio: ${subdominio})...`);

  const browser = await browserManager.launch();

  try {
    const page = await browser.newPage();
    const baseUrl = `https://${subdominio}.kommo.com`;
    await page.goto(baseUrl, { waitUntil: 'networkidle2', timeout: 30000 });

    await page.waitForSelector('input[name="USER_LOGIN"], input[type="email"]', { timeout: 10000 });
    await page.type('input[name="USER_LOGIN"], input[type="email"]', process.env.KOMMO_EMAIL);
    await page.type('input[name="USER_PASSWORD"], input[type="password"]', process.env.KOMMO_PASSWORD);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }),
      page.click('button[type="submit"], input[type="submit"]'),
    ]);

    // Volver al dominio de la cuenta confirma que no guardamos cookies de la
    // pantalla de autorización o de un redirect intermedio del login.
    const landing = await page.goto(baseUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    const currentUrl = new URL(page.url());
    const loginInput = await page.$('input[name="USER_LOGIN"], input[name="USER_PASSWORD"], input[type="password"]');
    const title = await page.title();
    if (!landing?.ok() || currentUrl.origin !== baseUrl || loginInput || /authorization|авторизац/i.test(title)) {
      const error = new Error('El login de Kommo no terminó en una sesión autenticada de la cuenta. Revisa credenciales, MFA o permisos de acceso.');
      error.code = 'KOMMO_SESSION_LOGIN_FAILED';
      throw error;
    }
    // Cookies aplicables al endpoint real, incluidas las que tienen path /ajax.
    const cookies = await page.cookies(`${baseUrl}/ajax/v2/salesbot`);
    const cookieHeader = cookies
      .filter(c => c && c.name && typeof c.value !== 'undefined')
      .map(c => `${c.name}=${c.value}`)
      .join('; ');
    const sessionId = cookies.find(c => c.name === 'session_id')?.value;
    const csrfToken = cookies.find(c => c.name === 'csrf_token')?.value;

    if (!sessionId || !csrfToken) {
      const names = cookies.map(c => c.name).join(', ');
      throw new Error(`No se encontraron las cookies. Cookies disponibles: ${names}`);
    }

    const userAgent = await page.evaluate(() => navigator.userAgent);
    const obtainedAt = new Date();
    const authExpiry = cookies.filter(c => ['session_id', 'csrf_token'].includes(c.name) && c.expires > 0)
      .map(c => c.expires * 1000);
    const expiresAt = new Date(Math.min(obtainedAt.getTime() + SESSION_TTL_MS, ...authExpiry));
    if (expiresAt <= obtainedAt) throw new Error('Las cookies obtenidas de Kommo ya están expiradas.');

    await KommoSession.upsert({
      domain: subdominio,
      session_id: sessionId,
      csrf_token: csrfToken,
      cookie_header: cookieHeader,
      user_agent: userAgent,
      obtained_at: obtainedAt,
      expires_at: expiresAt,
    });

    console.log('[KommoSession] Sesión completa guardada en DB.');
    return { sessionId, csrfToken, cookieHeader, userAgent };
  } finally {
    await browserManager.close(browser);
  }
}

// Lee las cookies desde DB. Lanza error si no existen o están expiradas.
async function getKommoSessionFromDB(subdominio) {
  await KommoSession.ready;
  const record = await KommoSession.findOne({ where: { domain: subdominio } });
  if (!record) throw new Error('[KommoSession] No hay cookies de sesión en DB. Reinicia el servidor.');

  if (!sessionIsUsable(record)) throw new Error('[KommoSession] Sesión incompleta, invalidada o expirada; requiere renovar login.');
  const age = Date.now() - new Date(record.obtained_at).getTime();

  console.log(`[KommoSession] Usando cookies cacheadas (${Math.round(age / 3600000)}h de antigüedad)`);
  return { sessionId: record.session_id, csrfToken: record.csrf_token,
    cookieHeader: record.cookie_header, userAgent: record.user_agent };
}

async function invalidateKommoSession(subdominio, sessionId, csrfToken) {
  await KommoSession.ready;
  // No invalidar una sesión más nueva que otra petición ya haya renovado.
  await KommoSession.update({ expires_at: new Date(0) }, {
    where: { domain: subdominio, session_id: sessionId, csrf_token: csrfToken },
  });
}

// Llamar al iniciar el servidor: refresca solo si es necesario
async function initializeKommoSession() {
  const subdominio = process.env.SUBDOMINIO;
  const valid = await isSessionValid(subdominio);
  if (valid) {
    console.log('[KommoSession] Cookies de sesión válidas en DB, no es necesario renovar.');
    return;
  }
  await refreshKommoSession(subdominio);
}

module.exports = { initializeKommoSession, refreshKommoSession, getKommoSessionFromDB, invalidateKommoSession };
