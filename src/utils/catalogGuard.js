const { randomUUID } = require('crypto');
const { buscarProducto } = require('./buscarProducto');
const { calcularCotizacion } = require('./calcularCotizacion');

// No existe un catálogo aprobado de fijaciones. No reutilizar datos de láminas.
function mentionsUnsupportedProduct(text) {
  return /tornill|autoperfor|arandela|capuch[oó]n|tirafondo|pija\b/i.test(text || '');
}

const HANDOFF_MESSAGE = 'Necesito confirmar esta información con un asesor para darte datos y precios correctos. Voy a derivar tu consulta.';

// Una instancia por solicitud: nunca compartir productos entre clientes ni turnos.
class CatalogGuard {
  constructor({ customerMessages = [] } = {}) {
    this.products = new Map();
    this.amounts = new Set();
    this.blocked = false;
    this.quoted = false;
    this.customerMessages = customerMessages;
    this.question = null;
    this.quoteText = null;
  }

  confirmedChoice(pattern) {
    let choice = null;
    for (const message of this.customerMessages) {
      const normalized = message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
      const matches = [...normalized.matchAll(pattern)];
      if (!matches.length) continue;
      const positive = matches.filter(match => !/\b(?:NO|SIN|NI)(?: QUIERO| DESEO)?\s*$/.test(normalized.slice(0, match.index)));
      const choices = [...new Set(positive.map(match => match[0]))];
      choice = choices.length === 1 ? choices[0] : null;
    }
    return choice;
  }

  requireAluzincChoices(args) {
    const color = this.confirmedChoice(/\b(?:ROJO|AZUL|VERDE|GRIS|MARRON|BLANCO|NATURAL)\b/g);
    const condition = this.confirmedChoice(/\b(?:NETO|CON FILM)\b/g);
    const norm = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
    if (!color || (args.color && norm(args.color) !== color)) {
      this.question = '¿Qué color necesitas para la cobertura: Natural, Rojo, Azul, Verde, Gris, Marrón o Blanco?';
    } else if (!condition || (args.condicion && norm(args.condicion) !== condition)) {
      this.question = '¿La cobertura la necesitas Con film o Neto?';
    }
    return !this.question;
  }

  finalText(text) {
    // Cuando hay cotización de aluzinc, el servidor presenta los datos exactos.
    if (this.quoteText) return this.quoteText;
    const products = [...this.products.values()].filter(product => product.tipo === 'cobertura_aluzinc');
    if (products.length && /S\/|USD|soles/i.test(text)) {
      return products.map(({ datos }) => `Cobertura Aluzinc ${datos.FORMATO}, ${datos.ESPESOR}, color ${datos.COLOR_PRINCIPAL}, condición ${datos.CONDICION}: S/ ${datos.PRECIO.toFixed(2)} por metro lineal.`).join('\n');
    }
    return text;
  }

  reject(message) {
    this.blocked = true;
    return { success: false, message };
  }

  search(args) {
    if (mentionsUnsupportedProduct(JSON.stringify(args))) {
      return this.reject('Fijaciones sin catálogo aprobado: deriva a un asesor. No ofrecer espesores, colores, cantidades ni precios.');
    }
    if (args.tipo === 'cobertura_aluzinc' && !this.requireAluzincChoices(args)) {
      return { encontrado: false, motivo: 'CONFIRMACION_CLIENTE_REQUERIDA', pregunta: this.question };
    }
    const result = buscarProducto(args);
    if (result.encontrado) {
      const producto_id = randomUUID();
      this.products.set(producto_id, { tipo: args.tipo, datos: result.datos });
      this.amounts.add(result.datos.PRECIO);
      return { ...result, producto_id };
    }
    return result;
  }

  quote(args = {}) {
    if (!Array.isArray(args.items) || !args.items.length) {
      return this.reject('La cotización requiere productos verificados con buscar_producto en este turno.');
    }
    const items = [];
    const currencies = new Set();
    for (const item of args.items) {
      if (!item || mentionsUnsupportedProduct(JSON.stringify(item))) {
        return this.reject('No se pueden cotizar fijaciones sin catálogo aprobado. Deriva a un asesor.');
      }
      const product = this.products.get(item.producto_id);
      if (!product || product.tipo !== item.tipo_producto) {
        return this.reject('producto_id no verificado para este tipo. Ejecuta buscar_producto y usa el ID de su resultado.');
      }
      if (item.precio_unitario !== undefined && item.precio_unitario !== product.datos.PRECIO) {
        return this.reject('El precio indicado no coincide con el catálogo.');
      }
      if (item.peso_unitario_kg !== undefined && item.peso_unitario_kg !== product.datos.PESO_KG_PROMEDIO_COMERCIAL) {
        return this.reject('El peso indicado no coincide con el catálogo.');
      }
      const accessory = product.tipo === 'accesorios_aluzinc';
      if ((accessory && item.modo !== 'unidades') || (!accessory && item.modo === 'unidades')) {
        return this.reject('Modo de cotización incompatible con la unidad de venta del catálogo.');
      }
      currencies.add(product.tipo.startsWith('panel_') ? 'USD' : 'PEN');
      // La descripción y el precio proceden del registro, no del texto del modelo.
      items.push({ ...item, precio_unitario: product.datos.PRECIO,
        descripcion: [product.tipo, product.datos.FORMATO, product.datos.ESPESOR,
          product.datos.COLOR_PRINCIPAL, product.datos.CONDICION].filter(Boolean).join(' ') });
    }
    if (currencies.size !== 1 || (args.moneda && !currencies.has(args.moneda))) {
      return this.reject('No mezcles monedas ni cambies la moneda del catálogo.');
    }
    const result = calcularCotizacion({ items, moneda: [...currencies][0] });
    if (result.success) {
      this.quoted = true;
      this.amounts.add(result.total);
      result.items.forEach(item => this.amounts.add(item.subtotal));
      if (items.some(item => item.tipo_producto === 'cobertura_aluzinc')) {
        const currency = result.moneda === 'USD' ? 'USD' : 'S/';
        const lines = result.items.map((item, index) => {
          const source = items[index];
          const quantity = source.modo === 'planchas' ? `${source.cantidad_planchas} plancha(s) de ${source.largo_m} m`
            : source.modo === 'area' ? `${source.area_m2} m²` : `${source.cantidad_unidades} unidad(es)`;
          return `- ${item.descripcion.replace('cobertura_aluzinc', 'Cobertura Aluzinc')}, ${quantity}: ${currency} ${item.subtotal.toFixed(2)}`;
        });
        this.quoteText = `Cotización:\n${lines.join('\n')}\n\nTotal: ${currency} ${result.total.toFixed(2)}\nEl precio no incluye transporte ni instalación.\n¿Para qué fecha necesitas el material?`;
      }
    } else {
      this.blocked = true;
    }
    return result;
  }

  validateResponse(text) {
    if (/(?:S\/|USD|soles)/i.test(text) && /aluzinc/i.test(text + this.customerMessages.join(' '))) {
      if (!this.requireAluzincChoices({})) return false;
    }
    if (this.blocked || mentionsUnsupportedProduct(text)) return false;
    // Importes explícitos: solo pueden repetirse precios o totales verificados.
    const money = /(?:S\/\.?|USD|US\$|\$)\s*([0-9]+(?:[.,][0-9]+)*)/gi;
    for (const match of text.matchAll(money)) {
      const raw = match[1];
      const amount = Number(raw.includes('.') ? raw.replace(/,/g, '') : raw.replace(',', '.'));
      if (!this.amounts.has(amount)) return false;
    }
    for (const match of text.matchAll(/([0-9]+(?:[.,][0-9]+)*)\s*(?:soles|d[oó]lares|PEN)\b/gi)) {
      const raw = match[1];
      const amount = Number(raw.includes('.') ? raw.replace(/,/g, '') : raw.replace(',', '.'));
      if (!this.amounts.has(amount)) return false;
    }
    return true;
  }
}

module.exports = { CatalogGuard, mentionsUnsupportedProduct, HANDOFF_MESSAGE };
