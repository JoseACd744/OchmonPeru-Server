const { DataTypes } = require('sequelize');
const sequelize = require('../db');

// Par plantilla (creada por API) + Salesbot fijo (creado en Kommo) que envía esa plantilla.
const KommoTemplateSlot = sequelize.define('KommoTemplateSlot', {
  template_id: { type: DataTypes.BIGINT, primaryKey: true },
  bot_id: { type: DataTypes.BIGINT, allowNull: true },
  locked_until: { type: DataTypes.DATE(3), allowNull: true },
  lock_token: { type: DataTypes.STRING(36), allowNull: true },
}, {
  tableName: 'kommo_template_slots',
  timestamps: false,
});

KommoTemplateSlot.ready = KommoTemplateSlot.sync();
KommoTemplateSlot.ready.catch(error => console.error('[TemplatePool] No se pudo preparar la tabla:', error.message));

module.exports = KommoTemplateSlot;
