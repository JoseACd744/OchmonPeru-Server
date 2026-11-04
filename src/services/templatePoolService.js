const crypto = require('crypto');
const { Op } = require('sequelize');
const sequelize = require('../db');
const KommoTemplateSlot = require('../models/KommoTemplateSlot');

// El lock no se libera tras ejecutar el bot: Kommo lee el contenido de la
// plantilla al ejecutarlo, de forma asíncrona, y no debe cambiar antes.
const LOCK_SECONDS = 20;
const POLL_MS = 1000;
const MAX_WAIT_MS = (LOCK_SECONDS + 5) * 1000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function countConfiguredSlots() {
  await KommoTemplateSlot.ready;
  return KommoTemplateSlot.count({ where: { bot_id: { [Op.ne]: null } } });
}

async function claimFreeSlot() {
  const token = crypto.randomUUID();
  await sequelize.query(
    `UPDATE kommo_template_slots
     SET locked_until = NOW(3) + INTERVAL ${LOCK_SECONDS} SECOND, lock_token = ?
     WHERE bot_id IS NOT NULL AND (locked_until IS NULL OR locked_until < NOW(3))
     ORDER BY RAND() LIMIT 1`,
    { replacements: [token] }
  );
  const slot = await KommoTemplateSlot.findOne({ where: { lock_token: token }, raw: true });
  return slot && { templateId: Number(slot.template_id), botId: Number(slot.bot_id) };
}

// null = pool sin bots configurados. Nunca reutiliza una plantilla bloqueada:
// sobrescribirla podría enviar a un lead el mensaje de otro.
async function acquireTemplateSlot() {
  if (await countConfiguredSlots() === 0) return null;
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const slot = await claimFreeSlot();
    if (slot) return slot;
    if (Date.now() >= deadline) {
      const error = new Error('Todas las plantillas del pool siguen ocupadas; no se envió el mensaje.');
      error.code = 'KOMMO_TEMPLATE_POOL_BUSY';
      throw error;
    }
    await sleep(POLL_MS);
  }
}

module.exports = { acquireTemplateSlot, countConfiguredSlots, LOCK_SECONDS };
