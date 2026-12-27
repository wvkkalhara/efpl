/* =====================================================================
   corrections.js — an administrator puts a mistake right.
   ---------------------------------------------------------------------
   Anything already saved (a bag round, a truck, a gasifier issue, a
   payment…) can be changed or deleted by an administrator or the owner,
   even after later steps have used it. Three rules:
     - a reason is required;
     - every change goes to the activity log, old value → new value;
     - what depends on the record (bays, bag store, payment, numbered
       bags) is put right with it.
   Deleting hides a record everywhere; it is never destroyed.
   ===================================================================== */
(function () {
  'use strict';
  const Store = window.Store, Auth = window.Auth, UI = window.UI, D = window.Domain, App = window.App, VH = window.VH;
  const { esc, money, dt } = UI;

  const can = () => Auth.can('record.correct');
  const me = () => (Auth.current() || {}).email || '';
  const nowISO = () => new Date().toISOString();
  const num = (v) => Number(v) || 0;
  const whole = (v) => v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0;
  const supName = (id) => (Store.byId('suppliers', id) || {}).name || '—';
  const text = (v) => (v === null || v === undefined ? '' : String(v));

  /** ISO date <-> the value of a date-and-time box (local time, to the minute). */
  const toLocal = (iso) => {
    const d = new Date(iso || '');
    if (Number.isNaN(d.getTime())) return '';
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  /** The new date if the box was changed, otherwise the old one (seconds kept). */
  const dateFrom = (value, oldISO) => (value && value !== toLocal(oldISO) ? new Date(value).toISOString() : oldISO);

  const supplierChoices = (current) => {
    const list = VH.supplierOptions();
    if (current && !list.some((o) => o.value === current)) list.unshift({ value: current, label: supName(current) });
    return list;
  };
  const bayChoices = () => Store.where('bays', (b) => !b.deleted).slice()
    .sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }))
    .map((b) => ({ value: b.id, label: b.code }));

  /** Change a record and stamp who corrected it. */
  function amend(coll, id, patch) {
    return Store.update(coll, id, Object.assign({}, patch, { editedAt: nowISO(), editedBy: me() }), 'correction');
  }
  function touchBag(bag, patch) {
    Object.assign(bag, patch, { updatedAt: nowISO() });
    Store.markDirty('bags', bag.id);
    Store.save('correction');
  }

  /* ------------------------------ the form --------------------------- */
  const shown = (f, v) => {
    if (f.type === 'select') return (f.options.find((o) => String(o.value) === String(v)) || {}).label || text(v) || '—';
    if (f.type === 'datetime') return v ? dt(new Date(v).toISOString()) : '—';
    return text(v) === '' ? '—' : text(v);
  };

  function control(f) {
    if (f.type === 'select') return UI.select(f.key, f.options, { value: f.value });
    if (f.type === 'textarea') return UI.textarea(f.key, { value: f.value, rows: 2 });
    if (f.type === 'datetime') return UI.input(f.key, { type: 'datetime-local', value: f.value });
    if (f.type === 'number') return UI.input(f.key, { type: 'number', min: 0, step: f.step || '1', value: f.value });
    return UI.input(f.key, { value: f.value });
  }

  /**
   * @param spec { kind, ref, intro, fields, save(values) -> list of errors or nothing,
   *               remove: { warning, check() -> error text or nothing, run() } }
   */
  function form(coll, id, spec) {
    const fields = spec.fields.map((f) => Object.assign(f, { value: text(f.value) }));
    UI.modal({
      title: `Edit ${spec.ref}`,
      size: 'md',
      help: false,
      body: `<div class="form-errors" role="alert"></div>
        <p class="muted small">${esc(spec.intro || 'Change what is wrong.')} The old and new values go to the activity log with your name.</p>
        <div class="grid-2">${fields.map((f) => UI.field(f.label, control(f), f.hint ? esc(f.hint) : '')).join('')}</div>
        ${UI.field('Why is it being changed? (required)', UI.input('why', { placeholder: 'Entered twice, wrong supplier, typing mistake…' }))}`,
      footer: `${spec.remove ? '<button class="nm-btn danger-ghost" data-fix-act="delete">Delete this record</button>' : ''}
        <button class="nm-btn" data-close>Cancel</button><button class="nm-btn primary" data-fix-act="save">Save changes</button>`,
      onMount(el, close) {
        const read = (key) => String((el.querySelector(`.modal-body [name="${key}"]`) || {}).value || '').trim();
        // browsers tidy some values (a select with no match, line endings): compare with what is on screen
        const initial = Object.fromEntries(fields.map((f) => [f.key, read(f.key)]));
        const why = () => read('why');
        const fail = (errors) => { UI.showErrors(el, errors); el.querySelector('.modal-body').scrollTop = 0; };

        el.querySelector('[data-fix-act=save]').addEventListener('click', () => {
          if (!can()) return UI.toast('Only an administrator can correct records', 'danger');
          const values = Object.fromEntries(fields.map((f) => [f.key, read(f.key)]));
          const changed = fields.filter((f) => values[f.key] !== initial[f.key]);
          if (!changed.length) return fail(['Nothing was changed']);
          if (!why()) return fail(['Write why it is being changed']);
          const changes = changed.map((f) => `${f.label}: ${shown(f, initial[f.key])} → ${shown(f, values[f.key])}`).join('; ');
          const reason = why();
          const errors = spec.save(values, (k) => values[k] !== initial[k], reason);
          if (errors && errors.length) return fail(errors);
          VH.audit(`correct.${spec.kind}`, spec.kind, id, `${spec.ref} corrected · why: ${reason} · ${changes}`);
          UI.toast(`${spec.ref} corrected`, 'ok');
          close(); App.refresh();
        });

        const del = el.querySelector('[data-fix-act=delete]');
        if (del) del.addEventListener('click', async () => {
          if (!can()) return UI.toast('Only an administrator can delete records', 'danger');
          const reason = why();
          if (!reason) return fail(['Write why it is being deleted']);
          const values = Object.fromEntries(fields.map((f) => [f.key, read(f.key)]));
          const blocked = spec.remove.check && spec.remove.check(values);
          if (blocked) return fail([blocked]);
          const ok = await UI.confirm({ title: `Delete ${spec.ref}?`, message: spec.remove.warning, confirmText: 'Delete' });
          if (!ok) return;
          // the log keeps what the record said before it went
          const was = fields.map((f) => `${f.label}: ${shown(f, initial[f.key])}`).join('; ');
          spec.remove.run(reason, values);
          Store.update(coll, id, { deletedBy: me(), deleteReason: reason }, 'correction');
          Store.remove(coll, id, 'correction');
          VH.audit(`delete.${spec.kind}`, spec.kind, id, `${spec.ref} deleted · why: ${reason} · it said: ${was}`);
          UI.toast(`${spec.ref} deleted`, 'ok');
          close(); App.refresh();
        });
      },
    });
  }

  /* ---------------------------- bag rounds --------------------------- */
  const releaseBag = (b) => touchBag(b, { status: 'IN_STOCK', supplierId: null, supplierCode: null, bagIssueId: null, issuedAt: null, roundNo: null });
  const issuedBags = (issueId) => Store.where('bags', (b) => b.bagIssueId === issueId && b.status === 'ISSUED');

  function bagIssue(r) {
    if (r.adjustment) {
      return {
        kind: 'bagIssue', ref: `edited figure of ${supName(r.supplierId)}`,
        intro: `This entry changed the bags given by ${num(r.qty) > 0 ? '+' : ''}${num(r.qty)}. Delete it to undo that.`,
        fields: [{ key: 'reason', label: 'Reason written', value: r.reason }],
        save(v) { amend('bagIssues', r.id, { reason: v.reason }); },
        remove: { warning: 'The figures go back to what they were before this edit.', run() {} },
      };
    }
    const counted = r.usedQty !== undefined || r.newQty !== undefined;
    return {
      kind: 'bagIssue', ref: `Round ${r.roundNo} to ${supName(r.supplierId)}`,
      intro: 'Bags given to a supplier. The bag store and the supplier\'s holding follow these figures.',
      fields: [
        { key: 'supplierId', label: 'Supplier', type: 'select', options: supplierChoices(r.supplierId), value: r.supplierId },
        { key: 'roundNo', label: 'Round number', type: 'number', value: r.roundNo },
        ...(counted ? [
          { key: 'usedQty', label: 'Used bags given', type: 'number', value: num(r.usedQty) },
          { key: 'newQty', label: 'New bags given', type: 'number', value: num(r.newQty) },
        ] : [{ key: 'qty', label: 'Bags given', type: 'number', value: num(r.qty) }]),
        { key: 'issuedAt', label: 'Date and time', type: 'datetime', value: toLocal(r.issuedAt) },
      ],
      save(v) {
        const keys = counted ? ['usedQty', 'newQty'] : ['qty'];
        if (keys.some((k) => !whole(v[k]))) return ['Bag numbers must be whole numbers, 0 or more'];
        const qty = keys.reduce((a, k) => a + Number(v[k]), 0);
        if (qty < 1) return ['A round needs at least 1 bag. To remove the round, delete it.'];
        if (!whole(v.roundNo) || Number(v.roundNo) < 1) return ['Enter the round number'];
        if (!v.supplierId) return ['Choose the supplier'];
        const serials = r.serials || [];
        const extra = Math.max(0, serials.length - qty);
        const out = issuedBags(r.id);
        if (extra > out.length) return [`${serials.length - out.length} numbered bags from this round have already come back, so it cannot be fewer than ${serials.length - out.length} bags`];
        const gone = extra ? out.slice(-extra) : [];
        const goneSerials = new Set(gone.map((b) => b.serial));
        gone.forEach(releaseBag);
        const sup = Store.byId('suppliers', v.supplierId) || {};
        const issuedAt = dateFrom(v.issuedAt, r.issuedAt);
        out.filter((b) => !goneSerials.has(b.serial))
          .forEach((b) => touchBag(b, { supplierId: v.supplierId, supplierCode: sup.code, roundNo: Number(v.roundNo), issuedAt }));
        const patch = { supplierId: v.supplierId, roundNo: Number(v.roundNo), issuedAt, qty, serials: serials.filter((s) => !goneSerials.has(s)) };
        if (counted) Object.assign(patch, { usedQty: Number(v.usedQty), newQty: Number(v.newQty) });
        amend('bagIssues', r.id, patch);
      },
      remove: {
        warning: 'The bags of this round go back to the bag store and are no longer counted against the supplier.',
        run() { issuedBags(r.id).forEach(releaseBag); },
      },
    };
  }

  /* ------------------- weights that set a bay's moisture ------------- */
  /** After a weighing was corrected: the bay starts from its newest remaining reading. */
  function reweigh(bayId, oldAt, newAt) {
    const bay = Store.byId('bays', bayId);
    if (!bay) return;
    const last = bay.lastWeighAt;
    if (last && last !== oldAt && !(newAt && newAt >= last)) return;      // a later weighing stands
    const latest = VH.bayReadings(bayId).filter((p) => p.kind !== 'in').pop();
    Store.update('bays', bayId, { lastWeighKg: latest ? latest.kg : null, lastWeighAt: latest ? latest.at : null, lastWeighBy: me() }, 'bay-weigh');
  }

  /* ------------------ bag store records and bay checks --------------- */
  function bagRecord(r) {
    const at = r.at || r.returnedAt;
    const dateField = { key: 'at', label: 'Date and time', type: 'datetime', value: toLocal(at) };
    const stamp = (v) => { const next = dateFrom(v.at, at); return { at: next, returnedAt: next }; };
    const spec = {
      kind: 'bagStore', ref: r.returnNo || 'bag store record',
      remove: { warning: 'The bag store figures are worked out again without this record.' },
    };
    spec.remove.run = () => {};

    if (r.kind === 'PURCHASE') {
      spec.ref = `${r.returnNo} (new bags received)`;
      spec.fields = [
        { key: 'newQty', label: 'New bags received', type: 'number', value: r.newQty },
        { key: 'vendor', label: 'From (bag seller)', value: r.vendor },
        { key: 'note', label: 'Note', value: r.note },
        dateField,
      ];
      spec.save = (v) => {
        if (!whole(v.newQty) || Number(v.newQty) < 1) return ['Enter how many new bags came in'];
        amend('bagReturns', r.id, Object.assign({ newQty: Number(v.newQty), vendor: v.vendor, note: v.note }, stamp(v)));
      };
    } else if (r.kind === 'DISCARD') {
      spec.ref = `${r.returnNo} (bags thrown away)`;
      spec.fields = [
        { key: 'shelf', label: 'Shelf', type: 'select', options: [{ value: 'USED', label: 'Used bags' }, { value: 'NEW', label: 'New bags' }], value: r.shelf },
        { key: 'qty', label: 'How many', type: 'number', value: r.qty },
        { key: 'reason', label: 'Why they were thrown away', value: r.reason },
        dateField,
      ];
      spec.save = (v) => {
        if (!whole(v.qty) || Number(v.qty) < 1) return ['Enter how many bags'];
        amend('bagReturns', r.id, Object.assign({ shelf: v.shelf, qty: Number(v.qty), reason: v.reason }, stamp(v)));
      };
    } else if (r.kind === 'COUNT') {
      spec.ref = `${r.returnNo} (store count)`;
      spec.fields = [
        { key: 'usedCounted', label: 'Used bags counted', type: 'number', value: r.usedCounted },
        { key: 'newCounted', label: 'New bags counted', type: 'number', value: r.newCounted },
        { key: 'note', label: 'Note', value: r.note },
        dateField,
      ];
      spec.save = (v) => {
        if (!whole(v.usedCounted) || !whole(v.newCounted)) return ['Enter both counts (0 or more)'];
        amend('bagReturns', r.id, Object.assign({
          usedCounted: Number(v.usedCounted), newCounted: Number(v.newCounted), note: v.note,
          usedDelta: num(r.usedDelta) + Number(v.usedCounted) - num(r.usedCounted),
          newDelta: num(r.newDelta) + Number(v.newCounted) - num(r.newCounted),
        }, stamp(v)));
      };
    } else if (r.kind === 'BAY_CHECK') {
      spec.ref = `daily check of ${r.bayCode}`;
      spec.fields = [
        { key: 'kg', label: 'Bag weight (kg)', type: 'number', step: '0.1', value: r.kg },
        { key: 'note', label: 'Note', value: r.note },
        dateField,
      ];
      spec.save = (v) => {
        const w = Number(v.kg);
        if (!(w > 0 && w <= 100)) return ['Enter a weight between 1 and 100 kg'];
        const next = stamp(v);
        amend('bagReturns', r.id, Object.assign({ kg: w, moisturePct: D.moistureFromWeight(w, Store.settings()), note: v.note }, next));
        reweigh(r.bayId, at, next.at);
      };
      spec.remove = {
        warning: 'The bay\'s moisture is worked out again without this reading.',
        run() { Store.update('bagReturns', r.id, { deleted: true }, 'correction'); reweigh(r.bayId, at); },
      };
    } else {
      spec.fields = [{ key: 'note', label: 'Note', value: r.note }, dateField];
      spec.save = (v) => { amend('bagReturns', r.id, Object.assign({ note: v.note }, stamp(v))); };
    }
    return spec;
  }

  /* --------------------------- gasifier ------------------------------ */
  /** A numbered bag that left a bay by mistake goes back into it. */
  function backToBay(bag, bayId) {
    const bay = Store.byId('bays', bayId) || {};
    const load = Store.where('deliveries', (d) => d.status === 'ACCEPTED' && (d.serials || []).includes(bag.serial))
      .sort((a, b) => String(b.acceptedAt || '').localeCompare(String(a.acceptedAt || '')))[0];
    touchBag(bag, {
      status: 'STORED', bayId, bayCode: bay.code || null, deliveryId: load ? load.id : null,
      supplierId: load ? load.supplierId : null, usageId: null, consumedAt: null, returnedAt: null,
    });
  }
  /** Numbered bags still where this gasifier issue left them, in the order taken. */
  const usedBags = (r) => (r.bagSerials || [])
    .map((s) => Store.where('bags', (b) => b.serial === s && b.usageId === r.id && ['IN_STOCK', 'RETIRED'].includes(b.status))[0])
    .filter(Boolean);
  const stockWithout = (bayId, usageId) => VH.bayLayers(bayId, usageId).reduce((a, l) => a + l.count, 0);

  function usage(r) {
    const done = r.status === 'CONSUMED';
    const spec = { kind: 'usage', ref: r.requestNo };
    const bayField = { key: 'bayId', label: 'Bay', type: 'select', options: bayChoices(), value: r.bayId };
    const bayCode = (id) => (Store.byId('bays', id) || {}).code || r.bayCode;

    if (!done) {
      spec.intro = 'A gasifier request that has not been fed yet.';
      spec.fields = [
        bayField,
        { key: 'bags', label: 'Bags', type: 'number', value: r.bags },
        { key: 'status', label: 'Step', type: 'select', value: r.status, options: [{ value: 'PENDING', label: 'Waiting for the supervisor' }].concat(r.status === 'APPROVED' ? [{ value: 'APPROVED', label: 'Approved, ready to weigh' }] : []) },
        ...(r.status === 'APPROVED' ? [{ key: 'testBagKg', label: 'Test bag weight (kg)', type: 'number', step: '0.01', value: r.testBagKg }] : []),
        { key: 'note', label: 'Note', value: r.note },
      ];
      spec.save = (v, changed) => {
        if (!whole(v.bags) || Number(v.bags) < 1) return ['Enter how many bags'];
        if ((changed('bags') || changed('bayId')) && Number(v.bags) > VH.bagsInBay(v.bayId)) return [`Only ${VH.bagsInBay(v.bayId)} bags are in ${bayCode(v.bayId)}`];
        const patch = { bayId: v.bayId, bayCode: bayCode(v.bayId), bags: Number(v.bags), note: v.note, status: v.status };
        if ('testBagKg' in v) {
          const w = Number(v.testBagKg) || null;
          Object.assign(patch, { testBagKg: w, testMoisturePct: w ? D.moistureFromWeight(w, Store.settings()) : null });
        }
        if (v.status === 'PENDING') Object.assign(patch, { approvedBy: null, approvedAt: null, testBagKg: null, testMoisturePct: null });
        amend('usageRequests', r.id, patch);
        if (r.approvedAt) { reweigh(r.bayId, r.approvedAt, r.approvedAt); if (v.bayId !== r.bayId) reweigh(v.bayId, null, r.approvedAt); }
      };
      spec.remove = { warning: 'The request disappears from the gasifier screen.', run() { Store.update('usageRequests', r.id, { deleted: true }, 'correction'); if (r.approvedAt) reweigh(r.bayId, r.approvedAt); } };
      return spec;
    }

    const types = r.typeWeights || [];
    const sorted = r.bagsGood !== undefined || r.bagsTorn !== undefined;
    spec.intro = 'Bags already fed to the gasifier. The bay, the bag store and the reports follow these figures.';
    spec.fields = [
      bayField,
      { key: 'consumedAt', label: 'Date and time', type: 'datetime', value: toLocal(r.consumedAt) },
      ...(types.length ? types.flatMap((t, i) => [
        { key: `tb${i}`, label: `${t.label}: bags`, type: 'number', value: t.bags },
        { key: `tk${i}`, label: `${t.label}: weight of all those bags (kg)`, type: 'number', step: '0.1', value: t.totalKg || D.round2(num(t.kg) * num(t.bags)) },
      ]) : [
        { key: 'bags', label: 'Bags', type: 'number', value: r.bags },
        { key: 'totalKg', label: 'Weight of all the bags (kg)', type: 'number', step: '0.1', value: r.totalKg },
      ]),
      ...(sorted ? [
        { key: 'bagsGood', label: 'Empty bags: good', type: 'number', value: num(r.bagsGood) },
        { key: 'bagsTorn', label: 'Empty bags: torn', type: 'number', value: num(r.bagsTorn) },
      ] : []),
    ];
    spec.save = (v, changed) => {
      const rows = types.length
        ? types.map((t, i) => ({ type: t.type, label: t.label, bags: Number(v[`tb${i}`]), totalKg: Number(v[`tk${i}`]) }))
        : [{ label: 'Bags', bags: Number(v.bags), totalKg: Number(v.totalKg) }];
      if (rows.some((x) => !whole(String(x.bags)))) return ['Bag numbers must be whole numbers'];
      const bags = rows.reduce((a, x) => a + x.bags, 0);
      if (bags < 1) return ['At least 1 bag. To remove the whole issue, delete it.'];
      const used = rows.filter((x) => x.bags > 0);
      const weightChanged = spec.fields.some((f) => /^(tb|tk|totalKg|bags$)/.test(f.key) && changed(f.key));
      const odd = weightChanged ? used.filter((x) => { const k = x.totalKg / x.bags; return !(k >= 5 && k <= 100); }) : [];
      if (odd.length) return odd.map((x) => `${x.label}: ${x.totalKg} kg for ${x.bags} bags is not a possible bag weight`);
      const stock = stockWithout(v.bayId, r.id);
      if ((bags !== r.bags || v.bayId !== r.bayId) && bags > stock) return [`${bayCode(v.bayId)} only had ${stock} bags to give`];
      let good = null, torn = null;
      if (sorted) {
        if (!whole(v.bagsGood) || !whole(v.bagsTorn)) return ['Enter the good and torn bags'];
        good = Number(v.bagsGood); torn = Number(v.bagsTorn);
        if (good + torn !== bags) return [`Good (${good}) and torn (${torn}) must add up to ${bags} bags`];
      }
      const fromLoads = [];
      if (bags !== r.bags || v.bayId !== r.bayId) {
        let left = bags;
        for (const l of VH.bayLayers(v.bayId, r.id)) {
          if (left <= 0) break;
          const n = Math.min(left, l.count);
          fromLoads.push({ deliveryId: l.deliveryId, receiptNo: l.delivery.receiptNo, supplierId: l.delivery.supplierId, bags: n });
          left -= n;
        }
      }
      // numbered bags: give back the ones that did not really leave, sort the rest again
      const mine = usedBags(r);
      const keep = v.bayId !== r.bayId ? 0 : Math.min(bags, mine.length);
      mine.slice(keep).forEach((b) => backToBay(b, r.bayId));
      if (sorted) mine.slice(0, keep).forEach((b, i) => touchBag(b, { status: i < good ? 'IN_STOCK' : 'RETIRED', condition: i < good ? 'USED' : 'TORN' }));

      const totalKg = D.round2(used.reduce((a, x) => a + x.totalKg, 0));
      const avg = totalKg ? D.round2(totalKg / bags) : null;
      const consumedAt = dateFrom(v.consumedAt, r.consumedAt);
      const patch = {
        bayId: v.bayId, bayCode: bayCode(v.bayId), bags, consumedAt, totalKg, avgBagKg: avg,
        moisturePct: avg ? D.moistureFromWeight(avg, Store.settings()) : null,
        bagSerials: mine.slice(0, keep).map((b) => b.serial),
      };
      if (types.length) {
        patch.typeWeights = used.map((x) => Object.assign(x, { kg: D.round2(x.totalKg / x.bags) }));
        patch.sampleBags = patch.typeWeights.map((x) => x.kg);
      }
      if (sorted) Object.assign(patch, { bagsGood: good, bagsTorn: torn });
      if (fromLoads.length) patch.fromLoads = fromLoads;
      amend('usageRequests', r.id, patch);
      reweigh(r.bayId, r.consumedAt, v.bayId === r.bayId ? consumedAt : null);
      if (v.bayId !== r.bayId) reweigh(v.bayId, null, consumedAt);
    };
    spec.remove = {
      warning: 'The bags go back into the bay, and the empty bags are taken out of the bag store figures.',
      run() {
        usedBags(r).forEach((b) => backToBay(b, r.bayId));
        Store.update('usageRequests', r.id, { deleted: true }, 'correction');
        reweigh(r.bayId, r.consumedAt);
      },
    };
    return spec;
  }

  /* ----------------------------- trucks ------------------------------ */
  /** A bay cannot end up having sent more bags to the gasifier than ever went into it. */
  function shortBays(deliveryId, nextAllocs) {
    const d = Store.byId('deliveries', deliveryId);
    const sum = (list, bayId) => (list || []).filter((a) => a.bayId === bayId).reduce((a, x) => a + num(x.bags), 0);
    const out = [];
    for (const bayId of new Set((d.allocations || []).map((a) => a.bayId))) {
      const was = sum(d.allocations, bayId), will = sum(nextAllocs, bayId);
      if (will >= was) continue;
      const others = Store.where('deliveries', (x) => x.id !== d.id && x.status === 'ACCEPTED').reduce((a, x) => a + sum(x.allocations, bayId), 0);
      const fed = Store.where('usageRequests', (u) => u.status === 'CONSUMED' && u.bayId === bayId).reduce((a, u) => a + num(u.bags), 0);
      if (others + will < fed) out.push(`${(Store.byId('bays', bayId) || {}).code || 'A bay'} has already sent ${fed} bags to the gasifier, but would only have received ${others + will}. Correct that gasifier issue first.`);
    }
    return out;
  }

  function delivery(d) {
    const accepted = d.status === 'ACCEPTED';
    const fc = d.fillCheck || {};
    const pay = VH.paymentFor(d.id);
    const price = pay ? pay.unitPrice : (fc.fullPrice || fc.unitPrice || Store.settings().unitPrice);
    const allocs = d.allocations || [];
    const bays = accepted ? bayChoices() : [];
    for (const a of allocs) if (!bays.some((b) => b.value === a.bayId)) bays.push({ value: a.bayId, label: a.bayCode });
    // only the bays in use, plus empty boxes to move bags elsewhere
    const used = bays.filter((b) => allocs.some((a) => a.bayId === b.value));

    return {
      kind: 'delivery', ref: d.receiptNo,
      intro: accepted ? 'An accepted truck. Its bays and its payment are updated with it.' : 'A truck waiting to be accepted.',
      fields: [
        { key: 'supplierId', label: 'Supplier', type: 'select', options: supplierChoices(d.supplierId), value: d.supplierId },
        { key: 'biomassType', label: 'Biomass type', type: 'select', options: VH.biomassTypes().map((t) => ({ value: t.id, label: t.label }))
          .concat(VH.biomassTypes().some((t) => t.id === d.biomassType) ? [] : [{ value: d.biomassType, label: VH.typeLabel(d.biomassType) }]), value: d.biomassType },
        { key: 'vehicleNo', label: 'Vehicle number', value: d.vehicleNo },
        { key: 'driverName', label: 'Driver name', value: d.driverName },
        { key: 'driverNic', label: 'Driver NIC', value: d.driverNic },
        { key: 'weighbridgeSlip', label: 'Weighbridge slip', value: d.weighbridgeSlip },
        { key: 'grossKg', label: 'Gross (kg)', type: 'number', step: '0.01', value: d.grossKg },
        { key: 'tareKg', label: 'Tare (kg)', type: 'number', step: '0.01', value: d.tareKg },
        { key: 'bagCount', label: 'Bags counted', type: 'number', value: d.bagCount },
        ...((d.farmerSplit || []).length > 1 ? [] : [{ key: 'farmerId', label: 'Wood grown by (farmer)', type: 'select', options: VH.farmerChoices(d.supplierId, ((d.farmerSplit || [])[0] || {}).farmerId), value: ((d.farmerSplit || [])[0] || {}).farmerId || '' }]),
        { key: 'fills', label: 'Fill check: % full of each sample bag', value: (fc.fills || []).join(' '), hint: 'Numbers with a space between.' },
        { key: 'deliveredAt', label: 'Arrived', type: 'datetime', value: toLocal(d.deliveredAt) },
        { key: 'notes', label: 'Notes', value: d.notes },
        ...(accepted ? [
          ...used.map((b) => ({ key: `bay:${b.value}`, label: `Bags in ${b.label}`, type: 'number', value: allocs.filter((a) => a.bayId === b.value).reduce((a, x) => a + num(x.bags), 0) })),
          { key: 'moveBay', label: 'Also put bags in another bay', type: 'select', options: [{ value: '', label: 'No' }].concat(bays.filter((b) => !used.includes(b))), value: '' },
          { key: 'moveBags', label: 'Bags in that other bay', type: 'number', value: '' },
          { key: 'unitPrice', label: 'Price per bag (Rs)', type: 'number', step: '0.01', value: price },
          { key: 'deductionPct', label: 'Taken off (%)', type: 'number', step: '0.1', value: d.deductionPct || 0, hint: 'If you only change the fill check, this follows it.' },
          { key: 'deductionReason', label: 'Why money is taken off', value: d.deductionReason },
        ] : []),
      ],
      save(v, changed, why) {
        if (!v.supplierId) return ['Choose the supplier'];
        const w = D.weighTruck(v.grossKg, v.tareKg);
        if ((changed('grossKg') || changed('tareKg')) && !w.ok) return [w.msg];
        if (!whole(v.bagCount) || Number(v.bagCount) < 1) return ['Enter the number of bags counted'];
        const bagCount = Number(v.bagCount);
        const netKg = changed('grossKg') || changed('tareKg') ? w.netKg : d.netKg;
        const patch = {
          supplierId: v.supplierId, biomassType: v.biomassType, vehicleNo: v.vehicleNo.toUpperCase(), driverName: v.driverName,
          driverNic: v.driverNic, weighbridgeSlip: v.weighbridgeSlip, grossKg: Number(v.grossKg), tareKg: Number(v.tareKg),
          netKg, bagCount, avgBagKg: D.avgBagWeight(netKg, bagCount), notes: v.notes, deliveredAt: dateFrom(v.deliveredAt, d.deliveredAt),
        };
        if ('farmerId' in v && (changed('farmerId') || changed('bagCount'))) {
          patch.farmerSplit = v.farmerId ? VH.farmerSplit([{ farmerId: v.farmerId, bags: bagCount }]) : [];
        }
        let newFill = null;
        if (changed('fills') || changed('bagCount')) {
          const fills = v.fills.split(/[\s,;]+/).filter(Boolean).map(Number);
          if (fills.some((n) => !(n >= 0 && n <= 150))) return ['Fill figures must be numbers from 0 to 150'];
          newFill = D.evaluateFillCheck({
            bagCount, fills, outcome: fc.decision === 'OVERRIDDEN' ? 'OVERRIDE_FULL_PRICE' : null,
            settings: Object.assign({}, Store.settings(), { unitPrice: fc.fullPrice || fc.unitPrice || Store.settings().unitPrice }),
          });
          patch.fillCheck = newFill;
        }

        let nextAllocs = null, money$ = null, reason = '';
        if (accepted) {
          const wanted = used.map((b) => ({ id: b.value, n: v[`bay:${b.value}`] }));
          if (v.moveBay) wanted.push({ id: v.moveBay, n: v.moveBags });
          else if (v.moveBags) return ['Choose the other bay'];
          if (wanted.some((x) => !whole(x.n === '' ? '0' : x.n))) return ['Bags per bay must be whole numbers'];
          nextAllocs = wanted.map((x) => ({ bayId: x.id, bayCode: (bays.find((b) => b.value === x.id) || {}).label || '—', bags: num(x.n) })).filter((a) => a.bags > 0);
          const total = nextAllocs.reduce((a, x) => a + x.bags, 0);
          if (total !== bagCount) return [`Bags per bay add up to ${total} but ${bagCount} bags were counted`];
          const short = shortBays(d.id, nextAllocs);
          if (short.length) return short;
          const unitPrice = Number(v.unitPrice);
          if (!(unitPrice >= 0) || v.unitPrice === '') return ['Enter the price per bag'];
          let pct = Number(v.deductionPct || 0);
          if (!(pct >= 0 && pct <= 100)) return ['Enter a percentage between 0 and 100'];
          if (newFill && changed('fills') && !changed('deductionPct') && num(d.deductionPct) === num(fc.cutPct)) pct = newFill.cutPct;
          reason = v.deductionReason || (pct ? (Store.settings().defaultDeductionReason || 'Bags are not filled fully') : '');
          money$ = D.applyDeduction(bagCount, unitPrice, pct);
          Object.assign(patch, {
            allocations: nextAllocs, deductionPct: money$.deductionPct, deductionReason: money$.deductionPct ? reason : '',
            deductionAmount: money$.deductions, payableAmount: money$.netAmount,
          });
        }
        amend('deliveries', d.id, patch);

        const sup = Store.byId('suppliers', v.supplierId) || {};
        const moneyChanged = money$ && pay && (pay.netAmount !== money$.netAmount || pay.bags !== bagCount || pay.supplierId !== v.supplierId);
        if (moneyChanged) {
          amend('payments', pay.id, {
            supplierId: v.supplierId, supplierCode: sup.code, supplierName: sup.name, bags: bagCount, unitPrice: Number(v.unitPrice),
            grossAmount: money$.grossAmount, deductionPct: money$.deductionPct, deductionReason: money$.deductionPct ? reason : '',
            deductions: money$.deductions, netAmount: money$.netAmount,
            history: (pay.history || []).concat([{ at: nowISO(), by: me(), action: 'CORRECTED', note: `${why} · ${money(pay.netAmount)} → ${money(money$.netAmount)}` }]),
          });
          VH.audit('correct.payment', 'payment', pay.id, `${pay.paymentNo} changed with ${d.receiptNo}: ${money(pay.netAmount)} → ${money(money$.netAmount)}`);
        }
        // numbered bags and reported problems follow the truck
        const mine = Store.where('bags', (b) => b.deliveryId === d.id && b.status === 'STORED');
        const room = new Map((nextAllocs || []).map((a) => [a.bayId, a.bags]));
        const homeless = mine.filter((b) => { const left = room.get(b.bayId) || 0; if (left > 0) { room.set(b.bayId, left - 1); return false; } return true; });
        for (const b of mine) if (b.supplierId !== v.supplierId) touchBag(b, { supplierId: v.supplierId });
        for (const b of homeless) {
          const spot = (nextAllocs || []).find((a) => room.get(a.bayId) > 0);
          if (!spot) break;
          room.set(spot.bayId, room.get(spot.bayId) - 1);
          touchBag(b, { bayId: spot.bayId, bayCode: spot.bayCode });
        }
        if (v.supplierId !== d.supplierId) {
          for (const q of Store.where('qualityIssues', (x) => x.deliveryId === d.id)) amend('qualityIssues', q.id, { supplierId: v.supplierId, supplierName: sup.name });
        }
      },
      remove: {
        warning: pay
          ? `The truck, its bags in the bays and its payment ${pay.paymentNo} (${money(pay.netAmount)}, ${D.PAYMENT_LABEL[pay.status]}) are removed.${pay.status === 'PAID' ? ' This payment is marked PAID: check with accounts first.' : ''}`
          : 'The truck disappears from the deliveries.',
        check: () => shortBays(d.id, []).join(' '),
        run(why) {
          for (const b of Store.where('bags', (x) => x.deliveryId === d.id && ['STORED', 'DELIVERED'].includes(x.status))) {
            touchBag(b, { status: b.bagIssueId ? 'ISSUED' : 'IN_STOCK', deliveryId: null, bayId: null, bayCode: null, deliveredAt: null });
          }
          for (const p of Store.where('payments', (x) => x.deliveryId === d.id)) {
            VH.audit('delete.payment', 'payment', p.id, `${p.paymentNo} · ${money(p.netAmount)} (${D.PAYMENT_LABEL[p.status]}) deleted with ${d.receiptNo} · why: ${why}`);
            Store.update('payments', p.id, { deletedBy: me(), deleteReason: why }, 'correction');
            Store.remove('payments', p.id, 'correction');
          }
        },
      },
    };
  }

  /* ---------------------------- payments ----------------------------- */
  function payment(p) {
    const steps = ['PENDING_SUPERVISOR', 'APPROVED', 'SENT_TO_HEAD_OFFICE', 'PAID'];
    if (!steps.includes(p.status)) steps.unshift(p.status);
    return {
      kind: 'payment', ref: p.paymentNo,
      intro: 'To change the bags or the supplier, correct the truck. To delete a payment, delete its truck.',
      fields: [
        { key: 'unitPrice', label: 'Price per bag (Rs)', type: 'number', step: '0.01', value: p.unitPrice },
        { key: 'deductionPct', label: 'Taken off (%)', type: 'number', step: '0.1', value: p.deductionPct || 0 },
        { key: 'deductionReason', label: 'Why money is taken off', value: p.deductionReason },
        { key: 'status', label: 'Step', type: 'select', value: p.status, options: steps.map((s) => ({ value: s, label: D.PAYMENT_LABEL[s] || s })) },
      ],
      save(v, changed, why) {
        const unitPrice = Number(v.unitPrice), pct = Number(v.deductionPct || 0);
        if (v.unitPrice === '' || !(unitPrice >= 0)) return ['Enter the price per bag'];
        if (!(pct >= 0 && pct <= 100)) return ['Enter a percentage between 0 and 100'];
        if (pct > 0 && !v.deductionReason) return ['Write why money is taken off'];
        const m = D.applyDeduction(p.bags, unitPrice, pct);
        const patch = {
          unitPrice, grossAmount: m.grossAmount, deductionPct: m.deductionPct, deductionReason: m.deductionPct ? v.deductionReason : '',
          deductions: m.deductions, netAmount: m.netAmount, status: v.status,
          history: (p.history || []).concat([{ at: nowISO(), by: me(), action: 'CORRECTED', note: `${why} · ${money(p.netAmount)} → ${money(m.netAmount)}${changed('status') ? ` · ${D.PAYMENT_LABEL[v.status]}` : ''}` }]),
        };
        // a step that is taken back loses its stamp
        const at = steps.indexOf(v.status);
        if (at < steps.indexOf('APPROVED')) Object.assign(patch, { approvedBy: null, approvedAt: null });
        if (at < steps.indexOf('SENT_TO_HEAD_OFFICE')) Object.assign(patch, { sentBy: null, sentAt: null });
        if (v.status !== 'PAID') Object.assign(patch, { paidBy: null, paidAt: null, paidMethod: null, paidByName: null, paidNote: null });
        else if (!p.paidAt) Object.assign(patch, { paidBy: me(), paidAt: nowISO() });
        amend('payments', p.id, patch);
        if (Store.byId('deliveries', p.deliveryId)) {
          amend('deliveries', p.deliveryId, { deductionPct: m.deductionPct, deductionReason: patch.deductionReason, deductionAmount: m.deductions, payableAmount: m.netAmount });
        }
      },
    };
  }

  /* ----------------------- problems and bags ------------------------- */
  function quality(q) {
    const opt = (pairs, current) => {
      const list = pairs.map(([value, label]) => ({ value, label }));
      if (current && !list.some((o) => o.value === current)) list.push({ value: current, label: current });
      return list;
    };
    return {
      kind: 'quality', ref: q.issueNo,
      fields: [
        { key: 'category', label: 'Category', type: 'select', value: q.category, options: opt([['UNDERFILLED', 'Bags not full (capacity)'], ['FOREIGN_MATERIAL', 'Stones or other material'], ['SPECIES', 'Wrong kind of biomass'], ['DAMAGED_BAG', 'Damaged bag'], ['OTHER', 'Other']], q.category) },
        { key: 'severity', label: 'How serious', type: 'select', value: q.severity, options: opt([['LOW', 'Small'], ['MEDIUM', 'Medium'], ['HIGH', 'Serious']], q.severity) },
        { key: 'status', label: 'State', type: 'select', value: q.status, options: opt([['OPEN', 'Open'], ['RESOLVED', 'Closed']], q.status) },
        { key: 'description', label: 'What happened', type: 'textarea', value: q.description },
        { key: 'correctiveAction', label: 'What will be done about it', type: 'textarea', value: q.correctiveAction },
        { key: 'notifiedVia', label: 'How the supplier was told', value: q.notifiedVia },
      ],
      save(v) {
        if (!v.description) return ['Describe what happened'];
        const patch = Object.assign({}, v);
        if (v.status === 'OPEN') Object.assign(patch, { resolvedAt: null, resolvedBy: null });
        else if (!q.resolvedAt) Object.assign(patch, { resolvedAt: nowISO(), resolvedBy: me() });
        amend('qualityIssues', q.id, patch);
      },
      remove: { warning: 'The problem disappears from the quality list and the supplier\'s record.', run() {} },
    };
  }

  function bag(b) {
    const statuses = Object.keys(D.BAG_STATUS).map((k) => ({ value: k, label: D.BAG_STATUS_LABEL[k] }));
    return {
      kind: 'bag', ref: b.serial,
      intro: 'One numbered bag. This changes the registry only, not the bag store counts.',
      fields: [
        { key: 'status', label: 'Status', type: 'select', options: statuses, value: b.status },
        { key: 'supplierId', label: 'Supplier', type: 'select', options: [{ value: '', label: 'None' }].concat(supplierChoices(b.supplierId)), value: b.supplierId },
      ],
      save(v) { amend('bags', b.id, { status: v.status, supplierId: v.supplierId || null }); },
      remove: { warning: 'The serial is removed from the bag registry.', run() {} },
    };
  }

  function bay(b) {
    const holds = VH.bagsInBay(b.id);
    const others = bayChoices().filter((x) => x.value !== b.id);
    return {
      kind: 'bay', ref: b.code,
      intro: holds ? `${b.code} holds ${holds} bags. Choose the bay they move to, then press Delete.` : `${b.code} is empty. Press Delete to remove it.`,
      fields: [{ key: 'moveTo', label: holds ? 'Move its bags to' : 'Move bags to (nothing to move)', type: 'select', value: '',
        options: [{ value: '', label: holds ? 'Choose a bay…' : 'No bags to move' }].concat(others) }],
      save() { return ['To change the bay itself, use "Edit bay". To remove it, press Delete.']; },
      remove: {
        warning: holds ? `${b.code} disappears and its ${holds} bags, with their history, move to the bay you chose.` : `${b.code} disappears from the yard.`,
        check: (v) => (holds && !v.moveTo ? 'Choose the bay the bags move to' : ''),
        run(why, v) {
          const t = v.moveTo ? Store.byId('bays', v.moveTo) : null;
          if (!t) return;
          for (const d of Store.where('deliveries', (x) => (x.allocations || []).some((a) => a.bayId === b.id))) {
            const merged = [];
            for (const a of d.allocations) {
              const to = a.bayId === b.id ? { bayId: t.id, bayCode: t.code, bags: a.bags } : a;
              const same = merged.find((m) => m.bayId === to.bayId);
              if (same) same.bags = num(same.bags) + num(to.bags); else merged.push(Object.assign({}, to));
            }
            Store.update('deliveries', d.id, { allocations: merged }, 'correction');
          }
          for (const u of Store.where('usageRequests', (x) => x.bayId === b.id)) Store.update('usageRequests', u.id, { bayId: t.id, bayCode: t.code }, 'correction');
          for (const x of Store.where('bags', (y) => y.bayId === b.id)) touchBag(x, { bayId: t.id, bayCode: t.code });
          VH.audit('correct.bay', 'bay', b.id, `${b.code}: ${holds} bags moved to ${t.code} before it was deleted · why: ${why}`);
        },
      },
    };
  }

  function farmer(f) {
    const loads = VH.farmerTotals(f.id).loads;
    return {
      kind: 'farmer', ref: `${f.code} ${f.name}`,
      intro: 'To change the other details, use "Edit farmer".',
      fields: [
        { key: 'name', label: 'Name', value: f.name },
        { key: 'supplierId', label: 'Usually gives wood to (optional)', type: 'select', options: [{ value: '', label: 'Any supplier' }].concat(supplierChoices(f.supplierId)), value: f.supplierId || '' },
      ],
      save(v) {
        if (!v.name) return ['Enter the name'];
        amend('farmers', f.id, { name: v.name, supplierId: v.supplierId || '' });
      },
      remove: { warning: `${f.name} is taken off the farmer list.${loads ? ` The ${loads} loads already recorded keep his name.` : ''}`, run() {} },
    };
  }

  function supplier(s) {
    const loads = Store.where('deliveries', (d) => d.supplierId === s.id).length;
    return {
      kind: 'supplier', ref: `${s.code} ${s.name}`,
      intro: 'To change the details, use "Edit supplier".',
      fields: [{ key: 'name', label: 'Name', value: s.name }],
      save(v) {
        if (!v.name) return ['Enter the supplier name'];
        amend('suppliers', s.id, { name: v.name });
      },
      remove: { warning: `${s.name} is taken off the supplier list.${loads ? ` The ${loads} deliveries already recorded keep the name.` : ''}`, run() {} },
    };
  }

  const SPECS = {
    bagIssues: bagIssue, bagReturns: bagRecord, usageRequests: usage, deliveries: delivery,
    payments: payment, qualityIssues: quality, bags: bag, suppliers: supplier, farmers: farmer, bays: bay,
  };

  App.correct = function (coll, id) {
    if (!can()) return UI.toast('Only an administrator can correct records', 'danger');
    const rec = Store.byId(coll, id);
    if (!rec || rec.deleted || !SPECS[coll]) return UI.toast('That record is not there any more', 'warn');
    return form(coll, id, SPECS[coll](rec));
  };

  /** The button screens put next to a record; empty for everyone but administrators. */
  VH.fixButton = (coll, id, label = 'Edit', cls = 'nm-btn tiny') =>
    (can() ? `<button type="button" class="${cls}" data-fix="${esc(coll)}" data-fix-id="${esc(id)}">${esc(label)}</button>` : '');

  document.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('[data-fix]');
    if (!btn) return;
    const { fix, fixId } = btn.dataset;
    const dialog = btn.closest('.modal-backdrop');
    if (dialog) { const x = dialog.querySelector('[data-close]'); if (x) x.click(); }
    UI.whenSettled(() => App.correct(fix, fixId));
  });
})();
