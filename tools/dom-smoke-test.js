/* DOM smoke test: runs app.js against a minimal DOM stub in Node and
   drives the demo flow, a filter, the failure path and clear end to end.
   Run: node tools/dom-smoke-test.js  (exits non-zero on any failure) */
'use strict';
var fs = require('fs');
var path = require('path');
var C = require('../core.js');

var passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}

function makeEl(id) {
  var el = {
    id: id, style: {}, textContent: '', innerHTML: '', value: '', className: '',
    checked: false, children: [], _handlers: {}, _attrs: {},
    classList: { add: function () {}, remove: function () {} },
    addEventListener: function (ev, fn) { (el._handlers[ev] = el._handlers[ev] || []).push(fn); },
    click: function () { (el._handlers.click || []).forEach(function (fn) { fn({ preventDefault: function () {}, target: el }); }); },
    querySelectorAll: function () { return []; },
    appendChild: function (child) { el.children.push(child); },
    remove: function () {},
    getAttribute: function (k) { return el._attrs[k]; },
    setAttribute: function (k, v) { el._attrs[k] = v; }
  };
  return el;
}

var elements = {};
function getEl(id) {
  if (!elements[id]) elements[id] = makeEl(id);
  return elements[id];
}

var storage = {};
var stubWindow = {
  FlakyLensCore: C,
  localStorage: {
    getItem: function (k) { return k in storage ? storage[k] : null; },
    setItem: function (k, v) { storage[k] = String(v); },
    removeItem: function (k) { delete storage[k]; }
  }
};
global.window = stubWindow;
global.document = {
  readyState: 'complete',
  getElementById: getEl,
  createElement: function () { return makeEl(''); },
  querySelectorAll: function () { return []; },
  addEventListener: function () {},
  body: makeEl('body')
};
global.FileReader = function () {};
global.Blob = function () {};
global.URL = { createObjectURL: function () { return 'blob:x'; }, revokeObjectURL: function () {} };

eval(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'));

/* Demo flow end to end. */
getEl('demoBtn').click();
check('demo: status reports 4 flaky', getEl('statusLine').textContent.indexOf('4 flaky') !== -1,
  getEl('statusLine').textContent);
check('demo: dashboard visible', getEl('dashboardCard').className === 'card');
check('demo: stat cards rendered', getEl('statCards').innerHTML.indexOf('quarantine candidates') !== -1);
check('demo: trend chart rendered', getEl('trendChart').innerHTML.indexOf('<svg') !== -1);
check('demo: table lists checkout flake', getEl('testBody').innerHTML.indexOf('checkout with card payment') !== -1);
check('demo: quarantine pill shown', getEl('testBody').innerHTML.indexOf('quarantine') !== -1);
check('demo: slowest list rendered', getEl('slowList').innerHTML.indexOf('settings save') !== -1);
check('demo: history persisted to localStorage', !!storage['flakylens.runs.v1']);

/* Filter narrows the table. */
getEl('classFilter').value = 'real-failure';
(getEl('classFilter')._handlers.change || []).forEach(function (fn) { fn(); });
check('filter: only real failure remains',
  getEl('testBody').innerHTML.indexOf('admin dashboard') !== -1 &&
  getEl('testBody').innerHTML.indexOf('checkout with card') === -1);
getEl('classFilter').value = '';
(getEl('classFilter')._handlers.change || []).forEach(function (fn) { fn(); });

/* Failure path: garbage paste gives a clear error, keeps prior data. */
getEl('pasteBox').value = '<testsuites></testsuites>';
getEl('analyzePaste').click();
check('failure: JUnit paste explains JSON reporter',
  getEl('statusLine').textContent.indexOf('JSON reporter') !== -1, getEl('statusLine').textContent);
check('failure: error styling applied', getEl('statusLine').className.indexOf('error') !== -1);
check('failure: previous analysis still on screen', getEl('dashboardCard').className === 'card');

/* Clear resets everything. */
getEl('clearBtn').click();
check('clear: dashboard hidden', getEl('dashboardCard').className === 'card hidden');
check('clear: history removed', !storage['flakylens.runs.v1']);

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
