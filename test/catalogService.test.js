// Ejercitar el flujo real sin OpenAI, Kommo ni credenciales de producción.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { createRequire } = require('module');
const servicePath = path.resolve(__dirname, '../src/services/openaiService.js');
const localRequire = createRequire(servicePath);
let ajaxFetch = async () => { throw new Error('Petición no simulada'); };
const sandbox = { module: { exports: {} }, process: { env: {} }, console: { log() {}, warn() {}, error() {}, info() {} },
  setTimeout, require(name) {
    if (name === 'dotenv') return { config() {} };
    if (name === 'openai') return class {};
    if (name === 'node-fetch') return (...args) => ajaxFetch(...args);
    if (name.startsWith('./')) return {};
    return localRequire(name);
  } };
vm.runInNewContext(fs.readFileSync(servicePath, 'utf8'), sandbox, { filename: servicePath });
const Service = sandbox.module.exports;
function message(text) { return { id: 'response_test', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }; }
function call(name, args) { return { type: 'function_call', name, call_id: name, arguments: JSON.stringify(args) }; }
function service() {
  const instance = new Service();
  instance.actions = [];
  instance.getInterest = async (action, lead) => { instance.actions.push({ action, lead }); return { success: true }; };
  return instance;
}

test('Neto sin color devuelve una pregunta segura y conserva el diálogo para confirmar', async () => {
  const instance = service();
  const id = await instance.createdConversation();
  instance.updateConversationContext(id, { messages: [{ role: 'user', content: 'Aluzinc TR4 0.30 mm, 1 de 5 m y 1 de 3.60 m' }], lastResponseId: 'previous' });
  const search = call('buscar_producto', { tipo: 'cobertura_aluzinc', formato: 'TR4', modelo: 'RECTO', espesor: '0.30 MM', color: 'NATURAL', condicion: 'NETO' });
  instance.streamOpenAIResponse = async () => ({ currentResponse: { id: 'bad', output: [search] }, toolCallItems: [search] });
  const text = await instance.createResponse('Neto', id, 'lead_test');
  assert.match(text, /Qué color/);
  assert.doesNotMatch(text, /S\//);
  assert.equal(instance.actions.length, 0);
  assert.equal(instance.getConversationContext(id).lastResponseId, null);
  assert.equal(instance.getConversationContext(id).verifiedQuote, false);
  assert.equal(instance.getConversationContext(id).messages.at(-1).content, text);
  instance.streamOpenAIResponse = async request => {
    assert.equal(request.input[0].role, 'system');
    assert.ok(request.input.some(message => message.content === 'Neto'));
    return { currentResponse: message('Gracias por confirmar Azul.'), toolCallItems: [] };
  };
  assert.match(await instance.createResponse('Azul', id, 'lead_test'), /Azul/);
});

test('consulta de tornillos se deriva sin invocar el modelo y borra contexto contaminado', async () => {
  const instance = service();
  const id = await instance.createdConversation();
  let called = false;
  instance.streamOpenAIResponse = async () => { called = true; throw new Error('No debe llamarse'); };
  const text = await instance.createResponse('Tornillos autoperforantes azules para 116 m²', id, 'lead_test');
  assert.match(text, /confirmar.*asesor/);
  assert.equal(called, false);
  assert.equal(instance.actions[0].action, 'ASESOR');
  instance.updateConversationContext(id, { messages: [{ role: 'assistant', content: '310 tornillos por S/ 930' }], lastResponseId: 'bad' });
  await instance.createResponse('Ok', id, 'lead_test');
  assert.equal(called, false);
  assert.equal(instance.getConversationContext(id).lastResponseId, null);
});

test('respuesta inventada sin herramientas no llega al cliente ni a la memoria', async () => {
  const instance = service();
  const id = await instance.createdConversation();
  const bad = message('Se necesitan 8 tornillos por m². Total S/ 930.00');
  instance.streamOpenAIResponse = async () => ({ currentResponse: bad, toolCallItems: [] });
  assert.match(await instance.createResponse('¿Qué accesorios necesito?', id, 'lead_test'), /confirmar/);
  assert.equal(instance.getConversationContext(id).messages.length, 0);
  assert.equal(instance.actions[0].action, 'ASESOR');
});

test('precio inventado tras una búsqueda fallida bloquea cierre y deriva', async () => {
  const instance = service();
  const calls = [call('calcular_cotizacion', { items: [{ producto_id: 'inventado', tipo_producto: 'accesorios_aluzinc',
    descripcion: 'Tornillos 0.30 mm gris', modo: 'unidades', cantidad_unidades: 310, precio_unitario: 3 }] }),
    call('cotizado', { action_id: 'COTIZADO' })];
  instance.streamOpenAIResponse = async () => ({ currentResponse: { id: 'test', output: calls }, toolCallItems: calls });
  instance.openai.responses = { create: async () => message('Total S/ 930.00') };
  assert.match(await instance.createResponse('Sí, con eso', null, 'lead_test'), /confirmar/);
  assert.deepEqual(instance.actions.map(a => a.action), ['ASESOR']);
});

test('búsqueda y cálculo verificados permiten una cotización válida y guardan contexto', async () => {
  const instance = service();
  const id = await instance.createdConversation();
  const search = call('buscar_producto', { tipo: 'cobertura_upvc', espesor: '2.00 MM', color: 'AZUL' });
  instance.streamOpenAIResponse = async () => ({ currentResponse: { id: 'test', output: [search] }, toolCallItems: [search] });
  let round = 0;
  instance.openai.responses = { create: async ({ input }) => {
    const output = JSON.parse(input[0].output);
    if (round++ === 0) {
      assert.equal(output.encontrado, true);
      return { id: 'quote', output: [call('calcular_cotizacion', { items: [{ producto_id: output.producto_id,
        tipo_producto: 'cobertura_upvc', modo: 'planchas', cantidad_planchas: 10, largo_m: 3.9 }] })] };
    }
    assert.equal(output.success, true);
    return message(`Total: S/ ${output.total.toFixed(2)}`);
  } };
  const text = await instance.createResponse('10 planchas UPVC azul de 2 mm, largo 3.90 m', id, 'lead_test');
  assert.match(text, /^Total: S\//);
  assert.equal(instance.actions.length, 0);
  assert.equal(instance.getConversationContext(id).verifiedQuote, true);
  assert.equal(instance.getConversationContext(id).messages[1].content, text);
});

test('no ejecuta un cierre pendiente si el texto final resulta inventado', async () => {
  const instance = service();
  const final = call('finalizado', { action_id: 'FINALIZADO' });
  instance.streamOpenAIResponse = async () => ({ currentResponse: { id: 'test', output: [final] }, toolCallItems: [final] });
  instance.openai.responses = { create: async () => message('Los tornillos cuestan 930 soles') };
  assert.match(await instance.createResponse('Sí, con eso', null, 'lead_test'), /confirmar/);
  assert.deepEqual(instance.actions.map(a => a.action), ['ASESOR']);
});

test('fallo de Chrome se propaga sin crear template ni ejecutar el bot posterior', async () => {
  const instance = service();
  const error = new Error('Chrome sin recursos');
  error.code = 'KOMMO_BROWSER_RESOURCE_EXHAUSTED';
  instance.getKommoSessionCookies = async () => { throw error; };
  let templates = 0;
  let fixedBots = 0;
  instance.createChatTemplate = async () => { templates++; };
  instance.launchFixedSalesbot = () => { fixedBots++; };
  await assert.rejects(instance.launchTemporarySalesbot(123, 'synthetic-token', 'test', 'Mensaje de prueba'), { code: error.code });
  assert.equal(templates, 0);
  assert.equal(fixedBots, 0);
});

test('fallo de ejecución se propaga, limpia recursos y no ejecuta el bot posterior', async () => {
  const instance = service();
  instance.getKommoSessionCookies = async () => ({ sessionId: 'fake', csrfToken: 'fake' });
  instance.createChatTemplate = async () => 1;
  instance.createSalesbotWithTemplate = async () => 2;
  instance.executeSalesbot = async () => { throw new Error('no ejecutado'); };
  const deleted = [];
  instance.deleteSalesbotById = async () => { deleted.push('bot'); };
  instance.deleteChatTemplate = async () => { deleted.push('template'); };
  let fixedBots = 0;
  instance.launchFixedSalesbot = () => { fixedBots++; };
  await assert.rejects(instance.launchTemporarySalesbot(123, 'synthetic-token', 'test', 'Mensaje de prueba'), /no ejecutado/);
  assert.deepEqual(deleted, ['bot', 'template']);
  assert.equal(fixedBots, 0);
});

test('envío exitoso conserva la limpieza y ejecuta el bot posterior una sola vez', async () => {
  const instance = service();
  instance.getKommoSessionCookies = async () => ({ sessionId: 'fake', csrfToken: 'fake' });
  instance.createChatTemplate = async () => 1;
  instance.createSalesbotWithTemplate = async () => 2;
  const events = [];
  instance.executeSalesbot = async () => { events.push('send'); };
  instance.deleteSalesbotById = async () => { events.push('delete bot'); };
  instance.deleteChatTemplate = async () => { events.push('delete template'); };
  instance.launchFixedSalesbot = () => { events.push('fixed bot'); };
  await instance.launchTemporarySalesbot(123, 'synthetic-token', 'test', 'Mensaje de prueba');
  assert.deepEqual(events, ['send', 'delete bot', 'delete template', 'fixed bot']);
});

function ajaxResponse(status, raw, contentType = 'text/html; charset=UTF-8') {
  return { status, ok: status >= 200 && status < 300, headers: { get: key => key === 'content-type' ? contentType : null }, text: async () => raw };
}

function authScenario() {
  const instance = service();
  const events = { refreshes: 0, invalidations: [], sends: 0, fixed: 0, deleted: [], templates: 0 };
  instance.getKommoSessionCookies = async (_, force) => {
    if (force) events.refreshes++;
    const id = force ? 'new' : 'old';
    return { sessionId: id, csrfToken: id, cookieHeader: `session_id=${id}; csrf_token=${id}; other=needed`, userAgent: 'Synthetic Browser' };
  };
  instance.invalidateKommoSessionCookies = async (_, session) => { events.invalidations.push(session.sessionId); };
  instance.createChatTemplate = async () => { events.templates++; return 123; };
  instance.executeSalesbot = async () => { events.sends++; };
  instance.launchFixedSalesbot = () => { events.fixed++; };
  instance.deleteSalesbotById = async () => { events.deleted.push('bot'); };
  instance.deleteChatTemplate = async () => { events.deleted.push('template'); };
  return { instance, events };
}

test('401 HTML renueva sesión una vez y crea/ejecuta un único bot con cookies completas', async () => {
  const { instance, events } = authScenario();
  let requests = 0;
  ajaxFetch = async (_, options) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['User-Agent'], 'Synthetic Browser');
    assert.match(options.headers.Cookie, /other=needed/);
    if (++requests === 1) return ajaxResponse(401, '<title>Kommo: Authorization</title>');
    assert.match(options.headers.Cookie, /session_id=new/);
    return ajaxResponse(200, '{"_embedded":{"items":[{"id":456}]}}', 'application/json');
  };
  await instance.launchTemporarySalesbot(1, 'synthetic-token', 'test', 'Mensaje sintético');
  assert.equal(events.refreshes, 1);
  assert.deepEqual(events.invalidations, ['old']);
  assert.equal(events.templates, 1);
  assert.equal(events.sends, 1);
  assert.equal(events.fixed, 1);
  assert.equal(requests, 2);
});

test('401 repetido invalida ambas sesiones y no ejecuta ni el mensaje ni el bot posterior', async () => {
  const { instance, events } = authScenario();
  let requests = 0;
  ajaxFetch = async () => { requests++; return ajaxResponse(401, '<title>Kommo: Authorization</title>'); };
  await assert.rejects(instance.launchTemporarySalesbot(1, 'synthetic-token', 'test', 'Prueba'), { code: 'KOMMO_AJAX_AUTH_HTML' });
  assert.equal(requests, 2);
  assert.equal(events.refreshes, 1);
  assert.deepEqual(events.invalidations, ['old', 'new']);
  assert.equal(events.sends, 0);
  assert.equal(events.fixed, 0);
  assert.deepEqual(events.deleted, ['template']);
});

test('HTML 500 genérico no se confunde con login ni vuelve a crear el bot', async () => {
  const { instance, events } = authScenario();
  let requests = 0;
  ajaxFetch = async () => { requests++; return ajaxResponse(500, '<html>Error interno</html>'); };
  await assert.rejects(instance.launchTemporarySalesbot(1, 'synthetic-token', 'test', 'Prueba'), { code: 'KOMMO_AJAX_NON_JSON' });
  assert.equal(requests, 1);
  assert.equal(events.refreshes, 0);
  assert.equal(events.sends, 0);
});

test('corte de red en creación no repite una mutación cuyo resultado es incierto', async () => {
  const { instance, events } = authScenario();
  let requests = 0;
  ajaxFetch = async () => { requests++; const error = new Error('reset'); error.code = 'ECONNRESET'; throw error; };
  await assert.rejects(instance.launchTemporarySalesbot(1, 'synthetic-token', 'test', 'Prueba'), { code: 'ECONNRESET' });
  assert.equal(requests, 1);
  assert.equal(events.refreshes, 0);
  assert.equal(events.sends, 0);
});

function poolScenario() {
  const instance = service();
  const events = [];
  instance.acquireTemplateSlot = async () => ({ templateId: 11, botId: 22 });
  instance.getKommoSessionCookies = async () => { events.push('session'); };
  instance.launchTemporarySalesbot = async () => { events.push('temporary'); };
  instance.launchFixedSalesbot = () => { events.push('fixed bot'); };
  return { instance, events };
}

test('pool: reescribe la plantilla fija con emojis y ejecuta su bot sin sesión web', async () => {
  const { instance, events } = poolScenario();
  ajaxFetch = async (url, options) => {
    assert.equal(url, 'https://test.kommo.com/api/v4/chats/templates');
    assert.equal(options.method, 'PATCH');
    assert.deepEqual(JSON.parse(options.body), [{ id: 11, content: '¿Qué medidas le cotizo? 📝📏' }]);
    events.push('patch');
    return ajaxResponse(200, '{"_embedded":{"chat_templates":[{"id":11}]}}', 'application/json');
  };
  instance.executeSalesbot = async (_, __, botId, lead) => { events.push(`send ${botId} ${lead}`); };
  await instance.launchSalesbot(123, 'synthetic-token', 'test', '¿Qué medidas le cotizo? 📝📏');
  assert.deepEqual(events, ['patch', 'send 22 123', 'fixed bot']);
});

test('pool: si falla la actualización de la plantilla no se envía nada', async () => {
  const { instance, events } = poolScenario();
  ajaxFetch = async () => ajaxResponse(400, '{"title":"Bad Request"}', 'application/json');
  instance.executeSalesbot = async () => { events.push('send'); };
  await assert.rejects(instance.launchSalesbot(123, 'synthetic-token', 'test', 'Prueba'), /Error actualizando plantilla 11/);
  assert.deepEqual(events, []);
});

test('bot IA RESPONSE se ejecuta por /api/v4/bots/61564/run y su error se propaga', async () => {
  const instance = service();
  const calls = [];
  ajaxFetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return ajaxResponse(calls.length === 1 ? 200 : 500, '{}', 'application/json');
  };
  await instance.launchFixedSalesbot(123, 'synthetic-token', 'test');
  assert.deepEqual(calls[0], { url: 'https://test.kommo.com/api/v4/bots/61564/run', body: { entity_id: 123, entity_type: 'leads' } });
  await assert.rejects(instance.launchFixedSalesbot(123, 'synthetic-token', 'test'), /Error ejecutando bot: 500/);
});

test('pool sin bots configurados usa el envío con bot temporal', async () => {
  const { instance, events } = poolScenario();
  instance.acquireTemplateSlot = async () => null;
  await instance.launchSalesbot(123, 'synthetic-token', 'test', 'Prueba');
  assert.deepEqual(events, ['temporary']);
});
