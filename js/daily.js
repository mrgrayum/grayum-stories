/*
 * Grayum Stories — Fact of the Day (shared rotation, no server).
 *
 * The daily fact is a pure function of the calendar date, so every visitor
 * sees the same fact on the same day. Starting at EPOCH (2026-12-25) the
 * algorithm walks day by day to the requested date, maintaining a shuffled
 * deck of every story that has a Daily line (the pool) and a used-set:
 *
 *   - Pin days (fixed family dates and holidays, tables below) serve their
 *     pinned fact. If the pinned story is in the pool and not yet used this
 *     cycle, it is marked used so it is not served again this cycle; if it
 *     was already used, the date wins and it serves anyway.
 *   - Normal days serve the next unused card from the deck.
 *   - When the deck is exhausted, a new cycle begins: the used-set clears,
 *     the pool reshuffles with a different seed, and the new deck's first
 *     card is never the last fact served.
 *
 * No fact repeats on a normal day until every pool fact has been used.
 *
 * Works in the browser (window.GSDaily) and in Node (module.exports) so the
 * exact shipping code is what the simulation test exercises.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GSDaily = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var EPOCH = { y: 2026, m: 11, d: 25 }; // 2026-12-25 (local time)
  var CYCLE_SEED_BASE = 20261225;        // fixed seed for cycle 1

  function nthWeekday(year, month, weekday, n) { // month 0-based, weekday 0 = Sunday
    var d = new Date(year, month, 1);
    var add = (weekday - d.getDay() + 7) % 7;
    return new Date(year, month, 1 + add + (n - 1) * 7);
  }

  // Fixed family dates. `story` is a title fragment resolved against the
  // registry, as in the reference prototype. Dec 25 is a custom moment
  // (Track 5 at 800s) that resolves to story 93.
  var FIXED = {
    '01-12': { label: 'On this day · January 12, 1935', fact: 'Henry and Walt’s mother was born on January 12, 1935 — the second of two poor farm kids from around Oak Grove, Missouri, who would build a life in the Marines, the airlines, and a string of houses they designed themselves.', story: 'Blizzard' },
    '02-07': { label: 'On this day · February 7, 1933', fact: 'Henry and Walt’s father was born on February 7, 1933, in and around a blizzard — and for years afterward the family called him “Blizzard.”', story: 'Blizzard' },
    '04-04': { label: 'On this day · April 4, 1975', fact: 'April 4 is Walt’s Salvation Day — the date of his conversion in 1975. Looking back over everything, Walt said he had been so incredibly blessed, and not by his own hand.', story: 'Incredibly Blessed' },
    '04-24': { label: 'Remembering Walt · April 24', fact: 'Walt Grayum — preacher, brother, and half of these recordings — passed away on April 24, 2026. His own words for a life: “I have been so incredibly blessed.”', story: 'Incredibly Blessed' },
    '05-24': { label: 'On this day · May 24, 2004', fact: 'Henry and Walt’s mother died on May 24, 2004. Near the end of their recordings, the brothers resolved to remember their parents in the first two stages of memory — the child growing up, and the adult who knew them as friends — and let the hard last stage go.', story: 'Three Stages of Memory' },
    '07-05': { label: 'On this day · July 5, 2020', fact: 'Henry and Walt’s father died on July 5, 2020, after testing positive for the coronavirus that April. His sons, kept away by COVID restrictions, had seen him only in video calls of about three minutes a week — which is a large part of why, six weeks later, the brothers sat down and recorded everything they could remember.', story: 'Six Weeks After Their Father Died' },
    '08-15': { label: 'On this day · August 15, 2020', fact: 'On a sunny Saturday, August 15, 2020, in Henry’s kitchen in Ames, Iowa, Henry and Walt began recording “Talk About Growing Up” — a week and a half of two brothers remembering, on purpose, before the memories were gone.', story: 'Six Weeks After Their Father Died' },
    '10-15': { label: 'On this day · October 15, 1957', fact: 'Henry was born on October 15, 1957, in Milton, Florida. Walt had been born at the Naval Hospital in Oceanside, California — two brothers, born on opposite coasts, 22 months apart almost to the day.', story: 'Born on Opposite Coasts' },
    '12-25': { label: 'Christmas Day', fact: 'One Christmas, Dad was flying the Christmas Eve leg, so the family spent Christmas in an Indianapolis hotel — with a small Christmas tree packed in a suitcase, because Christmas was happening wherever they were.', custom: { track: 5, sec: 800, storyId: 93, title: 'Christmas in a Hotel — a Tree in a Suitcase' } }
  };

  // Holidays. `when(year)` returns [month (0-based), day]. When a holiday has
  // several stories, the year picks among them (year % count), as before.
  var HOLIDAYS = [
    { name: 'New Year’s Day', when: function (y) { return [0, 1]; }, label: 'New Year’s Day', stories: [
      { t: 'Last Word', f: 'Henry closed the whole series with his final word of wisdom: who knows when any of us are going to die — so don’t leave things unsaid. A good resolution to carry into a new year.' } ] },
    { name: 'Valentine’s Day', when: function (y) { return [1, 14]; }, label: 'Valentine’s Day', stories: [
      { t: 'Going Steady', f: 'By seventh grade, going steady had its own tokens: their mother bought a son a ring just so he could give it to a girl — and by ninth grade, you gave a girl your engraved silver ID bracelet.' } ] },
    { name: 'Mother’s Day', when: function (y) { var d = nthWeekday(y, 4, 0, 2); return [d.getMonth(), d.getDate()]; }, label: 'Mother’s Day', stories: [
      { t: 'Mom in One Paragraph', f: 'Asked to describe their mother to someone who never met her, her sons answered together: small in stature, but a very powerful, strong, big, educated woman — in essence, a single parent raising two boys while their father flew, and a great mother.' },
      { t: 'Tick-Tick', f: 'Out in the country, their mother would call the dogs in every night — “Come on, dogs, let’s do tick-tick” — and pick as many as a hundred ticks off them. Then, being their mother, she released the ticks back into the wild.' },
      { t: 'Mom, by Scent', f: 'Ask Henry and Walt what their mother was like and they answer partly in scent: Jergens lotion on her hands, and Chanel No. 22. If either brother catches that fragrance today, he thinks of Mom.' },
      { t: 'Night Dad Forgot Mom', f: 'Late one night the family camper pulled away from a gas station — leaving Mom standing on the corner in her red sweatshirt, walking the dog. It took about fifteen minutes before one of the boys crawled over the seatback and announced she wasn’t there.' } ] },
    { name: 'Father’s Day', when: function (y) { var d = nthWeekday(y, 5, 0, 3); return [d.getMonth(), d.getDate()]; }, label: 'Father’s Day', stories: [
      { t: 'Month With No Rules', f: 'When the curfew fights became a daily hassle, Henry and Walt’s parents tried an experiment: no rules at all for about a month. Nothing bad happened — and afterward, they treated their boys like adults.' },
      { t: 'Toss the Bomb', f: 'In the Marines, their father flew a small single-pilot jet and was trained to carry a nuclear weapon in a pod beneath it: dive, pull up, toss the bomb, loop away — and, they told the pilots, they thought you’d get away before the blast got you.' },
      { t: 'Disappointed in You', f: 'Walt sneaked off the closed campus to McDonald’s and walked back in past the vice-principal. There was no punishment — that night his dad only said he was really disappointed in him. Walt cried, and says it shaped his choices for years.' },
      { t: 'Approach into London', f: 'Driving his boys to school one morning, their father sailed straight past the high-school entrance and on down the hill. His apology: he had been thinking about a flight approach into London.' } ] },
    { name: 'Veterans Day', when: function (y) { return [10, 11]; }, label: 'Veterans Day', stories: [
      { t: 'Mission Wings Over Africa', f: 'Retirement from the airlines did not ground Henry and Walt’s father: he went to Africa, helped set up a mission flight program, and flew missionaries and supplies for a couple of years.' },
      { t: 'Toss the Bomb', f: 'In the Marines, their father was trained to deliver a nuclear bomb by diving, pulling up, and tossing it ahead of his jet — then looping away, on the theory that he would outrun the blast.' } ] },
    { name: 'Halloween', when: function (y) { return [9, 31]; }, label: 'Halloween', stories: [
      { t: 'Squeaky the Cat', f: 'Home alone one dark night, Henry carried his cat Squeaky up the dark stairs — Walt waited at the top and scared him, and Squeaky clawed her way all the way down Henry’s bare back. He did not try that again.' } ] },
    { name: 'Thanksgiving', when: function (y) { var d = nthWeekday(y, 10, 4, 4); return [d.getMonth(), d.getDate()]; }, label: 'Thanksgiving', stories: [
      { t: 'Incredibly Blessed', f: 'In the middle of remembering everything, Walt stopped to say the thing the stories add up to: “I have been so incredibly blessed” — and not by his own hand.' } ] }
  ];

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffled(arr, rng) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function cycleSeed(cycle) {
    return cycle === 1 ? CYCLE_SEED_BASE : CYCLE_SEED_BASE + cycle * 7919;
  }

  // The pin (if any) for a date. byTitle(fragment) resolves a story or null.
  function pinFor(date, byTitle) {
    var y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
    var key = String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    var f = FIXED[key];
    if (f) {
      if (f.custom) {
        return { kind: 'fixed', label: f.label, fact: f.fact, storyId: f.custom.storyId, customSec: f.custom.sec, customTitle: f.custom.title };
      }
      var st = byTitle(f.story);
      return { kind: 'fixed', label: f.label, fact: f.fact, storyId: st ? st.storyId : null };
    }
    for (var i = 0; i < HOLIDAYS.length; i++) {
      var h = HOLIDAYS[i];
      var wd = h.when(y);
      if (wd[0] === m && wd[1] === d) {
        var pick = h.stories[y % h.stories.length];
        var st2 = byTitle(pick.t);
        return { kind: 'holiday', label: h.label, fact: pick.f, storyId: st2 ? st2.storyId : null };
      }
    }
    return null;
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  /*
   * factForDate(targetDate, stories) -> {
   *   date, kind: 'daily'|'fixed'|'holiday', label, fact,
   *   storyId, story (registry object or null), customSec (number|null)
   * }
   * `stories` is the registry array (objects with storyId, title, daily).
   */
  function factForDate(targetDate, stories) {
    var byId = new Map();
    stories.forEach(function (s) { byId.set(s.storyId, s); });
    function byTitle(part) {
      var p = part.toLowerCase();
      for (var i = 0; i < stories.length; i++) {
        if (stories[i].title.toLowerCase().indexOf(p) !== -1) return stories[i];
      }
      return null;
    }
    var pool = [];
    stories.forEach(function (s) { if (s.daily) pool.push(s.storyId); });
    var poolSet = new Set(pool);

    var target = startOfDay(targetDate);
    var epoch = new Date(EPOCH.y, EPOCH.m, EPOCH.d);
    // Dates before EPOCH resolve with a fresh cycle-1 deck for that day.
    var start = target < epoch ? target : epoch;

    var cycle = 1;
    var deck = shuffled(pool, mulberry32(cycleSeed(cycle)));
    var idx = 0;
    var used = new Set();
    var lastServed = null;
    var result = null;

    var cur = new Date(start);
    while (cur <= target) {
      // A new cycle begins at the start of the first day after the pool is
      // exhausted — pin days included, so a pin serve always counts toward
      // the cycle it is served in.
      if (used.size >= pool.length) {
        cycle++;
        used = new Set();
        deck = shuffled(pool, mulberry32(cycleSeed(cycle)));
        if (pool.length > 1 && deck[0] === lastServed) {
          var tmp = deck[0]; deck[0] = deck[1]; deck[1] = tmp;
        }
        idx = 0;
      }
      var pin = pinFor(cur, byTitle);
      var servedId, fact, label, kind, customSec = null;
      if (pin) {
        servedId = pin.storyId;
        fact = pin.fact; label = pin.label; kind = pin.kind;
        customSec = pin.customSec || null;
        if (servedId != null && poolSet.has(servedId) && !used.has(servedId)) {
          used.add(servedId);
        }
      } else {
        while (idx < deck.length && used.has(deck[idx])) idx++;
        servedId = deck[idx++];
        used.add(servedId);
        var st = byId.get(servedId);
        fact = st.daily; label = 'Fact of the Day'; kind = 'daily';
      }
      lastServed = servedId;
      if (cur.getTime() === target.getTime()) {
        result = {
          date: new Date(cur),
          kind: kind,
          label: label,
          fact: fact,
          storyId: servedId,
          story: servedId != null ? (byId.get(servedId) || null) : null,
          customSec: customSec
        };
      }
      cur.setDate(cur.getDate() + 1);
    }
    return result;
  }

  return {
    factForDate: factForDate,
    pinFor: pinFor,
    FIXED: FIXED,
    HOLIDAYS: HOLIDAYS,
    EPOCH: EPOCH,
    nthWeekday: nthWeekday,
    _internals: { mulberry32: mulberry32, shuffled: shuffled, cycleSeed: cycleSeed }
  };
});
