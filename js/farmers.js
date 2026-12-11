/* =====================================================================
   farmers.js — the people who grow the wood.
   ---------------------------------------------------------------------
   A farmer is registered once. He may name the supplier he usually gives
   wood to, but he can give to any supplier: every farmer is offered on
   every truck, the supplier's usual ones first.
   When a truck is received, the store keeper picks who grew the wood
   (one farmer, or several with their bags). A supplier who grows wood
   himself is marked "also a farmer" on his supplier record, and "his own
   wood" is then offered on his trucks. The supplier is still the person
   who is paid; farmers are for tracing and reports.
   ===================================================================== */
(function () {
  'use strict';
  const Store = window.Store, Auth = window.Auth, UI = window.UI, D = window.Domain, App = window.App, VH = window.VH;
  const { esc, dt, dOnly, badge } = UI;

  const OWN = 'self:';                                   // "his own wood" is stored as self:<supplier id>
  const supName = (id) => (Store.byId('suppliers', id) || {}).name || '—';

  /** Who a farmer id means, in words. */
  VH.farmerName = (id) => {
    if (!id) return '';
    if (String(id).startsWith(OWN)) return `${supName(String(id).slice(OWN.length))} (the supplier himself)`;
    return (Store.byId('farmers', id) || {}).name || '';
  };

  /** The farmers of a load: [{ id, name, bags }]. */
  VH.farmersOf = (d) => (d && Array.isArray(d.farmerSplit) ? d.farmerSplit : [])
    .filter((x) => x && x.farmerId)
    .map((x) => ({ id: x.farmerId, name: VH.farmerName(x.farmerId) || x.farmerName || 'Removed farmer', bags: Number(x.bags) || 0 }));

  VH.farmersText = (d) => {
    const list = VH.farmersOf(d);
    return list.length > 1 ? list.map((f) => `${f.name} (${f.bags})`).join(', ') : (list[0] ? list[0].name : '');
  };

  /** What can be chosen for a truck of this supplier. */
  VH.farmerChoices = (supplierId, current) => {
    const sup = Store.byId('suppliers', supplierId) || {};
    const out = [{ value: '', label: supplierId ? 'Not recorded' : 'Choose the supplier first' }];
    if (!supplierId) return out;
    // A farmer can give wood to any supplier, so every farmer is offered.
    // The ones who usually give to this supplier come first.
    if (sup.isFarmer) out.push({ value: OWN + supplierId, label: `${sup.name} (his own wood)` });
    const byName = (a, b) => a.name.localeCompare(b.name);
    const active = Store.where('farmers', (x) => x.status !== 'INACTIVE');
    for (const f of active.filter((x) => x.supplierId === supplierId).sort(byName)) out.push({ value: f.id, label: `${f.code} · ${f.name}` });
    for (const f of active.filter((x) => x.supplierId !== supplierId).sort(byName)) {
      out.push({ value: f.id, label: `${f.code} · ${f.name}${f.supplierId ? ` (usually ${supName(f.supplierId)})` : ''}` });
    }
    // a supplier who grows wood himself may also bring wood through another supplier
    for (const s of Store.where('suppliers', (x) => x.isFarmer && x.id !== supplierId && x.status !== 'INACTIVE').sort(byName)) {
      out.push({ value: OWN + s.id, label: `${s.code} · ${s.name} (supplier, his own wood)` });
    }
    if (current && !out.some((o) => o.value === current)) out.push({ value: current, label: VH.farmerName(current) || 'Removed farmer' });
    return out;
  };

  /** The saved form of a choice: one row per farmer. */
  VH.farmerSplit = (rows) => rows.filter((r) => r.farmerId).map((r) => ({ farmerId: r.farmerId, farmerName: VH.farmerName(r.farmerId), bags: Number(r.bags) || 0 }));

  /** Loads, bags and kilograms that came from one farmer id. */
  VH.farmerTotals = (id) => {
    let loads = 0, bags = 0, kg = 0;
    const list = [];
    for (const d of Store.where('deliveries', (x) => x.status !== 'REJECTED')) {
      const row = (d.farmerSplit || []).find((x) => x && x.farmerId === id);
      if (!row) continue;
      const n = Number(row.bags) || 0;
      loads++; bags += n; kg += n * (Number(d.avgBagKg) || 0);
      list.push({ d, bags: n });
    }
    return { loads, bags, kg: Math.round(kg), list: list.sort((a, b) => String(b.d.deliveredAt).localeCompare(String(a.d.deliveredAt))) };
  };

  /* ------------------------------ screen ----------------------------- */
  App.register('farmers', {
    title: 'Farmers',
    render(view) {
      const canWrite = Auth.can('supplier.write');
      const rows = () => {
        const farmers = Store.all('farmers').map((f) => ({ kind: 'farmer', id: f.id, rec: f, code: f.code, name: f.name, supplierId: f.supplierId, key: f.id }));
        const own = Store.where('suppliers', (s) => s.isFarmer).map((s) => ({ kind: 'own', id: s.id, rec: s, code: s.code, name: s.name, supplierId: s.id, key: OWN + s.id }));
        return farmers.concat(own).sort((a, b) => a.name.localeCompare(b.name));
      };
      view.innerHTML = `
        <section class="stats stats-4" id="farmer-stats"></section>
        <div class="toolbar">
          <div class="toolbar-left"><input class="nm-input search" id="far-search" type="search" placeholder="Search a farmer, supplier, phone or village" /></div>
          <div class="toolbar-right">${canWrite ? '<button class="nm-btn primary" id="add-farmer"><i class="i i-plus"></i>Register a farmer</button>' : ''}</div>
        </div>
        <div id="far-table"></div>
        <p class="muted small">A farmer can give wood to any supplier. The supplier named here is only the one he usually gives to. A supplier who grows wood himself is marked "also a farmer" in <b>Suppliers</b> and appears here too. When a truck is received, choose who grew the wood.</p>`;

      const draw = (q) => {
        const all = rows();
        const list = q ? all.filter((r) => `${r.name} ${r.code} ${supName(r.supplierId)} ${r.rec.phone || ''} ${r.rec.address || ''} ${r.rec.nic || ''}`.toLowerCase().includes(q.toLowerCase())) : all;
        view.querySelector('#farmer-stats').innerHTML = `
          ${UI.stat('Farmers in total', `${all.length}`, `${all.filter((r) => r.kind === 'farmer').length} registered, ${all.filter((r) => r.kind === 'own').length} supplier himself`)}
          ${UI.stat('Suppliers who are also farmers', `${all.filter((r) => r.kind === 'own').length}`, 'supply their own wood')}
          ${UI.stat('Loads with a farmer recorded', `${Store.where('deliveries', (d) => VH.farmersOf(d).length).length}`, `of ${Store.all('deliveries').length} loads`)}
          ${UI.stat('Farmers who gave to several suppliers', `${all.filter((r) => new Set(VH.farmerTotals(r.key).list.map((x) => x.d.supplierId)).size > 1).length}`, 'across their loads')}`;
        view.querySelector('#far-table').innerHTML = UI.table({
          rows: list, rowKey: (r) => r.key, empty: 'No farmers yet. Register the farmers who provide wood to your suppliers.',
          columns: [
            { label: 'Code', render: (r) => `<b class="mono">${esc(r.code || '')}</b>` },
            { label: 'Farmer', render: (r) => `${esc(r.name)}${r.kind === 'own' ? ` ${badge('supplier himself', 'info')}` : ''}<div class="muted small">${esc(r.rec.address || '')}</div>` },
            { label: 'Usually gives to', render: (r) => esc(r.kind === 'own' ? 'His own loads' : (r.supplierId ? supName(r.supplierId) : 'Any supplier')) },
            { label: 'Contact', render: (r) => `${esc(r.rec.phone || '—')}<div class="muted small">${esc(r.rec.nic || '')}</div>` },
            { label: 'Loads', cls: 'num', render: (r) => VH.farmerTotals(r.key).loads.toLocaleString() },
            { label: 'Bags', cls: 'num', render: (r) => VH.farmerTotals(r.key).bags.toLocaleString() },
            { label: 'Status', render: (r) => (r.rec.status === 'INACTIVE' ? badge('Not active', 'muted') : badge('Active', 'ok')) },
            { label: '', cls: 'actions', render: (r) => `<button class="nm-btn tiny" data-far="${esc(r.key)}">Open</button>` },
          ],
        });
        UI.$$('[data-far]', view).forEach((b) => b.addEventListener('click', () => App.openFarmer(b.dataset.far)));
      };
      draw('');
      view.querySelector('#far-search').addEventListener('input', UI.debounce((e) => draw(e.target.value.trim()), 200));
      const add = view.querySelector('#add-farmer');
      if (add) add.addEventListener('click', () => App.editFarmer(null));
    },
  });

  /* ------------------------ one farmer, and his loads ---------------- */
  App.openFarmer = function (key) {
    const own = String(key).startsWith(OWN);
    const rec = own ? Store.byId('suppliers', String(key).slice(OWN.length)) : Store.byId('farmers', key);
    if (!rec) return UI.toast('Farmer not found', 'danger');
    const t = VH.farmerTotals(key);
    UI.modal({
      title: `${rec.code || ''} · ${rec.name}`,
      size: 'lg',
      help: false,
      body: `
        <div class="detail-grid">
          <div class="nm-inset pad-sm">
            <h4>${own ? 'Supplier who is also a farmer' : 'Farmer'}</h4>
            <p><b>${esc(rec.name)}</b><br/><span class="muted">${esc(rec.phone || '—')}<br/>${esc(rec.address || '')}<br/>${esc(rec.nic || '')}</span></p>
            <h4>Usually gives to</h4>
            <p>${own ? 'His own loads, as a supplier' : esc(rec.supplierId ? supName(rec.supplierId) : 'Any supplier')}</p>
            ${rec.note ? `<p class="small"><b>Note:</b> ${esc(rec.note)}</p>` : ''}
          </div>
          <div class="nm-inset pad-sm">
            <h4>Wood supplied</h4>
            <p><b class="big">${t.bags.toLocaleString()}</b> bags in ${t.loads} load${t.loads === 1 ? '' : 's'}<br/><span class="muted">about ${t.kg.toLocaleString()} kg</span></p>
          </div>
        </div>
        <h4>Loads</h4>
        ${UI.table({
          rows: t.list, empty: 'No load has been recorded for this farmer yet.',
          columns: [
            { label: 'Receipt', render: (x) => `<b>${esc(x.d.receiptNo)}</b>` },
            { label: 'Date', render: (x) => esc(dOnly(x.d.deliveredAt)) },
            { label: 'Supplier', render: (x) => esc(supName(x.d.supplierId)) },
            { label: 'Bags from him', cls: 'num', render: (x) => x.bags.toLocaleString() },
            { label: 'Moisture', render: (x) => VH.moistureBadge(x.d.avgBagKg ? D.moistureFromWeight(x.d.avgBagKg, Store.settings()) : null) },
          ],
        })}`,
      footer: `${own ? '<button class="nm-btn" data-act="sup">Open the supplier</button>' : (Auth.can('supplier.write') ? '<button class="nm-btn" data-act="edit">Edit farmer</button>' : '')}
        ${own ? '' : VH.fixButton('farmers', rec.id, 'Delete or rename', 'nm-btn')}
        <button class="nm-btn primary" data-close>Done</button>`,
      onMount(el, close) {
        el.addEventListener('click', (e) => {
          const b = e.target.closest('[data-act]');
          if (!b) return;
          close();
          UI.whenSettled(() => (b.dataset.act === 'edit' ? App.editFarmer(rec.id) : App.openSupplier(rec.id)));
        });
      },
    });
  };

  /* ---------------------- register or change a farmer ---------------- */
  /** onSaved(rec) is called instead of redrawing the screen (used from the Receive form). */
  App.editFarmer = function (id, onSaved, presetSupplierId) {
    if (!Auth.can('supplier.write')) return UI.toast('Your role cannot register farmers', 'danger');
    const f = id ? Store.byId('farmers', id) : null;
    UI.modal({
      title: f ? `Edit ${f.name}` : 'Register a farmer',
      help: false,
      body: `<div class="form-errors" role="alert"></div>
        <div class="grid-2">
          ${UI.field('Farmer name', UI.input('name', { value: f ? f.name : '', required: true }))}
          ${UI.field('Usually gives wood to (optional)', UI.select('supplierId', VH.supplierOptions(), { value: f ? f.supplierId : (presetSupplierId || ''), placeholder: 'Any supplier' }), 'He can still give to any other supplier.')}
          ${UI.field('NIC', UI.input('nic', { value: f ? f.nic : '', placeholder: '781234567V' }))}
          ${UI.field('Phone', UI.input('phone', { value: f ? f.phone : '', placeholder: '077 123 4567' }))}
          ${UI.field('Address / village', UI.input('address', { value: f ? f.address : '' }))}
          ${UI.field('Status', UI.select('status', [{ value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Not active' }], { value: f ? (f.status || 'ACTIVE') : 'ACTIVE' }))}
        </div>
        ${UI.field('Note', UI.input('note', { value: f ? f.note : '', placeholder: 'Optional' }))}
        <p class="muted small">If a supplier grows wood himself, do not register him here: tick "also a farmer" on his supplier record.</p>`,
      footer: '<button class="nm-btn" data-close>Cancel</button><button class="nm-btn primary" data-act="save">Save farmer</button>',
      onMount(el, close) {
        el.querySelector('[data-act=save]').addEventListener('click', () => {
          const v = UI.formData(el.querySelector('.modal-body'));
          const errors = [];
          if (!v.name) errors.push('Enter the farmer\'s name');
          const dupe = v.name && Store.where('farmers', (x) => (!f || x.id !== f.id) && x.name.trim().toLowerCase() === v.name.toLowerCase() && (!v.nic || !x.nic || x.nic === v.nic))[0];
          if (dupe) errors.push(`${dupe.code} is already ${dupe.name}. Open that farmer instead (a farmer can give to any supplier).`);
          UI.showErrors(el, errors);
          if (errors.length) return;
          const payload = { name: v.name, supplierId: v.supplierId, nic: v.nic, phone: v.phone, address: v.address, status: v.status, note: v.note };
          let rec = f;
          if (f) {
            const changed = Object.keys(payload).filter((k) => String(f[k] || '') !== String(payload[k] || ''))
              .map((k) => `${k}: "${k === 'supplierId' ? (f[k] ? supName(f[k]) : 'any') : f[k] || ''}" → "${k === 'supplierId' ? (payload[k] ? supName(payload[k]) : 'any') : payload[k] || ''}"`);
            Store.update('farmers', f.id, payload, 'farmer-update');
            VH.audit('farmer.update', 'farmer', f.id, `${f.code} ${payload.name}${changed.length ? `: ${changed.join('; ')}` : ''}`);
          } else {
            rec = Store.add('farmers', Object.assign({ code: Store.nextCode('farmer', 'FAR') }, payload), 'farmer-create');
            VH.audit('farmer.create', 'farmer', rec.id, `${rec.code} · ${rec.name} · usually ${rec.supplierId ? supName(rec.supplierId) : 'any supplier'}`);
          }
          UI.toast(`${rec.code} ${rec.name} saved`, 'ok');
          close();
          if (onSaved) onSaved(rec); else App.refresh();
        });
      },
    });
  };
})();
