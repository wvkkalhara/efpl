/**
 * make-rules.js — writes firebase.rules.json from the role table in
 * js/domain.js, so the database allows each job exactly what the app does.
 *
 *   node tests/make-rules.js
 *
 * Change this file (not firebase.rules.json by hand), run it, then publish
 * the new rules in the Firebase console.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');

const win = {};
new Function('window', fs.readFileSync(path.join(ROOT, 'js/domain.js'), 'utf8'))(win);
const D = win.Domain;

const OWNER = "(auth.token.email === 'w.v.k.kalhara@gmail.com' && auth.token.email_verified === true)";
const ROLE = "root.child('users').child(auth.uid).child('role')";
const ACTIVE = "root.child('users').child(auth.uid).child('active').val() !== false";
const hasRole = (roles) => `(${ROLE}.isString() && ${ROLE}.val().matches(/^(${roles.join('|')})$/) && ${ACTIVE})`;
const STAFF = hasRole(D.ASSIGNABLE_ROLES);
const ADMIN = `(${OWNER} || ${hasRole(['admin'])})`;
const RUNNING = "(!root.child('appConfig/subscription/status').exists() || root.child('appConfig/subscription/status').val() === 'ACTIVE')";

/** May the signed-in person do this job? Follows roles an administrator edited. */
function may(perm) {
  const roles = D.EDITABLE_ROLES.filter((r) => D.PERMISSIONS[r].includes(perm));
  const custom = `root.child('biomass/settings/roles').child(${ROLE}.val())`;
  const standard = roles.length ? `(${custom}.child('none').val() !== true && ${ROLE}.val().matches(/^(${roles.join('|')})$/))` : 'false';
  return `(${ROLE}.isString() && ${ROLE}.val().matches(/^(${D.EDITABLE_ROLES.join('|')})$/) && ${ACTIVE} && `
    + `(${custom}.child('may').exists() ? ${custom}.child('may').child('${perm.replace('.', '_')}').val() === true : ${standard}))`;
}
const any = (...perms) => `(${perms.map(may).join(' || ')})`;
const same = (...fields) => fields.map((f) => `newData.child('${f}').val() === data.child('${f}').val()`).join(' && ');
const to = (status) => `newData.child('status').val() === '${status}'`;
/** The record stays in this step, or this person may move it there. */
const step = (status, ...perms) => `(!(${to(status)}) || (data.child('status').val() === '${status}') || ${any(...perms)})`;

/**
 * One collection. Administrators (and the owner) may do everything, including
 * clearing it in a reset. Everyone else writes one record at a time, cannot
 * remove one, and (except bays) cannot mark one deleted.
 */
function collection(rule, { canDelete = false } = {}) {
  const others = [`newData.exists()`, RUNNING, canDelete ? null : same('deleted'), rule].filter(Boolean).join(' && ');
  return {
    '.write': `auth != null && (${OWNER} || (${hasRole(['admin'])} && ${RUNNING}))`,
    $record: {
      '.write': `auth != null && ${others}`,
      '.validate': "newData.hasChildren(['id', 'updatedAt']) && newData.child('id').val() === $record && newData.child('updatedAt').isString()",
    },
  };
}

const MONEY = ['bags', 'unitPrice', 'grossAmount', 'deductionPct', 'deductions', 'netAmount'];
const open = "(data.child('status').val() === 'PENDING_SUPERVISOR' || data.child('status').val() === 'DRAFT')";
const byHand = "newData.child('paidMethod').val() === 'HAND'";
/* A payment only moves forward: waiting → approved → sent → paid. */
const forward = [
  "(!data.exists())",
  `(${same('status')})`,
  `(${open} && (${to('APPROVED')} || ${to('PENDING_SUPERVISOR')} || ${to('SENT_TO_HEAD_OFFICE')} || ${to('PAID')}))`,
  `(data.child('status').val() === 'APPROVED' && (${to('SENT_TO_HEAD_OFFICE')} || ${to('PAID')}))`,
  `(data.child('status').val() === 'SENT_TO_HEAD_OFFICE' && ${to('PAID')})`,
].join(' || ');
const payments = [
  `((!data.exists() && ${any('delivery.accept', 'payment.approve')}) || (data.exists() && ${any('payment.approve', 'payment.release', 'payment.pay', 'payment.hand')}))`,
  `(${forward})`,
  step('APPROVED', 'payment.approve'),
  step('SENT_TO_HEAD_OFFICE', 'payment.release'),
  // paid: by accounts (through the bank), or by hand, which before approval also needs the approver
  `(!(${to('PAID')}) || data.child('status').val() === 'PAID' || ${may('payment.pay')} || (${byHand} && ${may('payment.hand')} && (!${open} || ${may('payment.approve')})))`,
  // who is paid never changes; how much only while it is waiting for approval
  `(!data.exists() || (${same('supplierId', 'deliveryId')} && ((${same(...MONEY)}) || (${open} && ${any('payment.approve')}))))`,
].join(' && ');

const deliveries = [
  any('delivery.create', 'delivery.accept', 'payment.approve'),
  step('ACCEPTED', 'delivery.accept'),
  `(data.child('status').val() !== 'ACCEPTED' || (${to('ACCEPTED')} && ${any('delivery.accept', 'payment.approve')}))`,
].join(' && ');

const usage = [
  any('usage.request', 'usage.approve', 'usage.consume'),
  step('APPROVED', 'usage.approve'),
  step('CONSUMED', 'usage.consume'),
  `(data.child('status').val() !== 'CONSUMED' || ${to('CONSUMED')})`,
].join(' && ');

const bagReturns = `((newData.child('kind').val() === 'BAY_CHECK' && ${any('usage.approve', 'usage.consume', 'bay.allocate')}) || ${any('returns.write')})`;

const rules = {
  rules: {
    '.read': false,
    '.write': false,
    appConfig: {
      '.read': 'auth != null',
      '.write': `auth != null && ${OWNER}`,
      subscription: { '.validate': "newData.hasChildren(['status','updatedAt']) && (newData.child('status').val() === 'ACTIVE' || newData.child('status').val() === 'SUSPENDED')" },
      wipe: {
        '.write': `auth != null && ${ADMIN}`,
        '.validate': "newData.hasChildren(['at', 'by']) && newData.child('at').isString() && newData.child('by').isString()",
      },
    },
    users: {
      '.read': `auth != null && (${OWNER} || ${STAFF})`,
      $uid: {
        '.read': 'auth != null && auth.uid === $uid',
        '.write': `auth != null && (${ADMIN} || (auth.uid === $uid && newData.child('role').val() === data.child('role').val() && (!data.exists() || newData.child('active').val() === data.child('active').val())))`,
        '.validate': `newData.hasChildren(['email']) && (newData.child('email').val() === data.child('email').val() || newData.child('email').val() === auth.token.email || (!data.exists() && ${ADMIN}))`,
        role: { '.validate': `newData.isString() && newData.val().matches(/^(${D.ASSIGNABLE_ROLES.join('|')})$/)` },
        active: { '.validate': 'newData.isBoolean()' },
        email: { '.validate': 'newData.isString()' },
        name: { '.validate': 'newData.isString() && newData.val().length <= 120' },
      },
    },
    auditLog: {
      '.write': `auth != null && !newData.exists() && ${ADMIN}`,
      '.read': `auth != null && (${OWNER} || ${hasRole(['admin', 'supervisor', 'auditor'])})`,
      $entry: {
        '.write': `auth != null && newData.exists() && (!data.exists() || (${same('by', 'at', 'action', 'detail')})) && (${OWNER} || ${STAFF})`,
        '.validate': "newData.hasChildren(['id', 'at', 'by', 'action']) && newData.child('id').val() === $entry && newData.child('by').isString() && newData.child('by').val().toLowerCase() === auth.token.email.toLowerCase()",
      },
    },
    biomass: {
      '.read': `auth != null && (${OWNER} || ${STAFF})`,
      pulse: {
        '.write': `auth != null && (${OWNER} || ${hasRole(D.ASSIGNABLE_ROLES.filter((r) => r !== 'auditor'))})`,
        '.validate': "newData.hasChildren(['at'])",
      },
      settings: {
        '.write': `auth != null && (${OWNER} || (${hasRole(['admin'])} && ${RUNNING}))`,
        '.validate': "newData.hasChildren(['updatedAt', 'unitPrice'])",
      },
      suppliers: collection(any('supplier.write', 'delivery.accept', 'payment.approve', 'payment.release')),
      farmers: collection(any('supplier.write')),
      bags: collection(any('bag.generate', 'bag.issue', 'delivery.accept', 'usage.consume', 'bay.allocate')),
      bagIssues: collection(`${any('bag.issue')} && newData.child('adjustment').val() !== true`),
      deliveries: collection(deliveries),
      bays: collection(any('bay.allocate', 'delivery.accept', 'usage.approve', 'usage.consume')),
      usageRequests: collection(usage),
      qualityIssues: collection(any('quality.report', 'quality.resolve')),
      payments: collection(payments),
      bagReturns: collection(bagReturns),
    },
  },
};

const json = `${JSON.stringify(rules, null, 2)}\n`;
if (require.main === module) {
  fs.writeFileSync(path.join(ROOT, 'firebase.rules.json'), json);
  console.log(`firebase.rules.json written (${json.length} bytes)`);
}
module.exports = { rules, json };
