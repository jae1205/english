'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = require('./app');
const progress = require('./api/progress');
const { createSessionCookie } = require('./api/_auth');
const words = require('./TOEIC650-vocabulary.json').words;
const cloudHtml = fs.readFileSync('./study/index.html', 'utf8');
const script = cloudHtml.match(/<script>\s*([^]*?)<\/script>/)[1];
const vocabulary = cloudHtml.match(/<script id="vocabulary" type="application\/json">([^]*?)<\/script>/)[1];
assert.doesNotMatch(cloudHtml.split('<main id="app"')[0], /id="(?:banner|sync-status|record-notices)"/);
assert.doesNotMatch(script, /학습 기록 확인 중|클라우드에 저장 중/);
const storageKey = 'toeic650.study.v2';
let redisValue = null;
let storageUnavailable = false;

async function request(options = {}, cookie = '') {
  const res = {
    statusCode: 200, setHeader() {},
    end(body) { this.body = JSON.parse(body); }
  };
  await progress({
    method: options.method ?? 'GET',
    headers: { cookie, 'content-type': options.headers?.['Content-Type'] },
    body: options.body
  }, res);
  return { status: res.statusCode, ok: res.statusCode === 200, json: async () => res.body };
}

function mount(cookie, initial) {
  const storage = new Map(initial ? [[storageKey, JSON.stringify(initial)]] : []);
  const status = { hidden: true, innerHTML: '' };
  const handlers = {};
  const main = {
    innerHTML: '',
    querySelector(key) {
      return key === '#record-notices' && this.innerHTML.includes('id="record-notices"') ? status : null;
    },
    addEventListener: (name, handler) => { handlers[name] = handler; }
  };
  const nav = { addEventListener: (_, handler) => { handlers.nav = handler; } };
  const nodes = {
    '#app': main, '#vocabulary': { textContent: vocabulary }, nav
  };
  vm.runInNewContext(script, {
    document: {
      documentElement: { hasAttribute: name => name === 'data-progress-sync' },
      querySelector: key => nodes[key],
      querySelectorAll: () => [],
      addEventListener() {}
    },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, data) => storage.set(key, data) },
    fetch: (url, options) => {
      assert.equal(url, '/api/progress');
      return request(options, cookie);
    },
    window: { scrollTo() {}, addEventListener: (name, handler) => { handlers[name] = handler; } },
    setInterval() {}
  });
  return {
    main, status,
    action: (name, id) => handlers.click({ target: { closest: () => ({ dataset: { do: name, index: id } }) } }),
    tab: view => handlers.nav({ target: { closest: () => ({ dataset: { view } }) } }),
    focus: () => handlers.focus(),
    cached: () => JSON.parse(storage.get(storageKey))
  };
}

const turn = () => new Promise(resolve => setImmediate(resolve));

async function run() {
  process.env.APP_PASSWORD = 'local-test-password';
  process.env.APP_AUTH_SECRET = 'local-test-secret';
  const cookie = createSessionCookie().split(';')[0];
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  assert.equal((await request()).status, 401);
  assert.equal((await request({}, cookie)).status, 503);

  process.env.UPSTASH_REDIS_REST_URL = 'https://test.invalid';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'local-test-token';
  global.fetch = async (_, options) => {
    if (storageUnavailable) return { ok: false };
    const command = JSON.parse(options.body);
    let result;
    if (command[0] === 'GET') result = redisValue;
    else {
      assert.equal(command[0], 'EVAL');
      const version = redisValue ? JSON.parse(redisValue).version : 0;
      if (version === Number(command[4])) {
        redisValue = command[5];
        result = [1];
      } else result = [0, redisValue ?? ''];
    }
    return { ok: true, json: async () => ({ result }) };
  };

  let old = core.freshState();
  const priorDay = new Date('2026-12-01T04:00:00Z');
  old.draft = core.createDraft('immediate', core.idsBetween(301, 320), core.dateAt(priorDay));
  old = core.completeAttempt(old, words, priorDay);
  old.marked = [15];
  old.draft = core.createDraft('immediate', core.idsBetween(321, 340), core.dateAt(priorDay));
  old.draft.answers[321] = '저장 중인 답';
  const desktop = mount(cookie, old);
  await turn();
  assert.doesNotMatch(desktop.main.innerHTML, /클라우드 저장 완료|id="record-notices"/);
  desktop.tab('export');
  assert.match(desktop.status.innerHTML, /클라우드 저장 완료/);
  assert.equal(JSON.parse(redisValue).version, 1);
  desktop.tab('flash-pick');
  desktop.action('pick-flashcards', '301');
  desktop.action('flash-complete');
  await turn();
  assert.equal(JSON.parse(redisValue).state.cardSets[301].position, 1);

  const phone = mount(cookie);
  await turn();
  assert.equal(phone.cached().attempts.length, 1);
  assert.equal(phone.cached().draft.answers[321], '저장 중인 답');
  assert.deepEqual(phone.cached().marked, [15]);
  phone.tab('flash-pick');
  phone.action('pick-flashcards', '301');
  assert.match(phone.main.innerHTML, /data-flash-id="302"/);
  assert.match(phone.main.innerHTML, /암기 완료 1 \/ 20개/);

  phone.action('flash-complete');
  await turn();
  await desktop.focus();
  assert.match(desktop.main.innerHTML, /data-flash-id="303"/);
  assert.match(desktop.main.innerHTML, /암기 완료 2 \/ 20개/);

  phone.action('flash-complete');
  await turn();
  desktop.action('flash-first');
  await turn();
  assert.doesNotMatch(desktop.main.innerHTML, /두 기록을 보존|id="record-notices"/);
  desktop.tab('export');
  assert.match(desktop.status.innerHTML, /두 기록을 보존/);
  assert.match(desktop.status.innerHTML, /sync-use-cloud/);
  assert.match(desktop.status.innerHTML, /sync-use-device/);
  assert.equal(desktop.cached().cardSets[301].position, 0);
  assert.equal(JSON.parse(redisValue).state.cardSets[301].position, 3);

  storageUnavailable = true;
  phone.action('flash-complete');
  await turn();
  phone.tab('export');
  assert.equal(phone.status.hidden, true);
  assert.equal(phone.status.innerHTML, '');
  assert.equal(phone.cached().cloudSync.pending, true);
  assert.equal(phone.cached().cardSets[301].position, 4);
  storageUnavailable = false;
  await phone.focus();
  assert.match(phone.status.innerHTML, /클라우드 저장 완료/);
  assert.equal(JSON.parse(redisValue).state.cardSets[301].position, 4);
  assert.equal(phone.cached().cloudSync.pending, false);
  console.log('PASS: cloud authorization, local record upload, two-device resume, and safe concurrent writes.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
