/* =====================================================================
   calculator.js — the calculator button, on every screen.
   ---------------------------------------------------------------------
   Anyone can open it at any time, even before a truck is bought, and
   nothing typed in it is ever saved as a record. Only the saved vehicle
   list (number and empty weight) is kept, on this device, so the
   numbers are ready next time. It uses the site's own moisture line,
   price and drying rate from the business settings.
   ===================================================================== */
(function () {
  'use strict';
  const Store = window.Store, UI = window.UI, D = window.Domain;
  const { esc } = UI;

  /* ------------------------- saved vehicles -------------------------- */
  const KEY = 'efpl.calc.v1';
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch { return {}; } };
  const write = (patch) => { try { localStorage.setItem(KEY, JSON.stringify(Object.assign(read(), patch))); } catch { /* private window */ } };
  const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const vehicles = () => (Array.isArray(read().vehicles) ? read().vehicles : []).filter((v) => v && v.no);
  /** Empty weight of a saved vehicle, or null. Used by the Receive form too. */
  const tareOf = (no) => { const hit = vehicles().find((v) => norm(v.no) === norm(no)); return hit ? Number(hit.tare) || null : null; };

  const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
  const settings = () => Store.settings();
  const kgText = (n) => `${(Math.round(n * 100) / 100).toLocaleString('en-LK')} kg`;

  /* ------------------------------ tools ------------------------------ */
  /* Each tool has html() and wire(root). Results are drawn into a box; the
     inputs are never stored as records. */
  const field = (label, name, opts = {}) => UI.field(label, UI.input(name, Object.assign({ type: 'number', step: 'any', min: 0 }, opts)), opts.hint ? esc(opts.hint) : '');
  const box = (root, id, html) => { root.querySelector(id).innerHTML = html; };
  const val = (root, name) => num((root.querySelector(`[name="${name}"]`) || {}).value);
  const watch = (root, fn) => { UI.$$('input, select', root).forEach((el) => { el.addEventListener('input', fn); el.addEventListener('change', fn); }); fn(); };
  const scale = (perBag) => (window.VH ? window.VH.moistureScale(perBag, { compact: true }) : '');
  const strip = (items) => `<div class="calc-strip">${items.map(([l, v, cls]) => `<div><span class="muted small">${esc(l)}</span><b class="${cls || ''}">${v}</b></div>`).join('')}</div>`;

  const TOOLS = [
    {
      id: 'load', label: 'Before you buy',
      help: 'Weigh the whole vehicle with the wood on it, pick its empty weight, and guess the bags. The moisture is worked out from the bag weight.',
      html() {
        const list = vehicles();
        return `${UI.field('Vehicle', UI.select('veh', [{ value: '', label: list.length ? 'Choose a saved vehicle, or type the empty weight below' : 'No saved vehicle yet: type the empty weight below' }]
          .concat(list.map((v) => ({ value: String(v.tare), label: `${v.no} · empty ${v.tare} kg` })))))}
        <div class="grid-3">
          ${field('Empty weight of the vehicle (kg)', 'tare', { hint: 'Type it, or choose a saved vehicle above' })}
          ${field('Weight with the wood on it (kg)', 'gross')}
          ${field('Bags you guess are on it', 'bags', { step: '1' })}
        </div>
        <div id="out-load"></div><div id="what-if"></div>`;
      },
      wire(root) {
        const veh = root.querySelector('[name=veh]');
        veh.addEventListener('change', () => { if (veh.value) root.querySelector('[name=tare]').value = veh.value; });
        watch(root, () => {
          const tare = val(root, 'tare'), gross = val(root, 'gross'), bags = val(root, 'bags'), s = settings();
          const net = gross - tare;
          if (!(gross > 0) || !(tare >= 0)) { box(root, '#out-load', '<p class="muted">Enter the empty weight and the weight with the wood on it.</p>'); box(root, '#what-if', ''); return; }
          if (!(net > 0)) { box(root, '#out-load', '<p class="t-warn">The weight with the wood must be more than the empty weight.</p>'); box(root, '#what-if', ''); return; }
          const per = bags > 0 ? net / bags : null;
          const moisture = per ? D.moistureFromWeight(per, s) : null;
          const band = D.moistureBand(moisture, s);
          const price = Number(s.unitPrice) || 0;
          box(root, '#out-load', `${strip([
            ['Wood on the vehicle', kgText(net)],
            ['Each bag', per ? kgText(per) : 'guess the bags'],
            ['Moisture', moisture === null ? '—' : `${moisture}%`, moisture === null ? '' : `t-${D.moistureTone(band)}`],
            ['Dry wood (about)', moisture === null ? '—' : kgText(net * (1 - moisture / 100))],
            ['Full price of the load', bags > 0 ? `Rs ${(bags * price).toLocaleString('en-LK')}` : '—'],
          ])}${per ? scale(Math.round(per * 100) / 100) : ''}`);
          const sizes = [18, 20, 22.5, 25, 27.5, 30, 33, 36];
          box(root, '#what-if', `<h4>If you cannot count the bags: what each bag weight would mean</h4>
            <div class="table-wrap"><table class="data-table"><thead><tr><th class="num">Each bag</th><th class="num">Bags on the vehicle</th><th>Moisture</th><th class="num">Full price</th></tr></thead>
            <tbody>${sizes.map((k) => { const n = Math.round(net / k); const m = D.moistureFromWeight(k, s); return `<tr><td class="num" data-label="Each bag">${k} kg</td><td class="num" data-label="Bags">${n.toLocaleString()}</td><td data-label="Moisture">${m}%</td><td class="num" data-label="Full price">Rs ${(n * price).toLocaleString('en-LK')}</td></tr>`; }).join('')}</tbody></table></div>
            <p class="muted small">Fewer bags on the same weight means heavier bags, so wetter wood.</p>`);
        });
      },
    },
    {
      id: 'bag', label: 'Bag and moisture',
      help: 'Type one and the other follows, on the site line: 18 kg is 20%, 36 kg is 60%.',
      html() {
        return `<div class="grid-2">${field('Weight of one bag (kg)', 'kg')}${field('Moisture (%)', 'pct', { max: 100 })}</div><div id="out-bag"></div>`;
      },
      wire(root) {
        const s = settings();
        const kg = root.querySelector('[name=kg]'), pct = root.querySelector('[name=pct]');
        kg.addEventListener('input', () => { const m = D.moistureFromWeight(num(kg.value), s); pct.value = m === null ? '' : m; draw(); });
        pct.addEventListener('input', () => { const w = D.weightForMoisture(num(pct.value), s); kg.value = pct.value === '' || w === null ? '' : w; draw(); });
        const draw = () => {
          const w = num(kg.value);
          box(root, '#out-bag', w > 0 ? scale(w) : `<p class="muted">The line the site uses: 18 kg = 20% moisture, 36 kg = 60%.</p>${scale(null)}`);
        };
        draw();
      },
    },
    {
      id: 'dry', label: 'Drying time',
      help: 'How many days the bags need in the bay to reach a moisture. A bag loses about 0.6 kg a day, until it is as dry as it gets.',
      html() {
        const s = settings();
        return `<div class="grid-3">${field('Weight of one bag now (kg)', 'now')}${field('Wanted moisture (%)', 'want', { value: D.moistureReadyPct(s) })}${field('Bags', 'n', { step: '1', value: 1 })}</div><div id="out-dry"></div>`;
      },
      wire(root) {
        const s = settings();
        const rate = Number.isFinite(Number(s.dryingKgPerDay)) && s.dryingKgPerDay !== '' ? Number(s.dryingKgPerDay) : 0.6;
        const floor = Number(s.driestBagKg) > 0 ? Number(s.driestBagKg) : 18;
        watch(root, () => {
          const now = val(root, 'now'), want = val(root, 'want'), n = val(root, 'n') || 1;
          if (!(now > 0) || !(want >= 0)) return box(root, '#out-dry', '<p class="muted">Enter the bag weight now and the moisture you want.</p>');
          const target = D.weightForMoisture(want, s);
          if (target === null || !(target > 0)) return box(root, '#out-dry', '<p class="t-warn">That moisture does not work out to a bag weight.</p>');
          if (now <= target) return box(root, '#out-dry', `<p class="t-ok"><b>Already there.</b> ${kgText(now)} is ${D.moistureFromWeight(now, s)}% or drier.</p>`);
          if (target < floor) return box(root, '#out-dry', `<p class="t-warn">Bags stop losing weight at about ${floor} kg (${D.moistureFromWeight(floor, s)}%). A drier wood than that is not reached by waiting in the bay.</p>`);
          const days = (now - target) / (rate || 0.6);
          box(root, '#out-dry', strip([
            ['Bag must weigh', kgText(target)],
            ['Water to lose, each bag', kgText(now - target)],
            ['Time in the bay', `${Math.ceil(days)} days`],
            ['Water in all the bags', kgText((now - target) * n)],
          ]) + `<p class="muted small">Using ${rate} kg a day for each bag (a business setting).</p>`);
        });
      },
    },
    {
      id: 'price', label: 'Price',
      help: 'The price the load would get from the fill check: full price at 100% full, and less as the bags are less full.',
      html() { return `<div class="grid-3">${field('Bags', 'bags', { step: '1' })}${field('Average fill of the bags (%)', 'fill', { value: 100, max: 150 })}${field('Price per bag (Rs)', 'price', { value: Number(settings().unitPrice) || 300 })}</div><div id="out-price"></div>`; },
      wire(root) {
        watch(root, () => {
          const bags = val(root, 'bags'), fill = val(root, 'fill'), price = val(root, 'price');
          if (!(bags > 0) || !(fill >= 0) || !(price >= 0)) return box(root, '#out-price', '<p class="muted">Enter the bags, how full they are and the price.</p>');
          const r = D.evaluateFillCheck({ bagCount: bags, fills: [fill], settings: Object.assign({}, settings(), { unitPrice: price }) });
          box(root, '#out-price', strip([
            ['Price per bag', `Rs ${r.payPerBag.toLocaleString('en-LK')}`],
            ['Taken off', r.cutPct ? `${r.cutPct}%` : 'nothing', r.cutPct ? 't-danger' : ''],
            ['Full price of the load', `Rs ${(bags * price).toLocaleString('en-LK')}`],
            ['To pay for the load', `Rs ${r.amount.toLocaleString('en-LK')}`],
          ]));
        });
      },
    },
    {
      id: 'veh', label: 'Vehicles',
      help: 'Save a vehicle\'s empty weight once. It is then ready in the calculator and in Receive biomass. Saved on this device only.',
      html() { return '<div id="veh-list"></div>'; },
      wire(root) {
        const draw = () => {
          const list = vehicles();
          box(root, '#veh-list', `<div class="grid-3 veh-add">
              ${UI.field('Vehicle number', UI.input('vno', { placeholder: 'SG LH-4521' }))}
              ${field('Empty weight (kg)', 'vtare')}
              <div class="field"><span>&nbsp;</span><button type="button" class="nm-btn primary" id="veh-save">Save vehicle</button></div>
            </div>
            <div class="form-errors" role="alert" id="veh-err"></div>
            ${UI.table({
              rows: list, empty: 'No saved vehicles yet.',
              columns: [
                { label: 'Vehicle', render: (v) => `<b>${esc(v.no)}</b>` },
                { label: 'Empty weight', cls: 'num', render: (v) => kgText(Number(v.tare)) },
                { label: '', cls: 'actions', render: (v) => `<button class="nm-btn tiny" data-veh-edit="${esc(v.no)}">Edit</button> <button class="nm-btn tiny danger-ghost" data-veh-del="${esc(v.no)}">Delete</button>` },
              ],
            })}
            <p class="muted small">Weigh the empty vehicle on the weighbridge once and save it. Saved on this device only; nothing here goes to the records.</p>`);
          root.querySelector('#veh-save').addEventListener('click', () => {
            const no = String(root.querySelector('[name=vno]').value || '').trim().toUpperCase().replace(/\s+/g, ' ');
            const tare = val(root, 'vtare');
            const err = root.querySelector('#veh-err');
            const say = (m) => { err.textContent = m; err.classList.toggle('show', !!m); };
            if (!norm(no)) return say('Enter the vehicle number');
            if (!(tare > 0 && tare < 60000)) return say('Enter the empty weight in kg');
            const others = vehicles().filter((v) => norm(v.no) !== norm(no));
            write({ vehicles: others.concat([{ no, tare }]).sort((a, b) => a.no.localeCompare(b.no)) });
            UI.toast(`${no} saved: empty ${tare} kg`, 'ok');
            draw();
          });
          UI.$$('[data-veh-edit]', root).forEach((b) => b.addEventListener('click', () => {
            const v = vehicles().find((x) => x.no === b.dataset.vehEdit);
            if (!v) return;
            root.querySelector('[name=vno]').value = v.no; root.querySelector('[name=vtare]').value = v.tare;
          }));
          UI.$$('[data-veh-del]', root).forEach((b) => b.addEventListener('click', () => {
            write({ vehicles: vehicles().filter((x) => x.no !== b.dataset.vehDel) });
            draw();
          }));
        };
        draw();
      },
    },
  ];

  /* ------------------------------ dialog ----------------------------- */
  let lastTool = 'load';
  function open(toolId) {
    lastTool = toolId || lastTool;
    UI.modal({
      title: 'Calculator and tools',
      size: 'lg',
      help: false,
      body: `<div class="seg wide calc-tabs" id="calc-tabs">${TOOLS.map((t) => `<button type="button" class="seg-btn" data-tool="${t.id}">${esc(t.label)}</button>`).join('')}</div>
        <p class="muted small" id="calc-help"></p><div id="calc-body"></div>
        <p class="muted small calc-foot">Nothing typed here is saved as a record. Moisture, price and drying use the numbers in Business settings.</p>`,
      onMount(el) {
        const show = (id) => {
          const tool = TOOLS.find((t) => t.id === id) || TOOLS[0];
          lastTool = tool.id;
          UI.$$('[data-tool]', el).forEach((b) => b.classList.toggle('active', b.dataset.tool === tool.id));
          el.querySelector('#calc-help').textContent = tool.help;
          const body = el.querySelector('#calc-body');
          body.innerHTML = tool.html();
          tool.wire(body);
        };
        UI.$$('[data-tool]', el).forEach((b) => b.addEventListener('click', () => show(b.dataset.tool)));
        show(lastTool);
      },
    });
  }

  /* --------------------- the button that is always there -------------- */
  function mount() {
    if (document.getElementById('calc-fab')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'calc-fab'; b.className = 'calc-fab';
    b.setAttribute('aria-label', 'Calculator and tools'); b.title = 'Calculator and tools';
    b.innerHTML = UI.icon('calc');
    b.addEventListener('click', () => open());
    document.body.appendChild(b);
  }
  mount();

  window.Calculator = { open, tareOf, vehicles };
})();
