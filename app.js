/* FlakyLens UI. All analysis lives in core.js; this file only wires the
   page, renders results, and keeps run history in localStorage. */
(function () {
  'use strict';
  var C = window.FlakyLensCore;
  var STORAGE_KEY = 'flakylens.runs.v1';
  var MAX_RUNS = 20;

  var state = { runs: [], analysis: null, sortKey: 'score', sortDir: -1, expanded: null };

  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function setStatus(msg, isError) {
    var s = el('statusLine');
    s.textContent = msg;
    s.className = 'status' + (isError ? ' error' : '');
  }

  function persist() {
    try {
      var trimmed = state.runs.slice(-MAX_RUNS);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    } catch (e) { /* storage full or blocked: analysis still works */ }
  }
  function restore() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      var runs = JSON.parse(raw);
      if (Array.isArray(runs) && runs.length && runs[0].tests) {
        state.runs = runs;
        return true;
      }
    } catch (e) { /* corrupted history is ignored, never fatal */ }
    return false;
  }

  function addRuns(newRuns, sourceLabel) {
    state.runs = state.runs.concat(newRuns).slice(-MAX_RUNS);
    persist();
    render();
    var a = state.analysis;
    setStatus('Loaded ' + newRuns.length + ' run(s) from ' + sourceLabel + '. ' +
      a.summary.runs + ' run(s), ' + a.summary.tests + ' tests: ' +
      a.summary.flaky + ' flaky, ' + a.summary.realFailures + ' real failures, ' +
      a.summary.quarantine + ' quarantine candidate(s).');
  }

  function loadText(text, label) {
    try {
      addRuns(C.parseReport(text, label), label);
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  function loadFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    var pending = list.length, collected = [], errors = [];
    list.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function () {
        try { collected = collected.concat(C.parseReport(String(reader.result), file.name)); }
        catch (e) { errors.push(file.name + ': ' + e.message); }
        if (--pending === 0) finish();
      };
      reader.onerror = function () {
        errors.push(file.name + ': could not be read.');
        if (--pending === 0) finish();
      };
      reader.readAsText(file);
    });
    function finish() {
      if (collected.length) addRuns(collected, list.length + ' file(s)');
      if (errors.length) setStatus(errors.join(' '), true);
    }
  }

  function statCard(num, label, cls) {
    return '<div class="stat ' + (cls || '') + '"><div class="num">' + esc(num) +
      '</div><div class="lbl">' + esc(label) + '</div></div>';
  }

  function renderTrend(a) {
    var w = 960, h = 150, pad = 34;
    var pts = a.trends.map(function (tr, i) {
      var x = a.trends.length === 1 ? w / 2 : pad + (i * (w - pad * 2)) / (a.trends.length - 1);
      var rate = tr.passRate == null ? 0 : tr.passRate;
      var y = h - 24 - rate * (h - 48);
      return { x: x, y: y, rate: rate, tr: tr };
    });
    var path = pts.map(function (p, i) { return (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1); }).join(' ');
    var svg = '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Pass rate per run">';
    [0, 0.5, 1].forEach(function (g) {
      var y = h - 24 - g * (h - 48);
      svg += '<line x1="' + pad + '" y1="' + y + '" x2="' + (w - pad) + '" y2="' + y + '" stroke="#2a3342"/>' +
        '<text x="2" y="' + (y + 4) + '" fill="#9aa7b4" font-size="12">' + Math.round(g * 100) + '%</text>';
    });
    if (pts.length > 1) svg += '<path d="' + path + '" fill="none" stroke="#58a6ff" stroke-width="2.5"/>';
    pts.forEach(function (p) {
      svg += '<circle cx="' + p.x + '" cy="' + p.y + '" r="5" fill="#f0b429"/>' +
        '<text x="' + p.x + '" y="' + (h - 6) + '" fill="#9aa7b4" font-size="12" text-anchor="middle">' +
        esc(p.tr.label) + '</text>';
    });
    svg += '</svg>';
    el('trendChart').innerHTML = svg;
    el('runStrip').innerHTML = a.trends.map(function (tr) {
      return '<span class="runchip"><b>' + esc(tr.label) + '</b> ' +
        (tr.passRate == null ? 'n/a' : Math.round(tr.passRate * 100) + '% pass') +
        ' · ' + tr.counts.flaky + ' flaky · ' + tr.counts.fail + ' failed</span>';
    }).join('');
  }

  function visibleTests(a) {
    var q = (el('searchBox').value || '').toLowerCase();
    var cls = el('classFilter').value || '';
    var cause = el('causeFilter').value || '';
    var rows = a.tests.filter(function (t) {
      if (cls && t.classification !== cls) return false;
      if (cause && (!t.cause || t.cause.id !== cause)) return false;
      if (q && (t.title + ' ' + t.file).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    var key = state.sortKey, dir = state.sortDir;
    rows.sort(function (x, y) {
      var xv = x[key], yv = y[key];
      if (typeof xv === 'string') return dir * xv.localeCompare(yv);
      return dir * ((xv || 0) - (yv || 0));
    });
    return rows;
  }

  function dots(t) {
    return t.history.map(function (h) {
      return '<span class="dot ' + h.outcome + '" title="' + esc(h.label + ': ' + h.outcome) + '"></span>';
    }).join('');
  }

  function detailRow(t) {
    var html = '<tr class="detail"><td colspan="7">';
    html += '<div class="timeline">' + t.history.map(function (h) {
      return '<span class="runchip"><b>' + esc(h.label) + '</b> ' + esc(h.outcome) +
        ' · ' + C.fmtMs(h.durationMs) + (h.retries ? ' · ' + h.retries + ' retr' + (h.retries === 1 ? 'y' : 'ies') : '') + '</span>';
    }).join(' ') + '</div>';
    if (t.cause) {
      html += '<p><b>Likely cause:</b> ' + esc(t.cause.label) + ' (' + esc(t.cause.confidence) +
        ' confidence)<br><span class="fix">' + esc(t.cause.fix) + '</span></p>';
    }
    var firstError = t.history.filter(function (h) { return h.error; })[0];
    if (firstError) html += '<pre>' + esc(firstError.error.split('\n').slice(0, 8).join('\n')) + '</pre>';
    html += '<p class="muted">p50 ' + C.fmtMs(t.p50Ms) + ' · p95 ' + C.fmtMs(t.p95Ms) +
      ' · max ' + C.fmtMs(t.maxMs) + ' · project ' + esc(t.project) + '</p>';
    return html + '</td></tr>';
  }

  function renderTable(a) {
    var rows = visibleTests(a);
    if (!rows.length) {
      el('testBody').innerHTML = '<tr><td colspan="7" class="muted">No tests match those filters.</td></tr>';
      return;
    }
    el('testBody').innerHTML = rows.map(function (t) {
      var scoreCls = t.score >= 40 ? 'hot' : t.score >= 15 ? 'warm' : 'cool';
      var html = '<tr class="testrow" data-key="' + esc(t.key) + '">' +
        '<td><span class="score ' + scoreCls + '">' + t.score + '</span></td>' +
        '<td><div class="title">' + esc(t.title) + '</div><div class="file">' + esc(t.file) + '</div></td>' +
        '<td>' + (t.passRate == null ? 'n/a' : Math.round(t.passRate * 100) + '%') +
          '<div class="file">' + t.executed + ' runs</div></td>' +
        '<td><span class="pill ' + t.classification + '">' + esc(t.classification.replace('-', ' ')) + '</span>' +
          (t.quarantine ? '<span class="pill quarantine">quarantine</span>' : '') + '</td>' +
        '<td>' + (t.cause ? esc(t.cause.label) : '<span class="muted">none seen</span>') + '</td>' +
        '<td>' + C.fmtMs(t.p95Ms) + '</td>' +
        '<td><span class="dots">' + dots(t) + '</span></td></tr>';
      if (state.expanded === t.key) html += detailRow(t);
      return html;
    }).join('');
    Array.prototype.forEach.call(el('testBody').querySelectorAll('tr.testrow'), function (row) {
      row.addEventListener('click', function () {
        var key = row.getAttribute('data-key');
        state.expanded = state.expanded === key ? null : key;
        renderTable(state.analysis);
      });
    });
  }

  function renderSlow(a) {
    var max = a.summary.slowest.length ? a.summary.slowest[0].p95Ms : 0;
    el('slowList').innerHTML = a.summary.slowest.map(function (t) {
      var pct = max ? Math.max(2, Math.round((t.p95Ms / max) * 100)) : 0;
      return '<div class="slowrow"><div><span class="title">' + esc(t.title) + '</span>' +
        '<div class="file">' + esc(t.file) + '</div></div>' +
        '<div>p50 ' + C.fmtMs(t.p50Ms) + ' · <b>p95 ' + C.fmtMs(t.p95Ms) + '</b> · max ' + C.fmtMs(t.maxMs) + '</div>' +
        '<div class="slowbar"><i style="width:' + pct + '%"></i></div></div>';
    }).join('');
  }

  function render() {
    if (!state.runs.length) {
      ['dashboardCard', 'tableCard', 'slowCard', 'exportCard'].forEach(function (id) {
        el(id).className = 'card hidden';
      });
      state.analysis = null;
      return;
    }
    var a = C.analyze(state.runs);
    state.analysis = a;
    ['dashboardCard', 'tableCard', 'slowCard', 'exportCard'].forEach(function (id) {
      el(id).className = 'card';
    });
    var s = a.summary;
    el('statCards').innerHTML =
      statCard(s.runs, 'runs loaded') +
      statCard(s.tests, 'distinct tests') +
      statCard(s.flaky, 'flaky tests', s.flaky ? 'warn' : 'good') +
      statCard(s.realFailures, 'real failures', s.realFailures ? 'bad' : 'good') +
      statCard(s.overallPassRate == null ? 'n/a' : Math.round(s.overallPassRate * 100) + '%', 'overall pass rate') +
      statCard(s.quarantine, 'quarantine candidates', s.quarantine ? 'warn' : 'good');
    renderTrend(a);
    renderTable(a);
    renderSlow(a);
  }

  function download(name, text, type) {
    var blob = new Blob([text], { type: type || 'text/plain' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 500);
  }

  function init() {
    var causeSel = el('causeFilter');
    C.CAUSES.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c.id; opt.textContent = c.label;
      causeSel.appendChild(opt);
    });

    var drop = el('dropZone'), input = el('fileInput');
    drop.addEventListener('click', function () { input.click(); });
    drop.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.className = 'drop over'; });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.className = 'drop'; });
    });
    drop.addEventListener('drop', function (e) {
      loadFiles(e.dataTransfer && e.dataTransfer.files);
    });
    input.addEventListener('change', function () { loadFiles(input.files); input.value = ''; });

    el('analyzePaste').addEventListener('click', function () {
      var text = el('pasteBox').value;
      if (!text.trim()) { setStatus('Paste a Playwright JSON report first, or load the demo.', true); return; }
      loadText(text, 'pasted report');
    });
    el('demoBtn').addEventListener('click', function () {
      state.runs = [];
      var runs = C.sampleReports().map(function (r, i) {
        return C.parseReport(JSON.stringify(r), 'demo run ' + (i + 1))[0];
      });
      addRuns(runs, 'the built-in demo suite');
    });
    el('downloadSample').addEventListener('click', function () {
      download('flakylens-sample-reports.json', JSON.stringify(C.sampleReports(), null, 2), 'application/json');
    });
    el('clearBtn').addEventListener('click', function () {
      state.runs = []; state.expanded = null;
      try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) {}
      el('pasteBox').value = '';
      render();
      setStatus('Cleared. No reports loaded. Try the demo to see the full report in ten seconds.');
    });

    ['searchBox', 'classFilter', 'causeFilter'].forEach(function (id) {
      el(id).addEventListener('input', function () { if (state.analysis) renderTable(state.analysis); });
      el(id).addEventListener('change', function () { if (state.analysis) renderTable(state.analysis); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('th[data-sort]'), function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-sort');
        if (state.sortKey === key) state.sortDir = -state.sortDir;
        else { state.sortKey = key; state.sortDir = key === 'title' || key === 'classification' ? 1 : -1; }
        if (state.analysis) renderTable(state.analysis);
      });
    });

    el('copyMd').addEventListener('click', function () {
      if (!state.analysis) return;
      var md = C.markdownReport(state.analysis, { includeStacks: el('includeStacks').checked });
      function done() { el('exportStatus').textContent = 'Markdown report copied. Paste it into a GitHub issue or a Slack thread.'; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(md).then(done, function () {
          el('exportStatus').textContent = 'Copy was blocked by the browser. Use Download .md instead.';
        });
      } else {
        el('exportStatus').textContent = 'Clipboard is not available here. Use Download .md instead.';
      }
    });
    el('downloadMd').addEventListener('click', function () {
      if (!state.analysis) return;
      download('flakylens-report.md',
        C.markdownReport(state.analysis, { includeStacks: el('includeStacks').checked }), 'text/markdown');
      el('exportStatus').textContent = 'Downloaded flakylens-report.md.';
    });
    el('downloadJson').addEventListener('click', function () {
      if (!state.analysis) return;
      download('flakylens-analysis.json', JSON.stringify(state.analysis, null, 2), 'application/json');
      el('exportStatus').textContent = 'Downloaded flakylens-analysis.json.';
    });

    if (restore()) {
      render();
      setStatus('Restored ' + state.runs.length + ' run(s) from this browser\'s history. Drop more reports to extend it, or Clear to start over.');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
