'use strict';

const INITIAL = 300;
const TOTAL = 1200;
const DAILY = 100;
const SET = 20;
const VERSION = 2;
const STORAGE = 'toeic650.study.v2';
const LEGACY_STORAGE = 'toeic650.study.v1';
const LABEL = { cumulative: '누적 시험', immediate: '암기 직후 시험', weak: '취약 단어 재시험' };
const VERDICT = { correct: '정답', wrong: '오답', blank: '미응답' };
const koreanDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
});

const dateAt = (date = new Date()) => koreanDay.format(date);
const idsBetween = (lo, hi) => Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i);
const idText = n => String(n).padStart(3, '0');
const spanText = (lo, hi) => idText(lo) + '–' + idText(hi);
const rangeText = (first, last) => first === last ? idText(first) + '번' : spanText(first, last) + '번';
const setStarts = Array.from({ length: TOTAL / SET }, (_, i) => i * SET + 1);
const isSetStart = id => Number.isInteger(id) && id > 0 && id <= TOTAL && (id - 1) % SET === 0;
const setIds = first => idsBetween(first, first + SET - 1);
const dayStarts = day => setStarts.slice((day - 1) * DAILY / SET, day * DAILY / SET);
const emptyCards = () => ({ position: 0, remainingOnly: false, done: [] });
const freshState = () => ({
  schemaVersion: VERSION, revision: 0, marked: [], attempts: [], draft: null, paused: {}, cardSets: {}
});

function draftKey(kind, first) {
  return kind === 'immediate' ? kind + ':' + first : kind;
}

function keyForDraft(draft) {
  return draftKey(draft.kind, draft.ids[0]);
}

function availableDrafts(state) {
  return state.draft ? { ...state.paused, [keyForDraft(state.draft)]: state.draft } : { ...state.paused };
}

function selectDraft(state, draft) {
  const paused = availableDrafts(state);
  delete paused[keyForDraft(draft)];
  return { ...state, draft, paused };
}

function rcBatch(deck, day) {
  if (!Number.isInteger(day) || day < 1 || day > TOTAL / DAILY) {
    throw new RangeError('Choose a study day from 1 to 12.');
  }
  const first = 1 + (day - 1) * DAILY;
  const last = day * DAILY;
  return { ...deck, studyDay: day, range: spanText(first, last), words: deck.words.slice(first - 1, last) };
}

function normalMeaning(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function grade(answer, word) {
  const normalized = normalMeaning(answer);
  if (['', '모름', '모르겠음', '모르겠다', '미응답', '패스', 'x'].includes(normalized)) return 'blank';
  const accepted = new Set(word.meanings.flatMap(meaning => [
    normalMeaning(meaning),
    normalMeaning(meaning.normalize('NFKC').replace(/^~(?:을|를|이|가|에|의)\s+/, ''))
  ]).filter(Boolean));
  const parts = answer.normalize('NFKC').split(/[,;/·\n]+/).map(normalMeaning);
  return accepted.has(normalized) || parts.some(part => accepted.has(part))
    ? 'correct' : 'wrong';
}

function firstStudyDates(attempts) {
  const dates = new Map();
  for (const attempt of attempts) {
    if (attempt.kind !== 'immediate') continue;
    for (const { id } of attempt.items) {
      if (id > INITIAL && (!dates.has(id) || attempt.date < dates.get(id))) dates.set(id, attempt.date);
    }
  }
  return dates;
}

function knowledge(state) {
  const earnedAt = firstStudyDates(state.attempts);
  const learnedIds = new Set([...idsBetween(1, INITIAL), ...earnedAt.keys()]);
  const weak = new Set(state.marked);
  const last = new Map();
  for (const attempt of state.attempts) {
    for (const item of attempt.items) last.set(item.id, item);
  }
  for (const [id, item] of last) {
    if ((item.override ?? item.verdict) !== 'correct') weak.add(id);
  }
  return { learned: learnedIds.size, learnedIds, earnedAt, weak: [...weak].sort((a, b) => a - b), last };
}

function todayPlan(state, date) {
  const { learned, learnedIds, earnedAt } = knowledge(state);
  const eligible = new Set([...learnedIds].filter(id => id <= INITIAL || earnedAt.get(id) < date).sort((a, b) => a - b));
  const reviewed = new Set();
  for (const attempt of state.attempts) {
    if (attempt.kind !== 'cumulative' || attempt.date !== date) continue;
    for (const item of attempt.items) if (eligible.has(item.id)) reviewed.add(item.id);
  }
  const batches = [];
  const dueIds = [...eligible];
  for (let offset = 0; offset < dueIds.length; offset += DAILY) {
    const ids = dueIds.slice(offset, offset + DAILY);
    batches.push({ ids, submitted: ids.every(id => reviewed.has(id)) });
  }
  const pending = batches.find(batch => !batch.submitted);
  const recommended = setStarts.find(first => !learnedIds.has(first));
  return { learned, before: eligible.size, reviewed: reviewed.size, batches, nextReview: pending?.ids ?? [],
    due: !pending, day: recommended ? Math.ceil(recommended / DAILY) : TOTAL / DAILY,
    done: learned === TOTAL, recommended, today: [...earnedAt.values()].filter(day => day === date).length };
}

function createDraft(kind, ids, date) {
  const draft = { kind, ids, started: date, page: 0, answers: {} };
  if (kind === 'immediate') {
    const order = [...ids];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    draft.order = order;
  }
  return draft;
}

function draftQuestions(draft) {
  return draft.kind === 'cumulative' ? draft.ids.slice(0, DAILY) : draft.ids;
}

function completeAttempt(state, words, now = new Date()) {
  const draft = state.draft;
  const date = draft.kind === 'immediate' ? draft.started : dateAt(now);
  const { earnedAt } = knowledge(state);
  const questionIds = draftQuestions(draft);
  const items = questionIds.map(id => {
    const answer = (draft.answers[id] ?? '').trim();
    return {
      id, answer, verdict: grade(answer, words[id - 1]),
      retention: draft.kind === 'cumulative' && (id <= INITIAL || earnedAt.get(id) < date),
      marked: state.marked.includes(id)
    };
  });
  const attempt = { date, at: now.toISOString(), kind: draft.kind, items };
  if (draft.order) attempt.order = draft.order;
  const remaining = draft.ids.slice(questionIds.length);
  // Older in-progress exams can already have saved answers for later batches.
  const next = remaining.length ? {
    ...createDraft(draft.kind, remaining, draft.started),
    answers: Object.fromEntries(remaining.filter(id => Object.hasOwn(draft.answers, id))
      .map(id => [id, draft.answers[id]]))
  } : null;
  return { ...state, attempts: [...state.attempts, attempt], draft: next };
}

function points(items) {
  const counts = { correct: 0, wrong: 0, blank: 0, total: items.length };
  for (const item of items) counts[item.override ?? item.verdict]++;
  return counts;
}

function dailyLog(attempts) {
  const days = new Map();
  for (let index = 0; index < attempts.length; index++) {
    const attempt = attempts[index];
    if (!days.has(attempt.date)) days.set(attempt.date, { immediate: [], cumulative: [], retention: [], weak: [], indices: [], newWords: 0 });
    const day = days.get(attempt.date);
    day[attempt.kind].push(...attempt.items);
    day.retention.push(...attempt.items.filter(item => item.retention));
    day.indices.push(index);
  }
  for (const date of firstStudyDates(attempts).values()) days.get(date).newWords++;
  return [...days].sort(([a], [b]) => b.localeCompare(a));
}

function retainOriginalProgress(state) {
  // Version 2 changes the vocabulary at IDs 301–1200.
  const original = id => id <= INITIAL;
  function trimDraft(draft) {
    const ids = draft.ids.filter(original);
    if (!ids.length) return null;
    const next = { ...draft, ids, answers: Object.fromEntries(
      ids.filter(id => Object.hasOwn(draft.answers, id)).map(id => [id, draft.answers[id]])
    ) };
    if (next.page >= Math.ceil(draftQuestions(next).length / SET)) next.page = 0;
    return next;
  }
  const attempts = state.attempts.map(attempt => ({
    ...attempt, items: attempt.items.filter(item => original(item.id))
  })).filter(attempt => attempt.items.length);
  const paused = Object.fromEntries(Object.entries(state.paused)
    .map(([key, draft]) => [key, trimDraft(draft)]).filter(([, draft]) => draft));
  return { ...state, marked: state.marked.filter(original), attempts, paused, cardSets: {},
    draft: state.draft && trimDraft(state.draft) };
}

function verifyState(input) {
  const fail = () => { throw new Error('학습 기록 JSON의 구조가 올바르지 않습니다.'); };
  const date = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
    !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  const validId = id => Number.isInteger(id) && id >= 1 && id <= TOTAL;
  const kindOk = k => Object.hasOwn(LABEL, k);
  const validText = t => typeof t === 'string' && t.length <= 120;
  function checkOrder(kind, order, ids) {
    if (order === undefined) return;
    if (kind !== 'immediate' || !Array.isArray(order) || order.length !== ids.length ||
        !ids.every(id => order.includes(id))) fail();
  }
  function checkRange(kind, ids, learned, isDraft = false) {
    if (!ids.length || ids.some((id, i) => !validId(id) || (i > 0 && id <= ids[i - 1]))) fail();
    if (kind !== 'immediate' && ids.some(id => !learned.has(id))) fail();
    if (kind === 'weak') return;
    if (ids.length % SET !== 0 || ids.some((id, i) =>
      i % SET === 0 ? !isSetStart(id) : id !== ids[i - 1] + 1)) fail();
    if (kind === 'immediate' && ids.length !== SET) fail();
    if (kind === 'cumulative' && ids.length > DAILY) {
      // Completed and partly answered exams from older versions may span several batches.
      if ((!isDraft && (ids[0] !== 1 || ids.at(-1) !== learned.size)) ||
          !ids.every((id, i) => id === ids[0] + i)) fail();
    }
  }
  if (!input || ![1, VERSION].includes(input.schemaVersion) || !Array.isArray(input.marked) ||
      !input.marked.every(validId) || !Array.isArray(input.attempts)) fail();
  const learned = new Set(idsBetween(1, INITIAL));
  for (const a of input.attempts) {
    if (!a || !date(a.date) || !dateAtString(a.at) || !kindOk(a.kind) || !Array.isArray(a.items)) fail();
    for (const item of a.items) {
      if (!item || !validId(item.id) || !validText(item.answer) || !Object.hasOwn(VERDICT, item.verdict) ||
          (item.override !== undefined && item.override !== 'correct') ||
          typeof item.retention !== 'boolean' || typeof item.marked !== 'boolean' ||
          (item.retention && a.kind !== 'cumulative')) fail();
    }
    const ids = a.items.map(i => i.id);
    checkRange(a.kind, ids, learned);
    checkOrder(a.kind, a.order, ids);
    if (a.kind === 'immediate') for (const item of a.items) learned.add(item.id);
  }
  function checkDraft(draft) {
    if (!draft || !kindOk(draft.kind) || !date(draft.started) || !Array.isArray(draft.ids) ||
        !Number.isInteger(draft.page) || draft.page < 0 || draft.page >= Math.ceil(draft.ids.length / SET) ||
        !draft.answers || typeof draft.answers !== 'object' || Array.isArray(draft.answers)) fail();
    checkRange(draft.kind, draft.ids, learned, true);
    checkOrder(draft.kind, draft.order, draft.ids);
    const allowed = new Set(draft.ids.map(String));
    if (!Object.entries(draft.answers).every(([id, answer]) => allowed.has(id) && validText(answer))) fail();
    return draft.page >= Math.ceil(draftQuestions(draft).length / SET) ? { ...draft, page: 0 } : draft;
  }
  const draft = input.draft === null ? null : checkDraft(input.draft);
  const paused = input.paused === undefined ? {} : input.paused;
  if (!paused || typeof paused !== 'object' || Array.isArray(paused)) fail();
  const drafts = Object.fromEntries(Object.entries(paused).map(([key, item]) => {
    const checked = checkDraft(item);
    if (key !== keyForDraft(checked) || (draft && key === keyForDraft(draft))) fail();
    return [key, checked];
  }));
  const cardSets = input.cardSets === undefined ? {} : input.cardSets;
  if (!cardSets || typeof cardSets !== 'object' || Array.isArray(cardSets)) fail();
  const cards = Object.fromEntries(Object.entries(cardSets).map(([key, set]) => {
    const first = Number(key);
    if (!isSetStart(first) || key !== String(first) || !set || typeof set.remainingOnly !== 'boolean' ||
        !Array.isArray(set.done) || new Set(set.done).size !== set.done.length ||
        set.done.some(id => !Number.isInteger(id) || id < first || id >= first + SET)) fail();
    const count = set.remainingOnly ? SET - set.done.length : SET;
    if (!Number.isInteger(set.position) || set.position < 0 || set.position >= Math.max(1, count)) fail();
    return [key, { position: set.position, remainingOnly: set.remainingOnly, done: set.done }];
  }));
  const state = { schemaVersion: VERSION, revision: Number.isSafeInteger(input.revision) ? input.revision : 0,
    attempts: input.attempts, marked: [...new Set(input.marked)], draft, paused: drafts, cardSets: cards };
  return input.schemaVersion === 1 ? retainOriginalProgress(state) : state;
}

function dateAtString(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

if (typeof module !== 'undefined') {
  module.exports = { dateAt, idsBetween, freshState, grade, knowledge, todayPlan, createDraft,
    completeAttempt, points, dailyLog, verifyState, rcBatch, draftQuestions };
}

if (typeof document !== 'undefined') initApp();

function initApp() {
  const deck = JSON.parse(document.querySelector('#vocabulary').textContent);
  const words = deck.words;
  const app = document.querySelector('#app');
  const cloudEnabled = document.documentElement?.hasAttribute('data-progress-sync') ?? false;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
  const title = (heading, body = '') => '<h1 class="heading" tabindex="-1">' + heading + '</h1>' +
    (body ? '<p class="subtitle muted">' + body + '</p>' : '');
  const button = (label, action, data = '', primary = false) =>
    '<button type="button" data-do="' + action + '" ' + data + (primary ? ' class="primary"' : '') + '>' + label + '</button>';
  const mark = (id, label = '헷갈림') => '<label class="check"><input type="checkbox" data-mark="' + id +
    '" aria-label="' + escape(words[id - 1].word) + ' 헷갈림"' + (state.marked.includes(id) ? ' checked' : '') + '> ' + label + '</label>';
  const percent = count => count.total ? Math.round(100 * count.correct / count.total) + '%' : '—';
  const formatPoints = count => count.total ? percent(count) + ' (' + count.correct + '/' + count.total + ')' : '—';
  const statsFor = () => ({
    immediate: points(state.attempts.filter(a => a.kind === 'immediate').flatMap(a => a.items)),
    retention: points(state.attempts.flatMap(a => a.items.filter(i => i.retention)))
  });
  let view = 'learn';
  let currentResult = null;
  let resultFilter = 'all';
  let activeSet = null;
  let selectedStudyDay = null;
  let selectedFlashDay = null;
  let flashReturn = 'study';
  let cardRevealed = false;
  let hidden = false;
  const revealedMeanings = new Set();
  let expressionsVisible = true;
  let skimPage = 0;
  let page = 0;
  let search = '';
  let wordScope = 'all';
  let state = freshState();
  let canPersist = true;
  let readError = false;
  let cloudVersion = null;
  let cloudPending = false;
  let cloudBusy = false;
  let cloudConflict = null;
  let recordNotice = '';
  let syncNotice = '';
  const writerId = () => globalThis.crypto?.randomUUID?.() ?? String(Date.now()) + Math.random();
  const storedStudy = () => localStorage.getItem(STORAGE) ?? localStorage.getItem(LEGACY_STORAGE);
  const hasProgress = record => record.attempts.length || record.marked.length || record.draft ||
    Object.keys(record.paused).length || Object.keys(record.cardSets).length;

  function restoreStored(input) {
    state = { ...verifyState(input), writer: input.writer };
    if (!cloudEnabled) return;
    const sync = input.cloudSync;
    cloudVersion = Number.isSafeInteger(sync?.version) && sync.version >= 0 ? sync.version : null;
    cloudPending = sync?.pending === true || (cloudVersion === null && Boolean(hasProgress(state)));
    cloudConflict = null;
    syncNotice = '';
  }

  function writeLocal(record, pending) {
    const local = cloudEnabled ? { ...record, cloudSync: { version: cloudVersion, pending } } : record;
    localStorage.setItem(STORAGE, JSON.stringify(local));
  }

  function storedChange() {
    if (!canPersist || readError) return null;
    const raw = localStorage.getItem(STORAGE);
    if (!raw) return null;
    const stored = JSON.parse(raw);
    return stored.revision !== state.revision || stored.writer !== state.writer ? stored : null;
  }

  try {
    const stored = storedStudy();
    if (stored) restoreStored(JSON.parse(stored));
  } catch {
    try { readError = Boolean(storedStudy()); } catch { canPersist = false; }
    if (readError) recordNotice = '저장된 기록을 읽지 못했습니다. JSON 백업을 불러올 수 있습니다.';
  }
  if (!canPersist) recordNotice = '이 브라우저에서 자동 저장이 꺼져 있습니다. 창을 닫기 전에 기록 JSON을 다운로드하세요.';

  function save(next, replace = false) {
    const candidate = { ...next, revision: state.revision + 1 };
    if (readError && !replace) {
      state = candidate;
      return true;
    }
    if (canPersist) {
      try {
        const previous = !replace && storedChange();
        if (previous) {
          restoreStored(previous);
          show('learn');
          setRecordNotice('다른 탭에서 기록이 갱신되어 최신 기록을 열었습니다.');
          if (cloudEnabled) void syncProgress();
          return false;
        }
        candidate.writer = writerId();
        writeLocal(candidate, cloudEnabled);
        readError = false;
      } catch {
        canPersist = false;
        setRecordNotice('자동 저장에 실패했습니다. 창을 닫기 전에 기록 JSON을 다운로드하세요.');
      }
    }
    state = candidate;
    if (cloudEnabled) {
      cloudPending = true;
      if (!cloudConflict) syncMessage('');
      void syncProgress();
    }
    return true;
  }

  function renderRecordNotices() {
    if (view !== 'export') return;
    const panel = app.querySelector('#record-notices');
    if (!panel) return;
    const messages = [recordNotice, syncNotice].filter(Boolean);
    panel.hidden = !messages.length && !cloudConflict;
    panel.innerHTML = messages.map(message => '<p class="muted">' + escape(message) + '</p>').join('') +
      (cloudConflict ? '<div class="actions">' + button('클라우드 기록 불러오기', 'sync-use-cloud') +
        button('이 기기 기록 저장', 'sync-use-device') + '</div>' : '');
  }

  function setRecordNotice(message) {
    recordNotice = message;
    renderRecordNotices();
  }

  function syncMessage(message) {
    syncNotice = message;
    renderRecordNotices();
  }

  function refreshSyncedView() {
    cardRevealed = false;
    if (view === 'result' || (view === 'quiz' && !state.draft)) show('learn', false);
    else render();
  }

  function readOtherTab() {
    const previous = storedChange();
    if (!previous) return false;
    restoreStored(previous);
    refreshSyncedView();
    return true;
  }

  function persistCloudState() {
    if (!canPersist) return;
    try {
      writeLocal(state, cloudPending);
    } catch {
      canPersist = false;
      setRecordNotice('기기 저장에 실패했습니다. 클라우드 저장 상태를 확인해 주세요.');
    }
  }

  function applyCloud(snapshot) {
    cloudVersion = snapshot.version;
    cloudPending = false;
    cloudConflict = null;
    if (snapshot.state) {
      state = { ...snapshot.state, revision: state.revision + 1, writer: writerId() };
      refreshSyncedView();
    }
    persistCloudState();
  }

  async function cloudRequest(payload) {
    const response = await fetch('/api/progress', payload ? {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), cache: 'no-store'
    } : { cache: 'no-store' });
    if (!response.ok && response.status !== 409) throw new Error('Study sync failed', { cause: response.status });
    const snapshot = await response.json();
    if (!Number.isSafeInteger(snapshot.version) || snapshot.version < 0) throw new Error('잘못된 동기화 응답입니다.');
    if (snapshot.state) snapshot.state = verifyState(snapshot.state);
    return { ...snapshot, conflict: response.status === 409 };
  }

  function setCloudConflict(snapshot) {
    cloudConflict = snapshot;
    syncMessage('이 기기와 클라우드에 다른 진행 기록이 있습니다. 선택하기 전까지 두 기록을 보존합니다.');
  }

  function sameProgress(left, right) {
    if (!right) return false;
    return JSON.stringify(verifyState({ ...left, revision: 0 })) ===
      JSON.stringify(verifyState({ ...right, revision: 0 }));
  }

  async function syncProgress() {
    if (!cloudEnabled || cloudBusy || cloudConflict || readError) return;
    cloudBusy = true;
    try {
      readOtherTab();
      if (cloudVersion === null || !cloudPending) {
        const snapshot = await cloudRequest();
        readOtherTab();
        if (snapshot.version === 0 && hasProgress(state)) cloudPending = true;
        if (cloudPending && snapshot.version > 0 && snapshot.version !== cloudVersion) {
          if (!sameProgress(state, snapshot.state)) {
            setCloudConflict(snapshot);
            return;
          }
          cloudPending = false;
        }
        if (!cloudPending && snapshot.version !== cloudVersion) applyCloud(snapshot);
        else cloudVersion = snapshot.version;
      }
      while (cloudPending) {
        const pending = state;
        const snapshot = await cloudRequest({ version: cloudVersion, state: verifyState(pending) });
        if (readOtherTab()) return;
        if (snapshot.conflict && snapshot.version === 0) {
          cloudVersion = 0;
          continue;
        }
        if (snapshot.conflict && !sameProgress(pending, snapshot.state)) {
          setCloudConflict(snapshot);
          return;
        }
        cloudVersion = snapshot.version;
        cloudPending = state !== pending;
        persistCloudState();
      }
      syncMessage('클라우드 저장 완료');
    } catch (error) {
      const notice = error.cause === 401 ? '다시 로그인하면 기기 간 동기화를 이어갈 수 있습니다.' :
        error.cause === 503 ? '클라우드 저장소를 연결해야 합니다. 기록은 이 기기에 저장합니다.' : '';
      syncMessage(notice);
    } finally {
      cloudBusy = false;
    }
  }

  function resolveCloudConflict(useCloud) {
    if (!cloudConflict) return;
    const backup = useCloud ? verifyState(state) : cloudConflict.state;
    if (backup) download('TOEIC650-sync-backup-' + dateAt() + '.json', backup);
    if (useCloud) applyCloud(cloudConflict);
    else {
      cloudVersion = cloudConflict.version;
      cloudConflict = null;
      persistCloudState();
    }
    syncMessage('');
    void syncProgress();
  }

  function show(next, focus = true) {
    view = next;
    render();
    if (focus) {
      window.scrollTo(0, 0);
      app.querySelector('.heading')?.focus({ preventScroll: true });
    }
  }

  function render() {
    const kind = view === 'quiz' ? state.draft?.kind : state.attempts[currentResult]?.kind;
    let section = view;
    if (view === 'study') section = 'learn';
    if (view === 'flashcards') section = flashReturn === 'flash-pick' ? 'flash-pick' : 'learn';
    if (view === 'skim' || view === 'weak') section = 'review';
    if (view === 'quiz' || view === 'result') section = kind === 'immediate' ? 'learn' : 'review';
    for (const node of document.querySelectorAll('nav [data-view]')) {
      if (node.dataset.view === section) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    const screens = { learn: dashboard, review: reviewScreen, study: studyScreen, flashcards: flashcardScreen,
      'flash-pick': flashPickerScreen,
      skim: skimScreen, quiz: quizScreen, result: resultScreen, words: wordScreen, weak: weakScreen,
      history: historyScreen, export: exportScreen };
    app.innerHTML = screens[view]();
    renderRecordNotices();
  }

  function dashboard() {
    const today = dateAt();
    const plan = todayPlan(state, today);
    const progress = knowledge(state);
    const stats = statsFor();
    const heading = plan.done ? '1,200단어 학습 완료' : '오늘 학습';
    const description = '공부할 일차와 20단어 세트를 자유롭게 골라 시작하세요.';
    const action = plan.recommended ? button(rangeText(plan.recommended, plan.recommended + SET - 1) +
      ' 학습 시작', 'start-study', 'data-index="' + plan.recommended + '"', true) : '';
    const chosenDay = selectedStudyDay ?? plan.day;
    const drafts = availableDrafts(state);
    const days = idsBetween(1, TOTAL / DAILY).map(day => {
      const complete = dayStarts(day).filter(id => progress.learnedIds.has(id)).length;
      return '<button type="button" class="day' + (day === chosenDay ? ' active' : '') +
        '" data-do="select-study-day" data-index="' + day + '" aria-pressed="' + (day === chosenDay) + '"><b>' +
        day + '일차</b><small>' + complete + ' / 5세트</small></button>';
    }).join('');
    const sets = dayStarts(chosenDay).map(first => {
      const saved = drafts[draftKey('immediate', first)];
      const status = saved ? '시험 저장됨' : progress.learnedIds.has(first) ? '학습 완료' : '학습 시작';
      return '<button type="button" class="day" data-do="start-study" data-index="' + first + '"><b>' +
        rangeText(first, first + SET - 1) + '</b><small>' + status + '</small></button>';
    }).join('');
    return '<section class="hero"><div><p class="eyebrow">' + today + ' · 한국 시간</p>' +
      title(heading, description) + (action ? '<div class="actions">' + action + '</div>' : '') +
      '</div><div class="hero-summary"><div><small>오늘 누적 복습</small><b>' + plan.reviewed.toLocaleString('ko-KR') +
      ' / ' + plan.before.toLocaleString('ko-KR') +
      '</b></div><div><small>오늘 신규 학습</small><b>' + plan.today + '개</b></div></div></section>' +
      '<div class="metrics">' +
      metric(progress.learned + ' / 1200', '학습 완료') +
      metric(percent(stats.immediate), '암기 직후 정답률') +
      metric(percent(stats.retention), '장기 기억 정답률') +
      metric(progress.weak.filter(id => progress.learnedIds.has(id)).length + '개', '취약 단어') + '</div>' +
      '<section class="panel"><div class="toolbar"><h2>일차 선택</h2><small>일차별 100개 · 20개씩 5세트</small></div>' +
      '<div class="progress"><progress value="' + progress.learned + '" max="1200" aria-label="전체 진도"></progress>' +
      '<small>' + Math.round(progress.learned / 12) + '%</small></div><div class="days">' + days + '</div>' +
      '<h3 class="study-set-title">' + chosenDay + '일차 세트</h3><div class="days study-sets">' + sets + '</div></section>';
  }

  function reviewScreen() {
    const plan = todayPlan(state, dateAt());
    const nextFirst = plan.nextReview[0];
    const saved = availableDrafts(state).cumulative;
    const action = saved ? cumulativeButton(draftQuestions(saved), '이어 풀기') :
      cumulativeButton(plan.nextReview, '누적 시험 시작');
    const batches = plan.batches.map(({ ids, submitted }, index) => {
      const next = ids[0] === nextFirst;
      return '<div class="day' + (next ? ' active' : '') + '"><b>' + reviewRange(ids, index) +
        '</b><small>' + (submitted ? '완료' : next ? '다음 시험' : '대기') + '</small></div>';
    }).join('');
    return title('복습', '배운 단어 전체를 주관식으로 풀고, 100문항마다 제출해 채점합니다.') +
      '<section class="panel"><div class="toolbar"><h2>오늘 누적 시험</h2><small>' +
      plan.reviewed.toLocaleString('ko-KR') + ' / ' + plan.before.toLocaleString('ko-KR') +
      '문항 완료</small></div><div class="days review-batches">' + batches + '</div>' +
      (action ? '<div class="actions">' + action + '</div>' : '') + '</section>' +
      '<div class="actions">' + button('빠른 복습', 'skim') + button('취약 단어 보기', 'weak') + '</div>';
  }

  function metric(value, name) {
    return '<div class="metric"><b>' + value + '</b><small>' + name + '</small></div>';
  }

  function wordTable(list, statuses = null) {
    if (!list.length) return '<p class="empty">표시할 단어가 없습니다.</p>';
    const headers = ['번호', '영어 / 발음', '뜻 / 품사', '토익 표현', ...(statuses ? ['최근 시험'] : []), '표시'];
    const rows = list.map(w => '<tr><td class="id">' + idText(w.id) +
      '</td><td><span class="english">' + escape(w.word) + '</span><br><small>' + escape(w.pronunciation) +
      '</small></td><td class="gloss">' + escape(w.meanings.join(' · ')) +
      '<br><small>' + escape(w.partOfSpeech.join(' · ')) + '</small></td><td>' +
      escape(w.expressions.join(' / ')) + '</td>' + (statuses ? '<td>' + tag(statuses.get(w.id)?.override ??
      statuses.get(w.id)?.verdict) + '</td>' : '') + '<td>' + mark(w.id) + '</td></tr>').join('');
    return '<div class="table-wrap"><table><thead><tr>' + headers.map(h => '<th scope="col">' + h + '</th>').join('') +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function studyScreen() {
    if (activeSet === null) return dashboard();
    const hi = activeSet + SET - 1;
    const day = Math.ceil(activeSet / DAILY);
    const setNumber = 1 + Math.floor(((activeSet - 1) % DAILY) / SET);
    const saved = availableDrafts(state)[draftKey('immediate', activeSet)];
    return title(spanText(activeSet, hi) + '번 단어 학습', day + '일차 · ' + setNumber + ' / 5세트') +
      '<div class="actions">' + button(state.cardSets[activeSet] ? '플래시카드 이어가기' : '플래시카드 학습',
        'start-flashcards', '', true) + '</div>' +
      '<section class="panel skim-panel">' + skimControls('단어 20개', true) +
      skimList(words.slice(activeSet - 1, hi), true) +
      '<div class="actions">' + button(saved ? '20문항 시험 이어 풀기' : '20문항 암기 직후 시험', 'start-immediate', '', true) + '</div></section>';
  }

  function flashPickerScreen() {
    const day = selectedFlashDay ?? todayPlan(state, dateAt()).day;
    const options = idsBetween(1, TOTAL / DAILY).map(n => '<option value="' + n + '"' +
      (n === day ? ' selected' : '') + '>' + n + '일차 · ' + spanText((n - 1) * DAILY + 1, n * DAILY) +
      '번</option>').join('');
    const sets = dayStarts(day).map(first => {
      const count = state.cardSets[first]?.done.length ?? 0;
      return '<button type="button" class="day" data-do="pick-flashcards" data-index="' + first + '"><b>' +
        rangeText(first, first + SET - 1) + '</b><small>암기 ' + count + ' / ' + SET + '개</small></button>';
    }).join('');
    return title('플래시카드', '원하는 범위를 선택해 20단어씩 학습하세요.') +
      '<section class="panel"><div class="toolbar"><label for="flash-day">학습 범위</label>' +
      '<select id="flash-day" class="input">' + options + '</select></div><div class="days study-sets">' +
      sets + '</div></section>';
  }

  function currentCards() {
    return state.cardSets[activeSet] ?? emptyCards();
  }

  function visibleFlashIds(cards) {
    const ids = setIds(activeSet);
    return cards.remainingOnly ? ids.filter(id => !cards.done.includes(id)) : ids;
  }

  function flashcardContent(cards, id, count) {
    const word = words[id - 1];
    const memorized = cards.done.includes(word.id);
    const face = '<button type="button" class="flash-face" data-do="flash-flip" data-flash-id="' + word.id +
      '" aria-controls="flash-detail" aria-expanded="' + cardRevealed + '"><strong class="english flash-word">' +
      escape(word.word) + '</strong><span id="flash-detail" class="flash-detail">' + (cardRevealed ?
        '<span class="muted">' + escape(word.pronunciation) + '</span><strong class="flash-meaning">' +
        escape(word.meanings.join(' · ')) + '</strong>' : '<span class="muted">눌러서 뜻 확인</span>') + '</span></button>';
    return face +
      '<div class="flash-nav">' +
      button('이전', 'flash-move', 'aria-keyshortcuts="ArrowLeft" data-index="-1"' + (cards.position === 0 ? ' disabled' : '')) +
      button(cardRevealed ? '다시 가리기' : '뜻 확인', 'flash-check',
        'aria-keyshortcuts="Space" aria-controls="flash-detail" aria-expanded="' + cardRevealed + '"') +
      button('다음', 'flash-move', 'aria-keyshortcuts="ArrowRight" data-index="1"' + (cards.position === count - 1 ? ' disabled' : '')) + '</div>' +
      '<div class="actions">' + (cards.done.length < SET ? button('암기 완료', 'flash-complete', '', true) : '') +
      (memorized ? button('다시 복습', 'flash-unmark') : '') + '</div>';
  }

  function flashcardScreen() {
    const cards = currentCards();
    const ids = visibleFlashIds(cards);
    const completed = cards.done.length;
    const saved = availableDrafts(state)[draftKey('immediate', activeSet)];
    return '<div class="flash-layout"><div class="flash-heading">' +
      title('플래시카드', rangeText(activeSet, activeSet + SET - 1) + ' · ← → 키로 이동 · 스페이스바로 뜻 확인·가리기') + '</div>' +
      '<section class="panel flash-panel" aria-label="단어 플래시카드"><div class="toolbar"><h2>빠른 암기</h2>' +
      (ids.length ? '<small aria-live="polite">' + (cards.position + 1) + ' / ' + ids.length + '</small>' : '') +
      '</div>' + (ids.length ? flashcardContent(cards, ids[cards.position], ids.length) :
        '<p class="flash-empty muted" role="status">못 외운 단어가 없습니다.</p>') +
      '<div class="progress"><progress value="' + completed + '" max="' + SET + '" aria-label="암기 완료 개수"></progress>' +
      '<small aria-live="polite">암기 완료 ' + completed + ' / ' + SET + '개</small></div>' +
      '<div class="actions" role="group" aria-label="플래시카드 범위">' +
      button('전체 ' + SET + '개', 'flash-filter', 'data-index="0" aria-pressed="' + !cards.remainingOnly + '"') +
      button('못 외운 단어만 (' + (SET - completed) + '개)', 'flash-filter',
        'data-index="1" aria-pressed="' + cards.remainingOnly + '"') + '</div>' +
      '<div class="actions">' + button(saved ? '20문항 시험 이어 풀기' : '20문항 암기 직후 시험', 'start-immediate', '', completed === SET) +
      button('처음으로', 'flash-first', cards.position === 0 ? 'disabled' : '') +
      button(flashReturn === 'flash-pick' ? '세트 목록으로' : '단어 목록으로', 'back-from-flash') +
      '</div></section></div>';
  }

  function renderFlashcard(action, index) {
    render();
    const selector = '[data-do="' + action + '"]' + (index === undefined ? '' : '[data-index="' + index + '"]');
    const control = app.querySelector(selector + ':not(:disabled)') ??
      app.querySelector('.flash-face') ?? app.querySelector('[data-do="flash-filter"][aria-pressed="true"]');
    control?.focus({ preventScroll: true });
  }

  function moveFlashcard(step) {
    const cards = currentCards();
    const position = cards.position + step;
    if (position < 0 || position >= visibleFlashIds(cards).length) return;
    saveCards({ ...cards, position }, 'flash-move', step);
  }

  function toggleFlashcard(action) {
    cardRevealed = !cardRevealed;
    renderFlashcard(action);
  }

  function saveCards(cards, action, index) {
    if (!save({ ...state, cardSets: { ...state.cardSets, [activeSet]: cards } })) return false;
    cardRevealed = false;
    renderFlashcard(action, index);
    return true;
  }

  function openFlashcards(first, origin) {
    if (!isSetStart(first)) return;
    activeSet = first;
    flashReturn = origin;
    cardRevealed = false;
    show('flashcards');
  }

  function skimScreen() {
    const { learnedIds } = knowledge(state);
    const available = setStarts.filter(id => learnedIds.has(id));
    const count = available.length;
    skimPage = Math.min(skimPage, count - 1);
    const first = available[skimPage];
    const last = first + SET - 1;
    const options = available.map((start, index) => '<option value="' + index + '"' +
      (index === skimPage ? ' selected' : '') + '>' + rangeText(start, start + SET - 1) + '</option>').join('');
    return title('빠른 복습', '이미 배운 단어를 20개씩 훑어볼 수 있습니다.') +
      '<section class="panel skim-panel">' + skimControls('<label>범위 <select class="input" id="skim-range">' +
      options + '</select></label>') + skimList(words.slice(first - 1, last)) +
      '<div class="toolbar skim-nav"><small>' + (skimPage + 1) + ' / ' + count + '세트</small><div>' +
      (skimPage > 0 ? button('이전 20개', 'skim-page', 'data-index="' + (skimPage - 1) + '"') : '') + ' ' +
      (skimPage + 1 < count ? button('다음 20개', 'skim-page', 'data-index="' + (skimPage + 1) + '"') : '') +
      '</div></div></section>';
  }

  function skimControls(heading, study = false) {
    const expressionLabel = study ? (expressionsVisible ? '뜻만 훑기' : '표현 연결') :
      (expressionsVisible ? '표현 접기' : '표현 펼치기');
    return '<div class="toolbar"><h2>' + heading + '</h2><div class="toolbar">' +
      button(hidden ? '뜻 보이기' : '뜻 가리기', 'toggle-gloss', 'aria-pressed="' + hidden + '"') +
      button(expressionLabel, 'toggle-expressions') + '</div></div>';
  }

  function skimMeaning(word, coreOnly) {
    const visible = !hidden || revealedMeanings.has(word.id);
    const gloss = coreOnly ? word.meanings[0] : word.meanings.join(' · ');
    const target = 'skim-gloss-' + word.id;
    const control = hidden ? '<button type="button" class="meaning-toggle" data-do="toggle-meaning" data-index="' +
      word.id + '" aria-expanded="' + visible + '" aria-controls="' + target + '" aria-label="' +
      escape(word.word + (visible ? ' 뜻 다시 가리기' : ' 뜻 보기')) + '">' +
      (visible ? '다시 가리기' : '뜻 가림') + '</button>' : '';
    return '<div class="skim-meaning">' + control + '<span id="' + target + '"' +
      (visible ? '>' + escape(gloss) : ' hidden>') + '</span><small>' +
      escape(word.partOfSpeech.join(' · ')) + '</small></div>';
  }

  function skimList(list, coreOnly = false) {
    const rows = list.map(w => '<div class="skim-row" role="listitem"><span class="id">' + idText(w.id) +
      '</span><div class="skim-word"><span class="english">' + escape(w.word) + '</span><small>' + escape(w.pronunciation) +
      '</small></div>' + skimMeaning(w, coreOnly) + '<div class="skim-expression">' +
      (expressionsVisible ? escape(w.expressions.join(' / ')) : '') + '</div>' + mark(w.id) + '</div>').join('');
    return '<div class="skim-head" aria-hidden="true"><span>번호</span><span>단어 · 발음</span><span>' +
      (coreOnly ? '핵심 뜻 · 품사' : '뜻 · 품사') + '</span><span>' +
      (expressionsVisible ? (coreOnly ? '연상 표현' : '토익 표현') : '') +
      '</span><span>표시</span></div><div class="skim-rows" role="list">' + rows + '</div>';
  }

  function quizScreen() {
    const draft = state.draft;
    if (!draft) return dashboard();
    const cumulative = draft.kind === 'cumulative';
    const isWorksheet = draft.kind === 'immediate';
    const batch = draftQuestions(draft);
    const pageCount = Math.ceil(batch.length / SET);
    const start = draft.page * SET;
    const ids = (draft.order ?? batch).slice(start, start + SET);
    let heading = LABEL[draft.kind];
    if (cumulative) heading += ' · ' + reviewRange(batch);
    if (isWorksheet) heading += '지';
    const pageRange = cumulative ? rangeText(ids[0], ids.at(-1)) : (start + 1) + '–' + (start + ids.length);
    const subheading = isWorksheet ? rangeText(batch[0], batch.at(-1)) + ' · 주관식 ' + batch.length + '문항' :
      pageRange + ' / ' + batch.length + '문항';
    const questions = ids.map((id, index) => {
      const w = words[id - 1];
      const number = isWorksheet ? start + index + 1 : idText(id);
      return '<div class="question"><span class="id">' + number + '</span><label class="english" for="answer-' +
        id + '">' + escape(w.word) + '</label><input class="input" id="answer-' + id + '" data-answer="' + id +
        '" maxlength="120" type="text" autocomplete="off" spellcheck="false" placeholder="한국어 뜻" value="' +
        escape(draft.answers[id]) + '">' + mark(id) + '</div>';
    }).join('');
    const pages = isWorksheet ? '' : '<div class="pages" aria-label="시험 페이지">' +
      idsBetween(0, pageCount - 1).map(i => button(String(i + 1), 'quiz-page',
        'data-index="' + i + '" aria-label="' + (i + 1) + '쪽"' + (i === draft.page ? ' aria-current="step"' : ''))).join('') + '</div>';
    return title(heading, '여러 뜻 중 하나만 정확하면 정답입니다. 모르는 단어는 비워 두거나 ‘모름’을 입력하세요.') +
      '<section class="panel"><div class="toolbar"><h2>' + subheading + '</h2><small id="answered">' +
      answeredText() + '</small></div><div class="questions' + (isWorksheet ? ' exam-questions' : '') + '">' +
      questions + '</div>' + pages + '<div class="actions">' +
      (draft.page > 0 ? button('이전 20문항', 'quiz-page', 'data-index="' + (draft.page - 1) + '"') : '') +
      (draft.page + 1 < pageCount ? button('다음 20문항', 'quiz-page', 'data-index="' + (draft.page + 1) + '"', true) :
      button(batch.length + '문항 제출 및 채점', 'submit-quiz', '', true)) + '</div></section>';
  }

  function answeredText() {
    const draft = state.draft;
    const batch = draftQuestions(draft);
    const filled = batch.filter(id => grade(draft.answers[id] ?? '', words[id - 1]) !== 'blank').length;
    return '응답 ' + filled + ' / ' + batch.length;
  }

  function reviewRange(ids, index) {
    if (ids.at(-1) - ids[0] + 1 === ids.length) return rangeText(ids[0], ids.at(-1));
    return index === undefined ? ids.length + '문항' : (index + 1) + '차 · ' + ids.length + '문항';
  }

  function cumulativeButton(ids, label) {
    return ids.length ? button(reviewRange(ids) + ' ' + label, 'start-cumulative', '', true) : '';
  }

  function attemptRange(attempt) {
    if (attempt.kind === 'weak') return '';
    const ids = attempt.items.map(item => item.id);
    return ids.at(-1) - ids[0] + 1 === ids.length ? ' · ' + rangeText(ids[0], ids.at(-1)) : '';
  }

  function tag(status) {
    return status ? '<span class="tag ' + status + '">' + VERDICT[status] + '</span>' : '—';
  }

  function resultScreen() {
    const attempt = state.attempts[currentResult];
    if (!attempt) return dashboard();
    const score = points(attempt.items);
    let items = attempt.items;
    if (attempt.order) {
      const itemsById = new Map(items.map(item => [item.id, item]));
      items = attempt.order.map(id => itemsById.get(id));
    }
    const rows = items.map((item, index) => {
      const verdict = item.override ?? item.verdict;
      const visible = resultFilter === 'all' || (resultFilter === 'marked' ? state.marked.includes(item.id) : verdict === resultFilter);
      if (!visible) return '';
      const w = words[item.id - 1];
      const number = attempt.order ? index + 1 : idText(item.id);
      const manual = item.override ? button('수동 인정 취소', 'override', 'data-index="' + item.id + '"') :
        item.verdict === 'wrong' ? button('정답으로 인정', 'override', 'data-index="' + item.id + '"') : '';
      return '<tr><td class="id">' + number + '</td><td class="english">' + escape(w.word) +
        '<br><small>' + escape(w.pronunciation) + '</small></td><td>' + escape(item.answer || '—') +
        '</td><td class="gloss">' + escape(w.meanings.join(' · ')) + '</td><td>' + tag(item.override ?? item.verdict) +
        '<br>' + manual + '</td><td>' + mark(item.id) + '</td></tr>';
    }).join('');
    const filters = { all: '전체', wrong: '오답', blank: '미응답', correct: '정답', marked: '헷갈림' };
    let next = '';
    const today = dateAt();
    if (attempt.kind === 'cumulative' && attempt.date === today) {
      const plan = todayPlan(state, today);
      const saved = availableDrafts(state).cumulative;
      next = cumulativeButton(saved ? draftQuestions(saved) : plan.nextReview, '이어 풀기');
    }
    const back = attempt.kind === 'immediate' ? button('오늘 학습으로', 'learn', '', !next) :
      button('복습으로', 'review', '', !next);
    return title(LABEL[attempt.kind] + ' 결과', attempt.date + attemptRange(attempt) + ' · ' + score.total + '문항 채점 완료') +
      '<div class="metrics">' + metric(percent(score), '정답률') + metric(score.correct + '개', '정답') +
      metric(score.wrong + '개', '오답') + metric(score.blank + '개', '미응답') + '</div>' +
      '<div class="actions">' + next + back + button('취약 단어 보기', 'weak') + '</div>' +
      '<section class="panel"><div class="toolbar"><h2>문항별 결과</h2><label>보기 <select class="input" id="result-filter">' +
      Object.entries(filters).map(([value, name]) => '<option value="' + value + '"' +
        (resultFilter === value ? ' selected' : '') + '>' + name + '</option>').join('') + '</select></label></div>' +
      (!rows ? '<p class="empty">해당하는 문항이 없습니다.</p>' : '<div class="table-wrap"><table><thead><tr>' +
      ['번호', '단어', '내 답', '인정되는 뜻', '채점', '표시'].map(h => '<th scope="col">' + h + '</th>').join('') +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>') + '</section>';
  }

  function wordScreen() {
    return title('단어장', '번호, 영어 단어, 한글 발음, 뜻 또는 토익 표현으로 검색할 수 있습니다.') +
      '<section class="panel"><div class="toolbar"><input type="search" id="word-search" class="input" ' +
      'aria-label="단어 검색" placeholder="예: 301 또는 계약" value="' + escape(search) + '">' +
      '<label>범위 <select class="input" id="word-scope"><option value="all">전체 1,200개</option>' +
      '<option value="learned"' + (wordScope === 'learned' ? ' selected' : '') + '>학습 완료</option></select></label></div>' +
      '<div id="word-list">' + wordList() + '</div></section>';
  }

  function wordList() {
    const { learnedIds } = knowledge(state);
    const query = search.toLowerCase().trim();
    const list = words.filter(w => (wordScope === 'all' || learnedIds.has(w.id)) &&
      (!query || ( /^\d+$/.test(query) ? w.id === Number(query) :
        [w.word, w.pronunciation, ...w.meanings, ...w.expressions].some(x => x.toLowerCase().includes(query)))));
    const max = Math.max(0, Math.ceil(list.length / SET) - 1);
    page = Math.min(page, max);
    return '<div class="toolbar subtitle"><small aria-live="polite">' + list.length + '개' +
      (list.length ? ' · ' + (page + 1) + ' / ' + (max + 1) + '쪽' : '') + '</small>' +
      '<div>' + (page > 0 ? button('이전', 'word-page', 'data-index="' + (page - 1) + '"') : '') + ' ' +
      (page < max ? button('다음', 'word-page', 'data-index="' + (page + 1) + '"') : '') + '</div></div>' +
      wordTable(list.slice(page * SET, (page + 1) * SET));
  }

  function weakScreen() {
    const k = knowledge(state);
    const weak = k.weak.filter(id => k.learnedIds.has(id));
    const saved = availableDrafts(state).weak;
    return title('취약 단어', '최근 시험에서 틀렸거나 비워 둔 단어, 직접 헷갈림을 표시한 단어입니다.') +
      '<section class="panel"><div class="toolbar"><h2>재시험 대상 ' + weak.length + '개</h2>' +
      (saved || weak.length ? button(saved ? '취약 단어 재시험 이어 풀기' : '취약 단어 재시험', 'start-weak', '', true) : '') + '</div>' +
      wordTable(weak.map(id => words[id - 1]), k.last) + '</section>';
  }

  function historyScreen() {
    const log = dailyLog(state.attempts);
    const stats = statsFor();
    return title('학습 기록', '장기 기억 정답률은 다음 학습일 이후의 누적 시험과 기존 001~300번 복습으로 계산합니다.') +
      '<div class="metrics">' + metric(percent(stats.immediate), '암기 직후') + metric(percent(stats.retention), '장기 기억') +
      metric(log.length + '일', '기록된 학습일') + metric(state.attempts.length + '회', '제출한 시험') + '</div>' +
      (log.length ? log.map(([date, day]) => {
        const contents = [
          ['신규 학습', day.newWords + '개'], ['암기 직후', formatPoints(points(day.immediate))],
          ['누적 시험', formatPoints(points(day.cumulative))], ['장기 기억', formatPoints(points(day.retention))],
          ['취약 재시험', formatPoints(points(day.weak))]
        ];
        return '<section class="panel"><h2>' + date + '</h2><div class="table-wrap"><table><thead><tr>' +
          contents.map(([name]) => '<th scope="col">' + name + '</th>').join('') +
          '</tr></thead><tbody><tr>' + contents.map(([, value]) => '<td>' + value + '</td>').join('') +
          '</tr></tbody></table></div><div class="actions">' +
          day.indices.map(i => {
            const attempt = state.attempts[i];
            const detail = attemptRange(attempt) || ' · ' + attempt.items.length + '문항';
            return button(LABEL[attempt.kind] + detail, 'open-result', 'data-index="' + i + '"');
          }).join('') + '</div></section>';
      }).join('') : '<section class="panel"><h2>기존 3일차까지 완료</h2><p class="subtitle muted">001~300번을 학습한 상태입니다. 이곳의 일별 성적은 첫 시험을 제출하면 채워집니다.</p></section>');
  }

  function exportScreen() {
    const { learnedIds } = knowledge(state);
    const batches = idsBetween(1, TOTAL / DAILY).map(day => {
      const first = 1 + (day - 1) * DAILY;
      const last = day * DAILY;
      const completed = idsBetween(first, last).filter(id => learnedIds.has(id)).length;
      const complete = completed === DAILY;
      const status = complete ? '학습 완료' : completed ? '학습 중' : '학습 예정';
      return '<button type="button" class="export-card' + (complete ? ' complete' : '') +
        '" data-do="export-rc" data-index="' + day + '" aria-label="' + day + '일차 ' + spanText(first, last) +
        '번 JSON 다운로드"><strong>' + spanText(first, last) + '번</strong><small>' + day + '일차 · ' +
        status + ' · JSON</small></button>';
    }).join('');
    return title('JSON 내보내기') +
      '<section class="panel"><h2>ChatGPT RC 출제용</h2><p class="subtitle muted">원하는 범위를 누르면 100단어를 내려받을 수 있습니다. 받은 JSON을 RC 대화에 첨부하세요.</p>' +
      '<div class="export-grid">' + batches + '</div></section>' +
      '<section class="panel"><h2>학습 기록과 백업</h2><p class="subtitle muted">' + (cloudEnabled ?
        '클라우드 저장이 완료되면 다른 기기에서도 같은 단어장에 로그인해 이어서 공부할 수 있습니다.' :
        '시험 답안과 진행 상황은 이 브라우저에 자동 저장됩니다. 다른 기기나 브라우저에서 이어 하려면 기록 JSON을 불러오세요.') +
      '</p>' +
      '<div class="actions">' + button('기록 JSON 다운로드', 'export-state') +
      button('기록 JSON 불러오기', 'import-state') + '<input id="import-state" type="file" accept=".json,application/json" hidden></div>' +
      '<div id="record-notices" role="status" hidden></div></section>';
  }

  function download(name, data) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  function startQuiz(kind, ids) {
    const existing = availableDrafts(state)[draftKey(kind, ids[0])];
    if (existing && existing === state.draft) {
      show('quiz');
      return;
    }
    if (!existing && !ids.length) return;
    const draft = existing ?? createDraft(kind, ids, dateAt());
    if (save(selectDraft(state, draft))) show('quiz');
  }

  app.addEventListener('input', e => {
    const target = e.target;
    if (target.matches('[data-answer]') && state.draft) {
      const answers = { ...state.draft.answers, [target.dataset.answer]: target.value };
      if (save({ ...state, draft: { ...state.draft, answers } })) {
        app.querySelector('#answered').textContent = answeredText();
      }
    } else if (target.id === 'word-search') {
      search = target.value;
      page = 0;
      app.querySelector('#word-list').innerHTML = wordList();
    }
  });

  app.addEventListener('change', async e => {
    const target = e.target;
    if (target.matches('[data-mark]')) {
      const id = Number(target.dataset.mark);
      const flags = new Set(state.marked);
      if (target.checked) flags.add(id);
      else flags.delete(id);
      if (save({ ...state, marked: [...flags] }) && (view === 'weak' || (view === 'result' && resultFilter === 'marked'))) render();
    } else if (target.id === 'word-scope') {
      wordScope = target.value;
      page = 0;
      app.querySelector('#word-list').innerHTML = wordList();
    } else if (target.id === 'flash-day') {
      selectedFlashDay = Number(target.value);
      render();
      app.querySelector('#flash-day')?.focus();
    } else if (target.id === 'skim-range') {
      skimPage = Number(target.value);
      render();
      app.querySelector('#skim-range').focus();
    } else if (target.id === 'result-filter') {
      resultFilter = target.value;
      render();
      app.querySelector('#result-filter').focus();
    } else if (target.id === 'import-state' && target.files.length) {
      try {
        const imported = verifyState(JSON.parse(await target.files[0].text()));
        if ((readError || hasProgress(state)) && !confirm('현재 학습 기록을 이 백업으로 바꿀까요?')) return;
        if (save(imported, true)) {
          setRecordNotice('학습 기록을 불러왔습니다.');
          show('export', false);
        }
      } catch (error) {
        setRecordNotice('기록을 불러올 수 없습니다. 이 앱에서 내보낸 기록 JSON을 선택하세요.');
      } finally {
        target.value = '';
      }
    }
  });

  document.querySelector('nav').addEventListener('click', e => {
    const next = e.target.closest('[data-view]')?.dataset.view;
    if (next) show(next);
  });

  document.addEventListener('keydown', e => {
    if (view !== 'flashcards' || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey ||
        e.shiftKey || e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    if (e.key === ' ') {
      if (e.target?.closest?.('nav, a[href]') || !visibleFlashIds(currentCards()).length) return;
      e.preventDefault();
      if (!e.repeat) toggleFlashcard('flash-flip');
      return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    moveFlashcard(e.key === 'ArrowLeft' ? -1 : 1);
  });

  app.addEventListener('click', e => {
    const target = e.target.closest('[data-do]');
    if (!target) return;
    const { do: action } = target.dataset;
    const index = Number(target.dataset.index);
    const date = dateAt();
    const plan = todayPlan(state, date);
    switch (action) {
      case 'learn': show('learn'); break;
      case 'review': show('review'); break;
      case 'skim': show('skim'); break;
      case 'weak': show('weak'); break;
      case 'start-cumulative': startQuiz('cumulative', plan.nextReview); break;
      case 'select-study-day':
        if (Number.isInteger(index) && index >= 1 && index <= TOTAL / DAILY) {
          selectedStudyDay = index;
          render();
          app.querySelector('[data-do="select-study-day"][data-index="' + index + '"]')?.focus();
        }
        break;
      case 'start-study':
        if (isSetStart(index)) {
          activeSet = index;
          selectedStudyDay = Math.ceil(index / DAILY);
          hidden = false;
          revealedMeanings.clear();
          show('study');
        }
        break;
      case 'start-flashcards':
        openFlashcards(activeSet, 'study');
        break;
      case 'pick-flashcards':
        openFlashcards(index, 'flash-pick');
        break;
      case 'back-from-flash': show(flashReturn); break;
      case 'back-to-study': show('study'); break;
      case 'flash-flip':
      case 'flash-check':
        toggleFlashcard(action);
        break;
      case 'flash-move':
        moveFlashcard(index);
        break;
      case 'flash-first': {
        if (saveCards({ ...currentCards(), position: 0 }, action)) {
          app.querySelector('.flash-face')?.scrollIntoView({ block: 'nearest' });
        }
        break;
      }
      case 'flash-filter': {
        const cards = currentCards();
        if (cards.remainingOnly === (index === 1)) break;
        const current = visibleFlashIds(cards)[cards.position];
        const next = { ...cards, remainingOnly: index === 1 };
        next.position = Math.max(0, visibleFlashIds(next).indexOf(current));
        saveCards(next, action, index);
        break;
      }
      case 'flash-complete': {
        const cards = currentCards();
        const ids = visibleFlashIds(cards);
        const current = ids[cards.position];
        if (current === undefined) break;
        const next = { ...cards, done: [...new Set([...cards.done, current])] };
        if (cards.remainingOnly) {
          if (cards.position >= ids.length - 1) next.position = 0;
        } else if (cards.position < SET - 1) next.position++;
        else if (next.done.length < SET) next.position = setIds(activeSet).find(id => !next.done.includes(id)) - activeSet;
        saveCards(next, action);
        break;
      }
      case 'flash-unmark': {
        const cards = currentCards();
        const current = visibleFlashIds(cards)[cards.position];
        saveCards({ ...cards, done: cards.done.filter(id => id !== current) }, 'flash-complete');
        break;
      }
      case 'toggle-gloss':
      case 'toggle-expressions':
        if (action === 'toggle-gloss') {
          hidden = !hidden;
          revealedMeanings.clear();
        } else expressionsVisible = !expressionsVisible;
        render();
        app.querySelector('[data-do="' + action + '"]')?.focus({ preventScroll: true });
        break;
      case 'toggle-meaning':
        if (revealedMeanings.has(index)) revealedMeanings.delete(index);
        else revealedMeanings.add(index);
        render();
        app.querySelector('[data-do="toggle-meaning"][data-index="' + index + '"]')?.focus({ preventScroll: true });
        break;
      case 'skim-page':
        skimPage = index;
        show('skim');
        break;
      case 'start-immediate':
        if (isSetStart(activeSet)) startQuiz('immediate', setIds(activeSet));
        break;
      case 'start-weak': {
        const progress = knowledge(state);
        startQuiz('weak', progress.weak.filter(id => progress.learnedIds.has(id)));
        break;
      }
      case 'quiz-page':
        if (state.draft && save({ ...state, draft: { ...state.draft, page: index } })) show('quiz');
        break;
      case 'submit-quiz': {
        if (!state.draft) break;
        const batch = draftQuestions(state.draft);
        const missing = batch.filter(id => grade(state.draft.answers[id] ?? '', words[id - 1]) === 'blank').length;
        if (missing && !confirm('미응답 ' + missing + '문항을 포함해 이번 시험을 제출할까요?')) break;
        if (save(completeAttempt(state, words))) {
          currentResult = state.attempts.length - 1;
          resultFilter = 'all';
          show('result');
        }
        break;
      }
      case 'open-result':
        currentResult = index;
        resultFilter = 'all';
        show('result');
        break;
      case 'override': {
        const attempts = state.attempts.map((attempt, i) => i !== currentResult ? attempt : {
          ...attempt, items: attempt.items.map(item => item.id !== index ? item : {
            ...item, override: item.override ? undefined : 'correct'
          })
        });
        if (save({ ...state, attempts })) render();
        break;
      }
      case 'word-page':
        page = index;
        app.querySelector('#word-list').innerHTML = wordList();
        break;
      case 'export-rc': {
        const batch = rcBatch(deck, index);
        download('TOEIC650-RC-' + batch.range.replace('–', '-') + '.json', batch);
        break;
      }
      case 'export-state': {
        const { writer, ...backup } = state;
        download('TOEIC650-study-' + date + '.json', { ...backup, baseline: INITIAL });
        break;
      }
      case 'import-state':
        app.querySelector('#import-state').click();
        break;
      case 'sync-use-cloud':
      case 'sync-use-device':
        resolveCloudConflict(action === 'sync-use-cloud');
        break;
    }
  });

  render();
  if (cloudEnabled) {
    window.addEventListener('focus', syncProgress);
    window.addEventListener('online', syncProgress);
    setInterval(() => { if (!document.hidden) void syncProgress(); }, 30000);
    void syncProgress();
  }
}

