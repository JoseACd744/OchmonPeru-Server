const { DataTypes } = require('sequelize');
const sequelize = require('../db');

const KommoSession = sequelize.define('KommoSession', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  domain: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  session_id: {
    type: DataTypes.TEXT,
    allowNull: false
  },
  csrf_token: {
    type: DataTypes.TEXT,
    allowNull: false
  },
  cookie_header: { type: DataTypes.TEXT, allowNull: true },
  user_agent: { type: DataTypes.TEXT, allowNull: true },
  expires_at: { type: DataTypes.DATE, allowNull: true },
  obtained_at: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'kommo_sessions',
  timestamps: false
});

// Migración aditiva: sync() solo crea tablas nuevas, no añade columnas a las
// existentes. Esperar esta promesa antes de leer o escribir sesiones.
KommoSession.ready = (async () => {
  await KommoSession.sync();
  const query = sequelize.getQueryInterface();
  const columns = await query.describeTable('kommo_sessions');
  for (const name of ['cookie_header', 'user_agent', 'expires_at']) {
    if (!columns[name]) {
      try {
        await query.addColumn('kommo_sessions', name, {
          type: name === 'expires_at' ? DataTypes.DATE : DataTypes.TEXT, allowNull: true,
        });
      } catch (error) {
        // Otra réplica pudo añadir la columna entre describeTable y addColumn.
        const current = await query.describeTable('kommo_sessions');
        if (!current[name]) throw error;
      }
    }
  }
})();
// Evitar un unhandledRejection antes de que bootstrap espere ready; la promesa
// original sigue rechazada y sus consumidores no usarán un esquema incompleto.
KommoSession.ready.catch(error => console.error('[KommoSession] No se pudo preparar el esquema:', error.message));

module.exports = KommoSession;
