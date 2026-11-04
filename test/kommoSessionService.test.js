const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

function loadSessionService({ newPageFails = false, loginFails = false, legacy = false } = {}) {
  const servicePath = path.resolve(__dirname, '../src/services/kommoSessionService.js');
  const localRequire = createRequire(servicePath);
  const counts = { launches: 0, closes: 0, writes: 0, active: 0, maxActive: 0 };
  let saved = legacy ? { session_id: 'old', csrf_token: 'old', obtained_at: new Date() } : null;
  const browser = {
    async newPage() {
      if (newPageFails) throw new Error('newPage falló');
      let currentUrl;
      return { async goto(url) { currentUrl = url; return { ok: () => true }; }, async waitForSelector() {}, async type() {}, async waitForNavigation() {}, async click() {},
        url: () => currentUrl, async $() { return loginFails ? {} : null; }, async title() { return loginFails ? 'Kommo: Authorization' : 'Kommo'; },
        async evaluate() { return 'Synthetic Browser'; },
        async cookies(url) {
          assert.match(url, /\/ajax\/v2\/salesbot$/);
          return [{ name: 'session_id', value: 'test' }, { name: 'csrf_token', value: 'test' }, { name: 'additional_auth', value: 'needed' }];
        } };
    },
    async close() { counts.closes++; counts.active--; },
  };
  const context = { module: { exports: {} }, process: { env: { KOMMO_EMAIL: 'synthetic', KOMMO_PASSWORD: 'synthetic' } },
    URL, console: { log() {}, warn() {}, error() {} }, require(name) {
      if (name === 'dotenv') return { config() {} };
      if (name === 'puppeteer') return { async launch() {
        counts.launches++;
        counts.active++;
        counts.maxActive = Math.max(counts.maxActive, counts.active);
        return browser;
      } };
      if (name === '../models/KommoSession') return {
        async upsert(record) { counts.writes++; saved = record; }, async findOne() { return saved; },
        async update(values, { where }) { if (saved?.session_id === where.session_id && saved?.csrf_token === where.csrf_token) Object.assign(saved, values); },
      };
      return localRequire(name);
    } };
  vm.runInNewContext(fs.readFileSync(servicePath, 'utf8'), context, { filename: servicePath });
  return { service: context.module.exports, counts };
}

test('peticiones simultáneas del mismo dominio comparten login, escritura y cierre', async () => {
  const { service, counts } = loadSessionService();
  const results = await Promise.all(Array.from({ length: 20 }, () => service.refreshKommoSession('test')));
  assert.equal(counts.launches, 1);
  assert.equal(counts.writes, 1);
  assert.equal(counts.closes, 1);
  assert.ok(results.every(value => value.sessionId === 'test'));
});

test('dominios distintos no mantienen navegadores abiertos al mismo tiempo', async () => {
  const { service, counts } = loadSessionService();
  await Promise.all(['test1', 'test2', 'test3'].map(domain => service.refreshKommoSession(domain)));
  assert.equal(counts.launches, 3);
  assert.equal(counts.closes, 3);
  assert.equal(counts.maxActive, 1);
});

test('persiste todas las cookies y el user-agent sin perderlos al leer de DB', async () => {
  const { service } = loadSessionService();
  const fresh = await service.refreshKommoSession('test');
  const cached = await service.getKommoSessionFromDB('test');
  assert.equal(cached.cookieHeader, fresh.cookieHeader);
  assert.match(cached.cookieHeader, /additional_auth=needed/);
  assert.equal(cached.userAgent, 'Synthetic Browser');
});

test('no guarda cookies si el login sigue mostrando autorización', async () => {
  const { service, counts } = loadSessionService({ loginFails: true });
  await assert.rejects(service.refreshKommoSession('test'), { code: 'KOMMO_SESSION_LOGIN_FAILED' });
  assert.equal(counts.writes, 0);
  assert.equal(counts.closes, 1);
});

test('sesiones antiguas incompletas fuerzan renovación en vez de reconstruir dos cookies', async () => {
  const { service } = loadSessionService({ legacy: true });
  await assert.rejects(service.getKommoSessionFromDB('test'), /incompleta/);
});

test('invalidación condicional no elimina otra sesión y una rechazada no se reutiliza', async () => {
  const { service } = loadSessionService();
  await service.refreshKommoSession('test');
  await service.invalidateKommoSession('test', 'old', 'old');
  assert.equal((await service.getKommoSessionFromDB('test')).sessionId, 'test');
  await service.invalidateKommoSession('test', 'test', 'test');
  await assert.rejects(service.getKommoSessionFromDB('test'), /invalidada/);
});

test('un error de página cierra Chrome y libera la renovación pendiente', async () => {
  const { service, counts } = loadSessionService({ newPageFails: true });
  await assert.rejects(service.refreshKommoSession('test'), /newPage falló/);
  await assert.rejects(service.refreshKommoSession('test'), /newPage falló/);
  assert.equal(counts.launches, 2);
  assert.equal(counts.closes, 2);
  assert.equal(counts.writes, 0);
  assert.equal(counts.active, 0);
});

test('endpoint de renovación informa 503 y Retry-After para recursos agotados', async () => {
  const controllerPath = path.resolve(__dirname, '../src/controllers/sessionController.js');
  const context = { module: { exports: {} }, process: { env: { INTERNAL_TOKEN: 'synthetic' } }, console: { error() {} },
    require() { return { async refreshKommoSession() {
      const error = new Error('Chrome sin recursos');
      error.code = 'KOMMO_BROWSER_RESOURCE_EXHAUSTED';
      error.retryAfterMs = 45001;
      throw error;
    } }; } };
  vm.runInNewContext(fs.readFileSync(controllerPath, 'utf8'), context, { filename: controllerPath });
  const controller = new context.module.exports();
  const response = { headers: {}, set(key, value) { this.headers[key] = value; return this; },
    status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
  await controller.refresh({ header() { return 'synthetic'; } }, response);
  assert.equal(response.statusCode, 503);
  assert.equal(response.headers['Retry-After'], '46');
  assert.equal(response.body.success, false);
  assert.equal(response.body.retryAfterSeconds, 46);
});
