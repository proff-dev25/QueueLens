/* QueueLens UI — vanilla SPA, no frameworks, no CDNs. */
(function () {
  'use strict';

  var api = function (p, opts) {
    return fetch(p + (p.includes('?') ? '&' : '?') + 'XTransformPort=' + window.XT_PORT, opts)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
  };

  /* ---------- palette (mirrors styles.css) ---------- */
  var C = {
    bg: '#0a0f16', panel: '#101822', panel2: '#0d141d', border: '#1e2936',
    text: '#e6edf3', muted: '#8b98a9', accent: '#f59e0b', pass: '#10b981',
    critical: '#ef4444', high: '#f97316', medium: '#d97706', low: '#64748b', info: '#6b7280'
  };
  var SEV_COLOR = { critical: C.critical, high: C.high, medium: C.medium, low: C.low, info: C.info };
  var SEV_ORDER = ['critical', 'high', 'medium', 'low', 'info'];

  /* ---------- state ---------- */
  var cache = { report: null, docs: null, loaded: { topology: false, findings: false, explain: false, probe: true, docs: false } };
  var findingsFilter = 'all';

  /* ---------- helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }
  function showBanner(msg) {
    var b = $('error-banner');
    b.textContent = msg;
    b.classList.remove('hidden');
  }
  function hideBanner() { $('error-banner').classList.add('hidden'); }

  /* ---------- tabs ---------- */
  var TABS = ['topology', 'findings', 'explain', 'probe', 'docs', 'creator'] /* __creator_tab_support__ */;
  var LOADERS = { topology: loadTopology, findings: loadFindings, explain: loadExplain, probe: null, docs: loadDocs , creator: null};

  function activate(tab) {
    TABS.forEach(function (t) {
      var btn = document.querySelector('.tab[data-tab="' + t + '"]');
      var view = $('view-' + t);
      var on = t === tab;
      if (btn) { btn.classList.toggle('active', on); btn.setAttribute('aria-selected', on ? 'true' : 'false'); }
      if (view) view.classList.toggle('active', on);
    });
    if (!cache.loaded[tab] && LOADERS[tab]) {
      cache.loaded[tab] = true;
      LOADERS[tab]();
    }
  }

  document.querySelectorAll('.tab').forEach(function (btn) {
    btn.addEventListener('click', function () { activate(btn.getAttribute('data-tab')); });
  });

  /* ================= TOPOLOGY ================= */

  function loadTopology() {
    api('/api/report').then(function (report) {
      cache.report = report;
      syncExplainSelect(report);
      hideBanner();
      renderStats(report);
      renderGraph(report);
      $('mermaid-pre').textContent = report.mermaid;
      $('topo-loading').classList.add('hidden');
      $('topo-stats').classList.remove('hidden');
      $('topo-card').classList.remove('hidden');
      $('topo-mermaid').classList.remove('hidden');
    }).catch(function () {
      $('topo-loading').classList.add('hidden');
      showBanner('⚠ API unreachable — is the QueueLens server running?');
    });
  }

  function renderStats(r) {
    var s = r.stats;
    var stats = [
      { num: s.queues, lbl: 'Queues', cls: 'accent' },
      { num: s.workers, lbl: 'Workers', cls: '' },
      { num: s.publishers, lbl: 'Publishers', cls: '' },
      { num: r.findings.length, lbl: 'Findings', cls: r.findings.length ? 'warn' : '' }
    ];
    var row = $('topo-stats');
    row.innerHTML = '';
    stats.forEach(function (st) {
      var d = el('div', { class: 'stat' + (st.cls ? ' ' + st.cls : '') });
      d.appendChild(el('div', { class: 'num' }, String(st.num)));
      d.appendChild(el('div', { class: 'lbl' }, st.lbl));
      row.appendChild(d);
    });
  }

  /* deterministic SVG layout: publishers | exchanges | queues | workers */
  function renderGraph(r) {
    var SVG_NS = 'http://www.w3.org/2000/svg';
    var svg = $('topo-svg');
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    var NODE_W = 190, NODE_H = 34, GAP = 58, PAD = 28, COL_GAP = 222;
    var cols = [
      { kind: 'publisher', x: PAD },
      { kind: 'exchange', x: PAD + COL_GAP },
      { kind: 'queue', x: PAD + COL_GAP * 2 },
      { kind: 'worker', x: PAD + COL_GAP * 3 }
    ];
    cols.forEach(function (col) {
      col.nodes = r.nodes.filter(function (n) { return n.kind === col.kind; })
        .sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
    });
    var maxRows = Math.max.apply(null, cols.map(function (c) { return Math.max(c.nodes.length, 1); }));
    var H = maxRows * GAP + PAD * 2;
    var W = PAD + COL_GAP * 3 + NODE_W + PAD;

    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', String(Math.min(H, 560)));
    svg.setAttribute('preserveAspectRatio', 'xMinYMin meet');

    function mk(tag, attrs) {
      var e = document.createElementNS(SVG_NS, tag);
      Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
      return e;
    }

    // column headers
    ['Publishers', 'Exchanges', 'Queues', 'Workers'].forEach(function (label, i) {
      var t = mk('text', { x: cols[i].x + NODE_W / 2, y: PAD - 10, 'text-anchor': 'middle', fill: C.muted,
        'font-size': 11, 'font-family': 'system-ui, sans-serif', 'letter-spacing': 1.5 });
      t.textContent = label.toUpperCase();
      svg.appendChild(t);
    });

    // attach-findings helper
    function findingsFor(name) {
      return r.findings.filter(function (f) { return (f.id.split(':')[1] || '') === name; });
    }
    var blackHole = {};
    var orphan = {};
    r.findings.forEach(function (f) {
      var subject = f.id.split(':')[1] || '';
      if (f.code === 'Q001') blackHole[subject] = true;
      if (f.code === 'Q002') orphan[subject] = true;
    });

    // defs: arrowheads
    var defs = mk('defs', {});
    [['arrow-amber', C.accent], ['arrow-slate', C.muted], ['arrow-red', C.critical]].forEach(function (pair) {
      var m = mk('marker', { id: pair[0], viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
      m.appendChild(mk('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: pair[1] }));
      defs.appendChild(m);
    });
    svg.appendChild(defs);

    // position nodes (vertically centered per column, alphabetical top→down)
    var pos = {};
    cols.forEach(function (col) {
      var count = col.nodes.length;
      col.nodes.forEach(function (n, i) {
        var y = PAD + (maxRows - count) * GAP / 2 + i * GAP + (GAP - NODE_H) / 2;
        pos[n.id] = { x: col.x, y: y, cx: col.x + NODE_W / 2, cy: y + NODE_H / 2 };
      });
    });

    // edges first (under nodes)
    var edgeGroup = mk('g', {});
    svg.appendChild(edgeGroup);
    r.edges.forEach(function (e) {
      var a = pos[e.from], b = pos[e.to];
      if (!a || !b) return;
      var x1 = a.x + NODE_W, y1 = a.cy, x2 = b.x, y2 = b.cy;
      var dx = Math.max(44, (x2 - x1) / 2);
      var d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2;
      var isPublish = e.kind === 'publish';
      var problem = isPublish ? !!blackHole[e.to.split(':')[1]] : !!orphan[e.from.split(':')[1]];
      var stroke = problem ? C.critical : (isPublish ? C.accent : C.muted);
      var g = mk('g', {});
      g.appendChild(mk('path', {
        d: d, fill: 'none', stroke: stroke, 'stroke-width': 1.8,
        'marker-end': 'url(#' + (problem ? 'arrow-red' : isPublish ? 'arrow-amber' : 'arrow-slate') + ')',
        'stroke-dasharray': problem ? '6 5' : 'none', opacity: 0.9
      }));
      if (e.jobName && !problem) {
        var mx = (x1 + 3 * (x1 + dx) + 3 * (x2 - dx) + x2) / 8;
        var my = (y1 + 3 * y1 + 3 * y2 + y2) / 8;
        var label = mk('text', { x: mx, y: my - 4, 'text-anchor': 'middle', fill: C.muted, 'font-size': 10,
          'font-family': 'ui-monospace, Menlo, monospace' });
        label.textContent = e.jobName;
        g.appendChild(label);
      }
      edgeGroup.appendChild(g);
    });

    // nodes
    function addNode(n) {
      var p = pos[n.id];
      if (!p) return;
      var g = mk('g', { class: 'tnode' });
      var subjectFindings = findingsFor(n.name);
      if (n.kind === 'exchange') {
        var cx = p.cx, cy = p.cy, hw = NODE_W / 2, hh = NODE_H / 2 + 4;
        g.appendChild(mk('polygon', {
          points: (cx) + ',' + (cy - hh) + ' ' + (cx + hw) + ',' + cy + ' ' + cx + ',' + (cy + hh) + ' ' + (cx - hw) + ',' + cy,
          fill: C.panel2, stroke: C.muted, 'stroke-width': 1.5, 'stroke-dasharray': '5 3'
        }));
      } else {
        var isQueue = n.kind === 'queue';
        g.appendChild(mk('rect', {
          x: p.x, y: p.y, width: NODE_W, height: NODE_H, rx: 8,
          fill: C.panel2,
          stroke: isQueue ? C.accent : (n.kind === 'worker' ? '#4a5a70' : C.border),
          'stroke-width': isQueue ? 1.6 : 1.2
        }));
      }
      var label = mk('text', {
        x: p.cx, y: p.cy + 4.5, 'text-anchor': 'middle',
        fill: n.kind === 'queue' ? C.text : C.muted,
        'font-size': n.kind === 'publisher' ? 11.5 : 12.5,
        'font-family': 'ui-monospace, Menlo, monospace',
        'font-weight': n.kind === 'queue' ? 600 : 400
      });
      var name = n.name;
      if (name.length > 24) name = name.slice(0, 23) + '…';
      label.textContent = name;
      g.appendChild(label);

      if (n.kind === 'queue' && subjectFindings.length > 0) {
        var bx = p.x + NODE_W - 4, by = p.y - 2;
        g.appendChild(mk('circle', { cx: bx, cy: by, r: 9, fill: C.accent }));
        var badge = mk('text', { x: bx, y: by + 3.5, 'text-anchor': 'middle', fill: '#161006', 'font-size': 10.5,
          'font-family': 'ui-monospace, Menlo, monospace', 'font-weight': 700 });
        badge.textContent = String(subjectFindings.length);
        g.appendChild(badge);
      }

      g.addEventListener('click', function () { renderDetail(n); });
      svg.appendChild(g);
    }
    cols.forEach(function (col) { col.nodes.forEach(addNode); });
  }

  function section(title, innerHtml) {
    return '<div class="detail-section"><h3>' + esc(title) + '</h3>' + innerHtml + '</div>';
  }
  function monoLine(s, dimCls) {
    return '<div class="mono-line' + (dimCls ? ' dim' : '') + '">' + s + '</div>';
  }

  function renderDetail(n) {
    var r = cache.report;
    if (!r) return;
    var box = $('topo-detail');
    var parts = [];

    if (n.kind === 'publisher') {
      var pubs = r.edges.filter(function (e) { return e.from === n.id; });
      var inner = pubs.length
        ? '<div class="mono-list">' + pubs.map(function (e) {
            var opt = e.options && Object.keys(e.options).length ? ' <span class="dim">' + esc(JSON.stringify(e.options)) + '</span>' : '';
            return monoLine(esc(e.to.split(':')[1]) + ' ← ' + esc(e.jobName || '—') + ' <span class="dim">' + esc(e.file) + ':' + e.line + '</span>' + opt);
          }).join('') + '</div>'
        : '<div class="mono-list dim">no publishes recorded</div>';
      parts.push(section('Publishes', inner));
    }

    if (n.kind === 'queue' || n.kind === 'exchange') {
      var publishers = r.edges.filter(function (e) { return e.kind === 'publish' && e.to === n.id; });
      var consumers = r.edges.filter(function (e) { return e.kind === 'consume' && e.from === n.id; });
      var reps = r.repeatables.filter(function (x) { return x.queue === n.name; });
      var finds = r.findings.filter(function (f) { return (f.id.split(':')[1] || '') === n.name; });

      parts.push(section('Publishers',
        publishers.length
          ? '<div class="mono-list">' + publishers.map(function (e) {
              var opt = e.options && Object.keys(e.options).length ? ' <span class="dim">' + esc(JSON.stringify(e.options)) + '</span>' : '';
              return monoLine(esc(e.file) + ':' + e.line + ' ' + esc(e.jobName || '—') + opt);
            }).join('') + '</div>'
          : '<div class="mono-list dim">none</div>'));
      parts.push(section('Consumers',
        consumers.length
          ? '<div class="mono-list">' + consumers.map(function (e) {
              return monoLine(esc(e.to.replace(/^worker:/, '')) + ' <span class="dim">' + esc(e.file) + ':' + e.line + '</span>');
            }).join('') + '</div>'
          : '<div class="mono-list dim">none</div>'));
      parts.push(section('Repeatables',
        reps.length
          ? '<div class="mono-list">' + reps.map(function (x) {
              return monoLine(esc(x.jobName) + ' <span class="dim">"' + esc(x.pattern) + '" ' + esc(x.file) + ':' + x.line + '</span>');
            }).join('') + '</div>'
          : '<div class="mono-list dim">none</div>'));
      parts.push(section('Findings',
        finds.length
          ? '<div class="mono-list">' + finds.map(function (f) {
              return monoLine('<span style="color:' + (SEV_COLOR[f.severity] || C.muted) + '">' + esc(f.id) + '</span> ' + esc(f.title));
            }).join('') + '</div>'
          : '<div class="mono-list" style="color:' + C.pass + '">✓ none</div>'));
    }

    if (n.kind === 'worker') {
      var consumed = n.name;
      var wFinds = r.findings.filter(function (f) { return (f.id.split(':')[1] || '') === consumed; });
      parts.push(section('Consumes', '<div class="mono-list">' + monoLine(esc(consumed)) + '</div>'));
      parts.push(section('Findings',
        wFinds.length
          ? '<div class="mono-list">' + wFinds.map(function (f) {
              return monoLine('<span style="color:' + (SEV_COLOR[f.severity] || C.muted) + '">' + esc(f.id) + '</span> ' + esc(f.title));
            }).join('') + '</div>'
          : '<div class="mono-list" style="color:' + C.pass + '">✓ none</div>'));
    }

    box.innerHTML =
      '<div class="card"><div class="card-head"><h2>' + esc(n.kind) + ': ' + esc(n.name) +
      (n.file ? ' <span class="finding-loc">' + esc(n.file) + ':' + (n.line || 0) + '</span>' : '') +
      '</h2><button class="btn btn-small" id="detail-close">✕ close</button></div>' +
      '<div class="detail-grid">' + parts.join('') + '</div></div>';
    box.classList.remove('hidden');
    $('detail-close').addEventListener('click', function () {
      box.classList.add('hidden');
      box.innerHTML = '';
    });
  }

  /* mermaid copy: clipboard API + textarea fallback */
  $('mermaid-copy').addEventListener('click', function () {
    var text = $('mermaid-pre').textContent;
    function done(ok) {
      var btn = $('mermaid-copy');
      btn.textContent = ok ? 'Copied ✓' : 'Copy failed';
      setTimeout(function () { btn.textContent = 'Copy mermaid'; }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { fallback(); });
    } else fallback();
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        done(ok);
      } catch (e) { done(false); }
    }
  });

  /* ================= FINDINGS ================= */

  function loadFindings() {
    var p = cache.report ? Promise.resolve(cache.report) : api('/api/report');
    p.then(function (report) {
      cache.report = report;
      hideBanner();
      renderFindings(report);
      $('findings-loading').classList.add('hidden');
      $('findings-body').classList.remove('hidden');
    }).catch(function () {
      $('findings-loading').classList.add('hidden');
      showBanner('⚠ API unreachable — is the QueueLens server running?');
    });
  }

  function renderFindings(r) {
    var chips = $('sev-chips');
    chips.innerHTML = '';
    var counts = {};
    r.findings.forEach(function (f) { counts[f.severity] = (counts[f.severity] || 0) + 1; });
    var chipDefs = [['all', 'All', r.findings.length]].concat(
      SEV_ORDER.map(function (s) { return [s, s.charAt(0).toUpperCase() + s.slice(1), counts[s] || 0]; })
    );
    chipDefs.forEach(function (def) {
      var key = def[0], label = def[1], count = def[2];
      var b = el('button', { class: 'chip' + (findingsFilter === key ? ' active' : ''), 'data-sev': key },
        label + ' (' + count + ')');
      b.addEventListener('click', function () {
        findingsFilter = key;
        renderFindings(r);
      });
      chips.appendChild(b);
    });

    var list = $('findings-list');
    list.innerHTML = '';
    var shown = r.findings.filter(function (f) { return findingsFilter === 'all' || f.severity === findingsFilter; });
    if (!shown.length) {
      list.innerHTML = '<div class="card" style="color:' + C.pass + '">✓ no findings in this bucket</div>';
      return;
    }
    shown.forEach(function (f) {
      var color = SEV_COLOR[f.severity] || C.muted;
      var card = el('div', { class: 'finding' });
      card.style.borderLeftColor = color;
      var head = el('div', { class: 'finding-head' });
      var chip = el('span', { class: 'code-chip' }, f.id);
      chip.style.color = color;
      chip.style.borderColor = color;
      head.appendChild(chip);
      head.appendChild(el('span', { class: 'finding-title' }, f.title));
      card.appendChild(head);
      card.appendChild(el('div', { class: 'finding-msg' }, f.message));
      if (f.file) card.appendChild(el('div', { class: 'finding-loc' }, f.file + ':' + (f.line || 0)));
      var fix = el('div', { class: 'finding-fix' });
      fix.innerHTML = '<b>→ Fix:</b> ' + esc(f.fix);
      card.appendChild(fix);
      list.appendChild(card);
    });
  }

  /* ================= EXPLAIN ================= */

  function queueNamesFromReport(r) {
    return r.nodes
      .filter(function (n) { return n.kind === 'queue' || n.kind === 'exchange'; })
      .map(function (n) { return n.name; })
      .sort(function (a, b) { return a < b ? -1 : a > b ? 1 : 0; });
  }

  function syncExplainSelect(r) {
    var sel = $('explain-queue');
    if (!sel || !r) return;
    var prev = sel.value;
    var names = queueNamesFromReport(r);
    sel.innerHTML = '';
    sel.appendChild(el('option', { value: '' }, '— pick a queue —'));
    names.forEach(function (name) {
      sel.appendChild(el('option', { value: name }, name));
    });
    if (prev && names.indexOf(prev) >= 0) sel.value = prev;
  }

  function renderExplainResult(result) {
    var parts = [];
    var declared = result.declaredAt
      ? '<div class="mono-list">' + monoLine(esc(result.declaredAt.file) + ':' + result.declaredAt.line) + '</div>'
      : '<div class="mono-list dim">not declared in scan (exchange-only or inferred)</div>';
    parts.push(section('Declared at', declared));
    parts.push(section('Publishers',
      result.publishers.length
        ? '<div class="mono-list">' + result.publishers.map(function (p) {
            var opt = p.options && Object.keys(p.options).length ? ' <span class="dim">' + esc(JSON.stringify(p.options)) + '</span>' : '';
            return monoLine(esc(p.file) + ':' + p.line + ' ' + esc(p.jobName || '—') + opt);
          }).join('') + '</div>'
        : '<div class="mono-list dim">none</div>'));
    parts.push(section('Consumers',
      result.consumers.length
        ? '<div class="mono-list">' + result.consumers.map(function (w) {
            return monoLine('worker ' + esc(w.worker) + ' <span class="dim">' + esc(w.file) + ':' + w.line + '</span>');
          }).join('') + '</div>'
        : '<div class="mono-list dim">none</div>'));
    parts.push(section('Repeatables',
      result.repeatables.length
        ? '<div class="mono-list">' + result.repeatables.map(function (x) {
            return monoLine(esc(x.jobName) + ' <span class="dim">"' + esc(x.pattern) + '" ' + esc(x.file) + ':' + x.line + '</span>');
          }).join('') + '</div>'
        : '<div class="mono-list dim">none</div>'));
    parts.push(section('Related findings',
      result.findings.length
        ? '<div class="mono-list">' + result.findings.map(function (f) {
            return monoLine('<span style="color:' + (SEV_COLOR[f.severity] || C.muted) + '">' + esc(f.id) + '</span> ' + esc(f.title));
          }).join('') + '</div>'
        : '<div class="mono-list" style="color:' + C.pass + '">✓ none</div>'));

    var box = $('explain-body');
    box.innerHTML =
      '<div class="card"><div class="card-head"><h2>' + esc(result.queue) +
      ' <span class="dim">' + esc(result.kind) + '</span></h2></div>' +
      '<div class="detail-grid">' + parts.join('') + '</div></div>';
    box.classList.remove('hidden');
  }

  function fetchExplain(name) {
    $('explain-loading').classList.remove('hidden');
    $('explain-body').classList.add('hidden');
    $('explain-status').textContent = 'loading…';
    return api('/api/explain/' + encodeURIComponent(name)).then(function (result) {
      hideBanner();
      renderExplainResult(result);
      $('explain-loading').classList.add('hidden');
      $('explain-status').textContent = '✓ explained "' + result.queue + '"';
    }).catch(function (err) {
      $('explain-loading').classList.add('hidden');
      $('explain-body').classList.add('hidden');
      var msg = err && err.message ? err.message : String(err);
      $('explain-status').textContent = '✗ ' + msg;
      if (msg.indexOf('404') >= 0) {
        $('explain-status').textContent = '✗ unknown queue — pick a name from the current scan';
      }
    });
  }

  function loadExplain() {
    var p = cache.report ? Promise.resolve(cache.report) : api('/api/report');
    p.then(function (report) {
      cache.report = report;
      syncExplainSelect(report);
      hideBanner();
      var name = $('explain-queue').value;
      if (name) fetchExplain(name);
      else $('explain-status').textContent = '';
    }).catch(function () {
      showBanner('⚠ API unreachable — is the QueueLens server running?');
    });
  }

  $('explain-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('explain-queue').value.trim();
    if (!name) {
      $('explain-status').textContent = 'pick a queue from the list first';
      return;
    }
    fetchExplain(name);
  });

  $('explain-queue').addEventListener('change', function () {
    var name = $('explain-queue').value.trim();
    if (name) fetchExplain(name);
    else {
      $('explain-body').classList.add('hidden');
      $('explain-body').innerHTML = '';
      $('explain-status').textContent = '';
    }
  });

  /* ================= PROBE ================= */

  $('probe-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var url = $('probe-url').value.trim();
    var out = $('probe-result');
    out.innerHTML = '<div class="skeleton" style="width:180px"></div>';
    api('/api/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ redisUrl: url || undefined })
    }).then(function (res) {
      if (res.status === 'ok' && res.queues) {
        var rows = res.queues.map(function (q) {
          return '<tr><td>' + esc(q.name) + '</td><td>' + q.waiting + '</td><td>' + q.active +
            '</td><td>' + q.completed + '</td><td>' + q.failed + '</td></tr>';
        }).join('');
        out.innerHTML =
          '<div class="banner green">✓ Redis reachable — live BullMQ counts</div>' +
          '<table class="probe-table"><thead><tr><th>queue</th><th>waiting</th><th>active</th><th>completed</th><th>failed</th></tr></thead><tbody>' +
          rows + '</tbody></table>';
      } else if (res.status === 'unreachable') {
        out.innerHTML = '<div class="banner amber">⚠ Redis not reachable — static analysis only (normal in this sandbox)' +
          (res.message ? '<br><span style="opacity:.8">' + esc(res.message) + '</span>' : '') + '</div>';
      } else {
        out.innerHTML = '<div class="banner amber">' + esc(res.message || 'probe skipped') + '</div>';
      }
    }).catch(function (err) {
      out.innerHTML = '<div class="banner red">✗ probe failed: ' + esc(err && err.message ? err.message : err) + '</div>';
    });
  });

  /* ================= DOCS ================= */

  function loadDocs() {
    api('/api/docs').then(function (res) {
      cache.docs = res;
      hideBanner();
      $('docs-content').innerHTML = res.html;
      $('docs-loading').classList.add('hidden');
      $('docs-content').classList.remove('hidden');
    }).catch(function () {
      $('docs-loading').classList.add('hidden');
      showBanner('⚠ API unreachable — is the QueueLens server running?');
    });
  }

  /* ---------- scan any project ---------- */
  function applyScannedReport(report) {
    cache.report = report;
    syncExplainSelect(report);
    // topology re-renders from the fresh report; findings must reload from /api/report
    cache.loaded.findings = false;
    cache.loaded.explain = false;
    cache.loaded.topology = true;
    hideBanner();
    renderStats(report);
    renderGraph(report);
    $('mermaid-pre').textContent = report.mermaid;
    $('topo-loading').classList.add('hidden');
    $('topo-stats').classList.remove('hidden');
    $('topo-card').classList.remove('hidden');
    $('topo-mermaid').classList.remove('hidden');
    // if the findings tab is already rendered, refresh it in place
    if (cache.loaded.findings === false && document.querySelector('#view-findings.active')) {
      loadFindings();
      cache.loaded.findings = true;
    }
    loadHistory(); // refresh the Recent scans card with this scan
  }

  function scanProject(path) {
    var btn = $('scan-btn');
    var status = $('scan-status');
    btn.disabled = true;
    status.textContent = 'scanning…';
    api('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(path ? { path: path } : {})
    }).then(function (report) {
      applyScannedReport(report);
      status.textContent = '✓ scanned ' + report.meta.dir + ' — ' + report.nodes.length + ' nodes · ' + report.findings.length + ' finding(s)';
    }).catch(function (err) {
      status.textContent = '✗ ' + (err && err.message ? err.message : 'scan failed');
    }).finally(function () {
      btn.disabled = false;
    });
  }

  function scanDemo() {
    $('scan-path').value = '';
    var btn = $('scan-btn');
    var status = $('scan-status');
    btn.disabled = true;
    status.textContent = 'restoring demo fixture…';
    api('/api/scan/reset', { method: 'POST' }).then(function (report) {
      applyScannedReport(report);
      status.textContent = '✓ demo fixture restored — ' + report.nodes.length + ' nodes · ' + report.findings.length + ' finding(s)';
    }).catch(function (err) {
      status.textContent = '✗ ' + (err && err.message ? err.message : 'reset failed');
    }).finally(function () {
      btn.disabled = false;
    });
  }

  $('scan-form').addEventListener('submit', function (e) {
    e.preventDefault();
    scanProject($('scan-path').value.trim());
  });
  $('scan-demo').addEventListener('click', scanDemo);

  /* ---------- pro: export + scan history ---------- */

  function injectExportRow() {
    var card = $('scan-card');
    if (!card || $('export-row')) return;
    var row = el('div', { class: 'export-row', id: 'export-row' });
    var mk = function (format, label) {
      var b = el('button', { class: 'btn btn-small', type: 'button' }, label);
      b.addEventListener('click', function () {
        var old = b.textContent;
        b.disabled = true;
        b.textContent = '…';
        fetch('/api/export?format=' + format + '&XTransformPort=' + window.XT_PORT)
          .then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.blob();
          })
          .then(function (blob) {
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = format === 'md' ? 'queuelens-report.md' : 'queuelens-report.json';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
            b.textContent = '✓ downloaded';
          })
          .catch(function () {
            showBanner('⚠ export failed — is the QueueLens server running?');
            b.textContent = '✗ failed';
          })
          .finally(function () {
            setTimeout(function () { b.textContent = old; b.disabled = false; }, 1500);
          });
      });
      return b;
    };
    row.appendChild(mk('json', '⬇ JSON'));
    row.appendChild(mk('md', '⬇ MD'));
    row.appendChild(el('span', { class: 'hint' }, 'download the current report'));
    card.appendChild(row);
  }

  function injectHistoryCard() {
    var scanCard = $('scan-card');
    if (!scanCard || $('history-card')) return;
    var card = el('div', { class: 'card', id: 'history-card' });
    card.appendChild(el('h2', null, 'Recent scans'));
    card.appendChild(el('p', { class: 'hint' }, 'The last scans across every target — click one to reopen its full topology + findings.'));
    var list = el('div', { class: 'history-list', id: 'history-list' });
    list.appendChild(el('div', { class: 'hint' }, 'loading…'));
    card.appendChild(list);
    scanCard.insertAdjacentElement('afterend', card);
  }

  function renderHistory() {
    var list = $('history-list');
    if (!list) return;
    var entries = cache.history || [];
    if (!entries.length) {
      list.innerHTML = '';
      list.appendChild(el('div', { class: 'hint' }, 'no scans recorded yet'));
      return;
    }
    list.innerHTML = '';
    entries.forEach(function (e) {
      var t = String(e.at || '').replace('T', ' ').slice(0, 19);
      var btn = el('button', { class: 'history-item', type: 'button' });
      btn.appendChild(el('span', { class: 'history-target' }, e.target));
      btn.appendChild(el('span', { class: 'history-meta' }, t + ' · ' + e.summary));
      btn.addEventListener('click', function () {
        applyScannedReport(e.report);
        var status = $('scan-status');
        if (status) status.textContent = '✓ restored scan #' + e.id + ' — ' + e.target;
      });
      list.appendChild(btn);
    });
  }

  function loadHistory() {
    api('/api/history').then(function (data) {
      cache.history = data.entries || [];
      renderHistory();
    }).catch(function () {
      /* history is a pro feature — never break the topology view over it */
    });
  }

  /* ---------- boot ---------- */
  injectExportRow();
  injectHistoryCard();
  loadHistory();
  activate('topology');
})();
