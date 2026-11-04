// Uso:
//   node scripts/kommoTemplatePool.js list
//   node scripts/kommoTemplatePool.js create <cantidad> [--yes]
//   node scripts/kommoTemplatePool.js set-bot <template_id> <bot_id>
// Las plantillas se crean por API: las creadas desde la interfaz de Kommo no se
// pueden editar por API.
const sequelize = require('../src/db');
const KommoTemplateSlot = require('../src/models/KommoTemplateSlot');
const { authenticate, readTokenFromDB } = require('../src/services/refreshTokenKommo');

const PLACEHOLDER = 'Mensaje de la IA (se reemplaza automáticamente antes de cada envío).';

async function list() {
  const slots = await KommoTemplateSlot.findAll({ order: [['template_id', 'ASC']], raw: true });
  if (!slots.length) return console.log('El pool está vacío.');
  console.table(slots.map(s => ({ template_id: Number(s.template_id), bot_id: s.bot_id ? Number(s.bot_id) : '(falta)', locked_until: s.locked_until })));
}

async function create(count, confirmed) {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('La cantidad debe ser un entero entre 1 y 20.');
  const subdominio = process.env.SUBDOMINIO;
  const existing = await KommoTemplateSlot.count();
  const names = Array.from({ length: count }, (_, i) => `ochmon_ia_pool_${existing + i + 1}`);
  console.log(`Subdominio: ${subdominio}. Plantillas existentes en el pool: ${existing}.`);
  console.log(`Se crearán por API: ${names.join(', ')}`);
  if (!confirmed) return console.log('Simulación: añade --yes para crearlas.');

  await authenticate();
  const { access_token: token } = await readTokenFromDB(subdominio);
  const res = await fetch(`https://${subdominio}.kommo.com/api/v4/chats/templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(names.map(name => ({ name, content: PLACEHOLDER }))),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Kommo respondió ${res.status}: ${body.slice(0, 500)}`);
  const templates = JSON.parse(body)?._embedded?.chat_templates || [];
  if (templates.length !== names.length) throw new Error(`Se esperaban ${names.length} plantillas y Kommo devolvió ${templates.length}: ${body.slice(0, 500)}`);

  await KommoTemplateSlot.bulkCreate(templates.map(t => ({ template_id: t.id })));
  console.table(templates.map(t => ({ template_id: t.id, name: t.name })));
  console.log('Siguiente paso: crea en Kommo un Salesbot por plantilla (un paso "Enviar mensaje" con esa plantilla) y regístralo con set-bot.');
}

async function setBot(templateId, botId) {
  if (!Number.isInteger(templateId) || !Number.isInteger(botId)) throw new Error('template_id y bot_id deben ser números.');
  const [updated] = await KommoTemplateSlot.update({ bot_id: botId }, { where: { template_id: templateId } });
  if (!updated) throw new Error(`La plantilla ${templateId} no está en el pool.`);
  console.log(`Plantilla ${templateId} → bot ${botId}.`);
}

async function main() {
  const [command, a, b] = process.argv.slice(2);
  await KommoTemplateSlot.ready;
  if (command === 'list') await list();
  else if (command === 'create') await create(Number(a), process.argv.includes('--yes'));
  else if (command === 'set-bot') await setBot(Number(a), Number(b));
  else throw new Error('Comando desconocido. Usa list, create o set-bot.');
}

main()
  .catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(() => sequelize.close());
