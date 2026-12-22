(function () {
  var REPO = 'JuliusBrain/OscarsPredictions', WPATH = 'docs/data/watched.json';
  var THEMES = ['modern', 'deco'];
  var LANGS = ['en', 'pl'];
  var TABS = ['films', 'plan', 'now', 'updates', 'cal', 'awards', 'cats', 'people'];
  var PLAN_CATS = ['Best Picture', 'Directing', 'Actor', 'Actress', 'Supporting Actor', 'Supporting Actress', 'Original Screenplay', 'Adapted Screenplay'];
  var SUPPORTING = ['Supporting Actor', 'Supporting Actress'];
  var PEOPLE_CATS = ['Directing', 'Actor', 'Actress', 'Supporting Actor', 'Supporting Actress'];
  var state = { lang: 'en', theme: 'modern', mode: 'predicted', tab: 'films', cat: 'All', filter: 'all', changed: false, open: {}, supp: true, share: null, nowKind: 'all', nowSeen: false, focus: null, awardsTracked: false, cal: null };
  var filmweb = {}, availability = { films: {}, tmdb_enabled: false };
  var data = null, registry = null, official = null, changes = { entries: {}, dropped: [] }, history = { updates: [] };
  var watched = {}, ops = [], remoteSha = null, saveTimer = null, saving = false;
  var syncState = null, metaError = null;

  /* ---------- helpers ---------- */
  function store(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {}
    return null;
  }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function slug(name) { return name.normalize('NFKD').replace(/[^\x00-\x7F]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isoOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return isoOf(new Date()); }
  function daysBetween(a, b) { return Math.round((Date.parse(a) - Date.parse(b)) / 864e5); }
  function status(cat, film) { return changes.entries[cat + '|' + film] || 'same'; }

  /* ---------- language ---------- */
  function t(key, v) {
    var s = (window.I18N[state.lang] || {})[key];
    if (s === undefined) s = window.I18N.en[key];
    if (s === undefined) s = key;
    return v ? s.replace(/\{(\w+)\}/g, function (m, k) { return v[k] !== undefined ? v[k] : m; }) : s;
  }
  function pluralForm(n) {
    if (state.lang === 'pl') {
      if (n === 1) return 'one';
      var a = n % 10, b = n % 100;
      return (a >= 2 && a <= 4 && !(b >= 12 && b <= 14)) ? 'few' : 'many';
    }
    return n === 1 ? 'one' : 'many';
  }
  function tn(base, n, v) { v = v || {}; v.n = n; return t(base + '.' + pluralForm(n), v); }
  function locale() { return state.lang === 'pl' ? 'pl-PL' : 'en-GB'; }
  function cl(cat) { var k = 'cat.' + cat, s = t(k); return s === k ? cat : s; }
  function ftitle(name) {
    var w = filmweb[slug(name)];
    return state.lang === 'pl' && w && w.title_pl ? w.title_pl : name;
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  function applyI18n() {
    document.documentElement.lang = state.lang;
    document.title = t('title');
    document.querySelectorAll('[data-i18n]').forEach(function (n) { n.textContent = t(n.getAttribute('data-i18n')); });
    document.querySelectorAll('[data-i18n-html]').forEach(function (n) { n.innerHTML = t(n.getAttribute('data-i18n-html')); });
    document.querySelectorAll('[data-i18n-aria]').forEach(function (n) { n.setAttribute('aria-label', t(n.getAttribute('data-i18n-aria'))); });
    showSync();
  }

  function marker(st) {
    if (st === 'new') return el('b', 'chg new', t('badge.new'));
    if (st === 'winner_gained') return el('b', 'chg up', t('badge.winner'));
    if (st === 'winner_lost') return el('b', 'chg down', t('badge.notwinner'));
    return null;
  }
  function showError(key, vars) {
    metaError = { key: key, vars: vars };
    renderMeta();
    if (window.console) console.error(key, vars);
  }
  function renderMeta() {
    var m = document.getElementById('meta');
    if (!m) return;
    if (metaError) { m.textContent = t(metaError.key, metaError.vars); return; }
    if (!data) { m.textContent = ''; return; }
    m.textContent = t('meta.captured', { date: data.date }) + (changes.from ? t('meta.changes', { date: changes.from }) : t('meta.nochanges'));
  }

  /* ---------- watched data + GitHub sync ---------- */
  function token() { return store('ghtoken'); }
  function applyOps(map, list) {
    var out = JSON.parse(JSON.stringify(map));
    list.forEach(function (o) { if (o.on) out[o.id] = { at: o.at }; else delete out[o.id]; });
    return out;
  }
  function persistLocal() { store('watched_ops', JSON.stringify(ops)); store('watched_cache', JSON.stringify(watched)); }
  function showSync() { var s = document.getElementById('syncstate'); if (s) s.textContent = syncState ? t(syncState.key, syncState.vars) : ''; }
  function setSync(key, vars) { syncState = key ? { key: key, vars: vars } : null; showSync(); }
  function setWatched(id, on) {
    ops.push({ id: id, on: on, at: today() });
    watched = applyOps(watched, [ops[ops.length - 1]]);
    persistLocal();
    if (!token()) { setSync('sync.local'); return; }
    setSync('sync.saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 800);
  }
  function api(method, path, body) {
    return fetch('https://api.github.com' + path, {
      method: method, cache: 'no-store', body: body ? JSON.stringify(body) : undefined,
      headers: { 'Accept': 'application/vnd.github+json', 'Authorization': 'Bearer ' + token(), 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' }
    });
  }
  function b64decode(s) { var bin = atob(s.replace(/\n/g, '')), a = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new TextDecoder().decode(a); }
  function b64encode(s) { var a = new TextEncoder().encode(s), bin = ''; for (var i = 0; i < a.length; i++) bin += String.fromCharCode(a[i]); return btoa(bin); }
  function loadRemote() {
    return api('GET', '/repos/' + REPO + '/contents/' + WPATH + '?ref=main').then(function (r) {
      if (r.status === 404) { remoteSha = null; return {}; }
      if (!r.ok) throw { status: r.status };
      return r.json().then(function (j) { remoteSha = j.sha; return (JSON.parse(b64decode(j.content)).films) || {}; });
    });
  }
  function flush(retry) {
    if (saving || !ops.length || !token()) return Promise.resolve();
    saving = true;
    var sent = ops.length;
    return loadRemote().then(function (remote) {
      var merged = applyOps(remote, ops.slice(0, sent));
      var body = JSON.stringify({ updated: new Date().toISOString(), films: sortKeys(merged) }, null, 1) + '\n';
      var payload = { message: 'Update watched films', content: b64encode(body), branch: 'main' };
      if (remoteSha) payload.sha = remoteSha;
      return api('PUT', '/repos/' + REPO + '/contents/' + WPATH, payload).then(function (r) {
        if (r.status === 409 || r.status === 422) { saving = false; if (!retry) return flush(true); throw { status: r.status }; }
        if (!r.ok) throw { status: r.status };
        ops = ops.slice(sent); watched = applyOps(merged, ops); persistLocal();
        saving = false; setSync(ops.length ? 'sync.saving' : 'sync.saved'); render();
        if (ops.length) return flush();
      });
    }).catch(function (e) {
      saving = false;
      var st = e && e.status;
      if (st === 401 || st === 403) setSync('sync.rejectedFull');
      else setSync('sync.failed', { code: st || 'network' });
    });
  }
  function sortKeys(o) { var r = {}; Object.keys(o).sort().forEach(function (k) { r[k] = o[k]; }); return r; }

  function loadWatched() {
    try { ops = JSON.parse(store('watched_ops') || '[]'); } catch (e) { ops = []; }
    try { JSON.parse(store('watched') || '[]').forEach(function (n) { ops.push({ id: slug(n), on: true, at: today() }); }); } catch (e) {}
    if (store('watched') !== null) { store('watched', null); persistLocal(); }
    return fetch('data/watched.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : { films: {} }; })
      .catch(function () { return { films: {} }; })
      .then(function (j) {
        watched = applyOps(j.films || {}, ops);
        if (!token()) { if (ops.length) setSync('sync.local'); return; }
        return loadRemote().then(function (remote) {
          watched = applyOps(remote, ops); persistLocal();
          setSync(ops.length ? 'sync.saving' : 'sync.synced');
          if (ops.length) flush();
        }).catch(function (e) {
          setSync(e && (e.status === 401 || e.status === 403) ? 'sync.rejected' : 'sync.unreachable');
        });
      });
  }

  /* ---------- theme ---------- */
  function applyState() {
    document.documentElement.setAttribute('data-theme', state.theme);
    ['lang', 'theme', 'mode', 'tab', 'filter'].forEach(function (f) {
      document.querySelectorAll('[data-' + f + '-btn]').forEach(function (b) {
        b.setAttribute('aria-pressed', b.getAttribute('data-' + f + '-btn') === state[f]);
      });
    });
  }

  /* ---------- Poland: dates and where to watch ---------- */
  function fmt(iso) { return new Date(iso + 'T00:00:00').toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' }); }
  function mon(iso) { return new Date(iso + 'T00:00:00').toLocaleDateString(locale(), { month: 'short', year: 'numeric' }); }
  function monRange(a, b) {
    var x = new Date(a + 'T00:00:00'), y = new Date(b + 'T00:00:00');
    if (mon(a) === mon(b)) return mon(a);
    if (x.getFullYear() === y.getFullYear()) return x.toLocaleDateString(locale(), { month: 'short' }) + '–' + mon(b);
    return mon(a) + '–' + mon(b);
  }
  function relDays(iso) {
    var d = daysBetween(iso, today());
    if (d === 0) return t('rel.today');
    var n = Math.abs(d), span = n >= 90 ? tn('unit.month', Math.round(n / 30)) : tn('unit.day', n);
    return t(d > 0 ? 'rel.in' : 'rel.ago', { t: span });
  }
  function cell(label, cls) {
    var c = el('div', 'pcell' + (cls ? ' ' + cls : ''));
    c.appendChild(el('span', 'plabel', label));
    return c;
  }
  function dateCell(label, iso, year, missingKey) {
    var c = cell(label);
    if (iso) { c.appendChild(el('span', 'pval', fmt(iso))); c.appendChild(el('span', 'psub', relDays(iso))); }
    else if (year) { c.appendChild(el('span', 'pval', String(year))); c.appendChild(el('span', 'psub', t('av.exactNot'))); }
    else { c.appendChild(el('span', 'pval pnone', '—')); c.appendChild(el('span', 'psub', t(missingKey))); }
    return c;
  }

  /* One place decides what to tell the user about where a film can be watched. */
  function watchStatus(f) {
    var fw = filmweb[f.id], av = (availability.films || {})[f.id] || {}, now = today();
    var p = av.providers || {}, stream = p.flatrate || [];
    var rentbuy = (p.rent || []).concat((p.buy || []).filter(function (x) { return (p.rent || []).indexOf(x) < 0; }));
    var free = (p.free || []).concat(p.ads || []);
    var any = stream.length || rentbuy.length || free.length;
    var out = fw && fw.pl_cinema && fw.pl_cinema > now;
    var inCinemas = fw && fw.pl_cinema && !out && daysBetween(now, fw.pl_cinema) <= 90;
    var pill, note = '';
    if (any) pill = [stream.length ? 'av.pill.streaming' : rentbuy.length ? 'av.pill.rentbuy' : 'av.pill.free', 'ok'];
    else if (out) { pill = ['av.pill.notout', 'wait']; note = t('av.note.opens', { date: fmt(fw.pl_cinema) }); }
    else if (fw && !fw.pl_cinema && av.pl_digital) {
      pill = [av.pl_digital > now ? 'av.pill.notout' : 'av.pill.digital', 'wait'];
      note = t('av.note.digital', { date: fmt(av.pl_digital) });
    }
    else if (fw && !fw.pl_cinema && av.digital_hint) {
      pill = ['av.pill.nopl', 'no'];
      note = t('av.note.hint', { date: fmt(av.digital_hint.date), country: av.digital_hint.country });
    }
    else if (fw && !fw.pl_cinema) { pill = ['av.pill.nopl', 'no']; note = t(av.checked ? 'av.note.nostream' : 'av.note.notann'); }
    else if (!availability.tmdb_enabled || !av.checked) { pill = ['av.pill.notchecked', 'no']; note = t('av.note.nodata'); }
    else if (inCinemas) { pill = ['av.pill.cinemas', 'wait']; note = t('av.note.cinemasonly'); }
    else { pill = ['av.pill.none', 'no']; note = t('av.note.none'); }
    return { pill: pill, note: note, any: any, groups: [['av.g.stream', stream], ['av.g.rentbuy', rentbuy], ['av.g.free', free]], av: av };
  }

  function basisText(e) {
    if (e.basis_kind === 'digital' && e.hint) return t('av.basis.digital', { date: fmt(e.hint.date), country: e.hint.country });
    if (e.basis_kind === 'typical') return t('av.basis.typical');
    return e.basis;
  }

  function availBlock(f) {
    var panel = el('div', 'poland'), fw = filmweb[f.id], now = today(), ws = watchStatus(f);
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', t('av.group'));

    var c1 = dateCell(t('av.world'), fw && fw.world_premiere, fw && fw.world_premiere_year, 'av.notfound');
    var c2 = dateCell(t('av.pl'), fw && fw.pl_cinema, null, 'av.nodate');
    if (fw && fw.url) {
      var a = el('a', '', 'Filmweb ↗'); a.href = fw.url; a.target = '_blank'; a.rel = 'noopener';
      var sub = c2.querySelector('.psub'); sub.appendChild(document.createTextNode(' · ')); sub.appendChild(a);
    }
    panel.appendChild(c1); panel.appendChild(c2);
    if (fw && fw.description) {
      var ds = el('p', 'fwdesc', fw.description);
      if (fw.rating) ds.appendChild(el('span', 'fwrate', ' ★ ' + String(fw.rating).replace('.', locale().indexOf('pl') === 0 ? ',' : '.') + '/10 Filmweb'));
      panel.appendChild(ds);
    }

    var w = cell(t('av.watch'), 'pwatch');
    w.appendChild(el('span', 'pstatus ' + ws.pill[1], t(ws.pill[0])));
    if (ws.any) {
      ws.groups.forEach(function (g) {
        if (!g[1].length) return;
        var row = el('span', 'pgroup'); row.appendChild(el('b', '', t(g[0]))); row.appendChild(document.createTextNode(g[1].join(' · ')));
        w.appendChild(row);
      });
    } else if (ws.note) w.appendChild(el('span', 'psub', ws.note));
    panel.appendChild(w);

    var e = ws.av.estimate;
    if (!ws.any && e) {
      var est = cell(t('av.est'), 'pest');
      est.title = basisText(e);
      var late = e.rent_buy[1] < now && e.streaming[1] < now;
      var kv = function (k, v) { var r = el('span', 'pkv'); r.appendChild(el('span', '', k)); r.appendChild(el('b', '', v)); est.appendChild(r); };
      if (late) kv(t('av.est.status'), t('av.est.late'));
      else {
        kv(t('av.est.rb'), e.rent_buy[1] < now ? t('av.est.out') : monRange(e.rent_buy[0], e.rent_buy[1]));
        kv(t('av.est.stream'), e.streaming[1] < now ? t('av.est.passed') : monRange(e.streaming[0], e.streaming[1]));
      }
      panel.appendChild(est);
    }
    return panel;
  }

  /* ---------- films ---------- */
  function nomCount(f) {
    return Object.keys(f.categories).reduce(function (s, c) { return s + (f.categories[c].active ? (f.categories[c].entries || 1) : 0); }, 0);
  }
  function winCount(f) {
    return Object.keys(f.categories).filter(function (c) { return f.categories[c].active && f.categories[c].winner; }).length;
  }
  /* what the latest update changed, per film: new / removed / winner moved, and who took whose place */
  var chgMap = {};
  function buildChanges() {
    chgMap = {};
    var u = (history.updates || [])[0];
    if (!u) return;
    function add(name, item) { (chgMap[name] = chgMap[name] || []).push(item); }
    function others(list, cat) { return list.filter(function (e) { return e.category === cat; }); }
    u.new.forEach(function (e) { add(e.film, { cat: e.category, type: 'new', other: others(u.dropped, e.category) }); });
    u.dropped.forEach(function (e) { add(e.film, { cat: e.category, type: 'dropped', other: others(u.new, e.category) }); });
    u.winners.forEach(function (w) {
      if (w.to) add(w.to.film, { cat: w.category, type: 'winnerGained', other: w.from ? [w.from] : [] });
      if (w.from) add(w.from.film, { cat: w.category, type: 'winnerLost', other: w.to ? [w.to] : [] });
    });
  }
  function changeNotes(f) {
    var items = chgMap[f.name];
    if (!items) return null;
    var box = el('ul', 'chgnotes');
    items.slice().sort(function (a, b) { return cl(a.cat).localeCompare(cl(b.cat), locale()); }).forEach(function (it) {
      var other = it.other.map(entryText).join(' / ');
      var li = el('li', 'chgnote ' + it.type);
      li.textContent = t('chg.' + it.type + (other ? '.x' : '.none'), { cat: cl(it.cat), other: other });
      box.appendChild(li);
    });
    return box;
  }

  function filmChips(f) {
    var chips = el('div', 'noms');
    Object.keys(f.categories).map(function (cat) { return { cat: cat, c: f.categories[cat] }; })
      .sort(function (a, b) { return (b.c.active - a.c.active) || ((b.c.winner ? 1 : 0) - (a.c.winner ? 1 : 0)) || cl(a.cat).localeCompare(cl(b.cat), locale()); })
      .forEach(function (n) {
        var cls = 'nom' + (n.c.active ? (n.c.winner ? ' win' : '') : ' gone');
        var chip = el('span', cls, cl(n.cat));
        var who = PEOPLE_CATS.indexOf(n.cat) >= 0 && n.c.people && n.c.people.length ? n.c.people.join(', ') : '';
        if (who) chip.appendChild(el('span', 'nomwho', who));
        var v = { cat: cl(n.cat) + (who ? ' (' + who + ')' : ''), date: n.c.last_seen };
        chip.setAttribute('aria-label', t(n.c.official ? 'chip.official' : n.c.active ? (n.c.winner ? 'chip.winner' : 'chip.nominee') : 'chip.gone', v));
        if (!n.c.active) chip.title = t('chip.goneTitle', v);
        if (n.c.official) { chip.appendChild(document.createTextNode(' ')); chip.appendChild(el('b', 'ok', t('badge.nominated'))); }
        var m = n.c.active ? marker(status(n.cat, f.name)) : null;
        if (m) { chip.appendChild(document.createTextNode(' ')); chip.appendChild(m); }
        chips.appendChild(chip);
      });
    var notes = changeNotes(f);
    if (notes) chips.appendChild(notes);
    return chips;
  }

  function focusFilm(id) {
    var box = Array.prototype.filter.call(document.querySelectorAll('input[data-film]'), function (i) { return i.getAttribute('data-film') === id && i.offsetParent !== null; })[0];
    if (box) box.focus();
  }
  function watchLabel(f) {
    var seen = !!watched[f.id], lab = el('label', 'watch'), cb = el('input');
    cb.type = 'checkbox'; cb.checked = seen; cb.setAttribute('data-film', f.id);
    cb.setAttribute('aria-label', t('film.watched') + ': ' + ftitle(f.name));
    cb.onchange = function () { setWatched(f.id, cb.checked); render(); focusFilm(f.id); };
    lab.appendChild(cb);
    lab.appendChild(el('span', 'wtext', seen && watched[f.id].at ? t('film.watchedOn', { date: watched[f.id].at }) : t('film.watched')));
    return lab;
  }

  /* ---------- precursor awards (Golden Globes, Critics' Choice, ...), scraped from Wikipedia ---------- */
  var precursors = { events: [], by_film: {} };
  function precEvent(id) { return (precursors.events || []).filter(function (e) { return e.id === id; })[0]; }
  /* One compact line per film: "Precursors  Gotham [Best Picture] Actor · Critics' Choice Best Picture, Actor". Winners are pills. */
  function precBadges(f) {
    var list = (precursors.by_film || {})[f.id] || [], by = {};
    list.forEach(function (r) {
      var ev = precEvent(r.event);
      if (!ev || !r.oscar) return;                       // only categories that map to an Oscar category
      var g = by[r.event] = by[r.event] || { ev: ev, items: {} };
      g.items[r.oscar] = g.items[r.oscar] || r.winner;
    });
    var box = el('div', 'precline'), ids = Object.keys(by);
    if (!ids.length) { box.hidden = true; return box; }
    box.appendChild(el('span', 'plab', t('tab.awards')));
    ids.sort(function (a, b) { return by[a].ev.order - by[b].ev.order; }).forEach(function (id) {
      var g = by[id], grp = el('span', 'pgrp');
      grp.appendChild(el('b', '', g.ev.short));
      Object.keys(g.items).sort(function (a, b) { return (g.items[b] ? 1 : 0) - (g.items[a] ? 1 : 0) || cl(a).localeCompare(cl(b), locale()); }).forEach(function (o) {
        var win = g.items[o], it = el('span', 'pit' + (win ? ' win' : ''), cl(o));
        it.title = t(win ? 'awards.badge.won' : 'awards.badge.nom', { event: g.ev.name, cat: cl(o) });
        grp.appendChild(it);
      });
      box.appendChild(grp);
    });
    return box;
  }

  /* Precursors tab: a matrix (Oscar category x event) for the overview, then one card per event made of small category cards. */
  var AW_MAIN = ['Best Picture', 'Directing', 'Actor', 'Actress', 'Supporting Actor', 'Supporting Actress', 'Original Screenplay', 'Adapted Screenplay', 'Screenplay'];
  var AW_MORE = ['Animated Feature', 'International Feature', 'Documentary Feature'];
  var AW_PERSON = { 'Directing': 1, 'Actor': 1, 'Actress': 1, 'Supporting Actor': 1, 'Supporting Actress': 1 };
  var AW_WHO = { 'Directing': 1, 'Actor': 1, 'Actress': 1, 'Supporting Actor': 1, 'Supporting Actress': 1, 'Original Screenplay': 1, 'Adapted Screenplay': 1, 'Screenplay': 1 };
  var AW_MINOR = /breakthrough|debut|young|ensemble|tribute|stunt|casting|body of work|emerging|spotlight|hair|legacy|vanguard/i;

  /* An entry reads "Person – Film as Role", "Film – People, director; ..." or "Film • Country": pull out the film and the people. */
  function awSplit(e, oscar) {
    var parts = e.text.split(/\s+[–—•]\s+/), film = '', who = '';
    var known = (e.films && e.films[0]) || (e.film_id && registry.films[e.film_id] ? registry.films[e.film_id].name : '');
    if (parts.length > 1) {
      var idx = -1;
      if (known) parts.forEach(function (p, i) { if (idx < 0 && p.toLowerCase().indexOf(known.toLowerCase()) === 0) idx = i; });
      if (idx < 0) idx = AW_PERSON[oscar] ? 1 : 0;
      film = parts[idx];
      who = parts.filter(function (p, i) { return i !== idx; }).join(' · ');
    } else film = parts[0];
    film = film.replace(/\s+as\s+.+$/, '').replace(/\s*\(tie\)/i, '').trim();
    who = who.replace(/\s+as\s+.+$/, '').replace(/,\s*(co-)?(directors?|producers?|writers?|screenwriters?)\b/gi, '').replace(/;\s*/g, ' · ').replace(/\s*\(tie\)/i, '').trim();
    if (who.length > 64) who = who.slice(0, 61).replace(/[ ,·]+$/, '') + '…';
    return { film: film, who: AW_WHO[oscar] ? who : '', tie: /\(tie\)/i.test(e.text) };
  }
  function awMine(e) { return !!e.film_id; }
  function awSeen(e) { return !!(e.film_id && watched[e.film_id]); }

  function awMainCats(ev, oscar) {
    return (ev.categories || []).filter(function (c) { return c.oscar === oscar && !AW_MINOR.test(c.label); });
  }

  function awMatrix(evs) {
    var box = document.getElementById('awardsmatrix');
    box.textContent = '';
    var live = evs.filter(function (e) { return e.status !== 'pending'; });
    if (!live.length) return;
    var rows = AW_MAIN.concat(AW_MORE).filter(function (o) { return live.some(function (ev) { return awMainCats(ev, o).length; }); });
    var wrap = el('div', 'awmwrap'), table = el('table', 'awmatrix');
    table.appendChild(el('caption', 'sr', t('awards.matrix')));
    var hr = el('tr'); hr.appendChild(el('th', 'awm-corner', t('awards.matrixHead')));
    live.forEach(function (ev) { var th = el('th', '', ev.short); th.scope = 'col'; th.title = ev.name; hr.appendChild(th); });
    var thead = el('thead'); thead.appendChild(hr); table.appendChild(thead);
    var tb = el('tbody');
    rows.forEach(function (o) {
      var tr = el('tr'), rh = el('th', '', cl(o)); rh.scope = 'row'; tr.appendChild(rh);
      live.forEach(function (ev) {
        var td = el('td'), cats = awMainCats(ev, o);
        if (!cats.length) { td.appendChild(el('span', 'awnone', '–')); tr.appendChild(td); return; }
        cats.forEach(function (c) {
          var wins = c.entries.filter(function (e) { return e.winner; });
          if (wins.length) {
            wins.forEach(function (e) {
              var p = awSplit(e, o), main = AW_PERSON[o] && p.who ? p.who : p.film, sub = AW_PERSON[o] && p.who ? p.film : '';
              var d = el('div', 'awmwin' + (awMine(e) ? ' mine' : '') + (awSeen(e) ? ' seen' : ''));
              d.appendChild(el('b', '', (awSeen(e) ? '✓ ' : '') + main));
              if (sub) d.appendChild(el('span', '', sub));
              td.appendChild(d);
            });
          } else {
            var mine = c.entries.filter(awMine).length;
            var d2 = el('div', 'awmnom');
            d2.appendChild(el('span', '', t('awards.nominees', { n: c.entries.length })));
            if (mine) d2.appendChild(el('b', '', t('awards.yours', { n: mine })));
            td.appendChild(d2);
          }
        });
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    table.appendChild(tb); wrap.appendChild(table); box.appendChild(wrap);
  }

  function awCard(c) {
    var entries = c.entries.filter(function (e) { return !state.awardsTracked || awMine(e); });
    if (!entries.length) return null;
    var card = el('section', 'awcat');
    card.appendChild(el('h4', '', c.label.replace(/^Best\s+/i, '').replace(/^Outstanding Performance by an?\s+/i, '').replace(/:$/, '')));
    entries.slice().sort(function (a, b) { return (b.winner ? 1 : 0) - (a.winner ? 1 : 0); }).forEach(function (e) {
      var p = awSplit(e, c.oscar), main = AW_PERSON[c.oscar] && p.who ? p.who : p.film, sub = AW_PERSON[c.oscar] && p.who ? p.film : p.who;
      var row = el('div', 'awrow' + (e.winner ? ' win' : '') + (awMine(e) ? ' mine' : '') + (awSeen(e) ? ' seen' : ''));
      row.title = e.text;
      var line = el('span', 'awl');
      line.appendChild(el('b', '', (awSeen(e) ? '✓ ' : '') + main));
      if (sub) line.appendChild(el('span', 'aws', sub));
      row.appendChild(line);
      if (e.winner) row.appendChild(el('span', 'tag', t(p.tie ? 'awards.tie' : 'tag.winner')));
      card.appendChild(row);
    });
    return card;
  }

  function renderAwards() {
    var box = document.getElementById('awardslist');
    if (!box) return;
    box.textContent = '';
    var tog = document.getElementById('awardstracked');
    tog.textContent = t('awards.tracked');
    tog.setAttribute('aria-pressed', String(state.awardsTracked));
    var evs = (precursors.events || []).slice().sort(function (a, b) { return a.order - b.order; });
    document.getElementById('awardslegend').textContent = t('awards.legend');
    awMatrix(evs);
    if (!evs.length) { box.appendChild(el('div', 'none', t('awards.none'))); return; }
    evs.filter(function (ev) { return ev.status !== 'pending'; }).forEach(function (ev) {
      var det = el('details', 'awev');
      det.open = true;
      var sum = el('summary', '');
      sum.appendChild(el('b', '', ev.name));
      sum.appendChild(el('span', 'awpill ' + ev.status, t('awards.status.' + ev.status)));
      if (ev.stale) sum.appendChild(el('span', 'awpill stale', t('awards.staleShort')));
      det.appendChild(sum);
      var cats = (ev.categories || []).filter(function (c) { return c.oscar; });
      var main = cats.filter(function (c) { return AW_MAIN.indexOf(c.oscar) >= 0 && !AW_MINOR.test(c.label); });
      var more = cats.filter(function (c) { return main.indexOf(c) < 0; });
      main.sort(function (a, b) { return AW_MAIN.indexOf(a.oscar) - AW_MAIN.indexOf(b.oscar); });
      function grid(list) {
        var g = el('div', 'awgrid');
        list.forEach(function (c) { var k = awCard(c); if (k) g.appendChild(k); });
        return g.firstChild ? g : null;
      }
      var g1 = grid(main);
      if (g1) det.appendChild(g1);
      var g2 = grid(more);
      if (g2) {
        var mo = el('details', 'awmore'); mo.appendChild(el('summary', '', t('awards.more', { n: g2.childNodes.length }))); mo.appendChild(g2);
        det.appendChild(mo);
      }
      if (!g1 && !g2) det.appendChild(el('p', 'psub', t('awards.noneTracked')));
      if (ev.url) {
        var a = el('a', 'awsrc', t('awards.source')); a.href = ev.url; a.target = '_blank'; a.rel = 'noopener';
        det.appendChild(a);
      }
      box.appendChild(det);
    });
    var waiting = evs.filter(function (ev) { return ev.status === 'pending'; });
    if (waiting.length) box.appendChild(el('p', 'awwait', t('awards.waiting', { list: waiting.map(function (e) { return e.short; }).join(', ') })));
  }

  function filmRow(f) {
    var seen = !!watched[f.id];
    var open = !!state.open[f.id];
    var row = el('div', 'filmrow' + (seen ? ' seen' : '') + (open ? '' : ' collapsed')), name = el('div', 'filmname');
    var tg = el('button', 'filmtoggle');
    tg.type = 'button';
    tg.setAttribute('aria-expanded', String(open));
    tg.appendChild(el('b', '', ftitle(f.name)));
    tg.onclick = function () {
      var now = row.classList.toggle('collapsed') === false;
      tg.setAttribute('aria-expanded', String(now));
      if (now) state.open[f.id] = true; else delete state.open[f.id];
      syncExpandAll();
    };
    name.appendChild(tg);
    if (state.lang === 'pl' && ftitle(f.name) !== f.name) name.appendChild(el('span', 'filmorig detail', t('film.original', { title: f.name })));
    var wins = winCount(f), noms = nomCount(f);
    var line = f.studio + ' · ' + (f.active ? tn('film.nom', noms) + (wins ? ' · ' + tn('film.win', wins) : '') : t('film.dropped', { date: f.last_seen }));
    name.appendChild(el('span', 'detail', line));
    name.appendChild(watchLabel(f));
    if (state.focus !== f.id) {
      var pl = el('a', 'filmlink', t('film.link'));
      pl.href = '#film=' + f.id;
      name.appendChild(pl);
    }
    var chips = filmChips(f);
    chips.appendChild(precBadges(f));
    row.appendChild(name); row.appendChild(chips); row.appendChild(availBlock(f));
    return row;
  }

  function renderHero(total, seenCount) {
    var hp = document.getElementById('heroprog'), hs = document.getElementById('herostats');
    if (!hp || !hs) return;
    hp.textContent = ''; hs.textContent = '';
    hp.appendChild(el('span', 'hl', t('hero.progress')));
    var hn = el('div', 'hn'); hn.appendChild(el('b', '', String(seenCount))); hn.appendChild(el('span', '', t('hero.of', { total: total })));
    hp.appendChild(hn);
    var bar = el('div', 'hbar'), fill = el('i');
    fill.style.width = (total ? Math.round(seenCount / total * 100) : 0) + '%';
    bar.setAttribute('aria-hidden', 'true'); bar.appendChild(fill); hp.appendChild(bar);
    hp.appendChild(el('span', 'hs', t('hero.left', { n: total - seenCount })));
    [[String(total), 'stat.films'], [String(Object.keys(data.categories).length), 'stat.cats'], [t('stat.nomsDate'), 'stat.noms'], [t('stat.cerDate'), 'stat.cer']].forEach(function (s) {
      var d = el('div', 'stat'); d.appendChild(el('b', '', s[0])); d.appendChild(el('span', '', t(s[1]))); hs.appendChild(d);
    });
  }

  var shownIds = [];
  function syncExpandAll() {
    var b = document.getElementById('expandall');
    if (!b) return;
    var allOpen = shownIds.length > 0 && shownIds.every(function (id) { return state.open[id]; });
    b.textContent = t(allOpen ? 'films.collapseAll' : 'films.expandAll');
    b.setAttribute('aria-pressed', String(allOpen));
    b.hidden = !shownIds.length;
  }

  function parseFilmHash() {
    var m = /^#film=([a-z0-9-]{1,80})$/.exec(location.hash || '');
    return m ? m[1] : null;
  }
  function focusFilm(id) {
    state.focus = id; state.tab = 'films'; state.mode = 'predicted'; state.open[id] = true;
  }
  function filmFocusBar(f) {
    var bar = document.getElementById('filmfocus');
    bar.textContent = '';
    bar.hidden = !f;
    if (!f) return;
    bar.appendChild(el('span', 'ffl', t('film.focus')));
    var copy = el('button', 'chip', t('film.copyLink'));
    copy.type = 'button';
    copy.onclick = function () {
      function done(ok) { copy.textContent = t(ok ? 'film.copied' : 'plan.copyFail'); setTimeout(function () { copy.textContent = t('film.copyLink'); }, 3000); }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(location.href).then(function () { done(true); }, function () { done(false); });
      else done(false);
    };
    var back = el('button', 'chip', t('film.showAll'));
    back.type = 'button';
    back.onclick = function () { state.focus = null; history_replaceHash(); render(); };
    bar.appendChild(copy); bar.appendChild(back);
  }

  function renderFilms() {
    var all = Object.keys(registry.films).map(function (k) { return registry.films[k]; });
    var active = all.filter(function (f) { return f.active; }), gone = all.filter(function (f) { return !f.active; });
    active.sort(function (a, b) { return nomCount(b) - nomCount(a) || ftitle(a.name).localeCompare(ftitle(b.name), locale()); });
    gone.sort(function (a, b) { return (b.nominated.length - a.nominated.length) || b.last_seen.localeCompare(a.last_seen) || a.name.localeCompare(b.name); });
    var seenCount = active.filter(function (f) { return watched[f.id]; }).length;
    document.getElementById('progress').textContent = t('progress', { seen: seenCount, total: active.length, left: active.length - seenCount });
    renderHero(active.length, seenCount);
    buildChanges();
    document.getElementById('films').classList.toggle('showchg', state.changed);
    var upd = (history.updates || [])[0], nChanged = active.concat(gone).filter(function (f) { return chgMap[f.name]; }).length;
    var tog = document.getElementById('chgtoggle');
    tog.hidden = !upd;
    tog.textContent = t('filter.changed') + ' (' + nChanged + ')';
    tog.setAttribute('aria-pressed', String(state.changed));
    document.getElementById('chgbasis').textContent = upd && state.changed ? t('upd.range', { to: fmt(upd.to), from: fmt(upd.from) }) : '';
    function keep(f) {
      if (state.changed && !chgMap[f.name]) return false;
      return state.filter === 'all' || (state.filter === 'seen') === !!watched[f.id];
    }
    var box = document.getElementById('filmlist');
    box.textContent = '';
    var focusF = state.focus && registry.films[state.focus] ? registry.films[state.focus] : null;
    if (state.focus && !focusF) state.focus = null;
    document.getElementById('films').classList.toggle('focused', !!focusF);
    filmFocusBar(focusF);
    document.title = focusF ? ftitle(focusF.name) + ' · ' + t('title') : t('title');
    if (focusF) {
      box.appendChild(filmRow(focusF));
      shownIds = [focusF.id];
      document.getElementById('dropped').textContent = '';
      syncExpandAll();
      return;
    }
    var shown = active.filter(keep);
    if (!shown.length) box.appendChild(el('div', 'none', t(state.changed ? 'films.noneChanged' : state.filter === 'seen' ? 'films.noneSeen' : 'films.noneLeft')));
    shown.forEach(function (f) { box.appendChild(filmRow(f)); });
    shownIds = shown.concat(gone.filter(keep)).map(function (f) { return f.id; });
    var d = document.getElementById('dropped');
    d.textContent = '';
    var g = gone.filter(keep);
    if (g.length) {
      d.appendChild(el('h3', 'sechead', t('dropped.title')));
      d.appendChild(el('p', 'dropnote', t('dropped.note')));
      var list = el('div', 'filmlist');
      g.forEach(function (f) { list.appendChild(filmRow(f)); });
      d.appendChild(list);
    }
    syncExpandAll();
  }

  /* ---------- calendar of Polish premieres ---------- */
  function agRow(item) {
    var f = item.f, seen = !!watched[f.id], row = el('div', 'agrow' + (seen ? ' seen' : ''));
    var dt = el('div', 'agdate');
    if (item.date) {
      var d = new Date(item.date + 'T00:00:00');
      dt.appendChild(el('b', '', String(d.getDate())));
      dt.appendChild(el('span', '', d.toLocaleDateString(locale(), { month: 'short' })));
      dt.appendChild(el('small', '', d.toLocaleDateString(locale(), { weekday: 'short' })));
    } else dt.appendChild(el('b', 'pnone', '—'));
    var info = el('div', 'aginfo');
    info.appendChild(el('b', '', ftitle(f.name)));
    var wins = winCount(f);
    info.appendChild(el('span', '', f.studio + ' · ' + tn('film.nom', nomCount(f)) + (wins ? ' · ' + tn('film.win', wins) : '')));
    if (item.date) info.appendChild(el('span', 'agrel', relDays(item.date)));
    var side = el('div', 'agside');
    side.appendChild(watchLabel(f));
    var ws = watchStatus(f);
    side.appendChild(el('span', 'pstatus ' + ws.pill[1], t(ws.pill[0])));
    row.appendChild(dt); row.appendChild(info); row.appendChild(side);
    return row;
  }

  function monthLabel(y, m) { return cap(new Date(y, m, 1).toLocaleDateString(locale(), { month: 'long', year: 'numeric' })); }

  function renderCalendar() {
    var box = document.getElementById('calendar');
    box.textContent = '';
    var items = Object.keys(registry.films).map(function (k) { return registry.films[k]; })
      .filter(function (f) { return f.active; })
      .map(function (f) { var w = filmweb[f.id]; return { f: f, date: w && w.pl_cinema ? w.pl_cinema : null }; });
    var dated = items.filter(function (i) { return i.date; }), undated = items.filter(function (i) { return !i.date; });
    var now = today();
    function byDate(a, b) { return a.date.localeCompare(b.date) || ftitle(a.f.name).localeCompare(ftitle(b.f.name), locale()); }
    dated.sort(byDate);
    var upcoming = dated.filter(function (i) { return i.date >= now; }), past = dated.filter(function (i) { return i.date < now; }).reverse();
    if (!state.cal) { var d0 = new Date(); state.cal = { y: d0.getFullYear(), m: d0.getMonth() }; }
    var y = state.cal.y, m = state.cal.m;

    function go(name, y2, m2) {
      var dd = new Date(y2, m2, 1); state.cal = { y: dd.getFullYear(), m: dd.getMonth() };
      renderCalendar();
      var b = box.querySelector('[data-cal="' + name + '"]'); if (b) b.focus();
    }
    var nav = el('div', 'calnav');
    nav.appendChild(el('h2', 'caltitle', monthLabel(y, m)));
    nav.lastChild.setAttribute('aria-live', 'polite');
    var btns = el('div', 'calbtns');
    var prev = el('button', 'calbtn', '‹'); prev.setAttribute('aria-label', t('cal.prev')); prev.setAttribute('data-cal', 'prev');
    prev.onclick = function () { go('prev', y, m - 1); };
    var next = el('button', 'calbtn', '›'); next.setAttribute('aria-label', t('cal.next')); next.setAttribute('data-cal', 'next');
    next.onclick = function () { go('next', y, m + 1); };
    var tod = el('button', 'calbtn wide', t('cal.today')); tod.setAttribute('data-cal', 'today');
    tod.onclick = function () { var n = new Date(); go('today', n.getFullYear(), n.getMonth()); };
    btns.appendChild(prev); btns.appendChild(tod); btns.appendChild(next);
    if (past.length) {
      var lp = el('button', 'calbtn wide', t('cal.lastPremiere')); lp.setAttribute('data-cal', 'lp');
      lp.onclick = function () { var dd = new Date(past[0].date + 'T00:00:00'); go('lp', dd.getFullYear(), dd.getMonth()); };
      btns.appendChild(lp);
    }
    if (upcoming.length) {
      var np = el('button', 'calbtn wide', t('cal.nextPremiere')); np.setAttribute('data-cal', 'np');
      np.onclick = function () { var dd = new Date(upcoming[0].date + 'T00:00:00'); go('np', dd.getFullYear(), dd.getMonth()); };
      btns.appendChild(np);
    }
    nav.appendChild(btns);
    box.appendChild(nav);

    var byDay = {};
    dated.forEach(function (i) { (byDay[i.date] = byDay[i.date] || []).push(i); });
    var grid = el('div', 'calgrid');
    grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', monthLabel(y, m));
    for (var w = 0; w < 7; w++) grid.appendChild(el('div', 'calhead', new Date(2024, 0, 1 + w).toLocaleDateString(locale(), { weekday: 'short' })));
    var first = new Date(y, m, 1), lead = (first.getDay() + 6) % 7, dim = new Date(y, m + 1, 0).getDate();
    var total = Math.ceil((lead + dim) / 7) * 7;
    for (var i = 0; i < total; i++) {
      var day = i - lead + 1, dd2 = new Date(y, m, day), iso = isoOf(dd2), out = day < 1 || day > dim;
      var cellEl = el('div', 'calday' + (out ? ' out' : '') + (iso === now ? ' today' : '') + (iso < now ? ' past' : '') + (byDay[iso] ? ' has' : ''));
      cellEl.appendChild(el('span', 'calnum', String(dd2.getDate())));
      var list = byDay[iso] || [];
      list.slice(0, 3).forEach(function (it) {
        var wch = !!watched[it.f.id];
        var chip = el('span', 'calchip' + (wch ? ' seen' : ''), (wch ? '✓ ' : '') + ftitle(it.f.name));
        chip.title = ftitle(it.f.name) + ' · ' + it.f.studio;
        cellEl.appendChild(chip);
      });
      if (list.length > 3) cellEl.appendChild(el('span', 'calmore', t('cal.more', { n: list.length - 3 })));
      if (list.length) {
        var cnt = el('span', 'calcount', String(list.length));
        cnt.setAttribute('aria-label', tn('cal.count', list.length));
        cellEl.appendChild(cnt);
      }
      grid.appendChild(cellEl);
    }
    box.appendChild(grid);

    var mkey = y + '-' + String(m + 1).padStart(2, '0');
    var inMonth = dated.filter(function (i) { return i.date.slice(0, 7) === mkey; });
    if (mkey <= now.slice(0, 7)) inMonth.reverse();   // looking back: newest first
    box.appendChild(el('h3', 'sechead', t('cal.inMonth', { month: monthLabel(y, m) })));
    if (!inMonth.length) box.appendChild(el('div', 'none', t('cal.monthNone')));
    inMonth.forEach(function (it) { box.appendChild(agRow(it)); });

    box.appendChild(el('h3', 'sechead', t('cal.recent')));
    if (!past.length) box.appendChild(el('div', 'none', t('cal.recentNone')));
    past.slice(0, 10).forEach(function (it) { box.appendChild(agRow(it)); });
    function fold(titleKey, arr) {
      if (!arr.length) return;
      var det = el('details', 'calfold'), sum = el('summary', '', t(titleKey, { n: arr.length }));
      det.appendChild(sum);
      arr.forEach(function (it) { det.appendChild(agRow(it)); });
      box.appendChild(det);
    }
    fold('cal.earlier', past.slice(10));
    fold('cal.upcoming', upcoming);
    fold('cal.undated', undated);
    box.appendChild(el('p', 'credits', t('cal.source')));
  }

  /* ---------- categories and people ---------- */
  function catCards(source, box) {
    box.textContent = '';
    Object.keys(source.categories).forEach(function (cat) {
      var card = el('div', 'catcard'), ul = el('ul');
      var ids = {}; source.categories[cat].forEach(function (e) { ids[slug(e.film)] = 1; });
      var all = Object.keys(ids), seen = all.filter(function (id) { return watched[id]; }).length;
      var head = el('div', 'cathead');
      head.appendChild(el('h3', '', cl(cat)));
      head.appendChild(el('span', 'catprog' + (seen === all.length ? ' done' : ''), tn('catprog', all.length, { seen: seen, total: all.length })));
      card.appendChild(head);
      var bar = el('div', 'catbar'), fill = el('i');
      fill.style.width = Math.round(seen / all.length * 100) + '%';
      bar.setAttribute('aria-hidden', 'true'); bar.appendChild(fill);
      card.appendChild(bar);
      source.categories[cat].forEach(function (e) {
        var li = el('li'), tt = el('span'), strong = el('b', '', e.song ? e.song : ftitle(e.film));
        var fid = slug(e.film);
        if (registry && registry.films[fid]) {
          var lnk = el('a', 'filmlnk'); lnk.href = '#film=' + fid; lnk.appendChild(strong); tt.appendChild(lnk);
        } else tt.appendChild(strong);
        if (e.winner) tt.appendChild(el('span', 'tag', t('tag.winner')));
        var m = source === data ? marker(status(cat, e.film)) : null;
        if (m && !e.winner) { tt.appendChild(document.createTextNode(' ')); tt.appendChild(m); }
        li.appendChild(tt);
        var who = (e.song ? ftitle(e.film) + ' · ' : '') + (e.people.length && PEOPLE_CATS.indexOf(cat) >= 0 ? e.people.join(', ') + ' · ' : '') + e.studio + (e.country ? ' · ' + e.country : '');
        li.appendChild(el('span', 'who', who));
        if (watched[slug(e.film)]) li.appendChild(el('span', 'seen-tag', t('tag.watched')));
        ul.appendChild(li);
      });
      card.appendChild(ul); box.appendChild(card);
    });
  }

  /* ---------- what changed ---------- */
  function plainName(p) { return p.replace(/\s*\((?:production designer|set decorator)\)/gi, ''); }
  function who(e) { return e.people && e.people.length ? ' (' + e.people.map(plainName).join(', ') + ')' : ''; }
  function entryText(e) { return (e.song ? e.song + ' · ' : '') + ftitle(e.film) + who(e); }
  function updateCounts(u) {
    return [['upd.new', u.new], ['upd.dropped', u.dropped], ['upd.winners', u.winners]].filter(function (p) { return p[1].length; })
      .map(function (p) { return tn(p[0], p[1].length); }).join(' · ');
  }
  /* One card per category: what was added, what was removed and whether the predicted winner moved. */
  function updateBlock(u) {
    var box = el('article', 'update');
    var head = el('div', 'uphead');
    head.appendChild(el('h3', '', t('upd.range', { to: fmt(u.to), from: fmt(u.from) })));
    head.appendChild(el('span', 'upcount', updateCounts(u)));
    box.appendChild(head);
    var cats = {};
    function slot(c) { return cats[c] || (cats[c] = { added: [], removed: [], winner: null }); }
    u.new.forEach(function (e) { slot(e.category).added.push(e); });
    u.dropped.forEach(function (e) { slot(e.category).removed.push(e); });
    u.winners.forEach(function (w) { slot(w.category).winner = w; });
    var order = Object.keys(data.categories);
    Object.keys(cats).sort(function (a, b) {
      var ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    }).forEach(function (c) {
      var d = cats[c], card = el('section', 'upcard');
      card.appendChild(el('h4', '', cl(c)));
      function row(kind, label, node) {
        var r = el('div', 'uprow ' + kind);
        r.appendChild(el('span', 'upsign', kind === 'add' ? '+' : kind === 'rem' ? '−' : '★'));
        r.appendChild(el('span', 'uplabel', label));
        var body = el('span', 'upbody');
        if (typeof node === 'string') body.textContent = node; else body.appendChild(node);
        r.appendChild(body);
        card.appendChild(r);
      }
      d.added.forEach(function (e) { row('add', t('upd.added'), entryText(e)); });
      d.removed.forEach(function (e) { row('rem', t('upd.removed'), entryText(e)); });
      if (d.winner) {
        var w = d.winner, span = el('span');
        function side(e, tagKey, list) {
          if (!e) return el('b', '', t('upd.noWinner'));
          var x = el('span'), isNew = list.some(function (n) { return n.film === e.film; });
          x.appendChild(el('b', '', entryText(e)));
          if (isNew) x.appendChild(el('em', '', ' ' + t(tagKey)));
          return x;
        }
        span.appendChild(side(w.from, 'upd.nowGone', d.removed));
        span.appendChild(el('span', 'uparrow', '→'));
        span.appendChild(side(w.to, 'upd.nowNew', d.added));
        row('win', t('upd.winnerLine'), span);
      }
      box.appendChild(card);
    });
    return box;
  }
  /* ---------- watch plan: what is left to see to have seen every nominee in the main categories ---------- */
  /* A shared plan travels in the URL fragment: #share=<base64url JSON of the sender's watched film ids>. */
  var planNow = { left: [], total: 0, seen: 0, cats: [] };
  function isSeen(id) { return state.share ? !!state.share.watched[id] : !!watched[id]; }
  function b64url(s) { return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64url(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return atob(s); }
  function shareLink() {
    var ids = Object.keys(watched).filter(function (k) { return watched[k]; });
    var payload = b64url(JSON.stringify({ w: ids, s: state.supp ? 1 : 0, d: today() }));
    return location.origin + location.pathname + '#share=' + payload;
  }
  function parseShare() {
    var m = /^#share=([A-Za-z0-9_-]+)$/.exec(location.hash || '');
    if (!m || m[1].length > 6000) return null;
    try {
      var o = JSON.parse(unb64url(m[1]));
      if (!o || !Array.isArray(o.w) || o.w.length > 300) return null;
      var w = {};
      o.w.forEach(function (id) { if (typeof id === 'string' && /^[a-z0-9-]{1,80}$/.test(id)) w[id] = true; });
      return { watched: w, supp: o.s !== 0, date: /^\d{4}-\d{2}-\d{2}$/.test(o.d || '') ? o.d : '' };
    } catch (e) { return null; }
  }
  function shareText() {
    var lines = [t('plan.text.head', { left: planNow.left.length, seen: planNow.seen, total: planNow.total })];
    planNow.left.forEach(function (x, i) {
      lines.push((i + 1) + '. ' + ftitle(x.f.name) + ': ' + x.cats.map(cl).join(', '));
    });
    lines.push('', shareLink());
    return lines.join('\n');
  }
  function copyText(text, msgKey) {
    var msg = document.getElementById('sharemsg');
    function done(ok) { msg.textContent = ok ? t(msgKey) : t('plan.copyFail'); setTimeout(function () { msg.textContent = ''; }, 4000); }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    else done(false);
  }

  function history_replaceHash() {
    try { window.history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
  }

  function renderPlan() {
    var cats = PLAN_CATS.filter(function (c) { return state.supp || SUPPORTING.indexOf(c) < 0; });
    var films = Object.keys(registry.films).map(function (k) { return registry.films[k]; });
    var nominees = {}, byCat = {};
    cats.forEach(function (c) {
      byCat[c] = films.filter(function (f) { return f.categories[c] && f.categories[c].active; });
      byCat[c].forEach(function (f) { (nominees[f.id] = nominees[f.id] || { f: f, cats: [] }).cats.push(c); });
    });
    var left = Object.keys(nominees).map(function (k) { return nominees[k]; }).filter(function (x) { return !isSeen(x.f.id); });
    var leftByCat = {};
    cats.forEach(function (c) { leftByCat[c] = byCat[c].filter(function (f) { return !isSeen(f.id); }); });
    left.forEach(function (x) {
      x.completes = x.cats.filter(function (c) { return leftByCat[c].length === 1; });
      x.near = x.cats.reduce(function (s, c) { return s + 1 / leftByCat[c].length; }, 0);
    });
    left.sort(function (a, b) {
      return b.cats.length - a.cats.length || b.near - a.near || ftitle(a.f.name).localeCompare(ftitle(b.f.name), locale());
    });

    var tog = document.getElementById('plansupp');
    tog.textContent = t('plan.supp');
    tog.setAttribute('aria-pressed', String(state.supp));
    tog.hidden = !!state.share;
    document.getElementById('sharelink').textContent = t('plan.copyLink');
    document.getElementById('sharetext').textContent = t('plan.copyText');
    document.getElementById('planshare').hidden = !!state.share;
    var sb = document.getElementById('plansharedbanner');
    sb.hidden = !state.share;
    sb.textContent = '';
    if (state.share) {
      sb.appendChild(el('span', 'upbtext', t('plan.sharedBanner', { date: state.share.date ? fmt(state.share.date) : '–' })));
      var back = el('button', 'chip', t('plan.backToMine'));
      back.onclick = function () { state.share = null; history_replaceHash(); render(); };
      sb.appendChild(back);
    }

    var head = document.getElementById('planhead');
    head.textContent = '';
    head.appendChild(el('b', 'plannum', String(left.length)));
    head.appendChild(el('span', '', left.length ? tn('plan.left', left.length) : t('plan.done')));
    var total = Object.keys(nominees).length;
    planNow = { left: left, total: total, seen: total - left.length, cats: cats };
    head.appendChild(el('span', 'plansub', t('plan.of', { seen: total - left.length, total: total })));

    var prog = document.getElementById('planprog');
    prog.textContent = '';
    cats.forEach(function (c) {
      var n = byCat[c].length, seen = n - leftByCat[c].length;
      var card = el('div', 'plancat' + (seen === n && n ? ' full' : ''));
      card.appendChild(el('span', 'plancname', cl(c)));
      var bar = el('div', 'planbar'), fill = el('i');
      fill.style.width = (n ? Math.round(seen / n * 100) : 0) + '%';
      bar.setAttribute('aria-hidden', 'true'); bar.appendChild(fill); card.appendChild(bar);
      card.appendChild(el('span', 'plancnum', (seen === n && n ? '✓ ' : '') + t('plan.catProgress', { seen: seen, total: n })));
      prog.appendChild(card);
    });

    var list = document.getElementById('planlist');
    list.textContent = '';
    left.forEach(function (x) {
      var f = x.f, row = el('div', 'planfilm');
      var top = el('div', 'plantop');
      top.appendChild(el('b', '', ftitle(f.name)));
      top.appendChild(el('span', 'plancover', t('plan.covers', { n: x.cats.length, total: cats.length })));
      if (!state.share) top.appendChild(watchLabel(f));
      row.appendChild(top);
      var chips = el('div', 'noms');
      x.cats.forEach(function (c) {
        var e = f.categories[c], chip = el('span', 'nom' + (e.winner ? ' win' : ''), cl(c));
        if (PEOPLE_CATS.indexOf(c) >= 0 && e.people && e.people.length) chip.appendChild(el('span', 'nomwho', e.people.join(', ')));
        chips.appendChild(chip);
      });
      row.appendChild(chips);
      if (x.completes.length) row.appendChild(el('div', 'plancomp', t('plan.completes', { cats: x.completes.map(cl).join(', ') })));
      list.appendChild(row);
    });
  }

  /* ---------- watch now: nominated-or-predicted films that can be streamed, rented or bought in Poland today and are not yet seen ---------- */
  function renderNow() {
    var box = document.getElementById('nowlist');
    if (!box) return;
    var items = Object.keys(registry.films).map(function (k) { return registry.films[k]; })
      .filter(function (f) { return f.active && (state.nowSeen || !watched[f.id]); })
      .map(function (f) { return { f: f, ws: watchStatus(f) }; })
      .filter(function (x) { return x.ws.any; });
    items.forEach(function (x) { x.stream = x.ws.groups[0][1].length > 0; });
    var counts = { all: items.length, stream: items.filter(function (x) { return x.stream; }).length, rent: items.filter(function (x) { return !x.stream; }).length };
    if (!counts[state.nowKind]) state.nowKind = 'all';
    var shown = items.filter(function (x) { return state.nowKind === 'all' || (state.nowKind === 'stream') === x.stream; });
    shown.sort(function (a, b) {
      return nomCount(b.f) - nomCount(a.f) || ftitle(a.f.name).localeCompare(ftitle(b.f.name), locale());
    });

    var chips = document.getElementById('nowchips');
    chips.textContent = '';
    ['all', 'stream', 'rent'].forEach(function (k) {
      var b = el('button', 'chip', t('now.' + k) + ' (' + counts[k] + ')');
      b.setAttribute('aria-pressed', String(state.nowKind === k));
      b.onclick = function () { state.nowKind = k; renderNow(); };
      chips.appendChild(b);
    });
    var sb = el('button', 'chip', t('now.seen'));
    sb.setAttribute('aria-pressed', String(state.nowSeen));
    sb.onclick = function () { state.nowSeen = !state.nowSeen; renderNow(); };
    chips.appendChild(sb);

    var head = document.getElementById('nowhead');
    head.textContent = '';
    head.appendChild(el('b', 'plannum', String(shown.length)));
    head.appendChild(el('span', '', shown.length ? tn('now.left', shown.length) : t('now.none')));

    box.textContent = '';
    shown.forEach(function (x) {
      var f = x.f, row = el('div', 'planfilm');
      var top = el('div', 'plantop');
      top.appendChild(el('b', '', ftitle(f.name)));
      top.appendChild(el('span', 'plancover', tn('film.nom', nomCount(f))));
      top.appendChild(watchLabel(f));
      row.appendChild(top);
      var cs = el('div', 'noms');
      Object.keys(f.categories).filter(function (c) { return f.categories[c].active; }).forEach(function (c) {
        cs.appendChild(el('span', 'nom' + (f.categories[c].winner ? ' win' : ''), cl(c)));
      });
      row.appendChild(cs);
      var w = el('div', 'nowwhere');
      x.ws.groups.forEach(function (g) {
        if (!g[1].length) return;
        var line = el('span', 'pgroup'); line.appendChild(el('b', '', t(g[0]))); line.appendChild(document.createTextNode(g[1].join(' · ')));
        w.appendChild(line);
      });
      row.appendChild(w);
      box.appendChild(row);
    });
    box.appendChild(el('p', 'credits', t('now.source')));
  }

  function renderUpdates() {
    var box = document.getElementById('updatelist');
    if (!box) return;
    box.textContent = '';
    var list = history.updates || [];
    if (!list.length) { box.appendChild(el('div', 'none', t('upd.none'))); return; }
    box.appendChild(updateBlock(list[0]));
    if (list.length > 1) {
      var det = el('details', 'upolder');
      det.appendChild(el('summary', '', t('upd.older', { n: list.length - 1 })));
      list.slice(1).forEach(function (u) { det.appendChild(updateBlock(u)); });
      box.appendChild(det);
    }
  }
  function renderBanner() {
    var b = document.getElementById('updbanner');
    if (!b) return;
    b.textContent = '';
    var u = (history.updates || [])[0];
    b.hidden = !u;
    if (!u) return;
    var txt = el('span', 'upbtext');
    txt.appendChild(el('b', '', t('upd.banner', { date: fmt(u.to) })));
    txt.appendChild(document.createTextNode(' ' + updateCounts(u)));
    b.appendChild(txt);
    var go = el('button', 'chip', t('upd.open'));
    go.onclick = function () { state.tab = 'updates'; render(); window.scrollTo(0, 0); };
    b.appendChild(go);
  }

  function renderPeople() {
    var chips = document.getElementById('chips'), cards = document.getElementById('cards');
    chips.textContent = ''; cards.textContent = '';
    ['All'].concat(PEOPLE_CATS).forEach(function (name) {
      var b = el('button', 'chip', name === 'All' ? t('people.all') : cl(name));
      b.setAttribute('aria-pressed', state.cat === name);
      b.onclick = function () { state.cat = name; renderPeople(); };
      chips.appendChild(b);
    });
    PEOPLE_CATS.forEach(function (c) {
      if (state.cat !== 'All' && state.cat !== c) return;
      (data.categories[c] || []).forEach(function (e) {
        e.people.forEach(function (p) {
          var card = el('article', 'card'), top = el('div', 'top'), info = el('div');
          info.appendChild(el('div', 'name', p));
          info.appendChild(el('div', 'film2', ftitle(e.film) + (watched[slug(e.film)] ? ' · ' + t('tag.watched') : '')));
          top.appendChild(info);
          if (e.winner) top.appendChild(el('span', 'tag', t('tag.winner')));
          card.appendChild(top);
          var foot = el('div', 'cat', cl(c)), m = marker(status(c, e.film));
          if (m) { foot.appendChild(document.createTextNode(' ')); foot.appendChild(m); }
          card.appendChild(foot); cards.appendChild(card);
        });
      });
    });
  }

  function render() {
    applyState();
    var predicted = state.mode === 'predicted';
    document.getElementById('nominees').hidden = predicted;
    TABS.forEach(function (tab) { document.getElementById(tab).hidden = !(predicted && state.tab === tab); });
    document.getElementById('nomempty').hidden = !!official;
    renderMeta();
    if (data && registry) {
      [renderFilms, renderPlan, renderNow, renderBanner, renderAwards, renderUpdates, renderCalendar, function renderCats() { catCards(data, document.getElementById('catlist')); }, renderPeople,
        function renderOfficial() { if (official) catCards(official, document.getElementById('nomlist')); }].forEach(function (fn) {
        try { fn(); } catch (e) { showError('err.generic', { msg: (fn.name || 'render') + ': ' + e.message }); }
      });
    }
  }

  /* ---------- wiring ---------- */
  [['lang', 'lang'], ['theme', 'theme'], ['mode', 'mode'], ['tab', 'tab'], ['filter', 'filter']].forEach(function (p) {
    document.querySelectorAll('[data-' + p[0] + '-btn]').forEach(function (b) {
      b.onclick = function () {
        state[p[1]] = b.getAttribute('data-' + p[0] + '-btn');
        if (p[1] === 'tab') state.mode = 'predicted';
        if (p[1] === 'theme') store('theme2', state.theme);
        if (p[1] === 'lang') { store('lang', state.lang); applyI18n(); }
        render();
      };
    });
  });
  document.getElementById('expandall').onclick = function () {
    var allOpen = shownIds.length > 0 && shownIds.every(function (id) { return state.open[id]; });
    shownIds.forEach(function (id) { if (allOpen) delete state.open[id]; else state.open[id] = true; });
    renderFilms();
  };
  document.getElementById('awardstracked').onclick = function () { state.awardsTracked = !state.awardsTracked; renderAwards(); };
  document.getElementById('sharelink').onclick = function () { copyText(shareLink(), 'plan.copied'); };
  document.getElementById('sharetext').onclick = function () { copyText(shareText(), 'plan.copied'); };
  window.addEventListener('hashchange', function () {
    var fid = parseFilmHash();
    if (fid && registry && registry.films[fid]) { focusFilm(fid); render(); window.scrollTo(0, 0); return; }
    if (state.focus) { state.focus = null; render(); }
    var s = parseShare();
    if (s || state.share) { state.share = s; if (s) { state.tab = 'plan'; state.mode = 'predicted'; state.supp = s.supp; } render(); }
  });
  document.getElementById('plansupp').onclick = function () { state.supp = !state.supp; render(); };
  document.getElementById('chgtoggle').onclick = function () { state.changed = !state.changed; render(); };
  document.getElementById('tokensave').onclick = function () {
    var v = document.getElementById('token').value.trim();
    if (!v) { setSync('sync.pasteFirst'); return; }
    store('ghtoken', v); document.getElementById('token').value = '';
    setSync('sync.tokenSaved');
    loadWatched().then(render);
  };
  document.getElementById('tokenclear').onclick = function () {
    store('ghtoken', null); setSync('sync.tokenRemoved');
  };

  var savedLang = store('lang');
  state.lang = LANGS.indexOf(savedLang) >= 0 ? savedLang : ((navigator.language || 'en').toLowerCase().indexOf('pl') === 0 ? 'pl' : 'en');
  state.theme = THEMES.indexOf(store('theme2')) >= 0 ? store('theme2') : 'modern';
  applyI18n();
  render();

  function getJson(url, optional) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) { if (optional) return null; throw new Error(url + ' HTTP ' + r.status); }
      return r.json();
    });
  }
  Promise.all([getJson('data/latest.json'), getJson('data/changes.json'), getJson('data/films.json'), getJson('data/official.json', true), getJson('data/filmweb.json', true), getJson('data/availability.json', true), getJson('data/history.json', true), getJson('data/precursors.json', true)]).then(function (j) {
    precursors = j[7] || { events: [], by_film: {} };
    data = j[0]; changes = j[1]; registry = j[2]; official = j[3];
    filmweb = j[4] || {}; availability = j[5] || { films: {}, tmdb_enabled: false }; history = j[6] || { updates: [] };
    state.share = parseShare();
    var fid0 = parseFilmHash();
    if (fid0 && registry.films[fid0]) focusFilm(fid0);
    if (state.share) { state.tab = 'plan'; state.mode = 'predicted'; state.supp = state.share.supp; }
    return loadWatched();
  }).then(render).catch(function (e) {
    showError('err.data', { msg: e.message });
  });
})();
