const test = require('node:test');
const assert = require('node:assert/strict');
const { CatalogGuard } = require('../src/utils/catalogGuard');
const query = { tipo: 'cobertura_aluzinc', formato: 'TR4', modelo: 'RECTO', espesor: '0.30 MM', color: 'NATURAL', condicion: 'NETO' };

test('Neto sin color no autoriza el precio Natural ni produce un producto cotizable', () => {
  const guard = new CatalogGuard({ customerMessages: ['TR4 0.30 mm', 'Neto'] });
  const result = guard.search(query);
  assert.equal(result.encontrado, false);
  assert.equal(result.producto_id, undefined);
  assert.match(guard.question, /color/);
  assert.equal(guard.products.size, 0);
  assert.equal(guard.validateResponse('Aluzinc TR4 Neto total S/ 94.60'), false);
});

test('color indicado por el asistente no sirve como confirmación del cliente', () => {
  const guard = new CatalogGuard({ customerMessages: ['Neto'] });
  assert.equal(guard.search(query).encontrado, false);
});

test('Natural sin condición no autoriza asumir Neto', () => {
  const guard = new CatalogGuard({ customerMessages: ['Aluzinc natural'] });
  assert.equal(guard.search(query).encontrado, false);
  assert.match(guard.question, /Con film o Neto/);
});

test('Azul Neto no autoriza buscar ni cotizar Natural Neto', () => {
  const guard = new CatalogGuard({ customerMessages: ['Aluzinc azul', 'Neto'] });
  assert.equal(guard.search(query).encontrado, false);
  assert.equal(guard.products.size, 0);
});

test('cotización del caso reportado muestra color y condición desde el catálogo', () => {
  for (const [color, price, total] of [['NATURAL', 11, 94.6], ['AZUL', 13.5, 116.1]]) {
    const guard = new CatalogGuard({ customerMessages: ['TR4 0.30 mm', color, 'Neto'] });
    const product = guard.search({ ...query, color });
    assert.equal(product.encontrado, true);
    assert.equal(product.datos.PRECIO, price);
    const result = guard.quote({ items: [5, 3.6].map(largo_m => ({ producto_id: product.producto_id,
      tipo_producto: 'cobertura_aluzinc', modo: 'planchas', cantidad_planchas: 1, largo_m })) });
    assert.equal(result.total, total);
    const response = guard.finalText('Cotización sin indicar color ni condición');
    assert.match(response, new RegExp(color + ' NETO'));
    assert.match(response, new RegExp(total.toFixed(2).replace('.', '\\.')));
    assert.equal(guard.validateResponse(response), true);
  }
});

test('colores alternativos o negados requieren aclaración, no selección automática', () => {
  for (const message of ['azul o natural', 'no natural', 'no quiero natural']) {
    const guard = new CatalogGuard({ customerMessages: [message, 'Neto'] });
    assert.equal(guard.search(query).encontrado, false);
  }
});
