const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Simula la tabla en memoria; el reloj avanza con cada espera para no tardar.
function loadPool(slots) {
  let now = 0;
  const queries = [];
  const model = {
    ready: Promise.resolve(),
    async count() { return slots.filter(s => s.bot_id).length; },
    async findOne({ where }) { return slots.find(s => s.lock_token === where.lock_token) || null; },
  };
  const sequelize = { async query(sql, { replacements: [token] }) {
    queries.push(sql);
    const free = slots.filter(s => s.bot_id && (s.locked_until === null || s.locked_until < now));
    if (free[0]) Object.assign(free[0], { locked_until: now + 20000, lock_token: token });
  } };
  const file = path.resolve(__dirname, '../src/services/templatePoolService.js');
  const context = { module: { exports: {} }, Date: { now: () => now },
    setTimeout: (fn, ms) => { now += ms; fn(); },
    require(name) {
      if (name === 'crypto') return { randomUUID: () => `token-${queries.length}` };
      if (name === 'sequelize') return { Op: { ne: 'ne' } };
      if (name === '../db') return sequelize;
      return model;
    } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { pool: context.module.exports, queries, advance: ms => { now += ms; } };
}

test('pool sin bots configurados devuelve null para usar el envío anterior', async () => {
  const { pool, queries } = loadPool([{ template_id: 1, bot_id: null, locked_until: null }]);
  assert.equal(await pool.acquireTemplateSlot(), null);
  assert.equal(queries.length, 0);
});

test('toma una plantilla libre y no la entrega dos veces mientras está bloqueada', async () => {
  const { pool } = loadPool([
    { template_id: 1, bot_id: 10, locked_until: null },
    { template_id: 2, bot_id: 20, locked_until: null },
  ]);
  const first = await pool.acquireTemplateSlot();
  const second = await pool.acquireTemplateSlot();
  assert.notEqual(first.templateId, second.templateId);
});

test('con todo ocupado espera a que se libere en vez de reutilizar una bloqueada', async () => {
  const { pool } = loadPool([{ template_id: 1, bot_id: 10, locked_until: 5000 }]);
  const slot = await pool.acquireTemplateSlot();
  assert.deepEqual({ ...slot }, { templateId: 1, botId: 10 });
});

test('si nunca se libera, falla sin enviar en lugar de sobrescribir otro mensaje', async () => {
  const { pool } = loadPool([{ template_id: 1, bot_id: 10, locked_until: Number.MAX_SAFE_INTEGER }]);
  await assert.rejects(pool.acquireTemplateSlot(), { code: 'KOMMO_TEMPLATE_POOL_BUSY' });
});
