/**
 * rules-test.js — checks who may write what, by evaluating
 * firebase.rules.json the way the database does (the part of the rules
 * language this project uses). It is a stand-in for the Firebase emulator,
 * not a replacement: publishing in the console is what validates the syntax.
 *
 *   node tests/rules-test.js      (also part of npm test)
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const file = fs.readFileSync(path.join(ROOT, 'firebase.rules.json'), 'utf8');
const { rules } = JSON.parse(file);

// the rules language gives strings a matches() method
Object.defineProperty(String.prototype, 'matches', { value(re) { return re.test(this); }, configurable: true });

const get = (tree, parts) => parts.reduce((n, k) => (n && typeof n === 'object' && k in n ? n[k] : null), tree);
const snap = (value) => ({
  val: () => value,
  exists: () => value !== null && value !== undefined,
  child: (p) => snap(get(value, String(p).split('/'))),
  isString: () => typeof value === 'string',
  isBoolean: () => typeof value === 'boolean',
  hasChildren: (keys) => !!value && typeof value === 'object' && keys.every((k) => value[k] !== null && value[k] !== undefined),
});
const run = (expr, ctx) => {
  if (typeof expr === 'boolean') return expr;
  try {
    const names = Object.keys(ctx);
    return new Function(...names, `return (${expr});`)(...names.map((n) => ctx[n])) === true;
  } catch { return false; }
};
const clone = (v) => JSON.parse(JSON.stringify(v));
function setAt(tree, parts, value) {
  const out = clone(tree);
  let n = out;
  for (const k of parts.slice(0, -1)) { if (!n[k] || typeof n[k] !== 'object') n[k] = {}; n = n[k]; }
  if (value === null) delete n[parts[parts.length - 1]]; else n[parts[parts.length - 1]] = value;
  return out;
}

/** Would the database accept writing `value` at `where` for this person? */
function allowed(db, who, where, value) {
  const parts = where.split('/');
  const after = setAt(db, parts, value);
  const auth = who ? { uid: who.uid, token: { email: who.email, email_verified: who.verified !== false } } : null;
  let node = rules, write = false;
  const vars = {};
  const trail = [[node, []]];
  for (let i = 0; i < parts.length && node; i++) {
    const wild = Object.keys(node).find((k) => k.startsWith('$'));
    if (node[parts[i]]) node = node[parts[i]]; else if (wild) { node = node[wild]; vars[wild] = parts[i]; } else node = null;
    if (node) trail.push([node, parts.slice(0, i + 1)]);
  }
  const ctxAt = (p) => Object.assign({ auth, root: snap(db), data: snap(p.length ? get(db, p) : db), newData: snap(p.length ? get(after, p) : after) }, vars);
  for (const [n, p] of trail) if ('.write' in n && run(n['.write'], ctxAt(p))) write = true;
  if (!write) return false;
  if (value === null) return true;                       // deletions are not validated
  const validate = (n, p) => {
    const v = get(after, p);
    if (v === null) return true;
    if ('.validate' in n && !run(n['.validate'], ctxAt(p))) return false;
    for (const k of Object.keys(n)) {
      if (k.startsWith('.')) continue;
      if (k.startsWith('$')) {
        for (const id of Object.keys(v && typeof v === 'object' ? v : {})) { vars[k] = id; if (!validate(n[k], p.concat(id))) return false; }
      } else if (!validate(n[k], p.concat(k))) return false;
    }
    return true;
  };
  const [last, lastPath] = trail[trail.length - 1];
  for (const [n, p] of trail) if (p.length < lastPath.length && '.validate' in n && !run(n['.validate'], ctxAt(p))) return false;
  return validate(last, lastPath);
}

const person = (role) => ({ uid: `u_${role}`, email: `${role}@efpl.org`, role });
const P = Object.fromEntries(['admin', 'supervisor', 'storekeeper', 'operator', 'accounts', 'auditor', 'pending'].map((r) => [r, person(r)]));
const owner = { uid: 'u_owner', email: 'w.v.k.kalhara@gmail.com' };
const at = '2026-11-29T10:00:00.000Z';
const rec = (id, extra) => Object.assign({ id, updatedAt: at }, extra);
const payment = (status, extra) => rec('p1', Object.assign({ status, supplierId: 's1', deliveryId: 'd1', bags: 10, unitPrice: 300, grossAmount: 3000, deductionPct: 0, deductions: 0, netAmount: 3000 }, extra));
const db = {
  users: Object.fromEntries(Object.values(P).filter((x) => x.role !== 'pending').map((x) => [x.uid, { email: x.email, role: x.role, active: true }])),
  biomass: {
    payments: { p1: payment('PENDING_SUPERVISOR') },
    suppliers: { s1: rec('s1', { name: 'A', bankAccount: '111' }) },
    deliveries: { d1: rec('d1', { status: 'AWAITING_ACCEPTANCE' }) },
    usageRequests: { r1: rec('r1', { status: 'PENDING' }) },
    bagIssues: { i1: rec('i1', { qty: 5 }) },
    bays: { b1: rec('b1', { code: 'BAY-1' }) },
  },
};
const withPay = (status) => setAt(db, ['biomass', 'payments', 'p1'], payment(status));

let pass = 0, fail = 0;
const lines = [];
const check = (name, got, want) => {
  if (got === want) { pass++; lines.push(`  ✓ ${name}`); } else { fail++; lines.push(`  ✗ ${name} (expected ${want ? 'allowed' : 'refused'})`); }
};
const yes = (name, ...a) => check(name, allowed(...a), true);
const no = (name, ...a) => check(name, allowed(...a), false);
const P1 = 'biomass/payments/p1';

no('a stranger writes nothing', db, null, P1, payment('PAID'));
no('a person waiting for a role writes nothing', db, P.pending, 'biomass/suppliers/s2', rec('s2'));
no('an auditor changes nothing', db, P.auditor, 'biomass/suppliers/s2', rec('s2'));
yes('a store keeper registers a farmer', db, P.storekeeper, 'biomass/farmers/f1', rec('f1', { name: 'F', supplierId: 's1' }));
no('an operator cannot register a farmer', db, P.operator, 'biomass/farmers/f1', rec('f1', { name: 'F' }));
no('only an administrator deletes a farmer', setAt(db, ['biomass', 'farmers', 'f1'], rec('f1')), P.storekeeper, 'biomass/farmers/f1', null);
no('an operator cannot change a bank account', db, P.operator, 'biomass/suppliers/s1', rec('s1', { name: 'A', bankAccount: '999' }));
yes('a store keeper can add a supplier', db, P.storekeeper, 'biomass/suppliers/s2', rec('s2', { name: 'B' }));
no('an operator cannot mark a payment paid', db, P.operator, P1, payment('PAID'));
no('a store keeper cannot approve a payment', db, P.storekeeper, P1, payment('APPROVED'));
yes('a supervisor approves a payment', db, P.supervisor, P1, payment('APPROVED'));
yes('a supervisor takes money off while it waits', db, P.supervisor, P1, payment('PENDING_SUPERVISOR', { deductionPct: 10, deductions: 300, netAmount: 2700 }));
yes('a supervisor creates the payment on accepting', db, P.supervisor, 'biomass/payments/p2', Object.assign(payment('PENDING_SUPERVISOR'), { id: 'p2' }));
no('nobody but an administrator creates an already paid payment', db, P.supervisor, 'biomass/payments/p2', Object.assign(payment('PAID'), { id: 'p2' }));
no('accounts cannot approve', db, P.accounts, P1, payment('APPROVED'));
yes('accounts send an approved payment', withPay('APPROVED'), P.accounts, P1, payment('SENT_TO_HEAD_OFFICE'));
yes('accounts mark it paid', withPay('SENT_TO_HEAD_OFFICE'), P.accounts, P1, payment('PAID'));
no('accounts cannot change the amount', withPay('APPROVED'), P.accounts, P1, payment('SENT_TO_HEAD_OFFICE', { netAmount: 9000 }));
const hand = payment('PAID', { paidMethod: 'HAND' });
yes('a supervisor pays by hand before approval', db, P.supervisor, P1, hand);
yes('a supervisor pays an approved one by hand', withPay('APPROVED'), P.supervisor, P1, hand);
no('a supervisor cannot mark a bank payment paid', withPay('APPROVED'), P.supervisor, P1, payment('PAID'));
const handOnly = (tree) => setAt(tree, ['biomass', 'settings'], { roles: { storekeeper: { may: { payment_hand: true } } } });
yes('a role given only "pay by hand" may pay an approved one', handOnly(withPay('APPROVED')), P.storekeeper, P1, hand);
no('but not one still waiting for approval', handOnly(db), P.storekeeper, P1, hand);
no('nor mark it paid as a bank payment', handOnly(withPay('APPROVED')), P.storekeeper, P1, payment('PAID'));
no('a store keeper cannot pay by hand', withPay('APPROVED'), P.storekeeper, P1, hand);
no('paying by hand cannot change the amount', withPay('APPROVED'), P.supervisor, P1, payment('PAID', { paidMethod: 'HAND', netAmount: 9000 }));
no('a paid payment cannot be moved back', withPay('PAID'), P.supervisor, P1, payment('APPROVED'));
yes('an administrator may correct it', withPay('PAID'), P.admin, P1, payment('PENDING_SUPERVISOR'));
no('a supervisor cannot delete a payment', db, P.supervisor, P1, null);
no('a supervisor cannot wipe all payments', db, P.supervisor, 'biomass/payments', null);
no('a supervisor cannot mark one deleted', db, P.supervisor, P1, payment('PENDING_SUPERVISOR', { deleted: true }));
yes('an administrator can mark one deleted', db, P.admin, P1, payment('PENDING_SUPERVISOR', { deleted: true }));
yes('an administrator can clear a collection (reset)', db, P.admin, 'biomass/payments', null);
yes('the owner can write', db, owner, P1, payment('PAID'));
no('an unverified account with the owner address cannot', db, Object.assign({ verified: false }, owner), P1, payment('PAID'));
yes('a store keeper receives a truck', db, P.storekeeper, 'biomass/deliveries/d2', rec('d2', { status: 'AWAITING_ACCEPTANCE' }));
no('a store keeper cannot accept a truck', db, P.storekeeper, 'biomass/deliveries/d1', rec('d1', { status: 'ACCEPTED' }));
yes('a supervisor accepts a truck', db, P.supervisor, 'biomass/deliveries/d1', rec('d1', { status: 'ACCEPTED' }));
yes('an operator asks for bags', db, P.operator, 'biomass/usageRequests/r2', rec('r2', { status: 'PENDING' }));
no('an operator cannot approve the request', db, P.operator, 'biomass/usageRequests/r1', rec('r1', { status: 'APPROVED' }));
yes('a supervisor approves it', db, P.supervisor, 'biomass/usageRequests/r1', rec('r1', { status: 'APPROVED' }));
yes('an operator feeds the gasifier', db, P.operator, 'biomass/usageRequests/r1', rec('r1', { status: 'CONSUMED' }));
yes('a store keeper gives out bags', db, P.storekeeper, 'biomass/bagIssues/i2', rec('i2', { qty: 5 }));
no('only an administrator types over bag figures', db, P.storekeeper, 'biomass/bagIssues/i3', rec('i3', { adjustment: true, qty: -5 }));
no('an operator cannot give out bags', db, P.operator, 'biomass/bagIssues/i2', rec('i2', { qty: 5 }));
yes('an operator records a daily bay check', db, P.operator, 'biomass/bagReturns/c1', rec('c1', { kind: 'BAY_CHECK' }));
no('an operator cannot count the bag store', db, P.operator, 'biomass/bagReturns/c2', rec('c2', { kind: 'COUNT' }));
no('only an administrator deletes a bay', db, P.supervisor, 'biomass/bays/b1', rec('b1', { code: 'BAY-1', deleted: true }));
yes('an administrator deletes a bay', db, P.admin, 'biomass/bays/b1', rec('b1', { code: 'BAY-1', deleted: true }));
yes('a supervisor can still change a bay', db, P.supervisor, 'biomass/bays/b1', rec('b1', { code: 'BAY-1', capacityBags: 250 }));

// roles an administrator has edited
const custom = setAt(db, ['biomass', 'settings', 'roles'], { storekeeper: { may: { delivery_accept: true } }, accounts: { none: true } });
yes('a job ticked for a role is allowed', custom, P.storekeeper, 'biomass/deliveries/d1', rec('d1', { status: 'ACCEPTED' }));
no('a job unticked is refused', custom, P.storekeeper, 'biomass/bagIssues/i2', rec('i2', { qty: 5 }));
no('a role with no jobs writes nothing', custom, P.accounts, 'biomass/suppliers/s2', rec('s2'));
no('a switched-off account writes nothing', setAt(db, ['users', 'u_supervisor', 'active'], false), P.supervisor, P1, payment('APPROVED'));
no('while the service is paused staff write nothing', setAt(db, ['appConfig', 'subscription', 'status'], 'SUSPENDED'), P.admin, P1, payment('APPROVED'));

// accounts and the log
no('nobody gives themselves a role', db, P.pending, 'users/u_pending', { email: P.pending.email, role: 'admin' });
yes('a new person registers without one', db, P.pending, 'users/u_pending', { email: P.pending.email, active: true });
const entry = (who) => ({ id: 'a1', at, by: who.email, action: 'x', detail: 'd' });
yes('staff write their own log entry', db, P.operator, 'auditLog/a1', entry(P.operator));
yes('the owner writes a log entry', db, owner, 'auditLog/a1', entry(owner));
no('nobody writes an entry in another name', db, P.operator, 'auditLog/a1', entry(P.admin));
no('an entry cannot be changed', setAt(db, ['auditLog', 'a1'], entry(P.operator)), P.operator, 'auditLog/a1', Object.assign(entry(P.operator), { detail: 'other' }));

const fresh = require('./make-rules.js').json;
check('firebase.rules.json matches tests/make-rules.js', fresh.trim() === file.replace(/\r\n/g, '\n').trim(), true);

console.log('\n================ EnerFab Biomass Storage · database rules ================');
console.log(lines.join('\n'));
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
