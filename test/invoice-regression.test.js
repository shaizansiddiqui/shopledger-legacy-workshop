const assert = require('node:assert/strict');
const test = require('node:test');
const invoice = require('../lib/invoice');

test('invoice shows billed totals and the checkout GST breakdown for a discounted mixed-slab order', () => {
  const order = {
    id: 1,
    coupon: 'SAVE10',
    subtotal: 600,
    discount: 60,
    tax: 45,
    total: 585,
    items: [
      { name: 'Rice', hsn: '1006', price: 400, qty: 1 },
      { name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
      { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
    ]
  };

  const figures = invoice.computeInvoiceFigures(order);
  const { rows, ...totals } = figures;
  assert.deepEqual(totals, {
    subtotal: 600, discount: 60, tax: 45, cgst: 22.5, sgst: 22.5, total: 585
  });
  assert.deepEqual(rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 18], [12, 10.8], [18, 16.2]
  ]);

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹585\.00/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});
