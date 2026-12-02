const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = require('./app.js');
const deck = require('./TOEIC650-vocabulary.json');
const { words } = deck;

assert.equal(words.length, 1200);
assert.equal(new Set(words.map(w => w.word.toLowerCase().replace(/[^a-z0-9]/g, ''))).size, 1200);
assert.deepEqual(words.map(w => w.id), core.idsBetween(1, 1200));
assert.equal(words[98].word, 'reservation');
assert.equal(words[200].word, 'delegate');
assert.equal(words[299].word, 'surplus');
const dailyParts = [['동사', 20], ['명사', 20], ['형용사', 15], ['부사', 5], ['동사', 20], ['명사', 20]]
  .flatMap(([part, count]) => Array(count).fill(part));
for (let first = 300; first < words.length; first += 100) {
  assert.deepEqual(words.slice(first, first + 100).map(word => word.partOfSpeech[0]), dailyParts);
}
assert.equal(core.dateAt(new Date('2026-12-01T15:00:00.000Z')), '2026-12-02');
assert.equal(core.grade(' 참 여 하 다! ', words[0]), 'correct');
assert.equal(core.grade('참여하다, 엉뚱하다', words[0]), 'correct');
for (const word of words) {
  for (const meaning of word.meanings) assert.equal(core.grade(meaning, word), 'correct', word.word + ': ' + meaning);
}
const sampleWord = { meanings: ['비밀번호', '암호'] };
assert.equal(core.grade('보안 번호；암호', sampleWord), 'correct');
assert.equal(core.grade('제외하고', { meanings: ['~을 제외하고'] }), 'correct');
assert.equal(core.grade('비밀번호를 공유하다', sampleWord), 'wrong');
assert.equal(core.grade('모 른 다', words[0]), 'wrong');
assert.equal(core.grade('?', words[0]), 'blank');
assert.equal(core.grade('가입하다', words[0]), 'wrong');

let state = core.freshState();
const reload = () => { state = core.verifyState(JSON.parse(JSON.stringify(state))); };
function submit(kind, ids, now, leaveGaps = false) {
  const date = core.dateAt(now);
  state.draft = core.createDraft(kind, ids, date);
  for (const id of ids) {
    if (leaveGaps && id === 3) continue;
    state.draft.answers[id] = leaveGaps && id === 2 ? '알 수 없는 답' : words[id - 1].meanings[0];
  }
  state.draft.page = Math.ceil(ids.length / 20) - 1;
  reload();
  state = core.completeAttempt(state, words, now);
  reload();
  return state.attempts.at(-1);
}

for (let day = 4; day <= 12; day++) {
  const now = new Date(Date.UTC(2026, 11, day - 3, 4));
  const date = core.dateAt(now);
  const prior = (day - 1) * 100;
  const requireReview = core.todayPlan(state, date);
  assert.equal(requireReview.day, day);
  assert.equal(requireReview.before, prior);
  assert.equal(requireReview.learned, prior);
  assert.equal(requireReview.due, false);
  for (let offset = 0; offset < prior; offset += 100) {
    const plan = core.todayPlan(state, date);
    assert.equal(plan.due, false);
    assert.equal(plan.reviewed, offset);
    assert.deepEqual(plan.nextReview, core.idsBetween(offset + 1, offset + 100));
    const firstReview = day === 4 && offset === 0;
    const review = submit('cumulative', plan.nextReview, now, firstReview);
    assert.equal(review.items.filter(item => item.retention).length, 100);
    if (firstReview) {
      state.marked = [1];
      assert.deepEqual(core.points(review.items), { correct: 98, wrong: 1, blank: 1, total: 100 });
      assert.deepEqual(core.knowledge(state).weak, [1, 2, 3]);
      submit('weak', [1, 2, 3], now);
      assert.deepEqual(core.knowledge(state).weak, [1]);
      state.marked = [];
    }
  }
  assert.deepEqual(core.todayPlan(state, date).nextReview, []);
  for (let set = 0; set < 5; set++) {
    const next = core.todayPlan(state, date);
    assert.equal(next.before, prior);
    assert.equal(next.today, set * 20);
    assert.equal(next.due, true);
    assert.equal(next.done, false);
    const fresh = submit('immediate', core.idsBetween(next.learned + 1, next.learned + 20), now);
    assert.equal(fresh.items.some(item => item.retention), false);
    assert.deepEqual([...fresh.order].sort((a, b) => a - b), fresh.items.map(item => item.id));
  }
  assert.equal(core.todayPlan(state, date).done, day === 12);
  assert.equal(core.todayPlan(state, date).recommended, day < 12 ? day * 100 + 1 : undefined);
}

const log = core.dailyLog(state.attempts);
assert.equal(log.length, 9);
assert.equal(log.at(-1)[1].immediate.length, 100);
assert.equal(log.at(-1)[1].cumulative.length, 300);
assert.equal(log[0][1].cumulative.length, 1100);
assert.equal(core.knowledge(state).learned, 1200);
assert.deepEqual(core.todayPlan(state, '2026-12-19').nextReview, core.idsBetween(1, 100));
assert.throws(() => core.verifyState({ ...state, draft: core.createDraft('cumulative', [101, 103], '2026-12-20') }));
assert.throws(() => core.verifyState({ ...state, draft: core.createDraft('cumulative', [2], '2026-12-20') }));
assert.throws(() => core.verifyState({ ...state, draft: { ...core.createDraft('weak', [1], '2026-12-20'), answers: { bad: 'answer' } } }));
const sheetIds = core.idsBetween(301, 320);
const unshuffledDraft = { kind: 'immediate', ids: sheetIds, started: '2026-12-20', page: 0, answers: {} };
assert.deepEqual(core.verifyState({ ...state, draft: unshuffledDraft }).draft, unshuffledDraft);
assert.throws(() => core.verifyState({ ...state, draft: { ...unshuffledDraft, order: Array(20).fill(301) } }));

const migrationTime = new Date('2026-12-01T04:00:00.000Z');
const migrationDate = core.dateAt(migrationTime);
state = core.freshState();
state.draft = {
  ...core.createDraft('cumulative', core.idsBetween(1, 300), migrationDate),
  page: 10,
  answers: { 1: words[0].meanings[0], 101: words[100].meanings[0], 201: words[200].meanings[0] }
};
reload();
assert.equal(state.draft.page, 0);
for (let first = 1; first <= 201; first += 100) {
  assert.equal(state.draft.answers[first], words[first - 1].meanings[0]);
  assert.deepEqual(core.draftQuestions(state.draft), core.idsBetween(first, first + 99));
  state = core.completeAttempt(state, words, migrationTime);
  reload();
  assert.equal(core.points(state.attempts.at(-1).items).correct, 1);
}
assert.equal(state.draft, null);
assert.equal(core.todayPlan(state, migrationDate).due, true);
state.attempts = [{ ...state.attempts[0], items: state.attempts.flatMap(a => a.items) }];
reload();
assert.equal(core.todayPlan(state, migrationDate).due, true);
assert.equal(core.todayPlan(state, migrationDate).reviewed, 300);

submit('immediate', core.idsBetween(301, 320), migrationTime);
const followingDay = new Date('2026-12-02T04:00:00.000Z');
const followingDate = core.dateAt(followingDay);
for (let offset = 0; offset < 300; offset += 100) {
  submit('cumulative', core.idsBetween(offset + 1, offset + 100), followingDay);
}
assert.equal(core.todayPlan(state, followingDate).due, false);
assert.deepEqual(core.todayPlan(state, followingDate).nextReview, core.idsBetween(301, 320));
submit('cumulative', core.idsBetween(301, 320), followingDay);
assert.equal(core.todayPlan(state, followingDate).due, true);

submit('immediate', core.idsBetween(1181, 1200), followingDay);
submit('immediate', core.idsBetween(361, 380), followingDay);
submit('immediate', core.idsBetween(1181, 1200), followingDay);
const progress = core.knowledge(state);
assert.equal(progress.learned, 360);
assert.equal(progress.learnedIds.has(341), false);
assert.equal(progress.learnedIds.has(1181), true);
assert.equal(core.todayPlan(state, followingDate).recommended, 321);
assert.equal(core.dailyLog(state.attempts)[0][1].newWords, 40);
const thirdDay = new Date('2026-12-03T04:00:00.000Z');
const thirdPlan = core.todayPlan(state, core.dateAt(thirdDay));
assert.deepEqual(thirdPlan.batches.at(-1).ids,
  [...core.idsBetween(301, 320), ...core.idsBetween(361, 380), ...core.idsBetween(1181, 1200)]);
submit('cumulative', thirdPlan.batches.at(-1).ids, thirdDay);

const legacyProgress = {
  ...state, schemaVersion: 1, marked: [1, 300, 301, 1181],
  draft: { ...core.createDraft('weak', [1, 301], followingDate), answers: { 1: '기존 답', 301: '새 단어의 이전 답' } },
  paused: {
    'immediate:301': unshuffledDraft,
    cumulative: { ...core.createDraft('cumulative', core.idsBetween(201, 320), followingDate),
      answers: { 201: '복습 답', 301: '교체 전 단어의 답' } }
  }
};
const migrated = core.verifyState(legacyProgress);
assert.equal(core.todayPlan(migrated, followingDate).recommended, 301);
assert.equal(core.todayPlan(migrated, followingDate).reviewed, 300);
assert.deepEqual(migrated.marked, [1, 300]);
assert.deepEqual(migrated.draft.ids, [1]);
assert.deepEqual(migrated.draft.answers, { 1: '기존 답' });
assert.deepEqual(Object.keys(migrated.paused), ['cumulative']);
assert.deepEqual(migrated.paused.cumulative.ids, core.idsBetween(201, 300));
assert.deepEqual(migrated.paused.cumulative.answers, { 201: '복습 답' });
assert.deepEqual(core.verifyState(JSON.parse(JSON.stringify(migrated))), migrated);

const html = fs.readFileSync('./study/index.html', 'utf8');
const dataText = html.match(/<script id="vocabulary" type="application\/json">([^]*?)<\/script>/)[1];
assert.deepEqual(JSON.parse(dataText), deck);
assert.match(html, /원하는 범위를 누르면 100단어/);
for (let day = 1; day <= 12; day++) {
  const batch = core.rcBatch(deck, day);
  assert.equal(batch.studyDay, day);
  assert.equal(batch.words.length, 100);
  assert.equal(batch.words[0].id, (day - 1) * 100 + 1);
  assert.equal(batch.words.at(-1).id, day * 100);
  assert.ok(batch.rcInstruction);
}
assert.throws(() => core.rcBatch(deck, 13), RangeError);

const storage = new Map();
const handlers = { app: {}, nav: {}, document: {} };
const main = {
  innerHTML: '',
  querySelector: key => key === '#answered' ? {} : null,
  addEventListener: (type, handler) => { handlers.app[type] = handler; }
};
const nav = {
  addEventListener: (type, handler) => { handlers.nav[type] = handler; }
};
const selected = new Set();
const tabs = ['learn', 'flash-pick', 'review', 'words', 'history', 'export'].map(view => ({
  dataset: { view },
  setAttribute: () => { selected.add(view); },
  removeAttribute: () => { selected.delete(view); }
}));
const nodes = { '#app': main, '#banner': {}, '#vocabulary': { textContent: dataText }, nav };
const action = (name, index) => handlers.app.click({
  target: { closest: () => ({ dataset: { do: name, index } }) }
});
const tab = view => handlers.nav.click({ target: { closest: () => ({ dataset: { view } }) } });
function pressKey(key, options = {}) {
  const event = { key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...options };
  handlers.document.keydown(event);
  return event.defaultPrevented;
}
const examIds = () => Array.from(main.innerHTML.matchAll(/data-answer="(\d+)"/g), match => Number(match[1]));
const examMath = Object.create(Math, { random: { value: () => 0 } });
const openApp = () => vm.runInNewContext(html.match(/<script>\s*([^]*?)<\/script>/)[1], {
  document: {
    querySelector: key => nodes[key], querySelectorAll: () => tabs,
    addEventListener: (type, handler) => { handlers.document[type] = handler; }
  },
  localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  Math: examMath,
  window: { scrollTo() {} },
  confirm: () => true
});
openApp();
assert.match(html, /data-view="learn">오늘 학습<\/button>\s*<button data-view="flash-pick">플래시카드<\/button>\s*<button data-view="review">복습<\/button>/);
assert.match(main.innerHTML, /301–320번 학습 시작/);
action('start-study', '301');
assert.match(main.innerHTML, /301–320번 단어 학습/);
assert.match(main.innerHTML, /플래시카드 학습/);
assert.doesNotMatch(main.innerHTML, /회독/);
assert.equal(pressKey('ArrowRight'), false);
assert.equal(pressKey(' '), false);
const flashId = () => Number(main.innerHTML.match(/data-flash-id="(\d+)"/)?.[1]);
action('start-flashcards');
assert.deepEqual([...selected], ['learn']);
assert.equal(flashId(), 301);
assert.match(main.innerHTML, /1 \/ 20/);
assert.match(main.innerHTML, /눌러서 뜻 확인/);
assert.match(main.innerHTML, /data-do="flash-complete"[^>]*>암기 완료<\/button>/);
assert.match(main.innerHTML, /못 외운 단어만 \(20개\)/);
assert.doesNotMatch(main.innerHTML, /class="flash-meaning"/);
assert.match(main.innerHTML, /data-index="-1" disabled/);
assert.match(main.innerHTML, /← → 키로 이동/);
assert.match(main.innerHTML, /스페이스바로 뜻 확인·가리기/);
assert.equal(pressKey('ArrowLeft'), true);
assert.equal(pressKey('ArrowRight', { altKey: true }), false);
assert.equal(pressKey('ArrowRight', { target: { closest: () => ({}) } }), false);
assert.equal(flashId(), 301);
assert.equal(pressKey(' ', { target: { closest: selector => selector.startsWith('nav') ? {} : null } }), false);
assert.equal(pressKey(' ', { target: { closest: () => ({}) } }), false);
assert.doesNotMatch(main.innerHTML, /class="flash-meaning"/);
assert.equal(pressKey(' '), true);
assert.match(main.innerHTML, /class="flash-meaning">[^<]+/);
assert.equal(pressKey(' ', { repeat: true }), true);
assert.match(main.innerHTML, /class="flash-meaning">[^<]+/);
assert.equal(pressKey(' '), true);
assert.doesNotMatch(main.innerHTML, /class="flash-meaning"/);
action('flash-flip');
assert.match(main.innerHTML, /aria-expanded="true"/);
assert.ok(main.innerHTML.includes(words[300].pronunciation));
assert.match(main.innerHTML, /class="flash-meaning">[^<]+/);
assert.equal(pressKey('ArrowRight'), true);
assert.equal(flashId(), 302);
assert.doesNotMatch(main.innerHTML, /class="flash-meaning"/);
pressKey(' ');
assert.match(main.innerHTML, /class="flash-meaning">[^<]+/);
assert.equal(pressKey('ArrowLeft'), true);
assert.equal(flashId(), 301);
action('flash-flip');
action('flash-check');
assert.doesNotMatch(main.innerHTML, /class="flash-meaning"/);
action('flash-check');
action('flash-complete');
assert.equal(flashId(), 302);
assert.match(main.innerHTML, /암기 완료 1 \/ 20개/);
assert.doesNotMatch(main.innerHTML, /class="flash-meaning"/);
assert.match(main.innerHTML, /data-do="flash-first"[^>]*>처음으로<\/button>/);
action('flash-first');
assert.equal(flashId(), 301);
assert.match(main.innerHTML, /암기 완료 1 \/ 20개/);
assert.match(main.innerHTML, /다시 복습/);
action('flash-unmark');
assert.match(main.innerHTML, /암기 완료 0 \/ 20개/);
action('flash-complete');
action('flash-move', '1');
action('flash-complete');
assert.equal(flashId(), 304);
action('flash-filter', '1');
assert.equal(flashId(), 304);
assert.match(main.innerHTML, /2 \/ 18/);
assert.match(main.innerHTML, /data-index="1" aria-pressed="true">못 외운 단어만 \(18개\)/);
action('flash-first');
assert.equal(flashId(), 302);
assert.match(main.innerHTML, /1 \/ 18/);
pressKey('ArrowRight');
assert.equal(flashId(), 304);
pressKey('ArrowLeft');
assert.equal(flashId(), 302);
action('flash-complete');
assert.equal(flashId(), 304);
assert.match(main.innerHTML, /1 \/ 17/);
for (let i = 0; i < 16; i++) action('flash-move', '1');
assert.equal(flashId(), 320);
pressKey('ArrowRight');
assert.equal(flashId(), 320);
action('flash-complete');
assert.equal(flashId(), 304);
action('flash-filter', '0');
assert.equal(flashId(), 304);
assert.match(main.innerHTML, /4 \/ 20/);
action('flash-filter', '1');
for (let i = 0; i < 16; i++) action('flash-complete');
assert.doesNotMatch(main.innerHTML, /data-flash-id=/);
assert.match(main.innerHTML, /못 외운 단어가 없습니다/);
assert.equal(pressKey(' '), false);
assert.match(main.innerHTML, /암기 완료 20 \/ 20개/);
assert.match(main.innerHTML, /20문항 암기 직후 시험/);
action('flash-filter', '0');
assert.equal(flashId(), 301);
assert.equal(core.verifyState(JSON.parse(storage.get('toeic650.study.v2'))).cardSets[301].done.length, 20);
action('back-from-flash');
assert.match(main.innerHTML, /플래시카드 이어가기/);
assert.match(main.innerHTML, /단어 · 발음<\/span><span>핵심 뜻 · 품사<\/span><span>연상 표현/);
action('toggle-expressions');
assert.match(main.innerHTML, /표현 연결/);
assert.doesNotMatch(main.innerHTML, /연상 표현/);
action('toggle-expressions');
assert.match(main.innerHTML, /연상 표현/);
const glossIsHidden = id => main.innerHTML.includes('id="skim-gloss-' + id + '" hidden');
action('toggle-gloss');
assert.ok(glossIsHidden(301) && glossIsHidden(302));
assert.match(main.innerHTML, /data-index="301" aria-expanded="false" aria-controls="skim-gloss-301"/);
action('toggle-meaning', '301');
assert.ok(!glossIsHidden(301) && glossIsHidden(302));
assert.match(main.innerHTML, /data-index="301" aria-expanded="true" aria-controls="skim-gloss-301"/);
assert.match(main.innerHTML, /id="skim-gloss-301">[^<]+<\/span>/);
action('toggle-meaning', '302');
action('toggle-meaning', '301');
assert.ok(glossIsHidden(301) && !glossIsHidden(302));
action('toggle-gloss');
assert.ok(!glossIsHidden(301) && !glossIsHidden(302));
action('toggle-gloss');
assert.ok(glossIsHidden(301) && glossIsHidden(302));
action('start-flashcards');
assert.equal(flashId(), 301);
action('start-immediate');
assert.match(main.innerHTML, /id="answer-301"/);
assert.match(main.innerHTML, /암기 직후 시험지/);
assert.match(main.innerHTML, /301–320번 · 주관식 20문항/);
assert.doesNotMatch(main.innerHTML, /data-do="quiz-page"/);
const initialOrder = examIds();
assert.notDeepEqual(initialOrder, sheetIds);
assert.deepEqual([...initialOrder].sort((a, b) => a - b), sheetIds);
assert.deepEqual(Array.from(main.innerHTML.matchAll(/class="question"><span class="id">(\d+)<\/span>/g),
  match => Number(match[1])), core.idsBetween(1, 20));
handlers.app.input({ target: { matches: () => true, dataset: { answer: '301' }, value: '저장한 암기 답안' } });
tab('review');
assert.deepEqual([...selected], ['review']);
assert.match(main.innerHTML, /0 \/ 300문항 완료/);
action('start-cumulative');
handlers.app.input({ target: { matches: () => true, dataset: { answer: '1' }, value: '저장한 복습 답안' } });
tab('learn');
action('select-study-day', '12');
assert.match(main.innerHTML, /1181–1200번/);
action('start-study', '1181');
assert.match(main.innerHTML, /1181–1200번 단어 학습/);
action('start-immediate');
assert.match(main.innerHTML, /id="answer-1181"/);
const finalSetOrder = examIds();
action('submit-quiz');
assert.ok(main.innerHTML.includes('<td class="id">1</td><td class="english">' + words[finalSetOrder[0] - 1].word));
openApp();
action('start-study', '301');
assert.match(main.innerHTML, /20문항 시험 이어 풀기/);
action('start-immediate');
assert.match(main.innerHTML, /value="저장한 암기 답안"/);
assert.deepEqual(examIds(), initialOrder);
tab('review');
assert.match(main.innerHTML, /001–100번 이어 풀기/);
action('start-cumulative');
assert.match(main.innerHTML, /value="저장한 복습 답안"/);
for (const [index, range] of ['001–100', '101–200', '201–300'].entries()) {
  if (index > 0) {
    assert.match(main.innerHTML, new RegExp(range + '번 (누적 시험 시작|이어 풀기)'));
    action('start-cumulative');
  }
  assert.match(main.innerHTML, new RegExp('누적 시험 · ' + range + '번'));
  assert.match(main.innerHTML, /aria-label="5쪽"/);
  assert.doesNotMatch(main.innerHTML, /aria-label="6쪽"/);
  action('quiz-page', '4');
  assert.match(main.innerHTML, /100문항 제출 및 채점/);
  action('submit-quiz');
  assert.match(main.innerHTML, new RegExp(range + '번 · 100문항 채점 완료'));
}
tab('review');
assert.match(main.innerHTML, /300 \/ 300문항 완료/);
action('skim');
assert.deepEqual([...selected], ['review']);
assert.match(main.innerHTML, /이미 배운 단어/);
action('toggle-gloss');
assert.ok(glossIsHidden(1) && glossIsHidden(2));
action('toggle-meaning', '1');
assert.ok(!glossIsHidden(1) && glossIsHidden(2));
action('toggle-meaning', '1');
assert.ok(glossIsHidden(1));
storage.clear();
const previousSave = JSON.stringify(legacyProgress);
storage.set('toeic650.study.v1', previousSave);
openApp();
assert.match(main.innerHTML, /301–320번 학습 시작/);
action('start-study', '301');
assert.match(main.innerHTML, /20문항 암기 직후 시험/);
action('start-immediate');
assert.equal(storage.get('toeic650.study.v1'), previousSave);
const saved = JSON.parse(storage.get('toeic650.study.v2'));
assert.deepEqual(saved.marked, [1, 300]);
assert.deepEqual(saved.draft.ids, sheetIds);
assert.deepEqual(saved.draft.answers, {});
assert.equal(saved.paused.cumulative.answers[201], '복습 답');
tab('flash-pick');
assert.match(main.innerHTML, /301–320번/);
handlers.app.change({ target: { matches: () => false, id: 'flash-day', value: '12' } });
assert.match(main.innerHTML, /1181–1200번/);
assert.doesNotMatch(main.innerHTML, /301–320번/);
action('pick-flashcards', '1181');
assert.equal(flashId(), 1181);
assert.deepEqual([...selected], ['flash-pick']);
action('flash-complete');
assert.equal(flashId(), 1182);
action('back-from-flash');
assert.match(main.innerHTML, /1181–1200번<\/b><small>암기 1 \/ 20개/);
openApp();
tab('flash-pick');
handlers.app.change({ target: { matches: () => false, id: 'flash-day', value: '12' } });
action('pick-flashcards', '1181');
assert.equal(flashId(), 1182);
assert.match(main.innerHTML, /암기 완료 1 \/ 20개/);
console.log('PASS: flashcard buttons, arrow keys and Space, flashcard progress, individual meanings, quizzes and legacy progress.');

