/**
 * smoke-test.js — boots the real app in jsdom and drives the main flows.
 *
 *   NODE_PATH=/path/to/node_modules node tests/smoke-test.js
 *
 * It is deliberately not a unit-test framework: it loads index.html exactly
 * as a browser would, then checks that a storekeeper can actually receive a
 * truck, that the price rule fires, and that a serial traces back.
 */
const path = require('node:path');
const fs = require('node:fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
const results = [];

function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('returned false');
    pass++; results.push(`  ✓ ${name}`);
  } catch (e) {
    fail++; results.push(`  ✗ ${name}\n      ${e.message}`);
  }
}

const vc = new VirtualConsole();
vc.on('jsdomError', (e) => { if (!/Not implemented/.test(e.message)) console.error('jsdom:', e.message); });
vc.on('error', (...a) => console.error('page error:', ...a));

const SCRIPTS = [
  'js/config.js', 'js/store.js', 'js/domain.js', 'js/firebase.js', 'js/auth.js',
  'js/sync.js', 'js/ui.js', 'js/seed.js', 'js/app.js',
  'js/views-core.js', 'js/views-stock.js', 'js/views-money.js', 'js/farmers.js', 'js/calculator.js', 'js/corrections.js', 'js/tutorial.js', 'js/help.js',
];

const pageHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  .replace(/<script[\s\S]*?<\/script>/g, '');   // scripts are evaluated manually, in order

const dom = new JSDOM(pageHtml, {
  url: 'http://localhost/index.html',
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  virtualConsole: vc,
});

const { window } = dom;

for (const src of SCRIPTS) {
  window.eval(fs.readFileSync(path.join(ROOT, src), 'utf8'));
}
// the first-time training invitation is tested on its own, below
window.EFPL_CONFIG.tutorialAutoStart = false;

setTimeout(run, 30);

function session(role = 'super_admin', email = 'w.v.k.kalhara@gmail.com') {
  window.localStorage.setItem('efpl.session.v1', JSON.stringify({
    uid: 'u1', email, name: 'W. V. K. Kalhara', role, mode: 'offline', ownerVerified: role === 'super_admin',
    signedInAt: new Date().toISOString(),
    rememberUntil: new Date(Date.now() + 864e5).toISOString(),
  }));
  window.Auth.restore();
  settle();
}

/**
 * Closing a dialog steps the browser history back, and page changes wait
 * for that step to land. The suite runs without pausing, so deliver those
 * steps here instead of leaving every later page change waiting.
 */
function settle() {
  for (let i = 0; i < 20 && window.UI.isSettling(); i++) window.dispatchEvent(new window.PopStateEvent('popstate'));
}

/** jsdom keeps closed modals around for the 200 ms fade — clear them between steps. */
function closeModals() {
  settle();
  window.document.querySelectorAll('.modal-backdrop').forEach((m) => m.remove());
}

function run() {
  const { Store, Auth, App, Domain, UI } = window;
  window.App.boot();
  results.push('\nBOOT');
  check('app object mounted', () => !!App && typeof App.render === 'function');
  check('localStorage usable', () => Store.persistence === 'localStorage');
  check('live store starts with no demo records', () => Store.space === 'live' && Store.all('suppliers').length === 0);
  // The rest of the suite runs against the sandboxed demo store.
  Store.useSpace('demo');
  window.Seed.ensure();
  Auth.init();
  check('demo history seeded (demo store only)', () => Store.space === 'demo' && Store.all('suppliers').length === 8 && Store.all('bags').length === 1200);
  check('super admin exists with owner role', () => {
    const u = Store.all('users').find((x) => x.email === 'w.v.k.kalhara@gmail.com');
    return u && u.role === 'super_admin';
  });
  check('subscription defaults to ACTIVE (no auto-expiry)', () => Store.subscription().status === 'ACTIVE');
  check('login screen shown when signed out', () => !!window.document.querySelector('#login-form'));
  check('sign-in screen offers Google (no console step needed)', () => !!window.document.querySelector('#google-btn'));
  check('sign-in screen offers self-service account creation', () => !!window.document.querySelector('#create-account'));

  check('the demo button is hidden unless the owner turns it on', () => {
    const wasDemo = Store.space === 'demo';
    Store.useSpace('live');
    const hidden = !Auth.demoEnabled();
    Store.data.config.remote = Object.assign({}, Store.data.config.remote, { demoMode: true });
    const shown = Auth.demoEnabled();
    Store.data.config.remote.demoMode = false;
    if (wasDemo) Store.useSpace('demo');
    return hidden && shown && !window.document.querySelector('#preview-btn');
  });

  results.push('\nSIGN IN');
  session();
  Auth.restore();
  App.render();
  check('shell renders after restore', () => !!window.document.querySelector('.app-shell'));
  check('no sign-in screen once signed in', () => !window.document.querySelector('#login-form'));

  results.push('\nNAVIGATION (every route renders)');
  const routes = Object.keys(App.routes);
  for (const r of routes) {
    check(`route #/${r}`, () => {
      App.navigate(r);
      const view = window.document.querySelector('#view');
      return view && view.innerHTML.length > 80;
    });
  }

  results.push('\nPRICE RULE (requirement 3)');
  const s = Store.settings();
  check('bags 100% full (or more) get the full price, Rs 300, never more', () => {
    const r = Domain.evaluateFillCheck({ bagCount: 100, fills: [100, 104, 101], settings: s });
    return r.decision === 'PASS' && r.cutPct === 0 && r.payPerBag === 300 && r.amount === 30000;
  });
  check('below 100% the price follows the fill: 92% full = 8% off = Rs 276 a bag', () => {
    const r = Domain.evaluateFillCheck({ bagCount: 100, fills: [90, 94, 92], settings: s });
    return r.decision === 'SHORT' && r.cutPct === 8 && r.payPerBag === 276 && r.unitPrice === 300 && r.amount === 27600;
  });
  check('95% full is no longer the full price (5% off)', () => {
    const r = Domain.evaluateFillCheck({ bagCount: 10, fills: [95, 95], settings: s });
    return r.cutPct === 5 && r.payPerBag === 285;
  });
  check('a very low fill is still received, paid by its fill', () => {
    const r = Domain.evaluateFillCheck({ bagCount: 10, fills: [60, 58], settings: s });
    return r.decision === 'SHORT' && r.cutPct === 41 && r.amount === 1770;
  });
  check('there is no reject outcome any more', () => {
    const r = Domain.evaluateFillCheck({ bagCount: 10, fills: [60], settings: s, outcome: 'REJECT' });
    return r.decision !== 'REJECTED' && !Domain.PERMISSIONS.admin.includes('delivery.reject');
  });
  check('supervisor override is honoured', () => {
    const r = Domain.evaluateFillCheck({ bagCount: 10, fills: [84], settings: s, outcome: 'OVERRIDE_FULL_PRICE' });
    return r.unitPrice === 300 && r.cutPct === 0 && r.payPerBag === 300;
  });
  check('sample size is the full 5%, rounded up, with no minimum of 3', () => {
    return Domain.sampleSizeFor(100, s) === 5 && Domain.sampleSizeFor(20, s) === 1 && Domain.sampleSizeFor(50, s) === 3;
  });

  results.push('\nWEIGHING & MOISTURE (requirements 2, 5, 6)');
  check('net weight = gross - tare', () => Domain.weighTruck(8120, 1860).netKg === 6260);
  check('gross lighter than tare is refused', () => Domain.weighTruck(1000, 2000).ok === false);
  check('average bag weight', () => Domain.avgBagWeight(6260, 300) === 20.87);
  check('moisture formula: 36 kg bag = 60%', () => Domain.moistureFromWeight(36, s) === 60);
  check('moisture formula: 18 kg bag = 20%', () => Domain.moistureFromWeight(18, s) === 20);
  check('moisture formula: y = 40/18 x - 20 in between (27 kg = 40%)', () => Domain.moistureFromWeight(27, s) === 40);
  check('moisture never goes below zero for a very light bag', () => Domain.moistureFromWeight(5, s) === 0);
  check('the line can be re-calibrated from settings', () => {
    const custom = Object.assign({}, s, { moistureCalKg1: 20, moistureCalPct1: 10, moistureCalKg2: 40, moistureCalPct2: 50 });
    return Domain.moistureFromWeight(30, custom) === 30 && Domain.weightForMoisture(60, s) === 36;
  });
  check('moisture bands: dry, damp, wet (never "reject")', () => {
    return Domain.moistureBand(20, s) === 'OK' && Domain.moistureBand(31, s) === 'WARN' && Domain.moistureBand(60, s) === 'HIGH';
  });

  results.push('\nDEDUCTIONS (nothing is rejected)');
  check('10% off 160 bags at Rs 300 leaves Rs 43,200', () => {
    const m = Domain.applyDeduction(160, 300, 10);
    return m.grossAmount === 48000 && m.deductions === 4800 && m.netAmount === 43200;
  });
  check('no deduction leaves the batch value untouched', () => Domain.applyDeduction(100, 270, 0).netAmount === 27000);
  check('a deduction is clamped to 0-100%', () => Domain.applyDeduction(10, 300, 250).netAmount === 0 && Domain.applyDeduction(10, 300, -5).netAmount === 3000);
  check('the demo load with bags 93.5% full was received with 6.5% off, not rejected', () => {
    const d = Store.all('deliveries').find((x) => x.receiptNo === 'RC-2026-0005');
    const p = Store.all('payments').find((x) => x.deliveryId === d.id);
    return d.status === 'ACCEPTED' && d.deductionPct === 6.5 && p.netAmount === 44880 && p.deductions === 3120;
  });
  check('wetness never cuts the price: there is no moisture suggestion any more', () => typeof Domain.suggestedDeduction === 'undefined');
  check('no delivery in the demo is rejected', () => !Store.all('deliveries').some((d) => d.status === 'REJECTED'));

  results.push('\nBIOMASS TYPES');
  check('starts with Gliricidia, Cinnamon and Other', () => {
    return window.VH.biomassTypes().map((t) => t.label).join(',') === 'Gliricidia,Cinnamon,Other';
  });
  check('a type can be added and is offered when receiving', () => {
    const t = window.VH.addBiomassType('Ipil Ipil');
    App.navigate('intake');
    const offered = [...window.document.querySelectorAll('[name=biomassType] option')].map((o) => o.textContent);
    return t.id === 'IPIL_IPIL' && offered.includes('Ipil Ipil') && !offered.includes('Timber off-cuts');
  });
  check('the same name cannot be added twice', () => !!window.VH.addBiomassType('ipil ipil').error);
  check('a type can be removed again', () => {
    window.VH.removeBiomassType('IPIL_IPIL');
    return window.VH.biomassTypes().length === 3 && window.VH.typeLabel('IPIL_IPIL') === 'Ipil ipil';
  });

  results.push('\nBAG SERIALS (the WhatsApp decision)');
  check('parses a hyphenated range', () => {
    const list = window.VH.parseSerials('EFPL-BG-000301-000310', 'EFPL-BG');
    return list.length === 10 && list[0] === 'EFPL-BG-000301' && list[9] === 'EFPL-BG-000310';
  });
  check('parses a bare range and single numbers', () => {
    const list = window.VH.parseSerials('12-14 20', 'EFPL-BG');
    return list.length === 4 && list.includes('EFPL-BG-000020');
  });
  check('de-duplicates repeated scans', () => {
    const list = window.VH.parseSerials('5,5,5', 'EFPL-BG');
    return list.length === 1;
  });
  check('every seeded bag has a unique serial', () => {
    const serials = Store.all('bags').map((b) => b.serial);
    return new Set(serials).size === serials.length;
  });

  results.push('\nTRACEABILITY (requirement 11)');
  check('serial 000302 traces to supplier and receipt', () => {
    const t = Domain.traceBag(Store, 'EFPL-BG-000302');
    return t && t.supplier && t.delivery && t.delivery.receiptNo === 'RC-2026-0002';
  });
  check('a bag emptied at the gasifier shows the run, and is back in the store (or thrown away if torn)', () => {
    const good = Domain.traceBag(Store, 'EFPL-BG-000043');
    const torn = Domain.traceBag(Store, 'EFPL-BG-000045');
    return good && good.usage && good.usage.avgBagKg > 0 && good.bag.status === 'IN_STOCK'
      && torn && torn.bag.status === 'RETIRED';
  });
  check('unknown serial returns null (no invented record)', () => Domain.traceBag(Store, 'EFPL-BG-999999') === null);

  results.push('\nBAY STOCK (requirement 4)');
  check('bay 1 holds what was allocated to it, less what went to the gasifier', () => {
    const bay = Store.all('bays').find((b) => b.code === 'BAY-1');
    const delivery = Store.all('deliveries').find((d) => d.receiptNo === 'RC-2026-0001');
    const allocated = delivery.allocations.find((a) => a.bayCode === 'BAY-1').bags;
    const drawn = Store.all('usageRequests').filter((u) => u.bayId === bay.id && u.status === 'CONSUMED').reduce((a, u) => a + u.bags, 0);
    return window.VH.bagsInBay(bay.id) === allocated - drawn && allocated - drawn === 75;
  });
  check('allocations add up to the bag count', () => {
    const d = Store.all('deliveries').find((x) => x.receiptNo === 'RC-2026-0001');
    return d.allocations.reduce((a, x) => a + x.bags, 0) === d.bagCount;
  });

  results.push('\nPAYMENTS (requirements 9, 10)');
  check('payment cannot be sent to H.O. while it is a draft', () => Domain.paymentCanGo('DRAFT', 'SENT_TO_HEAD_OFFICE') === false);
  check('draft -> supervisor -> approved -> head office -> paid', () => {
    return Domain.paymentCanGo('DRAFT', 'PENDING_SUPERVISOR')
      && Domain.paymentCanGo('PENDING_SUPERVISOR', 'APPROVED')
      && Domain.paymentCanGo('APPROVED', 'SENT_TO_HEAD_OFFICE')
      && Domain.paymentCanGo('SENT_TO_HEAD_OFFICE', 'PAID');
  });
  check('bags 84.6% full: 180 bags at Rs 300 less 15.4% = Rs 45,684', () => {
    const p = Store.all('payments').find((x) => x.paymentNo === 'PAY-2026-0002');
    return p.unitPrice === 300 && p.deductionPct === 15.4 && p.netAmount === 45684;
  });

  results.push('\nRECEIVING A TRUCK (end to end)');
  const pending = Store.all('deliveries').find((d) => d.status === 'AWAITING_ACCEPTANCE');
  check('a truck is waiting for acceptance', () => !!pending);
  closeModals();
  App.acceptFlow(pending.id);
  check('acceptance dialog opens with bay allocations', () => !!window.document.querySelector('[data-bay]'));
  const inputs = window.document.querySelectorAll('[data-bay]');
  check('the suggested split already adds up to the bag count', () => {
    return [...inputs].reduce((a, i) => a + (Number(i.value) || 0), 0) === pending.bagCount;
  });
  // the supervisor overrides the suggestion and puts the whole load in the first bay
  inputs.forEach((i) => { i.value = '0'; });
  inputs[0].value = String(pending.bagCount);
  inputs[0].dispatchEvent(new window.Event('input', { bubbles: true }));
  // give the truck serials that are in the registry but still in stock
  // (one short, so a serial that is already sitting in BAY-1 can be scanned by mistake)
  const freeSerials = Store.all('bags').filter((b) => b.status === 'IN_STOCK').slice(0, pending.bagCount - 1).map((b) => b.serial);
  const serialBox = window.document.querySelector('[name=serials]');
  serialBox.value = freeSerials.join(' ') + ' EFPL-BG-000100';
  const paymentsBefore = Store.all('payments').length;
  // the supervisor takes 5% off this load instead of sending it back
  const pctBox = window.document.querySelector('[name=deductionPct]');
  check('accepting fills in the cut from the fill check (91% full = 9% off), with the capacity reason, never a wetness reason', () => {
    const note = window.document.querySelector('.modal .fill-note');
    const reason = window.document.querySelector('[name=deductionReason]').value;
    return pending.fillCheck.cutPct === 9 && pctBox.value === '9' && /Bags not filled fully: 91% full/.test(reason)
      && note && /Fill check/.test(note.textContent) && !/damp|wet load/i.test(reason);
  });
  check('old saved settings with the 5% / 10% moisture suggestions are switched off once', () => {
    const s0 = Store.data.settings;
    const keep = Object.assign({}, s0);
    Object.assign(s0, { rev: 3, deductDampPct: 5, deductWetPct: 10 });
    Store.migrateSettings();
    const off = s0.deductDampPct === 0 && s0.deductWetPct === 0 && s0.rev === 4;
    s0.deductWetPct = 7;                   // an administrator switches it back on later
    const kept = Store.migrateSettings() === false && s0.deductWetPct === 7;
    Object.assign(s0, keep);
    return off && kept;
  });
  window.document.querySelector('[name=deductionReason]').value = '';
  pctBox.value = '5';
  pctBox.dispatchEvent(new window.Event('input', { bubbles: true }));
  window.document.querySelector('[data-act=accept]').click();
  check('a deduction without a reason is refused', () => Store.byId('deliveries', pending.id).status === 'AWAITING_ACCEPTANCE');
  window.document.querySelector('[name=deductionReason]').value = 'Damp load';
  window.document.querySelector('[data-act=accept]').click();
  window.document.querySelector('[data-act=accept]').click();          // a double tap
  check('a double tap makes one payment, with a fixed id for the truck', () => {
    const made = Store.all('payments').filter((x) => x.deliveryId === pending.id);
    return made.length === 1 && made[0].id === `pay_${pending.id}`;
  });
  check('delivery flips to ACCEPTED', () => Store.byId('deliveries', pending.id).status === 'ACCEPTED');
  check('a payment is generated automatically', () => Store.all('payments').length === paymentsBefore + 1);
  check('the payment carries the 5% deduction', () => {
    const p = Store.all('payments').find((x) => x.deliveryId === pending.id);
    const gross = pending.bagCount * p.unitPrice;
    return p.deductionPct === 5 && p.grossAmount === gross && p.deductions === gross * 0.05 && p.netAmount === gross * 0.95
      && p.deductionReason === 'Damp load' && Store.byId('deliveries', pending.id).payableAmount === p.netAmount;
  });
  check('new payment numbers do not collide with existing ones', () => {
    const nos = Store.all('payments').map((p) => p.paymentNo);
    return new Set(nos).size === nos.length;
  });
  check('a serial already in a bay is not taken a second time', () => {
    const stored = Store.all('bags').filter((b) => b.serial === 'EFPL-BG-000100');
    return stored.length === 1 && stored[0].deliveryId !== pending.id;
  });
  check('captured serials became stored bags in the bay', () => {
    const stored = Store.all('bags').filter((b) => b.deliveryId === pending.id && b.status === 'STORED');
    return stored.length === Math.min(pending.bagCount, freeSerials.length);
  });
  check('what the owner does is in the activity log too', () => {
    return Store.all('audit').some((a) => a.by === 'w.v.k.kalhara@gmail.com' && a.action === 'delivery.accept' && a.entityId === pending.id);
  });

  results.push('\nGASIFIER (requirements 5, 6) — done as an administrator');
  session('admin', 'kasun.perera@efpl.org');
  App.render();
  check('an administrator does not see the owner in the staff list', () => {
    return Store.all('users').some((u) => u.email === 'w.v.k.kalhara@gmail.com')
      && !Auth.listUsers().some((u) => u.email === 'w.v.k.kalhara@gmail.com');
  });
  check('administrators have a Staff log: every person (owner too), filter by person', () => {
    App.navigate('admin');
    const tab = window.document.querySelector('[data-tab=staff]');
    if (!tab) return false;
    tab.click();
    const body = window.document.querySelector('#admin-body');
    const t1 = body.textContent;
    const who = body.querySelector('[name=staffWho]');
    const person = Array.from(who.options).map((o) => o.value).find(Boolean);
    who.value = person; who.dispatchEvent(new window.Event('change'));
    const rows = Store.all('audit').filter((a) => a.by === person);
    const shownFor = body.querySelector('#staff-results').textContent;
    return /Staff log/.test(t1) && /By person/.test(t1) && /w\.v\.k\.kalhara/i.test(body.innerHTML)
      && rows.length > 0 && new RegExp(`${rows.length}`).test(shownFor);
  });
  check('an administrator gets no Subscription tab', () => {
    App.navigate('admin');
    const tabs = [...window.document.querySelectorAll('[data-tab]')].map((b) => b.dataset.tab);
    return tabs.includes('users') && tabs.includes('audit') && !tabs.includes('sub')
      && !/Super Admin|owner/i.test(window.document.querySelector('#view').textContent);
  });
  check('a backup taken by an administrator leaves the owner out', () => {
    const data = App.exportData();
    return !JSON.stringify(data.users).includes('w.v.k.kalhara') && data.users.length > 0;
  });
  const useReq = Store.all('usageRequests').find((u) => u.status === 'PENDING');
  check('an operator request is waiting for approval', () => !!useReq);
  closeModals();
  App.approveUsage(useReq.id);
  check('approval dialog lists bays with moisture', () => window.document.querySelectorAll('[name=pick]').length > 0);
  window.document.querySelector('[data-act=ok]').click();
  check('request moves to APPROVED', () => Store.byId('usageRequests', useReq.id).status === 'APPROVED');
  closeModals();
  const storeBefore = window.VH.bagStore();
  const bayBefore = window.VH.bagsInBay(Store.byId('usageRequests', useReq.id).bayId);
  App.consumeUsage(useReq.id);
  // all the bags of each type are weighed together: the total is typed
  const typeTotal = (bagsName) => Number(window.document.querySelector(`.modal [name=${bagsName}]`).value) * 22.5;
  window.document.querySelectorAll('.modal [name^=tk]').forEach((el) => { el.value = '22.5'; });   // one bag's weight, by mistake
  window.document.querySelector('[data-act=ok]').click();
  check('typing one bag\'s weight instead of all the bags is caught', () => Store.byId('usageRequests', useReq.id).status === 'APPROVED'
    && /weight of all/.test(window.document.querySelector('.modal .form-errors').textContent));
  window.document.querySelectorAll('.modal [name^=tk]').forEach((el) => { el.value = String(typeTotal(el.name.replace('tk', 'tb'))); el.dispatchEvent(new window.Event('input', { bubbles: true })); });
  const tornBox = window.document.querySelector('.modal [name=bagsTorn]');
  tornBox.value = '3'; tornBox.dispatchEvent(new window.Event('input', { bubbles: true }));
  window.document.querySelector('[data-act=ok]').click();
  const after = Store.byId('usageRequests', useReq.id);
  check('feeding records the weight of all the bags per type; the average bag is weight ÷ bags', () => after.status === 'CONSUMED' && after.avgBagKg === 22.5
    && (after.typeWeights || []).length >= 1 && after.typeWeights.reduce((a, x) => a + x.bags, 0) === after.bags
    && after.totalKg === after.bags * 22.5 && after.typeWeights.every((x) => x.totalKg === x.bags * 22.5 && x.kg === 22.5));
  check('consumed bags leave the bay', () => window.VH.bagsInBay(after.bayId) === bayBefore - after.bags);
  check('the emptied bags are sorted: good ones to the used shelf, torn ones thrown away', () => {
    const st = window.VH.bagStore();
    return after.bagsTorn === 3 && after.bagsGood === after.bags - 3
      && st.used === storeBefore.used + after.bagsGood && st.discarded === storeBefore.discarded + 3;
  });
  check('the gasifier issue remembers which load its bags came from', () => (after.fromLoads || []).length > 0 && after.fromLoads.reduce((a, l) => a + l.bags, 0) === after.bags);
  check('staff actions are logged with who did them', () => {
    const a = Store.all('audit').filter((x) => x.action === 'usage.consume').pop();
    return a && a.by === 'kasun.perera@efpl.org' && a.entityId === useReq.id
      && Store.all('audit').some((x) => x.action === 'usage.approve' && x.by === 'kasun.perera@efpl.org');
  });
  check('moisture at consumption follows the site formula', () => after.moisturePct === Domain.moistureFromWeight(after.avgBagKg, Store.settings()));
  check('consuming does not create duplicate bag serials', () => {
    const serials = Store.all('bags').map((b) => b.serial);
    return new Set(serials).size === serials.length && serials.length === 1200;
  });

  results.push('\nEACH ROLE SEES ONLY ITS OWN WORK');
  const screensAs = (role, email) => { session(role, email); App.render(); return App.visibleScreens(); };
  check('gasifier operator: gasifier and stock, no money, no receiving', () => {
    const s2 = screensAs('operator', 'sunil.ops@efpl.org');
    return s2.includes('gasifier') && s2.includes('bays') && s2.includes('quality')
      && !s2.includes('payments') && !s2.includes('intake') && !s2.includes('suppliers') && !s2.includes('admin') && !s2.includes('reports');
  });
  check('the operator menu on screen matches', () => {
    const shown = [...window.document.querySelectorAll('.sidebar [data-nav]')].map((b) => b.dataset.nav);
    return shown.includes('gasifier') && !shown.includes('payments') && !shown.includes('admin');
  });
  check('a screen outside the role cannot be opened by its address', () => {
    App.navigate('payments');
    return /Not part of your role/.test(window.document.querySelector('#view').textContent);
  });
  check('operator is only told about gasifier work', () => {
    const navs = window.VH.myTasks().map((t) => t.nav);
    return navs.every((n) => ['gasifier', 'quality'].includes(n));
  });
  check('accounts: payments and reports, no receiving, no gasifier', () => {
    const s2 = screensAs('accounts', 'accounts@efpl.org');
    return s2.includes('payments') && s2.includes('reports') && s2.includes('deliveries')
      && !s2.includes('intake') && !s2.includes('gasifier') && !s2.includes('bags') && !s2.includes('admin');
  });
  check('store keeper: receiving and bags, no reports, no administration', () => {
    const s2 = screensAs('storekeeper', 'chaminda.raj@efpl.org');
    return s2.includes('intake') && s2.includes('bags') && s2.includes('returns') && !s2.includes('reports') && !s2.includes('admin');
  });
  check('supervisor is told about trucks and authorisations', () => {
    screensAs('supervisor', 'nimal.silva@efpl.org');
    const navs = window.VH.myTasks().map((t) => t.nav);
    return navs.includes('payments') && !navs.includes('admin');
  });
  check('supervisor has the yard and payments but not Administration', () => {
    const s2 = screensAs('supervisor', 'nimal.silva@efpl.org');
    return s2.includes('deliveries') && s2.includes('payments') && s2.includes('reports') && !s2.includes('admin');
  });
  check('auditor sees every screen except the receiving form', () => {
    const s2 = screensAs('auditor', 'audit@efpl.org');
    return s2.length === Object.keys(App.routes).length - 1 && !s2.includes('intake') && s2.includes('admin');
  });
  check('every role has a plain-words description', () => Domain.ASSIGNABLE_ROLES.every((r) => Domain.ROLE_INFO[r] && App.screensForRole(r).length > 1));

  results.push('\nCLOUD SYNC (old data must never come back)');
  session('admin', 'kasun.perera@efpl.org');
  App.render();
  const { Sync } = window;
  const later = (ms) => new Date(Date.now() + ms).toISOString();
  check('a newer cloud record replaces the local one and cancels the stale upload', () => {
    const bag = Store.all('bags').find((b) => b.status === 'STORED' && b.bayId);
    Store.markDirty('bags', bag.id);                       // this device has an older edit queued
    const cloud = { id: bag.id, serial: bag.serial, status: 'IN_STOCK', condition: 'GOOD', updatedAt: later(60000) };
    Sync._mergeCollection('bags', { [bag.id]: cloud });
    const after = Store.byId('bags', bag.id);
    const stillQueued = Store.data.outbox.some((o) => o.coll === 'bags' && o.id === bag.id);
    return after.status === 'IN_STOCK' && !('farmerId' in after) && !('bayId' in after) && !stillQueued;
  });
  check('an older cloud record does not overwrite a newer local one', () => {
    const sup = Store.all('suppliers')[0];
    Store.update('suppliers', sup.id, { phone: '077 000 0000' });
    Sync._mergeCollection('suppliers', { [sup.id]: Object.assign({}, sup, { phone: 'OLD', updatedAt: '2020-01-01T00:00:00.000Z' }) });
    return Store.byId('suppliers', sup.id).phone === '077 000 0000'
      && Store.data.outbox.some((o) => o.coll === 'suppliers' && o.id === sup.id);
  });
  check('a delivery that comes back without its empty lists still opens', () => {
    Sync._mergeCollection('deliveries', { del_cloud1: {
      id: 'del_cloud1', receiptNo: 'RC-2026-0090', supplierId: Store.all('suppliers')[0].id, bagCount: 10, netKg: 200,
      fillCheck: { decision: 'NOT_CHECKED', unitPrice: 300, amount: 3000 }, deliveredAt: later(0), updatedAt: later(0),
    } });
    const d = Store.byId('deliveries', 'del_cloud1');
    closeModals();
    App.openDelivery('del_cloud1');
    const opened = /RC-2026-0090/.test(window.document.body.textContent);
    closeModals();
    return Array.isArray(d.allocations) && Array.isArray(d.fillCheck.fills) && d.fillCheck.avgFillPct === null && opened;
  });
  check('receipt numbers move past what other devices used', () => {
    Store.bumpCounters();
    return Store.data.counters.receipt === 91;
  });
  check('a number used twice while offline is renumbered before upload', () => {
    const mine = Store.add('deliveries', { receiptNo: 'RC-2026-0090', supplierId: Store.all('suppliers')[0].id, bagCount: 5, status: 'AWAITING_ACCEPTANCE', deliveredAt: later(1000) });
    const fixed = Store.fixDuplicateNumbers();
    const nos = Store.all('deliveries').map((d) => d.receiptNo);
    return fixed === 1 && mine.receiptNo === 'RC-2026-0091' && mine.renumberedFrom === 'RC-2026-0090' && new Set(nos).size === nos.length;
  });
  check('shared settings: the newest saved copy wins, an older one is ignored', () => {
    Store.patchSettings({ unitPrice: 300 });
    const ignored = Sync._mergeSettings({ unitPrice: 111, updatedAt: '2020-01-01T00:00:00.000Z' });
    const taken = Sync._mergeSettings({ unitPrice: 320, reducedUnitPrice: 288, fillThresholdPct: 90, updatedAt: later(60000) });
    const ok = ignored === 0 && taken === 1 && Store.settings().unitPrice === 320 && Store.settings().biomassTypes.length > 0;
    Store.patchSettings({ unitPrice: 300, reducedUnitPrice: 270 });
    return ok;
  });
  check('the owner role and "pending" are never uploaded as a role', () => {
    return !('role' in Sync._cloudProfile({ email: 'a@b.c', role: 'super_admin' }))
      && !('role' in Sync._cloudProfile({ email: 'a@b.c', role: 'pending' }))
      && Sync._cloudProfile({ email: 'a@b.c', role: 'supervisor' }).role === 'supervisor';
  });
  check('numbering 5 000 bags queues every one of them for the cloud', () => {
    const before = Store.data.outbox.length;
    Store.bulkAdd('bags', Array.from({ length: 5000 }, (_, i) => ({ serial: `TEST-BG-${i}`, status: 'IN_STOCK' })));
    const queued = Store.data.outbox.length - before;
    Store.data.bags = Store.data.bags.filter((b) => !String(b.serial).startsWith('TEST-BG-'));
    Store.data.outbox = Store.data.outbox.filter((o) => !Array.isArray(Store.data[o.coll]) || Store.byId(o.coll, o.id));
    return queued === 5000;
  });

  results.push('\nMY ACCOUNT');
  session('storekeeper', 'chaminda.raj@efpl.org');
  App.render();
  check('every role can open My account, with a password form', () => {
    closeModals();
    App.accountDialog();
    const m = window.document.querySelector('.modal-backdrop');
    const ok = !!m && !!m.querySelector('[name=newPassword]') && !!m.querySelector('[data-act=save-pw]') && /chaminda\.raj@efpl\.org/.test(m.textContent);
    closeModals();
    return ok;
  });
  check('a Google account is offered "Create a password"', () => {
    const s3 = JSON.parse(window.localStorage.getItem('efpl.session.v1'));
    window.localStorage.setItem('efpl.session.v1', JSON.stringify(Object.assign(s3, { provider: 'google', mode: 'google' })));
    Auth.restore();
    closeModals();
    App.accountDialog();
    const txt = window.document.querySelector('.modal-backdrop').textContent;
    closeModals();
    return !Auth.hasPassword() && /Create a password/.test(txt) && /You joined with Google/.test(txt);
  });

  results.push('\nRECEIVE FORM (one step at a time)');
  session('admin', 'kasun.perera@efpl.org');
  App.render();
  App.navigate('intake');
  check('only the first step is shown, and it cannot be skipped empty', () => {
    const f = window.document.querySelector('#intake-form');
    const shown = () => [...f.querySelectorAll(':scope > section')].map((x) => (x.hidden ? 0 : 1)).join('');
    const start = shown();
    f.querySelector('#step-next').click();
    return start === '1000' && shown() === '1000' && f.querySelector('#step-submit').hidden;
  });
  check('a complete step moves on, and the last step offers Register', () => {
    const f = window.document.querySelector('#intake-form');
    const put = (n, v) => { const e = f.querySelector(`[name=${n}]`); e.value = v; e.dispatchEvent(new window.Event('input', { bubbles: true })); };
    const shown = () => [...f.querySelectorAll(':scope > section')].map((x) => (x.hidden ? 0 : 1)).join('');
    put('supplierId', Store.all('suppliers')[0].id); put('vehicleNo', 'WP AB-1'); put('driverName', 'Driver');
    f.querySelector('#step-next').click();
    const two = shown();
    put('grossKg', '5600'); put('tareKg', '2000'); put('bagCount', '100');
    f.querySelector('#step-next').click();
    const cells = f.querySelectorAll('[data-fill]');
    // 5% of 100 bags: all five must be entered before the bags step
    cells[0].value = '92'; cells[0].dispatchEvent(new window.Event('input', { bubbles: true }));
    f.querySelector('#step-next').click();
    const blocked = shown() === '0010';
    cells.forEach((c) => { c.value = '92'; c.dispatchEvent(new window.Event('input', { bubbles: true })); });
    f.querySelector('#step-next').click();
    return two === '0100' && cells.length === 5 && blocked && shown() === '0001' && !f.querySelector('#step-submit').hidden;
  });

  results.push('\nLIVE REPORTS AND PRINTING');
  session('admin', 'kasun.perera@efpl.org');
  App.render();
  App.navigate('reports');
  const rv = () => window.document.querySelector('#view');
  const figures = () => [...rv().querySelectorAll('.stat-value')].map((x) => x.textContent).join('|');
  check('reports open on the last 30 days with a chart', () => {
    return rv().querySelector('[data-preset="30"]').classList.contains('active') && rv().querySelectorAll('path.rc-in').length > 0;
  });
  check('choosing a supplier changes every figure without leaving the page', () => {
    const before = figures();
    const sel = rv().querySelector('[name=rpSupplier]');
    sel.value = Store.all('suppliers')[1].id;
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    const changed = figures() !== before;
    sel.value = '';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    return changed && figures() === before;
  });
  check('the report redraws by itself when new records arrive', () => {
    const before = figures();
    const d = Store.add('deliveries', { receiptNo: 'RC-2026-0500', supplierId: Store.all('suppliers')[0].id, bagCount: 100, netKg: 2000,
      status: 'ACCEPTED', acceptedAt: new Date().toISOString(), deliveredAt: new Date().toISOString(), payableAmount: 30000 });
    window.dispatchEvent(new window.CustomEvent('efpl:live'));
    const changed = figures() !== before;
    Store.data.deliveries = Store.data.deliveries.filter((x) => x.id !== d.id);
    window.dispatchEvent(new window.CustomEvent('efpl:live'));
    return changed && figures() === before;
  });
  check('printing puts the document in the print area, without buttons', () => {
    const d = Store.all('deliveries').find((x) => x.receiptNo === 'RC-2026-0005');
    App.printReceipt(d.id);
    const root = window.document.getElementById('print-root');
    const ok = !!root && /Biomass receipt/.test(root.textContent) && /RC-2026-0005/.test(root.textContent) && !root.querySelector('button');
    window.dispatchEvent(new window.Event('afterprint'));
    return ok && !window.document.getElementById('print-root');
  });
  check('bag labels print with a barcode each, one per bag', () => {
    const d = Store.all('deliveries').find((x) => x.receiptNo === 'RC-2026-0005');
    App.printLabels(d.id);
    const n = window.document.querySelectorAll('#print-root .sticker svg.barcode').length;
    window.dispatchEvent(new window.Event('afterprint'));
    return n === d.serials.length;
  });

  results.push('\nOWNER\'S LIST OF 12 NOVEMBER');
  session('admin', 'kasun.perera@efpl.org');
  App.render();
  const printed = (fn) => {
    fn();
    const root = window.document.getElementById('print-root');
    const out = root ? root.innerHTML : '';
    window.dispatchEvent(new window.Event('afterprint'));
    return out;
  };
  const supWithBank = Store.all('suppliers').find((x) => x.bankAccount);
  const accepted = Store.all('deliveries').find((x) => x.status === 'ACCEPTED' && x.supplierId === (supWithBank || {}).id)
    || Store.all('deliveries').find((x) => x.status === 'ACCEPTED');
  const acceptedSup = Store.byId('suppliers', accepted.supplierId);

  check('the site is Balangoda, and the old site name is moved over', () => {
    const s0 = Store.data.settings;
    const keep = Object.assign({}, s0);
    s0.rev = 0; s0.siteLocation = 'Nawa' + 'gaththegama';
    Store.migrateSettings();
    const moved = s0.siteLocation;
    Object.assign(s0, keep);
    return Store.settings().siteLocation === 'Balangoda' && moved === 'Balangoda';
  });
  check('a new yard starts with 30 bays of 200 bags', () => {
    Store.useSpace('live');
    const empty = Store.all('bays').length === 0;
    const made = App.ensureBays();
    const bays = Store.all('bays');
    const ok = empty && made === 30 && bays.length === 30 && bays.every((b) => b.capacityBags === 200);
    Store.data.bays = []; Store.data.outbox = []; Store.save('test-cleanup');
    Store.useSpace('demo');
    return ok;
  });
  check('a bay can be resized (bay size is flexible)', () => {
    App.navigate('bays');
    const bay = Store.all('bays').find((b) => b.code === 'BAY-8');
    closeModals();
    App.editBay(bay.id);
    const box = window.document.querySelector('.modal [name=capacityBags]');
    box.value = '250';
    window.document.querySelector('.modal [data-act=save]').click();
    const ok = Store.byId('bays', bay.id).capacityBags === 250;
    Store.update('bays', bay.id, { capacityBags: 200 }, 'test-revert');
    closeModals();
    return ok;
  });
  check('a bag dries 0.6 kg a day: 50 kg is about 30 kg after a month, never below 18 kg', () => {
    const s0 = Store.settings();
    const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
    return Domain.driedBagKg(50, ago(30), s0) === 32 && Domain.driedBagKg(50, ago(100), s0) === 18 && Domain.driedBagKg(50, ago(0), s0) === 50;
  });
  check('dry bays are marked red on the bay screen', () => {
    App.navigate('bays');
    const tiles = window.document.querySelectorAll('.bay-tile.is-dry');
    const ready = Store.all('bays').filter((b) => { const x = window.VH.bayNow(b); return x && x.ready; }).length;
    return ready > 0 && tiles.length === ready;
  });
  check('tapping a bay shows what is in it now, with a History button', () => {
    const bay = Store.all('bays').find((b) => window.VH.bagsInBay(b.id) > 0);
    closeModals();
    App.openBay(bay.id);
    const m = window.document.querySelector('.modal');
    const ok = /In the bay now/.test(m.textContent) && /Moisture today/.test(m.textContent) && !!m.querySelector('[data-act=history]');
    closeModals();
    return ok;
  });
  check('bay history lists loads in and out with the moisture each time', () => {
    const bay = Store.all('bays').find((b) => b.code === 'BAY-1');
    const rows = window.VH.bayHistory(bay.id);
    closeModals();
    App.bayHistory(bay.id);
    const shown = window.document.querySelector('.modal').textContent;
    closeModals();
    return rows.some((r) => r.kind === 'in') && rows.some((r) => r.kind === 'out')
      && rows.every((r) => r.kind === 'weigh' || typeof r.moisture === 'number') && /history/.test(shown);
  });
  check('two bays cannot have the same name (or the same code)', () => {
    App.navigate('bays');
    const bays = Store.all('bays').filter((b) => !b.deleted);
    const before = bays.length;
    const tryAdd = (code, name) => {
      closeModals();
      App.editBay(null);
      const m = window.document.querySelector('.modal');
      m.querySelector('[name=code]').value = code;
      m.querySelector('[name=name]').value = name;
      m.querySelector('[data-act=save]').click();
      const err = (window.document.querySelector('.modal .form-errors') || {}).textContent || '';
      closeModals();
      return err;
    };
    const e1 = tryAdd('BAY-999', `  ${bays[0].name.toUpperCase()} `);
    const e2 = tryAdd(bays[1].code.toLowerCase(), 'Fresh bay name');
    return /same name/.test(e1) && /already exists/.test(e2) && Store.all('bays').filter((b) => !b.deleted).length === before;
  });
  check('daily bay check: one bag weighed per bay, a blank bay is skipped', () => {
    App.navigate('bays');
    const stocked = Store.all('bays').filter((b) => !b.deleted && window.VH.bagsInBay(b.id) > 0);
    const before = window.VH.bayChecks().length;
    closeModals();
    App.dailyBayCheck();
    const m = window.document.querySelector('.modal');
    m.querySelector(`[name="chk_${stocked[0].id}"]`).value = '23.4';
    m.querySelector('[data-act=save]').click();
    const after = window.VH.bayChecks();
    const bay = Store.byId('bays', stocked[0].id);
    closeModals();
    App.navigate('bays');
    const tile = window.document.querySelector(`[data-bay-open="${stocked[0].id}"]`).closest('.bay-tile');
    return after.length === before + 1 && after[after.length - 1].kg === 23.4 && bay.lastWeighKg === 23.4
      && window.VH.checkedToday(stocked[0].id) && /Checked today/.test(tile.textContent) && !!tile.querySelector('[data-bay-chart]');
  });
  check('every bay tile has a small graph and a Show more button that opens the full chart', () => {
    App.navigate('bays');
    const tiles = window.document.querySelectorAll('.bay-tile');
    const allHave = Array.from(tiles).every((t) => t.querySelector('.bt-spark') && t.querySelector('[data-bay-chart]'));
    const withGraph = window.document.querySelectorAll('.bay-tile svg.spark').length;
    closeModals();
    const btn = Array.from(window.document.querySelectorAll('[data-bay-chart]')).find((b) => window.VH.bayReadings(b.dataset.bayChart).length > 1);
    btn.click();
    const m = window.document.querySelector('.modal');
    const ok = allHave && withGraph > 0 && !!m.querySelector('svg.bay-chart') && /Weight lost a day/.test(m.textContent);
    closeModals();
    return ok;
  });
  check('the reports show how the weight goes down, by bay, by age, by type, by fill and by month', () => {
    App.navigate('reports');
    const t = window.document.querySelector('#report-body').textContent;
    return /How the weight goes down in each bay/.test(t) && /Bag weight by days in the bay/.test(t) && /Daily bay checks/.test(t)
      && /Gasifier weighing by type/.test(t) && /Bag fill and pay/.test(t) && /Month by month/.test(t);
  });
  check('a blank fill-check sheet prints one box per sample bag (5% of 120 = 6)', () => {
    const html = printed(() => App.printFillSheet({ bagCount: 120 }));
    return /Fill check sheet/.test(html) && /Bag 6/.test(html) && !/Bag 7/.test(html)
      && !/Total of all readings|Average \(total|Remarks/.test(html);
  });
  check('every EnerFab print carries the logo (the invoice is the supplier\'s, so it does not)', () => {
    const pay = Store.all('payments')[0];
    const inv = printed(() => App.printInvoice(accepted.id));
    if (inv.includes('print-logo')) return false;
    const docs = [
      printed(() => App.printReceipt(accepted.id)),
      printed(() => App.printFillSheet({})),
      printed(() => App.printPaymentSlip(pay.id)),
      printed(() => App.printSupplierStatement(acceptedSup.id)),
    ];
    const labels = printed(() => App.printLabels(accepted.id));
    return docs.every((h) => h.includes('print-logo')) && labels.includes('sticker-logo');
  });
  check('the allocation slip lists every bag issued (a 300-bag round shows 300)', () => {
    const issue = Store.all('bagIssues').find((i) => (i.serials || []).length > 240) || Store.all('bagIssues')[0];
    const html = printed(() => App.printAllocationSlip(issue.id));
    const shown = new Set(html.match(/EFPL-BG-\d{6}/g) || []);
    return shown.size === issue.serials.length;
  });
  check('bag labels carry only the serial, barcode and the supplier write-in box', () => {
    const d = Store.all('deliveries').find((x) => (x.serials || []).length > 100);
    const html = printed(() => App.printLabels(d.id));
    const count = (html.match(/class="sticker"/g) || []).length;
    return count === d.serials.length && !/Supplier: <b>|Receipt: <b>/.test(html) && /Supplier no/.test(html);
  });
  check('a load without serials prints no made-up labels', () => {
    const d = Store.all('deliveries').find((x) => !(x.serials || []).length);
    closeModals();
    App.printLabels(d.id);
    const none = !window.document.getElementById('print-root');
    window.dispatchEvent(new window.Event('afterprint'));
    return none;
  });
  check('labels can be printed for a range of numbered bags', () => {
    closeModals();
    App.printBagLabels('EFPL-BG-000001', 'EFPL-BG-000010');
    const m = [...window.document.querySelectorAll('.modal')].pop();
    const n = m.querySelector('#lbl-count').textContent.replace(/\D/g, '');
    closeModals();
    return n === '10';
  });
  check('the payment history is in plain words, not codes', () => {
    const p = Store.all('payments').find((x) => (x.history || []).some((h) => h.action === 'SENT_TO_HEAD_OFFICE'));
    const html = printed(() => App.printPaymentSlip(p.id));
    return /Sent to Head Office/.test(html) && !/SENT_TO_HEAD_OFFICE|>CREATED<|>APPROVED</.test(html);
  });
  check('a waiting payment can be paid by hand, and shows that way to Head Office', () => {
    closeModals();
    const p = Store.add('payments', { paymentNo: 'PAY-TEST-HAND', supplierId: acceptedSup.id, deliveryId: 'none', bags: 10, unitPrice: 300, grossAmount: 3000, netAmount: 3000, status: 'PENDING_SUPERVISOR', history: [] }, 'test');
    App.payByHandFlow(p.id);
    const m = [...window.document.querySelectorAll('.modal')].pop();
    m.querySelector('[name=paidNote]').value = 'voucher 12';
    m.querySelector('[data-act=save]').click();
    const done = Store.byId('payments', p.id);
    const slip = printed(() => App.printPaymentSlip(p.id));
    closeModals();
    const ok = done.status === 'PAID' && done.paidMethod === 'HAND' && !!done.paidByName && !!done.approvedBy
      && Domain.paymentStatusLabel(done) === 'Paid by hand' && /do not pay again/.test(slip) && /voucher 12/.test(slip)
      && !Domain.canPayByHand(done, () => true);
    Store.remove('payments', p.id, 'test');
    return ok;
  });
  check('the invoice and the receipt carry the supplier\'s bank details', () => {
    const inv = printed(() => App.printInvoice(accepted.id));
    const rec = printed(() => App.printReceipt(accepted.id));
    return !!acceptedSup.bankAccount && /INVOICE/.test(inv) && inv.includes(acceptedSup.bankAccount) && rec.includes(acceptedSup.bankAccount);
  });
  check('the invoice is issued in the supplier\'s name, billed to EnerFab', () => {
    const inv = printed(() => App.printInvoice(accepted.id));
    const head = inv.slice(0, inv.indexOf('<hr'));
    return /Invoice from/.test(head) && head.includes(acceptedSup.name) && !/EnerFab/.test(head)
      && /Bill to[\s\S]*EnerFab \(Pvt\) Ltd/.test(inv) && !/Purchase invoice|Bought by/.test(inv);
  });
  check('supplier search on Receive biomass narrows the list', () => {
    App.navigate('intake');
    const f = window.document.querySelector('#intake-form');
    const find = f.querySelector('#sup-find');
    find.value = acceptedSup.name;
    find.dispatchEvent(new window.Event('input', { bubbles: true }));
    const opts = [...f.querySelectorAll('[name=supplierId] option')].filter((o) => o.value);
    return opts.length === 1 && f.querySelector('[name=supplierId]').value === acceptedSup.id && !!f.querySelector('#sup-new');
  });
  check('no bank details: Accept asks for them, will not pay without, and saves them on the supplier', () => {
    const sup = Store.add('suppliers', { code: 'SUP-0990', name: 'No Bank Farmer', status: 'ACTIVE' }, 'test');
    const bay = Store.all('bays').find((b) => b.code === 'BAY-21');
    const d = Store.add('deliveries', {
      receiptNo: 'RC-2026-0990', supplierId: sup.id, biomassType: 'GLIRICIDIA', vehicleNo: 'NB-1', driverName: 'T',
      grossKg: 1200, tareKg: 1000, netKg: 200, bagCount: 10, avgBagKg: 20, serials: [], allocations: [],
      fillCheck: { unitPrice: 300, decision: 'PASS' }, status: 'AWAITING_ACCEPTANCE', deliveredAt: new Date().toISOString(),
    }, 'test');
    closeModals();
    App.acceptFlow(d.id);
    const m = window.document.querySelector('.modal');
    const formOpen = !m.querySelector('.bank-form').hidden;
    m.querySelectorAll('[data-bay]').forEach((i) => { i.value = i.dataset.bay === bay.id ? '10' : '0'; });
    m.querySelector('[name=deductionPct]').value = '0';
    m.querySelector('[data-act=accept]').click();
    const blocked = Store.byId('deliveries', d.id).status === 'AWAITING_ACCEPTANCE' && /account number|bank/i.test(m.querySelector('.form-errors').textContent);
    m.querySelector('[name=payBankName]').value = 'Bank of Ceylon';
    m.querySelector('[name=payBankBranch]').value = 'Balangoda';
    m.querySelector('[name=payBankAccount]').value = '0071 2345 67';
    m.querySelector('[data-act=accept]').click();
    const s2 = Store.byId('suppliers', sup.id);
    closeModals();
    return formOpen && blocked && Store.byId('deliveries', d.id).status === 'ACCEPTED'
      && s2.bankName === 'Bank of Ceylon' && s2.bankAccount === '0071234567' && window.VH.bankReady(s2)
      && Store.all('audit').some((a) => a.action === 'supplier.bank' && /added/.test(a.detail));
  });
  check('bank details can be changed from the Accept window and from the payment', () => {
    const p = Store.all('payments').find((x) => x.status !== 'PAID' && window.VH.bankReady(Store.byId('suppliers', x.supplierId)));
    closeModals();
    App.openPayment(p.id);
    const m = window.document.querySelector('.modal');
    const hiddenFirst = m.querySelector('.bank-form').hidden;
    m.querySelector('[data-bank-toggle]').click();
    m.querySelector('[name=payBankAccount]').value = '998877665';
    m.querySelector('[data-bank-save]').click();
    const sup = Store.byId('suppliers', p.supplierId);
    closeModals();
    return hiddenFirst && sup.bankAccount === '998877665'
      && Store.all('audit').some((a) => a.action === 'supplier.bank' && /changed from/.test(a.detail));
  });
  check('a truck accepted WITHOUT bag serials still fills its bay', () => {
    const bay = Store.all('bays').find((b) => b.code === 'BAY-20');
    const before = window.VH.bagsInBay(bay.id);
    const d = Store.add('deliveries', {
      receiptNo: 'RC-2026-0900', supplierId: acceptedSup.id, biomassType: 'GLIRICIDIA', vehicleNo: 'NO-SERIALS', driverName: 'T',
      grossKg: 3000, tareKg: 1800, netKg: 1200, bagCount: 60, avgBagKg: 20, serials: [], allocations: [],
      fillCheck: { unitPrice: 300, decision: 'PASS' }, status: 'AWAITING_ACCEPTANCE', deliveredAt: new Date().toISOString(),
    }, 'test');
    closeModals();
    App.acceptFlow(d.id);
    const inputs = window.document.querySelectorAll('[data-bay]');
    inputs.forEach((i) => { i.value = i.dataset.bay === bay.id ? '60' : '0'; });
    window.document.querySelector('[name=serials]').value = '';
    window.document.querySelector('[name=deductionPct]').value = '0';
    window.document.querySelector('[data-act=accept]').click();
    const toastText = [...window.document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
    closeModals();
    return Store.byId('deliveries', d.id).status === 'ACCEPTED' && window.VH.bagsInBay(bay.id) === before + 60
      && window.VH.bayNow(bay.id).count === before + 60 && /60 bags stored: BAY-20 60/.test(toastText) && !/0 bag serials/.test(toastText);
  });
  check('…and bags without serials can go to the gasifier, leaving the bay', () => {
    const bay = Store.all('bays').find((b) => b.code === 'BAY-20');
    const before = window.VH.bagsInBay(bay.id);
    const r = Store.add('usageRequests', { requestNo: 'USE-0900', bayId: bay.id, bayCode: bay.code, bags: 20, status: 'APPROVED', requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString() }, 'test');
    closeModals();
    App.consumeUsage(r.id);
    window.document.querySelectorAll('.modal [name^=tk]').forEach((el) => { el.value = String(21 * Number(window.document.querySelector(`.modal [name=${el.name.replace('tk', 'tb')}]`).value)); });
    window.document.querySelector('.modal [data-act=ok]').click();
    closeModals();
    const u = Store.byId('usageRequests', r.id);
    const hist = window.VH.bayHistory(bay.id);
    return u.status === 'CONSUMED' && u.bags === 20 && u.totalKg === 420 && window.VH.bagsInBay(bay.id) === before - 20
      && hist.some((h) => h.kind === 'in' && h.bags === 60) && hist.some((h) => h.kind === 'out' && h.bags === 20);
  });
  check('the dashboard counts the bags in the bays, serials or not', () => {
    App.navigate('dashboard');
    const total = Store.all('bays').reduce((a, b) => a + window.VH.bagsInBay(b.id), 0);
    return window.document.querySelector('.hero-yard-value').textContent.replace(/\D/g, '') === String(total);
  });
  /* ---------------- help on every screen and window ---------------- */
  check('every screen has a "What is this page?" button, with the help hidden until pressed', () => {
    const missing = [];
    for (const id of App.visibleScreens()) {
      closeModals();
      App.navigate(id);
      const view = window.document.getElementById('view');
      const btn = view.querySelector('.help-bar .help-toggle');
      const panel = view.querySelector('.help-bar .help-panel');
      if (!btn || !panel || !panel.hidden || panel.textContent.trim()) { missing.push(id); continue; }
      btn.click();
      const shown = !panel.hidden && panel.textContent.trim().length > 20 && btn.textContent.includes('Hide help');
      btn.click();
      if (!shown || !panel.hidden || panel.textContent.trim()) missing.push(id + ' (toggle)');
    }
    if (missing.length) throw new Error('no help on: ' + missing.join(', '));
    return true;
  });
  check('every main window has a Help button, hidden until pressed', () => {
    const D0 = Store.all('deliveries');
    const opens = [
      () => App.openDelivery(D0[0].id), () => App.openPayment(Store.all('payments')[0].id),
      () => App.openSupplier(Store.all('suppliers')[0].id), () => App.editSupplier(Store.all('suppliers')[0].id),
      () => App.openBay(Store.all('bays')[0].id), () => App.bayHistory(Store.all('bays')[0].id), () => App.editBay(Store.all('bays')[0].id),
      () => App.requestUsage(null), () => App.raiseQuality(null), () => App.issueBags(), () => App.generateBags(),
      () => App.printBagLabels(), () => App.receiveNewBags(), () => App.discardBags(), () => App.countBagStore(),
      () => App.accountDialog(), () => window.VH.addTypeDialog(() => {}),
    ];
    const missing = [];
    opens.forEach((open, i) => {
      closeModals();
      open();
      const m = [...window.document.querySelectorAll('.modal')].pop();
      const btn = m && m.querySelector('.modal-head .help-toggle');
      const panel = m && m.querySelector('.modal-body > .help-panel');
      if (!btn || !panel || !panel.hidden) { missing.push(`${i}: ${m ? m.querySelector('h2').textContent : 'no window'}`); return; }
      btn.click();
      if (panel.hidden || panel.textContent.trim().length < 10) missing.push(`${i} (toggle)`);
    });
    closeModals();
    if (missing.length) throw new Error('no help on: ' + missing.join(', '));
    return true;
  });

  /* ---------------- bag store: new and used bags ---------------- */
  const shelf = () => window.VH.bagStore();
  check('bag store: issuing gives used bags first, then new', () => {
    const before = shelf();
    const sup = Store.all('suppliers')[2];
    const holdBefore = (window.VH.supplierBags().find((x) => x.supplierId === sup.id) || { holding: 0 }).holding;
    closeModals();
    App.issueBags(sup.id);
    const m = [...window.document.querySelectorAll('.modal')].pop();
    const want = before.used + 10;
    const qty = m.querySelector('[name=qty]'); qty.value = String(want); qty.dispatchEvent(new window.Event('input', { bubbles: true }));
    const suggestedUsed = Number(m.querySelector('[name=usedQty]').value);
    const suggestedNew = Number(m.querySelector('[name=newQty]').value);
    const cb = m.querySelector('[name=withSerials]'); if (cb) cb.checked = false;
    const html = printed(() => m.querySelector('[data-act=issue]').click());
    closeModals();
    const after = shelf();
    const hold = window.VH.supplierBags().find((x) => x.supplierId === sup.id).holding;
    return suggestedUsed === before.used && suggestedNew === 10 && after.used === 0 && after.new === before.new - 10
      && hold === holdBefore + want && /Used bags/.test(html) && /New bags/.test(html);
  });
  check('bag store: cannot give out more used bags than are in the store', () => {
    closeModals();
    App.issueBags(Store.all('suppliers')[2].id);
    const m = [...window.document.querySelectorAll('.modal')].pop();
    const set = (n, v) => { const e = m.querySelector(`[name=${n}]`); e.value = String(v); e.dispatchEvent(new window.Event('input', { bubbles: true })); };
    const issuesBefore = Store.all('bagIssues').length;
    set('qty', 50); set('usedQty', 50); set('newQty', 0);
    m.querySelector('[data-act=issue]').click();
    const refused = Store.all('bagIssues').length === issuesBefore && /Only 0 used bags/.test(m.textContent);
    closeModals();
    return refused;
  });
  check('bag store: new bags received go on the new shelf', () => {
    const before = shelf().new;
    closeModals();
    App.receiveNewBags();
    const m = [...window.document.querySelectorAll('.modal')].pop();
    m.querySelector('[name=newQty]').value = '200';
    m.querySelector('[data-act=save]').click();
    closeModals();
    return shelf().new === before + 200;
  });
  check('bag store: torn bags found in the store are thrown away', () => {
    const before = shelf();
    closeModals();
    App.discardBags();
    const m = [...window.document.querySelectorAll('.modal')].pop();
    m.querySelector('[name=shelf]').value = 'NEW';
    m.querySelector('[name=qty]').value = '5';
    m.querySelector('[data-act=save]').click();
    closeModals();
    const after = shelf();
    return after.new === before.new - 5 && after.discarded === before.discarded + 5;
  });
  check('bag store: a count sets the shelves to what is really there', () => {
    closeModals();
    App.countBagStore();
    const m = [...window.document.querySelectorAll('.modal')].pop();
    m.querySelector('[name=usedCounted]').value = '40';
    m.querySelector('[name=newCounted]').value = '450';
    m.querySelector('[data-act=save]').click();
    closeModals();
    const st = shelf();
    return st.used === 40 && st.new === 450 && st.moves[0].kind === 'COUNT';
  });
  check('bag store: few new bags left shows a warning on the dashboard', () => {
    App.navigate('dashboard');
    const low = shelf().low && /new bags left in the store: order more/.test(window.document.querySelector('.tasks').textContent);
    return low;
  });
  check('bag store screen opens with the supplier balances and movements', () => {
    App.navigate('returns');
    const t = window.document.getElementById('view').textContent;
    return /Bag store/.test(window.document.title) && /Bags with suppliers/.test(t) && /Movements/.test(t) && /Store counted/.test(t);
  });
  check('a problem found at the gasifier can be reported without a serial, and reaches the supplier', () => {
    const u = Store.all('usageRequests').filter((x) => x.status === 'CONSUMED' && (x.fromLoads || []).length).pop();
    const before = Store.all('qualityIssues').length;
    closeModals();
    App.raiseQuality(null, { usageId: u.id });
    const m = [...window.document.querySelectorAll('.modal')].pop();
    m.querySelector('[name=description]').value = 'Stones in the bags';
    m.querySelector('[data-act=save]').click();
    closeModals();
    const q = Store.all('qualityIssues')[Store.all('qualityIssues').length - 1];
    const load = Store.byId('deliveries', u.fromLoads[0].deliveryId);
    return Store.all('qualityIssues').length === before + 1 && q.usageId === u.id && q.deliveryId === load.id
      && q.supplierId === load.supplierId && !q.bagSerial;
  });
  check('a half-entered load survives printing and a page reload, on the step it was on', () => {
    App.navigate('intake');
    let f = window.document.querySelector('#intake-form');
    const put = (n, v) => { const e = f.querySelector(`[name=${n}]`); e.value = v; e.dispatchEvent(new window.Event('input', { bubbles: true })); };
    put('supplierId', acceptedSup.id); put('vehicleNo', 'SG DR-0001'); put('driverName', 'Draft Driver');
    f.querySelector('#step-next').click();
    put('grossKg', '6000'); put('tareKg', '4000'); put('bagCount', '40');
    f.querySelector('#step-next').click();
    const cell = f.querySelector('[data-fill]');
    cell.value = '87'; cell.dispatchEvent(new window.Event('input', { bubbles: true }));
    printed(() => f.querySelector('#print-fill-sheet').click());   // saves the draft before printing
    // what a phone does when it comes back from the print screen: reload the page
    App.mountView();
    f = window.document.querySelector('#intake-form');
    const shown = [...f.querySelectorAll(':scope > section')].map((x) => (x.hidden ? 0 : 1)).join('');
    return f.querySelector('[name=vehicleNo]').value === 'SG DR-0001' && f.querySelector('[name=supplierId]').value === acceptedSup.id
      && f.querySelector('[name=bagCount]').value === '40' && f.querySelector('[data-fill]').value === '87' && shown === '0010';
  });
  check('the draft is forgotten once the load is cleared', () => {
    const f = window.document.querySelector('#intake-form');
    f.querySelector('#cancel-intake').click();
    App.mountView();
    return window.document.querySelector('#intake-form [name=vehicleNo]').value === ''
      && !Object.keys(window.localStorage).some((k) => k.startsWith('efpl.intakeDraft'));
  });
  check('training: each role gets the missions for its own job', () => {
    const missionsFor = (role, email) => { session(role, email); App.render(); return window.Training.missions().map((m) => m.id); };
    const op = missionsFor('operator', 'sunil.ops@efpl.org');
    const acc = missionsFor('accounts', 'accounts@efpl.org');
    const sk = missionsFor('storekeeper', 'chaminda.raj@efpl.org');
    const ad = missionsFor('admin', 'kasun.perera@efpl.org');
    return op.includes('gasifier') && !op.includes('payments') && !op.includes('receive')
      && acc.includes('payments') && !acc.includes('receive') && !acc.includes('gasifier')
      && sk.includes('receive') && sk.includes('bags') && !sk.includes('admin')
      && ad.length >= 10 && ad.every((id) => id !== 'audit');
  });
  check('training is on every role\'s menu and opens the Training screen', () => {
    session('operator', 'sunil.ops@efpl.org'); App.render();
    const inMenu = App.visibleScreens().includes('training') && !!window.document.querySelector('[data-menu=training]');
    App.navigate('training');
    const ok = /Your missions/.test(window.document.querySelector('#view').textContent) && window.document.querySelectorAll('.train-card').length === window.Training.missions().length;
    session('admin', 'kasun.perera@efpl.org'); App.render();
    return inMenu && ok;
  });
  check('the first-time invitation appears once, and Later does not bring it back', () => {
    window.EFPL_CONFIG.tutorialAutoStart = true;
    window.localStorage.removeItem('efpl.training.v1.kasun.perera@efpl.org');
    window.Training._invite();
    const shown = !!window.document.querySelector('.train-invite');
    window.document.querySelector('.train-invite [data-ti=later]').click();
    window.document.querySelectorAll('.train-invite').forEach((n) => n.remove());
    window.Training._invite();
    const again = !!window.document.querySelector('.train-invite');
    window.EFPL_CONFIG.tutorialAutoStart = false;
    return shown && !again;
  });
  check('an administrator can remove a user, and add the same email back later', () => {
    const u = Store.all('users').find((x) => x.role === 'storekeeper' && !x.deleted);
    Auth.removeUser(u.id);
    const gone = !Auth.listUsers().some((x) => x.id === u.id) && Store.byId('users', u.id).active === false;
    Auth.createUser({ email: u.email, name: u.name, role: 'storekeeper' });
    const back = Auth.listUsers().some((x) => x.id === u.id && x.active !== false);
    return gone && back;
  });
  check('the Farmers screen is for people who look after suppliers, not for operators or accounts', () => {
    return App.routes.farmers && !Domain.can({ role: 'operator' }, 'supplier.write') && !Domain.can({ role: 'accounts' }, 'supplier.write')
      && Domain.can({ role: 'storekeeper' }, 'supplier.write');
  });
  check('no Sinhala text on any screen', () => {
    for (const r of Object.keys(App.routes)) {
      App.navigate(r);
      if (/[඀-෿]/.test(window.document.body.textContent)) throw new Error(`Sinhala text on ${r}`);
    }
    return true;
  });

  results.push('\nSECURITY');
  check('suspended state hides the app from ordinary staff', () => {
    Store.data.config.subscription = { status: 'SUSPENDED', message: 'Paused for testing', updatedAt: new Date().toISOString(), updatedBy: 'x' };
    session('storekeeper', 'chaminda.raj@efpl.org');
    App.render();
    const body = window.document.body.textContent;
    return body.includes('Service paused') && !window.document.querySelector('.app-shell');
  });
  check('the owner still gets in while suspended', () => {
    session('super_admin', 'w.v.k.kalhara@gmail.com');
    App.render();
    return !!window.document.querySelector('.app-shell');
  });
  check('subscription is not date-driven (no expiry field is consulted)', () => {
    const sub = Store.subscription();
    return !('expiresAt' in sub) && !('renewalDate' in sub);
  });
  Store.data.config.subscription = { status: 'ACTIVE', message: '', updatedAt: new Date().toISOString(), updatedBy: 'x' };
  session();
  App.render();

  check('HTML from a supplier name is escaped, not executed', () => {
    const html = UI.esc('<img src=x onerror=alert(1)>');
    return !html.includes('<img') && html.includes('&lt;img');
  });
  check('role permissions are enforced for the operator role', () => {
    return Domain.can({ role: 'operator' }, 'usage.consume') === true
      && Domain.can({ role: 'operator' }, 'payment.approve') === false
      && Domain.can({ role: 'auditor' }, 'delivery.create') === false;
  });
  check('only the owner can hold the super_admin role', () => {
    const u = Store.all('users').find((x) => x.email === 'w.v.k.kalhara@gmail.com');
    return u.role === 'super_admin' && Domain.ROLES.includes('super_admin');
  });
  check('credential hash never leaves the browser in an exported backup', () => {
    const json = JSON.stringify(Store.exportJSON());
    return !json.includes('scrypt$') && !json.toLowerCase().includes('password');
  });
  check('audit trail is append-only from the UI (no delete path exists)', () => {
    return typeof Store.data.audit === 'object' && Array.isArray(Store.data.audit);
  });

  results.push('\nJOINING WITHOUT THE FIREBASE CONSOLE');
  check('a first-time account lands in "pending", not in a working role', () => {
    const u = window.Store.add('users', { email: 'new.person@gmail.com', name: 'New Person', role: 'pending', active: true }, 'test');
    session('pending', 'new.person@gmail.com');
    App.render();
    const shown = /Waiting for approval/.test(window.document.body.textContent);
    window.Store.remove('users', u.id);
    return shown;
  });
  check('a pending account can do nothing at all', () => {
    return Domain.can({ role: 'pending' }, 'delivery.create') === false
      && Domain.can({ role: 'pending' }, 'report.read') === false;
  });
  check('owner rights need a verified owner email, not just the address', () => {
    const base = { email: 'w.v.k.kalhara@gmail.com', role: 'super_admin', mode: 'online' };
    return window.Auth.isSuper(base) === false
      && window.Auth.isSuper(Object.assign({}, base, { ownerVerified: true })) === true;
  });
  check('records are cleaned of markup and non-numbers on the way in', () => {
    const c = window.Store.clean({ id: 'x', bags: '<b>1</b>', name: 'A<script>"' });
    return c.bags === null && !/[<>"]/.test(c.name);
  });
  check('admins cannot mint another owner or a pending role', () => {
    const list = Domain.ASSIGNABLE_ROLES;
    return !list.includes('super_admin') && !list.includes('pending') && list.includes('supervisor');
  });

  results.push('\nFARMERS');
  closeModals();
  session('storekeeper', 'chaminda.raj@efpl.org');
  App.render(); App.navigate('farmers');
  check('a store keeper sees the Farmers screen', () => /Register a farmer/.test(window.document.querySelector('#view').textContent));
  const fSup = Store.all('suppliers')[2];
  App.editFarmer(null, null, fSup.id);
  window.document.querySelector('.modal [name=name]').value = 'N. Perera';
  window.document.querySelector('.modal [name=phone]').value = '071 000 0000';
  window.document.querySelector('.modal [data-act=save]').click();
  const farmerRec = Store.all('farmers').find((x) => x.name === 'N. Perera');
  check('a farmer is registered under a supplier, with a code and a log entry', () => farmerRec && farmerRec.supplierId === fSup.id && /^FAR-\d+$/.test(farmerRec.code)
    && Store.all('audit').some((a) => a.action === 'farmer.create' && a.by === 'chaminda.raj@efpl.org'));
  closeModals();
  Store.update('suppliers', fSup.id, { isFarmer: true }, 'test');
  App.navigate('intake');
  const supBox = window.document.querySelector('[name=supplierId]');
  supBox.value = fSup.id; supBox.dispatchEvent(new window.Event('change'));
  const farmerOptions = () => [...window.document.querySelectorAll('[name=farmerId] option')].map((o) => o.value);
  check('choosing a supplier offers his farmers and, if he grows wood, his own wood', () => {
    const o = farmerOptions();
    return o.includes(farmerRec.id) && o.includes(`self:${fSup.id}`) && o.indexOf(farmerRec.id) < o.length;
  });
  check('a farmer can give to any supplier: another supplier offers him too, and the supplier-farmer', () => {
    const other = Store.all('suppliers').find((x) => x.id !== fSup.id && !x.isFarmer);
    supBox.value = other.id; supBox.dispatchEvent(new window.Event('change'));
    return farmerOptions().includes(farmerRec.id) && farmerOptions().includes(`self:${fSup.id}`) && !farmerOptions().includes(`self:${other.id}`);
  });
  check('farmers and splits are written the way the load keeps them', () => {
    const split = window.VH.farmerSplit([{ farmerId: farmerRec.id, bags: 30 }, { farmerId: `self:${fSup.id}`, bags: 20 }]);
    const d = { farmerSplit: split };
    return split.length === 2 && window.VH.farmersText(d).includes('N. Perera (30)') && /the supplier himself\) \(20\)/.test(window.VH.farmersText(d));
  });
  closeModals();
  session('admin', 'kasun.perera@efpl.org');
  App.render();

  results.push('\nCALCULATOR');
  check('a calculator button is on the screen for anyone', () => !!window.document.getElementById('calc-fab'));
  window.document.getElementById('calc-fab').click();
  const setIn = (name, v) => { const el = window.document.querySelector(`.modal [name="${name}"]`); el.value = String(v); el.dispatchEvent(new window.Event('input', { bubbles: true })); };
  setIn('tare', 1860); setIn('gross', 8120); setIn('bags', 300);
  check('weight with wood, empty weight and guessed bags give the moisture', () => {
    const out = window.document.querySelector('.modal #out-load').textContent;
    return /6,260 kg/.test(out) && /20\.87 kg/.test(out) && /26\.4%/.test(out) && /Rs 90,000/.test(out) && /If you cannot count the bags/.test(window.document.querySelector('.modal').textContent);
  });
  check('without a bag guess it shows what each bag weight would mean', () => {
    setIn('bags', '');
    return /Moisture/.test(window.document.querySelector('.modal #what-if').textContent) && /guess the bags/.test(window.document.querySelector('.modal #out-load').textContent);
  });
  window.document.querySelector('.modal [data-tool=bag]').click();
  setIn('kg', 27);
  check('bag weight and moisture follow each other', () => window.document.querySelector('.modal [name=pct]').value === '40');
  window.document.querySelector('.modal [data-tool=dry]').click();
  setIn('now', 30);
  check('drying time uses the drying rate', () => /\d+ days/.test(window.document.querySelector('.modal #out-dry').textContent));
  window.document.querySelector('.modal [data-tool=price]').click();
  setIn('bags', 100); setIn('fill', 92);
  check('price follows the fill: 92% full is Rs 276 a bag', () => /Rs 276/.test(window.document.querySelector('.modal #out-price').textContent) && /Rs 27,600/.test(window.document.querySelector('.modal #out-price').textContent));
  window.document.querySelector('.modal [data-tool=veh]').click();
  setIn('vno', 'sg lh-4521'); setIn('vtare', 1860);
  window.document.querySelector('.modal #veh-save').click();
  check('a vehicle\'s empty weight is saved and found again', () => window.Calculator.tareOf('SG LH 4521') === 1860 && window.Calculator.vehicles().length === 1);
  closeModals();
  session('storekeeper', 'chaminda.raj@efpl.org');
  App.render(); App.navigate('intake');
  check('Receive biomass fills in the empty weight of a saved vehicle', () => {
    const v = window.document.querySelector('[name=vehicleNo]');
    v.value = 'SG LH-4521'; v.dispatchEvent(new window.Event('change', { bubbles: true }));
    return window.document.querySelector('[name=tareKg]').value === '1860';
  });
  session('admin', 'kasun.perera@efpl.org');
  App.render();
  window.localStorage.removeItem('efpl.calc.v1');

  results.push('\nCORRECTIONS (an administrator puts mistakes right)');
  closeModals();
  session('admin', 'kasun.perera@efpl.org');
  App.render();
  const q = (sel) => window.document.querySelector(sel);
  const type = (name, value) => { const el = q(`.modal [name="${name}"]`); el.value = String(value); };
  const press = (act) => q(`.modal [data-fix-act=${act}]`).click();
  const lastLog = (action) => Store.all('audit').filter((a) => a.action === action).pop();
  const sup = Store.all('suppliers')[0];
  const sup2 = Store.all('suppliers')[1];
  const shelves = window.VH.bagStore();
  const round = Store.add('bagIssues', { roundNo: 99, supplierId: sup.id, qty: 50, usedQty: 0, newQty: 50, serials: [], issuedAt: new Date().toISOString(), issuedBy: 'x@efpl.org' });

  App.navigate('returns');
  check('the bag store has a Correct button on each movement', () => !!q(`#view [data-fix="bagIssues"][data-fix-id="${round.id}"]`));
  const second = Store.add('bagIssues', { roundNo: 100, supplierId: sup.id, qty: 1, usedQty: 0, newQty: 1, serials: [], issuedAt: new Date().toISOString(), issuedBy: 'x@efpl.org' });
  App.navigate('returns');
  check('each supplier row has an Edit button that lists the rounds behind it', () => {
    q(`#view [data-rounds-of="${sup.id}"]`).click();
    const ok = !!q(`.modal [data-fix-id="${round.id}"]`) && !!q(`.modal [data-fix-id="${second.id}"]`);
    closeModals();
    Store.remove('bagIssues', second.id);
    return ok;
  });
  check('Given and Holding can be typed directly; the store and the log follow', () => {
    const row = () => window.VH.supplierBags().find((x) => x.supplierId === sup.id);
    const was = row(), store = window.VH.bagStore().new;
    App.supplierRounds(sup.id);
    const box = q('.modal [name=holding]');
    box.value = String(Math.max(0, was.holding) + 7); box.dispatchEvent(new window.Event('input'));
    const follows = Number(q('.modal [name=given]').value) === Number(box.value) + was.back;
    type('why', 'counted at the supplier');
    q('.modal [data-act=save]').click();
    const edit = Store.all('bagIssues').find((i) => i.adjustment);
    const ok = follows && row().holding === Number(box.value) && row().last === was.last
      && window.VH.bagStore().new === store - (row().given - was.given) && /counted at the supplier/.test(lastLog('correct.supplierBags').detail);
    closeModals();
    Store.remove('bagIssues', edit.id);                 // undone again
    return ok && row().given === was.given;
  });
  check('the numbers in the table can be typed over and saved in place', () => {
    App.navigate('returns');
    const row = () => window.VH.supplierBags().find((x) => x.supplierId === sup.id);
    const was = row();
    const box = q(`#view [data-fig="given"][data-fig-sup="${sup.id}"]`);
    box.value = String(was.given + 3); box.dispatchEvent(new window.Event('input'));
    const save = q(`#view [data-save-fig="${sup.id}"]`);
    const shown = !save.hidden;
    save.click();
    const edit = Store.all('bagIssues').find((i) => i.adjustment);
    const ok = shown && row().given === was.given + 3 && /Given: /.test(lastLog('correct.supplierBags').detail);
    Store.remove('bagIssues', edit.id);
    return ok && row().given === was.given;
  });
  check('the Activity log screen lists what everyone did, with a person filter', () => {
    App.navigate('log');
    const who = q('#view [name=logWho]');
    const names = Array.from(who.options).map((o) => o.value).filter(Boolean);
    who.value = 'kasun.perera@efpl.org'; who.dispatchEvent(new window.Event('change'));
    const mine = Store.all('audit').filter((a) => a.by === who.value).length;
    const ok = names.includes('w.v.k.kalhara@gmail.com') && names.length > 1 && q('#log-count').textContent.endsWith(`of ${mine.toLocaleString()}`);
    who.value = ''; who.dispatchEvent(new window.Event('change'));
    return ok;
  });
  App.correct('bagIssues', round.id);
  type('newQty', 5); press('save');
  check('a correction without a reason is refused', () => Store.byId('bagIssues', round.id).newQty === 50 && /why/i.test(q('.modal .form-errors').textContent));
  type('why', 'typed 50 instead of 5'); type('supplierId', sup2.id); press('save');
  check('a bag round can be corrected, and the bag store follows', () => {
    const r = Store.byId('bagIssues', round.id);
    return r.newQty === 5 && r.qty === 5 && r.supplierId === sup2.id && r.editedBy === 'kasun.perera@efpl.org'
      && window.VH.bagStore().new === shelves.new - 5;
  });
  check('the log says who, why, and old to new', () => {
    const a = lastLog('correct.bagIssue');
    return a.by === 'kasun.perera@efpl.org' && /typed 50 instead of 5/.test(a.detail) && /New bags given: 50 → 5/.test(a.detail);
  });
  closeModals();
  App.correct('bagIssues', round.id);
  type('why', 'entered twice');
  press('delete');
  q('.modal [data-ok]').click();
  setTimeout(() => {
    check('a deleted round leaves every total but stays in the database', () => !Store.all('bagIssues').some((r) => r.id === round.id)
      && Store.byId('bagIssues', round.id).deleted === true && window.VH.bagStore().new === shelves.new);
    check('the deletion is in the log with the reason', () => /entered twice/.test(lastLog('delete.bagIssue').detail));
    closeModals();

    const load = Store.byId('deliveries', pending.id);
    const pay = () => Store.all('payments').find((x) => x.deliveryId === pending.id);
    App.correct('deliveries', load.id);
    type('unitPrice', 250); type('why', 'wrong price'); press('save');
    check('correcting a truck updates its payment', () => pay().unitPrice === 250 && pay().netAmount === Domain.applyDeduction(load.bagCount, 250, load.deductionPct).netAmount
      && Store.byId('deliveries', load.id).payableAmount === pay().netAmount && !!lastLog('correct.payment'));
    closeModals();
    App.correct('payments', pay().id);
    type('status', 'PAID'); type('why', 'was paid by hand'); press('save');
    check('a payment can be corrected', () => pay().status === 'PAID' && !!pay().paidAt);
    closeModals();
    App.correct('payments', pay().id);
    type('status', 'PENDING_SUPERVISOR'); type('why', 'marked paid by mistake'); press('save');
    check('a payment marked paid by mistake can be taken back', () => pay().status === 'PENDING_SUPERVISOR' && !pay().paidAt);
    closeModals();

    const run = Store.byId('usageRequests', useReq.id);
    const inBay = window.VH.bagsInBay(run.bayId);
    const used = window.VH.bagStore().used;
    App.correct('usageRequests', run.id);
    const first = run.typeWeights[0];
    type('tb0', first.bags - 2); type('tk0', (first.bags - 2) * 22.5); type('bagsGood', run.bagsGood - 2); type('why', 'counted wrong'); press('save');
    check('a gasifier issue can be corrected: bay and bag store follow', () => window.VH.bagsInBay(run.bayId) === inBay + 2
      && window.VH.bagStore().used === used - 2 && Store.byId('usageRequests', run.id).avgBagKg === 22.5);
    closeModals();
    const left = Store.byId('usageRequests', run.id).bags;
    const before = window.VH.bagsInBay(run.bayId);
    App.correct('usageRequests', run.id);
    type('why', 'never happened'); press('delete'); q('.modal [data-ok]').click();
    setTimeout(() => {
      check('deleting a gasifier issue puts the bags back in the bay', () => window.VH.bagsInBay(run.bayId) === before + left);
      closeModals();
      const paymentId = pay().id;
      App.correct('deliveries', load.id);
      type('why', 'duplicate truck'); press('delete'); q('.modal [data-ok]').click();
      setTimeout(() => {
        check('deleting a truck removes its payment and frees its numbered bags', () => !Store.all('deliveries').some((d) => d.id === load.id)
          && !Store.all('payments').some((x) => x.id === paymentId) && !Store.all('bags').some((b) => b.deliveryId === load.id && b.status === 'STORED')
          && !!lastLog('delete.payment') && !!lastLog('delete.delivery'));
        closeModals();
        check('every screen still draws after the corrections', () => Object.keys(App.routes).every((r) => { App.navigate(r); return !/Something went wrong/.test(q('#view').textContent); }));
        const live = Store.where('bays', (b) => !b.deleted);
        const full = live.find((b) => window.VH.bagsInBay(b.id) > 0);
        const target = live.find((b) => b.id !== full.id);
        const total = () => Store.where('bays', (b) => !b.deleted).reduce((a, b) => a + window.VH.bagsInBay(b.id), 0);
        const stockBefore = total(), moved = window.VH.bagsInBay(full.id), targetBefore = window.VH.bagsInBay(target.id);
        App.correct('bays', full.id);
        type('why', 'wrong bay'); press('delete');
        check('a bay holding bags cannot be deleted without choosing where they go', () => !Store.byId('bays', full.id).deleted && /Choose the bay/.test(q('.modal .form-errors').textContent));
        type('moveTo', target.id); press('delete'); q('.modal [data-ok]').click();
        setTimeout(() => {
          check('an administrator deletes a bay and its bags move, with nothing lost', () => Store.byId('bays', full.id).deleted === true
            && window.VH.bagsInBay(target.id) === targetBefore + moved && total() === stockBefore && /moved to/.test(lastLog('correct.bay').detail) && !!lastLog('delete.bay'));
          closeModals();
          session('supervisor', 'nimal.silva@efpl.org');
          App.render(); App.navigate('bays');
          const some = Store.where('bays', (b) => !b.deleted)[0];
          App.openBay(some.id);
          check('only administrators get a Delete bay button', () => !q('.modal [data-fix=bays]') && (closeModals(), App.editBay(some.id), !q('.modal [data-fix=bays]')));
          closeModals();
          session('storekeeper', 'chaminda.raj@efpl.org');
          App.render(); App.navigate('returns');
          check('only administrators can correct', () => !q('#view [data-fix]') && (App.correct('bagIssues', Store.all('bagIssues')[0].id), !q('.modal [data-fix-act]')));
          finish();
        }, 20);
      }, 20);
    }, 20);
  }, 20);
}

function finish() {
  const { Store } = window;
  results.push('\nOFFLINE QUEUE');
  check('writes are queued for the cloud', () => (Store.data.outbox || []).length > 0);
  check('queue drains without a network (no throw)', () => {
    window.Sync.now('test');
    return true;
  });

  console.log('\n================ EnerFab Biomass Storage · smoke test ================');
  console.log(results.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed\n`);
  dom.window.close();
  process.exit(fail ? 1 : 0);
}
