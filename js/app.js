/* Grayum Stories — static app. All state is per-device (localStorage). */
'use strict';

/* ---------------- data ---------------- */
const STORIES = window.GS_STORIES;
const TRACKS = window.GS_TRACKS;
const EPISODES = window.GS_EPISODES;
const storyById = new Map(STORIES.map(s => [s.id, s]));
const pad2 = n => String(n).padStart(2, '0');
const trackSrc = n => 'audio/tracks/track-' + pad2(n) + '.mp3';
const episodeSrc = n => 'audio/episodes/episode-' + n + '.mp3';
const introSrc = id => 'audio/intros/intro-' + id + '.mp3';
const VIDEO_BY_STORY = {}; // videos held back until Matt is ready to roll them out (Dec 25, 2026)

function fmt(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + pad2(s);
}
function esc(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ---------------- persistent per-device state ---------------- */
const LS_KEY = 'grayum-stories-v1';
let S = { positions: {}, listened: {}, queue: [], intros: true, speed: 1, storyMode: 'order' };
try {
  const raw = localStorage.getItem(LS_KEY);
  if (raw) { const p = JSON.parse(raw); if (p && typeof p === 'object') S = Object.assign(S, p); }
} catch (e) { /* fresh state */ }
function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) {} }

/* ---------------- item descriptors ----------------
 * key: 's<id>' story | 'e<n>' episode | 't<n>' track
 * start/end are positions in the audio file (story = its window). */
function storyItem(story, startAt) {
  return {
    key: 's' + story.id, kind: 'story', id: story.id,
    title: story.title,
    sub: 'Story · ' + story.chapter,
    src: trackSrc(story.track),
    start: startAt != null ? startAt : story.start,
    freshStart: story.start,
    end: story.end,
    len: story.end - story.start,
    story
  };
}
function episodeItem(ep) {
  return {
    key: 'e' + ep.n, kind: 'episode', id: ep.n,
    title: ep.title,
    sub: 'The Kitchen Table · Episode ' + ep.n,
    src: episodeSrc(ep.n),
    start: 0, freshStart: 0, end: null, len: ep.dur, ep
  };
}
function trackItem(tr) {
  return {
    key: 't' + tr.n, kind: 'track', id: tr.n,
    title: 'Track ' + tr.n + ' — ' + tr.title,
    sub: 'Full Recordings',
    src: trackSrc(tr.n),
    start: 0, freshStart: 0, end: null, len: tr.dur, track: tr
  };
}
function itemForKey(key) {
  const kind = key[0], id = parseInt(key.slice(1), 10);
  if (kind === 's') { const st = storyById.get(id); return st ? storyItem(st) : null; }
  if (kind === 'e') { const ep = EPISODES.find(e => e.n === id); return ep ? episodeItem(ep) : null; }
  if (kind === 't') { const tr = TRACKS.find(t => t.n === id); return tr ? trackItem(tr) : null; }
  return null;
}

/* ---------------- player ---------------- */
const audio = new Audio();
audio.preload = 'auto';

/* A silent second element that warms the browser cache for a story's track
 * file while its host intro plays, so the story starts right when the intro
 * ends instead of pausing to fetch a big file and seek into it. */
const preloader = new Audio();
preloader.preload = 'auto';
let warmedKey = null;
function warmStorySrc(item, startAt) {
  if (!item || !item.src) return;
  if (warmedKey === item.key) return;
  warmedKey = item.key;
  preloader.src = item.src;
  preloader.load();
  const seekWhenReady = () => {
    preloader.removeEventListener('loadedmetadata', seekWhenReady);
    if (warmedKey !== item.key) return;
    try { preloader.currentTime = Math.min(startAt, Math.max(0, (preloader.duration || startAt + 1) - 0.2)); } catch (e) {}
  };
  preloader.addEventListener('loadedmetadata', seekWhenReady);
}
function stopWarm() {
  warmedKey = null;
  try { preloader.removeAttribute('src'); preloader.load(); } catch (e) {}
}

/* ---------------- sleep timer (Spotify-style) ----------------
 * Choice is minutes (5/10/15/30/45/60), 'end' (stop when the current item
 * finishes instead of advancing), or off. Minute timers count real time and
 * pause whatever is playing when they run out, even across item changes. */
let sleepEndsAt = null;  // epoch ms when a minute timer expires
let sleepAtEnd = false;  // stop at the end of the current item
let sleepTick = null;
function setSleepTimer(choice) {
  sleepAtEnd = choice === 'end';
  sleepEndsAt = (typeof choice === 'number' && choice > 0) ? Date.now() + choice * 60000 : null;
  if (sleepTick) { clearInterval(sleepTick); sleepTick = null; }
  if (sleepEndsAt) sleepTick = setInterval(sleepTickFn, 500);
  updateSleepUI();
}
function sleepTickFn() {
  if (!sleepEndsAt) return;
  if (Date.now() >= sleepEndsAt) {
    setSleepTimer(null);
    savePosition();
    audio.pause();
    updatePlayerUI();
    return;
  }
  updateSleepUI();
}
function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function updateSleepUI() {
  const btn = $('p-sleep');
  if (!btn) return;
  const active = !!sleepEndsAt || sleepAtEnd;
  btn.classList.toggle('active', active);
  btn.textContent = sleepEndsAt ? 'Sleep ' + fmtCountdown(sleepEndsAt - Date.now())
    : sleepAtEnd ? 'Sleep · end' : 'Sleep';
  document.querySelectorAll('.sleep-opt').forEach(o => {
    const v = o.getAttribute('data-sleep');
    const on = sleepAtEnd ? v === 'end'
      : sleepEndsAt ? (v !== 'off' && v !== 'end' && Math.abs(sleepEndsAt - Date.now() - Number(v) * 60000) < 30000)
      : v === 'off';
    o.classList.toggle('active', !!on);
  });
}
function openSleep() {
  closeQueue();
  const kind = cur && cur.item ? cur.item.kind : 'episode';
  $('sleep-end-opt').textContent = kind === 'story' ? 'End of story'
    : kind === 'track' ? 'End of recording' : 'End of episode';
  updateSleepUI();
  $('sleep-panel').hidden = false;
  $('sleep-scrim').hidden = false;
}
function closeSleep() { $('sleep-panel').hidden = true; $('sleep-scrim').hidden = true; }

let cur = null;        // { item, phase:'intro'|'main', bounded, atEnd, context:'section'|'queue'|'single', section, stopped }
let queueMode = false;
let pendingSeek = null;
let pendingPlay = false;
let lastPosSave = 0;
let shuffleHistory = []; // story ids played before the current one, in Shuffle mode (for Previous)
let scrubbing = false;   // true while the listener is dragging the seek slider

function sectionOf(item) {
  return item.kind === 'story' ? 'stories' : item.kind === 'episode' ? 'episodes' : 'recordings';
}

function playItem(item, opts) {
  opts = opts || {};
  // Starting something new cancels an end-of-item sleep timer (a minute
  // timer keeps counting). finishCurrent checks sleepAtEnd before it ever
  // advances here, so this never eats a timer that just fired.
  if (sleepAtEnd) { sleepAtEnd = false; updateSleepUI(); }
  // In Shuffle mode, remember where we came from so Previous can walk back.
  if (cur && cur.item && cur.item.kind === 'story' && item.kind === 'story' &&
      cur.item.id !== item.id && (opts.context || 'section') === 'section' &&
      (S.storyMode || 'order') === 'shuffle' && !opts.noHistory) {
    shuffleHistory.push(cur.item.id);
    if (shuffleHistory.length > 100) shuffleHistory.shift();
  }
  savePosition();
  const resume = opts.resume !== false;
  const saved = resume ? S.positions[item.key] : null;
  let startAt = item.start;
  if (opts.startAt != null) startAt = opts.startAt;
  else if (saved && saved.t > item.freshStart + 2 && (item.kind !== 'story' || saved.t < item.end - 2)) startAt = saved.t;
  else if (saved && item.kind !== 'story' && saved.t > 5) startAt = saved.t;

  cur = {
    item, phase: 'main', bounded: item.kind === 'story',
    atEnd: false,
    context: opts.context || 'section',
    section: sectionOf(item)
  };
  if (opts.context !== 'queue') queueMode = false;

  const wantIntro = item.kind === 'story' && S.intros && opts.intro !== false &&
    !(saved && startAt > item.freshStart + 2) && opts.startAt == null;
  if (wantIntro) {
    cur.phase = 'intro';
    setSrc(introSrc(item.id));
    audio.play().catch(() => {});
    warmStorySrc(item, startAt); // fetch the story's track position during the intro
  } else {
    stopWarm();
    startMain(startAt);
  }
  showPlayer();
  updatePlayerUI();
  renderLists();
}

function setSrc(src) {
  audio.src = src;
  audio.load(); // explicit load so re-setting the same file (e.g. Repeat mode) always restarts cleanly
  audio.playbackRate = S.speed || 1;
}

function startMain(startAt, autoplay) {
  if (!cur) return;
  cur.phase = 'main';
  setSrc(cur.item.src);
  pendingSeek = startAt;
  // play only after the seek lands, so a story never starts from the top of its track file
  pendingPlay = autoplay !== false;
}

audio.addEventListener('loadedmetadata', () => {
  if (pendingSeek != null && isFinite(audio.duration)) {
    try { audio.currentTime = Math.min(pendingSeek, Math.max(0, audio.duration - 0.2)); } catch (e) {}
    pendingSeek = null;
  }
  if (pendingPlay) {
    pendingPlay = false;
    audio.play().catch(() => {});
  }
  updatePlayerUI();
  updateMediaSession();
});

audio.addEventListener('ended', () => {
  updatePlayIcon();
  if (!cur) return;
  if (cur.phase === 'intro') { startMain(cur.item.start, !cur.stopped); return; }
  finishCurrent();
});

audio.addEventListener('error', () => {
  if (!cur) return;
  if (cur.phase === 'intro') { startMain(cur.item.start, !cur.stopped); } // missing intro clip — go straight to the story
});

/* The play/pause icon is driven by the audio element's real events, so it
   always matches what is actually playing, wherever playback started. */
audio.addEventListener('play', () => { updatePlayIcon(); updatePlayerUI(); updateMediaSession(); });
audio.addEventListener('playing', () => { updatePlayIcon(); });
audio.addEventListener('waiting', () => { updatePlayIcon(); });
audio.addEventListener('pause', () => { savePosition(); updatePlayIcon(); updatePlayerUI(); });

audio.addEventListener('timeupdate', () => {
  if (!cur || cur.phase !== 'main') { updateProgress(); return; }
  const it = cur.item;
  if (it.kind === 'story' && cur.bounded && audio.currentTime >= it.end - 0.05) {
    audio.pause();
    finishCurrent();
    return;
  }
  const now = Date.now();
  if (now - lastPosSave > 4000) { lastPosSave = now; savePosition(); }
  updateProgress();
  updatePositionState();
});

function savePosition() {
  if (!cur || cur.stopped || cur.phase !== 'main' || !isFinite(audio.duration) || audio.duration === 0) return;
  const it = cur.item, t = audio.currentTime;
  if (it.kind === 'story') {
    if (t > it.freshStart + 3 && t < it.end - 3) S.positions[it.key] = { t, at: Date.now() };
    else if (t <= it.freshStart + 3) delete S.positions[it.key];
  } else {
    if (t > 5 && t < audio.duration - 10) S.positions[it.key] = { t, at: Date.now() };
    else if (t <= 5) delete S.positions[it.key];
  }
  save();
}

function markListened(item) {
  if (!S.listened[item.key]) { S.listened[item.key] = true; }
  delete S.positions[item.key];
  save();
}

function nextInSection(item) {
  if (item.kind === 'story') {
    const i = STORIES.findIndex(s => s.id === item.id);
    return i >= 0 && i < STORIES.length - 1 ? storyItem(STORIES[i + 1]) : null;
  }
  if (item.kind === 'episode') {
    const ep = EPISODES.find(e => e.n === item.id + 1);
    return ep ? episodeItem(ep) : null;
  }
  const tr = TRACKS.find(t => t.n === item.id + 1);
  return tr ? trackItem(tr) : null;
}
function prevInSection(item) {
  if (item.kind === 'story') {
    const i = STORIES.findIndex(s => s.id === item.id);
    return i > 0 ? storyItem(STORIES[i - 1]) : null;
  }
  if (item.kind === 'episode') {
    const ep = EPISODES.find(e => e.n === item.id - 1);
    return ep ? episodeItem(ep) : null;
  }
  const tr = TRACKS.find(t => t.n === item.id - 1);
  return tr ? trackItem(tr) : null;
}

/* The current item finished (story reached its window end, or file ended). */
function finishCurrent() {
  if (!cur || cur.atEnd) return; // restAtEnd's seek re-fires timeupdate; finishing twice must not advance
  const item = cur.item;
  markListened(item);
  if (sleepAtEnd) {
    // Sleep timer: stop here instead of advancing, whatever the mode.
    sleepAtEnd = false;
    updateSleepUI();
    restAtEnd(item);
    return;
  }
  if (cur.context === 'single') {
    // Single play (e.g. the Fact of the Day hero): never advance to another
    // story — but Repeat still replays this story, same as a Stories play.
    if (item.kind === 'story' && (S.storyMode || 'order') === 'repeat') {
      const st = storyById.get(item.id);
      if (st) { playItem(storyItem(st), { context: 'single', startAt: st.start, resume: false }); return; }
    }
    restAtEnd(item);
    return;
  }
  if (cur.context === 'queue' && queueMode) {
    if (S.queue.length && S.queue[0] === item.id) { S.queue.shift(); save(); }
    renderQueue();
    const nxtId = S.queue[0];
    if (nxtId != null) {
      const st = storyById.get(nxtId);
      if (st) { playItem(storyItem(st), { context: 'queue' }); queueMode = true; return; }
    }
    queueMode = false;
    restAtEnd(item);
    return;
  }
  if (item.kind === 'story') {
    // Stories playback mode governs section plays of stories only —
    // never queue playback, episodes, or recordings.
    const mode = S.storyMode || 'order';
    if (mode === 'single') { restAtEnd(item); return; }
    if (mode === 'repeat') {
      const st = storyById.get(item.id);
      if (st) { playItem(storyItem(st), { context: 'section', startAt: st.start, resume: false }); return; }
    } else if (mode === 'shuffle') {
      const pool = STORIES.filter(s => s.id !== item.id);
      if (pool.length) {
        playItem(storyItem(pool[Math.floor(Math.random() * pool.length)]), { context: 'section' });
        return;
      }
      restAtEnd(item);
      return;
    } else if (mode === 'loop') {
      playItem(nextInSection(item) || storyItem(STORIES[0]), { context: 'section' });
      return;
    }
    // 'order': fall through to the plain sequential advance below.
  }
  const nxt = nextInSection(item);
  if (nxt) { playItem(nxt, { context: 'section' }); return; }
  restAtEnd(item);
}

function restAtEnd(item) {
  cur.atEnd = true;
  if (item.kind === 'story' && isFinite(audio.currentTime)) {
    // sit paused on the last moment of the window
    try { audio.currentTime = Math.min(audio.currentTime, item.end); } catch (e) {}
  }
  updatePlayerUI();
  renderLists();
  renderContinue();
}

function togglePlay() {
  if (!cur) return;
  if (audio.paused) {
    if (cur.stopped) {
      // After Stop: play again from the item's beginning (intro first, if on).
      cur.stopped = false;
      if (cur.phase === 'main' && pendingSeek != null) { pendingPlay = true; updatePlayerUI(); return; }
      audio.play().catch(() => {});
      updatePlayerUI();
      return;
    }
    if (cur.phase === 'main' && cur.item.kind === 'story' && cur.atEnd) {
      if (cur.context === 'single') {
        // Single play rests at the end; pressing play again restarts this story's window.
        cur.bounded = true; cur.atEnd = false;
        startMain(cur.item.start);
        return;
      }
      if (isFinite(audio.duration) && audio.currentTime >= audio.duration - 0.3) {
        // at the very end of the track file: start the story over
        cur.bounded = true; cur.atEnd = false;
        startMain(cur.item.freshStart);
        return;
      }
      // continue past the story's window end
      cur.bounded = false; cur.atEnd = false;
    }
    audio.play().catch(() => {});
  } else {
    audio.pause();
  }
  updatePlayerUI();
}

function playQueue() {
  const id = S.queue[0];
  if (id == null) { toast('The queue is empty'); return; }
  const st = storyById.get(id);
  if (!st) return;
  queueMode = true;
  playItem(storyItem(st), { context: 'queue' });
  queueMode = true;
  closeQueue();
}

/* ---------------- queue ---------------- */
function toggleQueue(id) {
  const i = S.queue.indexOf(id);
  if (i >= 0) { S.queue.splice(i, 1); toast('Removed from queue'); }
  else { S.queue.push(id); toast('Added to queue'); }
  if (queueMode && cur && cur.item.kind === 'story' && cur.context === 'queue' && S.queue.indexOf(cur.item.id) === -1) {
    // current story was dequeued while playing in queue mode; let it finish as a section play
    cur.context = 'section';
    queueMode = false;
  }
  save();
  renderQueue();
  renderLists();
  updateQueueBadges();
}
function moveQueue(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= S.queue.length) return;
  const t = S.queue[i]; S.queue[i] = S.queue[j]; S.queue[j] = t;
  save(); renderQueue();
}
function removeQueue(i) { S.queue.splice(i, 1); save(); renderQueue(); renderLists(); updateQueueBadges(); }
function clearQueue() { S.queue = []; save(); renderQueue(); renderLists(); updateQueueBadges(); }
function updateQueueBadges() {
  const n = S.queue.length;
  [['queue-badge'], ['queue-badge-2']].forEach(([id]) => {
    const el = document.getElementById(id);
    el.hidden = n === 0; el.textContent = n;
  });
}

/* ---------------- views / tabs ---------------- */
let currentTab = 'home';
let currentView = 'home'; // home|episodes|stories|recordings|search|story
let detailStoryId = null;

function showView(name) {
  currentView = name;
  document.querySelectorAll('video').forEach(v => { try { v.pause(); } catch (e) {} });
  ['home', 'episodes', 'stories', 'recordings', 'search', 'story'].forEach(v => {
    document.getElementById('view-' + v).hidden = v !== name;
  });
  document.querySelectorAll('.tab').forEach(t => {
    t.classList.toggle('active', t.dataset.tab === name);
  });
  window.scrollTo(0, 0);
}
function goTab(name) {
  closeQueue(); // switching tabs always dismisses the Up next panel
  closeSleep();
  currentTab = name;
  if (location.hash) history.pushState(null, '', location.pathname + location.search);
  showView(name);
}

function openStory(id, pushHash = true) {
  const st = storyById.get(id);
  if (!st) return;
  detailStoryId = id;
  renderDetail(st);
  showView('story');
  if (pushHash && location.hash !== '#/story/' + id) {
    history.pushState(null, '', '#/story/' + id);
  }
}
function closeStory() {
  if (location.hash) history.pushState(null, '', location.pathname + location.search);
  showView(currentTab);
}
function route() {
  const m = location.hash.match(/^#\/story\/(\d+)$/);
  if (m) { openStory(parseInt(m[1], 10), false); }
  else if (currentView === 'story') { showView(currentTab); }
}
window.addEventListener('hashchange', route);
window.addEventListener('popstate', route);

/* ---------------- rendering ---------------- */
const $ = id => document.getElementById(id);

function playBtnSVG() {
  return '<svg viewBox="0 0 24 24" width="20" height="20"><polygon points="7,4 20,12 7,20" fill="currentColor"/></svg>';
}
function rowProgressHTML(item) {
  const p = S.positions[item.key];
  if (!p) return '';
  const done = item.kind === 'story' ? (p.t - item.freshStart) / item.len : p.t / item.len;
  const pct = Math.max(0, Math.min(100, done * 100));
  return '<div class="row-progress"><div style="width:' + pct + '%"></div></div>';
}
function isPlaying(key) { return cur && cur.item.key === key && cur.phase === 'main'; }

function renderEpisodes() {
  $('episode-list').innerHTML = EPISODES.map(ep => {
    const it = episodeItem(ep);
    return '<div class="row tappable' + (isPlaying(it.key) ? ' playing' : '') + '" data-play-ep="' + ep.n + '" role="button" aria-label="Play episode ' + ep.n + '">' +
      '<span class="row-num">' + ep.n + '</span>' +
      '<span class="row-main"><span class="row-title">' + esc(ep.title) + '</span>' +
      '<span class="row-sub" style="display:block">Episode ' + ep.n + ' · ' + fmt(ep.dur) + '</span>' +
      rowProgressHTML(it) + '</span>' +
      (S.listened[it.key] ? '<span class="check" title="Listened">✓</span>' : '') +
      '</div>';
  }).join('');
}

function renderTracks() {
  $('track-list').innerHTML = TRACKS.map(tr => {
    const it = trackItem(tr);
    return '<div class="row tappable' + (isPlaying(it.key) ? ' playing' : '') + '" data-play-track="' + tr.n + '" role="button" aria-label="Play track ' + tr.n + '">' +
      '<span class="row-num">' + tr.n + '</span>' +
      '<span class="row-main"><span class="row-title">' + esc(tr.title) + '</span>' +
      '<span class="row-sub" style="display:block">Track ' + tr.n + ' · ' + fmt(tr.dur) + '</span>' +
      rowProgressHTML(it) + '</span>' +
      (S.listened[it.key] ? '<span class="check" title="Listened">✓</span>' : '') +
      '</div>';
  }).join('');
}

function renderStories() {
  const chapters = [];
  const byChapter = new Map();
  STORIES.forEach(st => {
    if (!byChapter.has(st.chapter)) { byChapter.set(st.chapter, []); chapters.push(st.chapter); }
    byChapter.get(st.chapter).push(st);
  });
  $('story-list').innerHTML = chapters.map(ch => {
    const rows = byChapter.get(ch).map(st => {
      const it = storyItem(st);
      const inQ = S.queue.includes(st.id);
      return '<div class="row tappable' + (isPlaying(it.key) ? ' playing' : '') + '" data-play-story="' + st.id + '" role="button" aria-label="Play ' + esc(st.title) + '">' +
        '<span class="row-main"><span class="row-title">' + esc(st.title) + '</span>' +
        '<span class="row-sub" style="display:block">' + fmt(st.end - st.start) + ' · Track ' + st.track + '</span>' +
        rowProgressHTML(it) + '</span>' +
        (S.listened[it.key] ? '<span class="check" title="Listened">✓</span>' : '') +
        '<button class="btn-small' + (inQ ? ' in-queue' : '') + '" data-queue-story="' + st.id + '">' + (inQ ? '✓ Queued' : '+ Queue') + '</button>' +
        '</div>';
    }).join('');
    return '<h3 class="chapter-title">' + esc(ch) + '</h3><div class="list">' + rows + '</div>';
  }).join('');
}

function renderContinue() {
  const entries = Object.keys(S.positions)
    .map(k => ({ key: k, p: S.positions[k], item: itemForKey(k) }))
    .filter(e => e.item && !S.listened[e.key])
    .sort((a, b) => b.p.at - a.p.at);
  $('continue-wrap').hidden = entries.length === 0;
  $('continue-row').innerHTML = entries.map(e => {
    const left = e.item.kind === 'story' ? e.item.end - e.p.t : e.item.len - e.p.t;
    const done = e.item.kind === 'story' ? (e.p.t - e.item.freshStart) / e.item.len : e.p.t / e.item.len;
    const kindLabel = e.item.kind === 'story' ? 'Story' : e.item.kind === 'episode' ? 'Kitchen Table' : 'Recording';
    return '<button class="continue-card" data-resume="' + e.key + '">' +
      '<span class="cc-kind">' + kindLabel + '</span>' +
      '<span class="cc-title" style="display:block">' + esc(e.item.title) + '</span>' +
      '<span class="cc-left">' + fmt(left) + ' left</span>' +
      '<span class="mini-progress" style="display:block"><div style="width:' + Math.max(0, Math.min(100, done * 100)) + '%"></div></span>' +
      '</button>';
  }).join('');
}

function renderFact() {
  // daily.js works on registry-shaped objects (storyId/title/daily)
  const fact = window.GSDaily.factForDate(new Date(),
    STORIES.map(s => ({ storyId: s.id, title: s.title, daily: s.daily })));
  $('fact-kicker').textContent = fact.kind === 'daily' ? 'Fact of the Day' : fact.label;
  $('fact-label').textContent = fact.kind === 'daily' ? '' : 'Fact of the Day';
  $('fact-text').textContent = fact.fact;
  $('fact-credit').innerHTML = fact.story ? 'From the story <strong>' + esc(fact.story.title) + '</strong>' : '';
  const fvideo = VIDEO_BY_STORY[fact.storyId];
  $('fact-video-wrap').hidden = !fvideo;
  if (fvideo) { const fv = $('fact-video'); if (fv.getAttribute('src') !== fvideo) { fv.src = fvideo; fv.poster = fvideo.replace(/\.mp4$/, '.jpg'); } }
  $('fact-play').onclick = () => {
    const st = storyById.get(fact.storyId);
    if (!st) return;
    // Fact of the Day hero play is single play: it stops when the story's
    // window ends instead of advancing to the next story.
    playItem(storyItem(st, fact.customSec != null ? fact.customSec : undefined), { context: 'single' });
  };
  $('fact-more').onclick = () => { if (fact.storyId != null) openStory(fact.storyId); };
}

function renderDetail(st) {
  const it = storyItem(st);
  const video = VIDEO_BY_STORY[st.id];
  $('story-detail').innerHTML =
    '<div class="detail-title">' + esc(st.title) + '</div>' +
    '<div class="detail-meta"><span class="gold">' + esc(st.chapter) + '</span> · Track ' + st.track +
    ' · starts at ' + fmt(st.start) + ' · ' + fmt(st.end - st.start) + ' long' +
    (S.listened[it.key] ? ' · <span class="listened-tag">✓ Listened</span>' : '') + '</div>' +
    (video ? '<video class="detail-video" controls preload="metadata" poster="' + video.replace(/\.mp4$/, '.jpg') + '" src="' + video + '"></video>' : '') +
    '<p class="detail-summary">' + esc(st.summary) + '</p>' +
    '<div class="detail-actions">' +
      '<button class="big-play" id="detail-play" aria-label="Play this story">' + playBtnSVG() + '</button>' +
      '<button class="btn-gold-outline" id="detail-queue">' + (S.queue.includes(st.id) ? '✓ In queue' : '+ Add to queue') + '</button>' +
      '<button class="btn-small" id="detail-copy">Copy link</button>' +
    '</div>' +
    (S.positions[it.key] ? '<p class="view-note">You left off ' + fmt(it.end - S.positions[it.key].t) + ' from the end — playing picks up where you stopped.</p>' : '');
  $('detail-play').onclick = () => playItem(storyItem(st), { context: 'section' });
  $('detail-queue').onclick = () => { toggleQueue(st.id); renderDetail(st); };
  $('detail-copy').onclick = async () => {
    const url = location.origin + location.pathname + '#/story/' + st.id;
    try { await navigator.clipboard.writeText(url); toast('Link copied'); }
    catch (e) {
      const ta = document.createElement('textarea');
      ta.value = url; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('Link copied'); } catch (e2) { toast(url); }
      ta.remove();
    }
  };
}

function renderQueue() {
  const el = $('queue-list');
  if (!S.queue.length) {
    el.innerHTML = '<div class="queue-empty">Nothing lined up yet. Add stories with the + Queue button and they’ll play back to back.</div>';
  } else {
    el.innerHTML = S.queue.map((id, i) => {
      const st = storyById.get(id);
      if (!st) return '';
      return '<div class="queue-item"><span class="qi-pos">' + (i + 1) + '</span>' +
        '<span class="qi-title">' + esc(st.title) + '</span>' +
        '<button class="qi-btn" data-q-up="' + i + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="Move up">↑</button>' +
        '<button class="qi-btn" data-q-down="' + i + '"' + (i === S.queue.length - 1 ? ' disabled' : '') + ' aria-label="Move down">↓</button>' +
        '<button class="qi-btn" data-q-remove="' + i + '" aria-label="Remove">×</button></div>';
    }).join('');
  }
  updateQueueBadges();
  updateNavButtons();
}

function renderLists() {
  renderEpisodes();
  renderTracks();
  renderStories();
  if (detailStoryId != null && currentView === 'story') {
    // keep checkmarks fresh without clobbering an in-progress video
    const v = document.querySelector('#story-detail video');
    if (!v || v.paused) renderDetail(storyById.get(detailStoryId));
  }
}

/* ---------------- player UI ---------------- */
function showPlayer() { $('player').hidden = false; }

function viewWindow() {
  if (!cur) return [0, 0];
  const it = cur.item;
  if (it.kind === 'story') {
    if (cur.bounded) return [it.start, it.end];
    return [it.freshStart, isFinite(audio.duration) ? audio.duration : it.end];
  }
  return [0, isFinite(audio.duration) ? audio.duration : it.len];
}

/* The span the seek slider covers right now: the intro clip during the
   intro phase, the story's window for a story, the whole file otherwise. */
function scrubWindow() {
  if (!cur) return [0, 0];
  if (cur.phase === 'intro') return [0, isFinite(audio.duration) ? audio.duration : 0];
  return viewWindow();
}

function paintSeek() {
  const el = $('p-seek');
  const max = parseFloat(el.max) || 0, v = parseFloat(el.value) || 0;
  const pct = max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0;
  el.style.backgroundImage = 'linear-gradient(90deg, var(--gold) ' + pct + '%, var(--surface-2) ' + pct + '%)';
}

function updateProgress() {
  if (!cur) return;
  const [a, b] = scrubWindow();
  const t = audio.currentTime || 0;
  const span = Math.max(0, b - a);
  const el = $('p-seek');
  el.max = span.toFixed(1);
  el.disabled = span <= 0;
  if (!scrubbing) {
    el.value = String(Math.max(0, Math.min(span, t - a)));
    $('p-elapsed').textContent = fmt(Math.max(0, t - a));
  }
  $('p-total').textContent = fmt(span);
  paintSeek();
  updatePlayIcon();
  updateNavButtons();
}

/* Icon state comes from the audio element itself: playing → pause icon,
   paused/ended → play icon. Called from the play/pause/playing/ended
   events and from timeupdate, so it converges to reality no matter
   which control started or stopped playback. */
function updatePlayIcon() {
  if (!cur) return;
  const playing = !audio.paused && !audio.ended;
  // SVG elements: the .hidden IDL property does not reflect to the hidden
  // attribute in some browsers (it becomes a no-op expando), so toggle the
  // attribute itself or the icons never actually swap.
  $('p-play-icon').toggleAttribute('hidden', playing);
  $('p-pause-icon').toggleAttribute('hidden', !playing);
}

function updateNavButtons() {
  const prev = $('p-prev'), next = $('p-next');
  if (!prev || !next) return;
  let canPrev = false, canNext = false;
  if (cur) {
    const item = cur.item;
    const intoItem = cur.phase === 'main'
      ? audio.currentTime - (item.kind === 'story' ? item.freshStart : 0) : 0;
    if (cur.context === 'single') {
      // Fact of the Day single play: no next or previous by design — except
      // Repeat mode, where Next restarts this story.
      if (item.kind === 'story' && (S.storyMode || 'order') === 'repeat') canNext = true;
    } else if (cur.context === 'queue' && queueMode) {
      const idx = S.queue.indexOf(item.id);
      canNext = idx >= 0 ? idx < S.queue.length - 1 : S.queue.length > 0;
      canPrev = false;
    } else if (item.kind === 'story') {
      const mode = S.storyMode || 'order';
      const i = STORIES.findIndex(s => s.id === item.id);
      if (mode === 'repeat') canNext = true;
      else if (mode === 'shuffle') canNext = STORIES.length > 1;
      else if (mode === 'loop') canNext = true;
      else if (mode === 'order') canNext = i >= 0 && i < STORIES.length - 1;
      // 'single': canNext stays false
      canPrev = i > 0 || intoItem > 3 || (mode === 'shuffle' && shuffleHistory.length > 0);
    } else {
      canNext = !!nextInSection(item);
      canPrev = !!prevInSection(item) || intoItem > 3;
    }
  }
  prev.disabled = !canPrev;
  next.disabled = !canNext;
}

function updatePlayerUI() {
  if (!cur) return;
  const it = cur.item;
  $('p-title').textContent = cur.phase === 'intro' ? it.title + ' — intro' : it.title;
  $('p-sub').textContent = it.sub;
  updatePlayIcon();
  updateProgress();
}

function updateMediaSession() {
  if (!('mediaSession' in navigator) || !cur) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: cur.item.title,
      artist: 'Walt & Henry Grayum',
      album: cur.item.sub
    });
  } catch (e) {}
}
function updatePositionState() {
  if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return;
  if (!isFinite(audio.duration) || audio.duration === 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      playbackRate: audio.playbackRate,
      position: Math.min(audio.currentTime, audio.duration)
    });
  } catch (e) {}
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => { audio.play().catch(() => {}); });
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('seekbackward', () => seekBy(-15));
  ms.setActionHandler('seekforward', () => seekBy(15));
  ms.setActionHandler('previoustrack', () => prevAction());
  ms.setActionHandler('nexttrack', () => nextAction());
  try { ms.setActionHandler('stop', () => stopAction()); } catch (e) {}
}

function seekBy(delta) {
  if (!cur || cur.phase !== 'main') return;
  const it = cur.item;
  const lo = it.kind === 'story' ? it.freshStart : 0;
  const hi = isFinite(audio.duration) ? audio.duration : it.end || it.len;
  audio.currentTime = Math.max(lo, Math.min(hi - 0.2, audio.currentTime + delta));
  updateProgress();
}
/* Manual Next in queue context: consume the head and move on, exactly like
   auto-advance, except a skipped story is not marked Listened. */
function queueAdvance() {
  if (!cur) return;
  const item = cur.item;
  if (S.queue.length && S.queue[0] === item.id) { S.queue.shift(); save(); }
  renderQueue();
  const nxtId = S.queue[0];
  if (nxtId != null) {
    const st = storyById.get(nxtId);
    if (st) { playItem(storyItem(st), { context: 'queue' }); queueMode = true; return; }
  }
  queueMode = false;
  restAtEnd(item);
}

function nextAction() {
  if (!cur) return;
  if (cur.context === 'single') {
    // Single play never advances to another item; in Repeat mode Next restarts this story.
    if (cur.item.kind === 'story' && (S.storyMode || 'order') === 'repeat') {
      const st = storyById.get(cur.item.id);
      if (st) playItem(storyItem(st), { context: 'single', startAt: st.start, resume: false });
    }
    return;
  }
  if (cur.context === 'queue' && queueMode) { queueAdvance(); return; }
  const item = cur.item;
  if (item.kind === 'story') {
    // Manual Next follows the Stories playback mode, like auto-advance does.
    const mode = S.storyMode || 'order';
    if (mode === 'single') return;
    if (mode === 'repeat') {
      const st = storyById.get(item.id);
      if (st) playItem(storyItem(st), { context: 'section', startAt: st.start, resume: false });
      return;
    }
    if (mode === 'shuffle') {
      const pool = STORIES.filter(s => s.id !== item.id);
      if (pool.length) playItem(storyItem(pool[Math.floor(Math.random() * pool.length)]), { context: 'section' });
      return;
    }
    if (mode === 'loop') {
      playItem(nextInSection(item) || storyItem(STORIES[0]), { context: 'section' });
      return;
    }
  }
  const nxt = nextInSection(item);
  if (nxt) playItem(nxt, { context: 'section' });
}
function prevAction() {
  if (!cur) return;
  const it = cur.item;
  const startRef = it.kind === 'story' ? it.freshStart : 0;
  if (cur.phase === 'main' && audio.currentTime - startRef > 3) {
    // well into the item: Previous first restarts it
    audio.currentTime = it.kind === 'story' ? (cur.bounded ? it.start : it.freshStart) : 0;
    updateProgress();
    return;
  }
  if (cur.context === 'single') return; // single play never jumps to another story
  if (cur.context === 'queue' && queueMode) return; // no previous in queue context
  if (it.kind === 'story' && (S.storyMode || 'order') === 'shuffle' && shuffleHistory.length) {
    const prevId = shuffleHistory.pop();
    const st = storyById.get(prevId);
    if (st) { playItem(storyItem(st), { context: 'section', noHistory: true }); return; }
  }
  const prv = prevInSection(it);
  if (prv) playItem(prv, { context: 'section' });
}

/* Stop: halt, rewind the item to its very beginning, and erase the saved
   resume position, so the next play starts fresh. A Listened checkmark,
   if the item was finished before, stays. */
function stopAction() {
  if (!cur) return;
  const item = cur.item;
  const context = cur.context, section = cur.section;
  audio.pause();
  delete S.positions[item.key];
  save();
  const wantIntro = item.kind === 'story' && S.intros;
  const wasIntro = cur.phase === 'intro';
  cur = {
    item, phase: wantIntro ? 'intro' : 'main', bounded: item.kind === 'story',
    atEnd: false, context, section, stopped: true
  };
  if (wantIntro) {
    if (wasIntro) {
      try { audio.currentTime = 0; } catch (e) {}
    } else {
      setSrc(introSrc(item.id)); // rest paused at the top of the intro
    }
  } else {
    setSrc(item.src);
    pendingSeek = item.start;
    pendingPlay = false;
  }
  updatePlayerUI();
  updateProgress();
  renderLists();
  renderContinue();
}

/* ---------------- search ---------------- */
let searchIndex = null, searchIndexLoading = false, pendingQuery = '';
async function ensureSearchIndex() {
  if (searchIndex || searchIndexLoading) return;
  searchIndexLoading = true;
  $('search-status').textContent = 'Loading the recordings’ words…';
  try {
    searchIndex = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'data/search-index.json?v=18', true);
      xhr.onload = () => {
        if (xhr.status === 200 || xhr.status === 0) {
          try { resolve(JSON.parse(xhr.responseText)); } catch (e) { reject(e); }
        } else reject(new Error('HTTP ' + xhr.status));
      };
      xhr.onerror = () => reject(new Error('network error'));
      xhr.send();
    });
    $('search-status').textContent = '';
    if (pendingQuery) runSearch(pendingQuery);
  } catch (e) {
    $('search-status').textContent = 'Transcript search could not load. Title and summary search still works.';
    searchIndex = {};
    if (pendingQuery) runSearch(pendingQuery);
  }
}
function highlight(text, q) {
  const safe = esc(text);
  const qSafe = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return safe.replace(new RegExp('(' + qSafe + ')', 'gi'), '<mark>$1</mark>');
}
function runSearch(raw) {
  const q = raw.trim();
  const box = $('search-results');
  if (q.length < 2) {
    box.innerHTML = q ? '<p class="view-note">Keep typing — two letters or more.</p>' : '';
    return;
  }
  const ql = q.toLowerCase();
  const words = ql.split(/\s+/).filter(Boolean);
  const contains = (text) => {
    const t = text.toLowerCase();
    return t.includes(ql) || words.every(w => t.includes(w));
  };
  const storyHits = STORIES.filter(st => contains(st.title) || contains(st.summary) || (st.daily && contains(st.daily))).slice(0, 25);
  let html = '';
  if (storyHits.length) {
    html += '<div class="search-group">Stories</div><div class="list">' + storyHits.map(st => {
      const it = storyItem(st);
      return '<div class="row"><button class="row-play" data-play-story="' + st.id + '">' + playBtnSVG() + '</button>' +
        '<span class="row-main" data-open-story="' + st.id + '" style="cursor:pointer"><span class="row-title">' + highlight(st.title, q) + '</span>' +
        '<span class="row-sub" style="display:block">' + esc(st.chapter) + ' · ' + fmt(st.end - st.start) + '</span></span>' +
        (S.listened[it.key] ? '<span class="check">✓</span>' : '') + '</div>';
    }).join('') + '</div>';
  }
  if (searchIndex) {
    const sentHits = [];
    for (const st of STORIES) {
      const entry = searchIndex[String(st.id)];
      if (!entry || !entry.sentences) continue;
      let per = 0;
      for (const sent of entry.sentences) {
        if (per >= 3 || sentHits.length >= 40) break;
        if (contains(sent)) { sentHits.push({ st, sent }); per++; }
      }
      if (sentHits.length >= 40) break;
    }
    if (sentHits.length) {
      html += '<div class="search-group">In their own words</div>' + sentHits.map(h =>
        '<button class="sentence-result" data-open-story="' + h.st.id + '"><span class="sr-story" style="display:block">' + esc(h.st.title) + '</span>' +
        '<span class="sr-text">“…' + highlight(h.sent, q) + '”</span></button>'
      ).join('');
    }
  } else {
    html += '<p class="view-note">Searching what they actually said…</p>';
  }
  box.innerHTML = html || '<p class="view-note">Nothing found for “' + esc(q) + '”. Try a name, a place, or a word they might have said.</p>';
}

/* ---------------- toast ---------------- */
let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

/* ---------------- queue panel ---------------- */
function openQueue() { $('queue-panel').hidden = false; $('queue-scrim').hidden = false; renderQueue(); }
function closeQueue() { $('queue-panel').hidden = true; $('queue-scrim').hidden = true; }

/* ---------------- stories playback mode ---------------- */
function renderModeControl() {
  const mode = S.storyMode || 'order';
  document.querySelectorAll('.mode-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
}

/* ---------------- global click delegation ---------------- */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-play-story],[data-play-ep],[data-play-track],[data-open-story],[data-queue-story],[data-resume],[data-goto],[data-q-up],[data-q-down],[data-q-remove],[data-close-search]');
  if (!t) return;
  if (t.dataset.playStory) { const st = storyById.get(+t.dataset.playStory); if (st) playItem(storyItem(st), { context: 'section' }); }
  else if (t.dataset.playEp) { const ep = EPISODES.find(x => x.n === +t.dataset.playEp); if (ep) playItem(episodeItem(ep), { context: 'section' }); }
  else if (t.dataset.playTrack) { const tr = TRACKS.find(x => x.n === +t.dataset.playTrack); if (tr) playItem(trackItem(tr), { context: 'section' }); }
  else if (t.dataset.openStory) { openStory(+t.dataset.openStory); }
  else if (t.dataset.queueStory) { toggleQueue(+t.dataset.queueStory); }
  else if (t.dataset.resume) { const it = itemForKey(t.dataset.resume); if (it) playItem(it, { context: 'section' }); }
  else if (t.dataset.goto) { goTab(t.dataset.goto); }
  else if (t.dataset.qUp !== undefined && t.dataset.qUp !== '') { moveQueue(+t.dataset.qUp, -1); }
  else if (t.dataset.qDown !== undefined && t.dataset.qDown !== '') { moveQueue(+t.dataset.qDown, 1); }
  else if (t.dataset.qRemove !== undefined && t.dataset.qRemove !== '') { removeQueue(+t.dataset.qRemove); }
  else if (t.hasAttribute('data-close-search')) { goTab(currentTab); }
});

/* ---------------- wiring ---------------- */
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => goTab(tab.dataset.tab));
});
$('btn-queue').addEventListener('click', openQueue);
$('p-queue').addEventListener('click', openQueue);
$('queue-close').addEventListener('click', closeQueue);
$('queue-scrim').addEventListener('click', closeQueue);
$('p-sleep').addEventListener('click', openSleep);
$('sleep-close').addEventListener('click', closeSleep);
$('sleep-scrim').addEventListener('click', closeSleep);
document.querySelectorAll('.sleep-opt').forEach(o => o.addEventListener('click', () => {
  const v = o.getAttribute('data-sleep');
  setSleepTimer(v === 'off' ? null : v === 'end' ? 'end' : Number(v));
  closeSleep();
}));
$('queue-play').addEventListener('click', playQueue);
$('queue-clear').addEventListener('click', clearQueue);
$('story-back').addEventListener('click', closeStory);
$('btn-search').addEventListener('click', () => { showView('search'); ensureSearchIndex(); setTimeout(() => $('search-input').focus(), 50); });
$('p-play').addEventListener('click', togglePlay);
$('p-prev').addEventListener('click', prevAction);
$('p-next').addEventListener('click', nextAction);
$('p-stop').addEventListener('click', stopAction);
$('p-back').addEventListener('click', () => seekBy(-15));
$('p-fwd').addEventListener('click', () => seekBy(15));
$('p-speed').addEventListener('change', e => {
  S.speed = parseFloat(e.target.value) || 1;
  audio.playbackRate = S.speed;
  save();
});
/* Seek slider: while dragging, the time label follows the thumb but the
   audio is left alone; the seek itself lands on release ('change'). */
const seekEl = $('p-seek');
seekEl.addEventListener('input', () => {
  scrubbing = true;
  $('p-elapsed').textContent = fmt(parseFloat(seekEl.value) || 0);
  paintSeek();
});
seekEl.addEventListener('change', () => {
  if (cur) {
    const [a] = scrubWindow();
    try { audio.currentTime = a + (parseFloat(seekEl.value) || 0); } catch (e) {}
  }
  scrubbing = false;
  updateProgress();
});
seekEl.addEventListener('pointerdown', () => { scrubbing = true; });
seekEl.addEventListener('pointercancel', () => { scrubbing = false; updateProgress(); });
audio.addEventListener('seeked', () => { if (!scrubbing) updateProgress(); });
let searchDebounce = null;
$('search-input').addEventListener('input', e => {
  pendingQuery = e.target.value;
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => { ensureSearchIndex(); runSearch(pendingQuery); }, 180);
});
document.querySelectorAll('.mode-btn').forEach(b => {
  b.addEventListener('click', () => {
    S.storyMode = b.dataset.mode;
    save();
    renderModeControl();
  });
});
document.querySelectorAll('[data-intros-toggle]').forEach(el => {
  el.checked = S.intros;
  el.addEventListener('change', () => {
    S.intros = el.checked;
    document.querySelectorAll('[data-intros-toggle]').forEach(x => { x.checked = S.intros; });
    save();
    toast(S.intros ? 'Story intros on' : 'Story intros off');
  });
});
document.addEventListener('visibilitychange', () => { if (document.hidden) savePosition(); });
window.addEventListener('beforeunload', savePosition);

/* ---------------- init ---------------- */
window.GS_APP = { audio, preloader, getWarmedKey: () => warmedKey, getCur: () => cur, state: S, playItem, storyItem, episodeItem, trackItem,
  setSleepTimer, getSleepState: () => ({ endsAt: sleepEndsAt, atEnd: sleepAtEnd }) };
$('p-speed').value = String(S.speed || 1);
renderModeControl();
renderFact();
renderLists();
renderContinue();
renderQueue();
route();
