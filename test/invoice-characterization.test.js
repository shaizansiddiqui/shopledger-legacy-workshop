const assert = require('node:assert/strict');
const test = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function recordOrder(items, coupon = '') {
  const db = { nextOrderId: 1, orders: [] };
  const billed = pricing.computeTotals(items, coupon);
  const order = orders.add(db, { ...billed, items, coupon, date: '2026-01-01' });
  return { db, order, billed };
}

test('an undiscounted default-rate order agrees with its printable invoice', () => {
  const { order } = recordOrder([{ name: 'Tea', price: 50, qty: 2 }]);

  assert.deepEqual(invoice.computeInvoiceFigures(order), {
    subtotal: 100,
    discount: 0,
    tax: 18,
    cgst: 9,
    sgst: 9,
    total: 118,
    rows: [{
      name: 'Tea', sku: '-', hsn: '-', qty: 2, price: 50,
      gstPercent: 18, line: 100, lineTax: 18
    }]
  });
  assert.equal(order.total, 118);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice uses the checkout HSN GST slabs', () => {
  const { db, order, billed } = recordOrder([
    { name: 'Rice', hsn: '1006', price: 50, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ]);

  assert.deepEqual(billed.lines.map(({ gstPercent, tax }) => [gstPercent, tax]), [
    [5, 5], [12, 12], [18, 18]
  ]);
  assert.deepEqual([order.tax, billed.cgst, billed.sgst, order.total], [35, 17.5, 17.5, 335]);

  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(({ hsn, gstPercent, lineTax }) => [hsn, gstPercent, lineTax]), [
    ['1006', 5, 5], ['0405', 12, 12], ['0902', 18, 18]
  ]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [35, 17.5, 17.5, 335]);

  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹35\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹335\.00/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);

  assert.deepEqual(reports.getGstReconciliation(db), {
    totalChecked: 1,
    mismatchCount: 0,
    totalDelta: 0,
    rows: [{
      orderId: 1, date: '2026-01-01', customer: 'Walk-in', coupon: '',
      ledgerSubtotal: 300, ledgerDiscount: 0, ledgerTax: 35, ledgerTotal: 335,
      invoiceDiscount: 0, invoiceTax: 35, invoiceTotal: 335, delta: 0, matched: true
    }]
  });
});

test('invoice applies the capped percent coupon before calculating GST', () => {
  const { order, billed } = recordOrder([
    { name: 'Tea', price: 1500, qty: 1 },
    { name: 'Coffee', price: 500, qty: 1 }
  ], 'SAVE10');

  assert.deepEqual(billed.lines.map(({ discount, taxable, tax }) => [discount, taxable, tax]), [
    [112.5, 1387.5, 249.75], [37.5, 462.5, 83.25]
  ]);
  assert.deepEqual([order.discount, order.tax, order.total], [150, 333, 2183]);

  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [150, 333, 2183]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice ignores a stored flat coupon below its minimum', () => {
  // The checkout route would reject this coupon. Model a historical stored order.
  const { order: billedOrder } = recordOrder([{ name: 'Tea', price: 20, qty: 1 }]);
  const order = { ...billedOrder, coupon: 'FLAT50' };

  assert.deepEqual([order.discount, order.tax, order.total], [0, 3.6, 23.6]);

  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [0, 3.6, 23.6]);
});

test('invoice handles decimal, zero, and whole-percent GST rates like checkout', () => {
  const { order, billed } = recordOrder([
    { name: 'Decimal rate', price: 100, qty: 1, gstRate: 0.05 },
    { name: 'Zero rate', price: 100, qty: 1, gstRate: 0 },
    { name: 'Whole percent', price: 100, qty: 1, gstRate: 12 }
  ]);

  assert.deepEqual(billed.lines.map(({ gstPercent, tax }) => [gstPercent, tax]), [
    [5, 5], [0, 0], [12, 12]
  ]);
  assert.equal(order.total, 317);

  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 5], [0, 0], [12, 12]
  ]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [
    17, 8.5, 8.5, 317
  ]);
});

test('invoice GST uses the sum of rounded line taxes', () => {
  const { order, billed } = recordOrder([
    { name: 'Sample A', price: 0.03, qty: 1 },
    { name: 'Sample B', price: 0.03, qty: 1 }
  ]);

  assert.deepEqual([order.tax, billed.cgst, billed.sgst, order.total], [0.02, 0.01, 0.01, 0.08]);

  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [0.02, 0.01, 0.01, 0.08]);
});

test('CURRENT BEHAVIOUR: reconciliation flags a GST-only mismatch while the invoice shows no notice', () => {
  const { order } = recordOrder([{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }]);
  const historicalOrder = { ...order, tax: 18 };
  const report = reports.getGstReconciliation({ orders: [historicalOrder] });

  assert.equal(report.mismatchCount, 1);
  assert.equal(report.totalDelta, 0);
  assert.deepEqual(
    report.rows.map(({ ledgerTax, invoiceTax, delta, matched }) => [ledgerTax, invoiceTax, delta, matched]),
    [[18, 5, 0, false]]
  );
  assert.doesNotMatch(invoice.render(historicalOrder), /Accountant Reconciliation Notice/);
});

test('a historical total that differs from checkout pricing still shows a signed reconciliation notice', () => {
  const { order } = recordOrder([{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }]);

  assert.match(
    invoice.render({ ...order, total: 118 }),
    /Invoice computed total \(₹105\.00\) differs from Order Ledger recorded total \(₹118\.00\) by -₹13\.00/
  );
});
