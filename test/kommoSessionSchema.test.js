const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function schema({ existing = {}, fail = false, concurrent = false } = {}) {
  const columns = { ...existing };
  const added = [];
  const model = { async sync() {} };
  const sequelize = {
    define(_, attributes) { model.attributes = attributes; return model; },
    getQueryInterface() { return {
      async describeTable() { return { ...columns }; },
      async addColumn(table, name, definition) {
        assert.equal(table, 'kommo_sessions');
        assert.equal(definition.allowNull, true);
        added.push(name);
        if (concurrent) { columns[name] = {}; throw new Error('Duplicate column'); }
        if (fail) throw new Error('ALTER denegado');
        columns[name] = {};
      },
    }; },
  };
  const context = { module: { exports: {} }, console: { error() {} }, require(name) {
    return name === 'sequelize' ? { DataTypes: { INTEGER: 'INT', TEXT: 'TEXT', STRING: 'VARCHAR', DATE: 'DATE' } } : sequelize;
  } };
  const file = path.resolve(__dirname, '../src/models/KommoSession.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { model, added };
}

test('migración aditiva añade solo columnas de sesión que faltan', async () => {
  const { model, added } = schema({ existing: { cookie_header: {} } });
  await model.ready;
  assert.deepEqual(added, ['user_agent', 'expires_at']);
});

test('esquema actualizado no vuelve a modificarse', async () => {
  const { model, added } = schema({ existing: { cookie_header: {}, user_agent: {}, expires_at: {} } });
  await model.ready;
  assert.equal(added.length, 0);
});

test('réplicas concurrentes toleran columnas añadidas por otra réplica', async () => {
  const { model } = schema({ concurrent: true });
  await model.ready;
});

test('fallo de migración se propaga para impedir usar sesiones incompletas', async () => {
  const { model } = schema({ fail: true });
  await assert.rejects(model.ready, /ALTER denegado/);
});
