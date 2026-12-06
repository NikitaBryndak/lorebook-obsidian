"use strict";

// ---------- Local transcription: the vault's names, used before and after recognition ----------
// Before: a short "glossary" prompt for Whisper built from the world's note titles and aliases, so it hears Касандра and not
// Александра. After: a conservative post-pass that nudges words the recogniser spelled almost like a name of the world
// back to that name. Corrections are applied to the transcript text only; the recognised text stays in the job's jsonl, and
// every correction is listed so the user can review and undo it. Nothing here reads a recording or uses the network.

const { azurIsEntryFm, azurScope } = require("./world-scope");

// ---------- the prompt for the recogniser ----------

const LEAD = {
  ru: "Сессия настольной ролевой игры. Персонажи и места: ",
  en: "Tabletop role-playing session. Characters and places: ",
};
/** Whisper keeps at most 223 tokens of a prompt; this leaves room. Counted by a deliberately pessimistic estimate. */
const PROMPT_TOKEN_CAP = 200;

/** A pessimistic token estimate for the multilingual Whisper vocabulary: Cyrillic costs about two letters a token. */
function estimateTokens(text) {
  let t = 0;
  for (const ch of String(text)) {
    if (/[\u0400-\u04FF]/.test(ch)) t += 0.55;
    else if (/[A-Za-z\u00C0-\u024F]/.test(ch)) t += 0.35;
    else if (/\s/.test(ch)) t += 0.1;
    else t += 0.8;
  }
  return Math.ceil(t);
}

/** A title worth saying aloud: not a date, a path-like label or a sentence. Trailing "(character)" is dropped. */
function cleanTerm(raw) {
  const s = String(raw == null ? "" : raw).replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+/g, " ").trim();
  if (s.length < 2 || s.length > 40) return "";
  if (s.split(" ").length > 4) return "";
  if (/^[\d\s.\-/:]+$/.test(s) || /[\\/[\]{}<>|#^]/.test(s)) return "";
  return s;
}

const listOf = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : String(v).split(","))
  .map((x) => (typeof x === "string" ? x : x == null ? "" : String(x))).map((x) => x.replace(/^\[\[|\]\]$/g, "").trim()).filter(Boolean);

/**
 * The world's named notes, ready for ranking. Honours the excluded folders and the privacy viewer through azurScope, and
 * keeps entries only (a note with a configured `type`). Pure over the app object it is given.
 * Returns [{ path, title, aliases, mtime, inbound, category }].
 */
function collectNotes(app, settings) {
  const inScope = azurScope(settings);
  const resolved = (app.metadataCache && app.metadataCache.resolvedLinks) || {};
  const inbound = new Map();
  for (const [source, targets] of Object.entries(resolved)) {
    if (!inScope(source)) continue;
    for (const [target, n] of Object.entries(targets || {})) inbound.set(target, (inbound.get(target) || 0) + (Number(n) || 1));
  }
  const notes = [];
  for (const file of app.vault.getMarkdownFiles()) {
    if (!inScope(file.path)) continue;
    const cache = app.metadataCache.getFileCache(file);
    const fm = cache && cache.frontmatter;
    if (!azurIsEntryFm(fm)) continue;
    const title = cleanTerm(file.basename);
    if (!title) continue;
    const aliases = [...listOf(fm.aliases), ...listOf(fm.alias)].map(cleanTerm).filter(Boolean);
    notes.push({
      path: file.path, title, aliases: [...new Set(aliases)].filter((a) => a.toLowerCase() !== title.toLowerCase()),
      mtime: file.stat && Number(file.stat.mtime) || 0, inbound: inbound.get(file.path) || 0,
      category: [].concat(fm.category || []).map(String).join(" ").toLowerCase(),
    });
  }
  return notes;
}

/**
 * Rank the notes: most linked first, then the notes in the campaign folder (the parent of the sessions folder), then the
 * most recently changed. Returns the notes best first.
 */
function rankNotes(notes, { sessionsFolder = "" } = {}) {
  const campaign = String(sessionsFolder).split("\\").join("/").replace(/\/+$/, "").split("/").slice(0, -1).join("/");
  const mtimes = notes.map((n) => n.mtime).filter(Boolean).sort((a, b) => a - b);
  const recency = (m) => (m && mtimes.length > 1 ? mtimes.indexOf(m) / (mtimes.length - 1) : 0);
  const score = (n) => Math.min(n.inbound, 40) + (campaign && n.path.startsWith(campaign + "/") ? 8 : 0)
    + recency(n.mtime) * 6 + (/character|person|faction|location|place|organi/.test(n.category) ? 2 : 0);
  return notes.map((n) => ({ n, s: score(n) })).sort((a, b) => b.s - a.s || a.n.title.localeCompare(b.n.title)).map((x) => x.n);
}

/** The terms in prompt order: each note's title, then (after all titles) aliases. Unique, case-insensitive. */
function glossaryTerms(ranked) {
  const out = [], seen = new Set();
  const add = (t) => { const k = t.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(t); } };
  for (const n of ranked) add(n.title);
  for (const n of ranked) for (const a of n.aliases) add(a);
  return out;
}

/** The prompt text: the lead for the language, then as many terms as fit in about 200 tokens. "" without terms. */
function buildPrompt(terms, language, { maxTokens = PROMPT_TOKEN_CAP } = {}) {
  if (!terms || !terms.length) return "";
  const lead = LEAD[language] || (language === "auto" ? LEAD.en : "Names: ");
  let text = lead;
  let used = estimateTokens(lead);
  const kept = [];
  for (const t of terms) {
    const cost = estimateTokens(t) + 1;
    if (used + cost > maxTokens) continue;
    used += cost;
    kept.push(t);
    text += (kept.length > 1 ? ", " : "") + t;
  }
  return kept.length ? text + "." : "";
}

/** All of it at once for a vault: { terms, prompt, tokens }. */
function buildGlossary(app, settings, { language = "ru", sessionsFolder = "", maxTokens } = {}) {
  const ranked = rankNotes(collectNotes(app, settings), { sessionsFolder });
  const terms = glossaryTerms(ranked);
  const prompt = buildPrompt(terms, language, { maxTokens });
  return { terms, prompt, tokens: estimateTokens(prompt), noteCount: ranked.length };
}

/** Every title and alias of the world, for the post-pass: [{ title, aliases }]. Not capped. */
function buildNameList(app, settings) {
  return collectNotes(app, settings).map((n) => ({ title: n.title, aliases: n.aliases }));
}

// ---------- the post-pass: names that are almost right ----------

const TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sh", ъ: "", ь: "", ы: "y", э: "e", ю: "yu",
  я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g",
};
const VOWELS = new Set(["a", "e", "i", "o", "u", "y"]);
// Case endings of Russian nouns and adjectives, longest first. Used to compare Шаха with Шах and Кассандру with Касандра.
const ENDINGS = ["ами", "ями", "ого", "его", "ему", "ому", "ыми", "ими", "ией", "ой", "ою", "ей", "ею", "ом", "ем", "ов", "ев", "ах", "ях", "ам", "ям",
  "ую", "юю", "ие", "ые", "ых", "их", "ый", "ий", "ая", "яя", "ое", "ее", "а", "я", "у", "ю", "е", "ы", "и", "о", "ь", "й"];
const WORD_RE = /[A-Za-z\u00C0-\u024F\u0400-\u04FF]+/g;
const isCyr = (w) => /[\u0400-\u04FF]/.test(w);

/** Common Russian and English words that are never touched, whatever they resemble. Lower case, ё as е. */
const COMMON_WORDS = new Set((
  "это этот эта эти того тот так как что кто где когда куда почему потому чтобы если или нет да уже еще ещё только очень можно нужно надо будет была были было " +
  "быть есть всё все всех всем вся там тут здесь сюда туда себя тебя меня тебе мне нас вас нам вам они она оно его ему ней них ним ними мой моя мое моё твой " +
  "наш ваш свой сам сама сами один одна одно два три четыре пять шесть семь восемь девять десять сто тысяча раз день ночь утро вечер время год года лет " +
  "человек люди дом дома домой мир мира жизнь рука руки руку глаза глаз голова лицо слово слова дело вещь вещи место места город города страна дверь двери " +
  "стол стул окно комната комнаты кухня кухни подвал подвала дорога путь вода воды огонь земля небо ветер свет тень тьма смерть жить жил жила умер умерла " +
  "сказал сказала говорит говорю говоришь говорят знаю знаешь знает знать хочу хочешь хочет хотел хотела могу можешь может мог могла надеюсь думаю думаешь " +
  "смотрит смотрю смотри видит вижу видишь идет иду идешь пошел пошла пошли ходит ходи сидит садись стоит лежит берет бери дай дает даёт делает делаю " +
  "сделал сделала нашел нашла искать ищет ждет жду понимаю понимаешь понял поняла помнишь помню спросил отвечает ответил хорошо плохо ладно давай ну вот " +
  "тоже также еще потом сейчас всегда никогда иногда тогда теперь снова опять просто может быть возможно конечно наверное кстати правда нормально " +
  "большой большая маленький маленькая старый старая новый новая первый первая второй последний другой другая такой такая какой какая каждый любой " +
  "магия магии маг мага магический металл металла кожа камень камня дерево дерева карта карту карты кровь кровью огромный сильный слабый красивый " +
  "александр александра алексей анна мария михаил николай дмитрий андрей сергей елена ольга наталья " +
  "the and that this with have from they will would there their what about which when your said each she how out then them these some her would make like him into time has look two more write see number way could people than first water been call who oil its now find long down day did get come made may part"
).split(/\s+/).filter(Boolean).map((w) => w.replace(/ё/g, "е")));

/** A comparison key: lower case, one script (Cyrillic written in Latin letters), doubled letters collapsed, y as i, c as k. */
function nameKey(word) {
  let s = "";
  for (const ch of String(word).toLowerCase()) s += Object.prototype.hasOwnProperty.call(TRANSLIT, ch) ? TRANSLIT[ch] : ch;
  return s.replace(/c(?!h)/g, "k").replace(/y/g, "i").replace(/(.)\1+/g, "$1");
}

/** The word split into stem and case ending (Cyrillic only, and the stem keeps at least three letters). */
function splitEnding(word) {
  const w = String(word);
  if (isCyr(w)) {
    const lower = w.toLowerCase();
    for (const e of ENDINGS) if (lower.endsWith(e) && lower.length - e.length >= 3) return { stem: w.slice(0, w.length - e.length), ending: w.slice(w.length - e.length) };
  }
  return { stem: w, ending: "" };
}

/** Edit distance with swaps of neighbours (optimal string alignment), stopping early past `cap`. */
function editDistance(a, b, cap = 3) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const m = a.length, n = b.length;
  let prev2 = null, prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] && prev2) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > cap) return cap + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[n];
}

/** How many edits a word of this length may be off: none for short words, one up to eight letters, two beyond. */
function maxEdits(len) {
  return len <= 4 ? 0 : len <= 8 ? 1 : 2;
}

/**
 * The words of the world's names, ready to match against: one entry per distinct word of every title and alias.
 * [{ word, lower, stem, ending, stemKey, fullKey, via }]. Words of fewer than three letters, and common words, are left out.
 */
function buildLexicon(nameList) {
  const byWord = new Map();
  for (const name of nameList || []) {
    const forms = [name.title, ...(name.aliases || [])];
    for (const form of forms) {
      for (const word of String(form || "").match(WORD_RE) || []) {
        const lower = word.toLowerCase().replace(/ё/g, "е");
        if (word.length < 3 || COMMON_WORDS.has(lower) || byWord.has(lower)) continue;
        const { stem, ending } = splitEnding(word);
        byWord.set(lower, { word, lower, stem, ending, stemKey: nameKey(stem), fullKey: nameKey(word), via: name.title });
      }
    }
  }
  const entries = [...byWord.values()];
  return { entries, exact: new Set(entries.map((e) => e.lower)) };
}

/** What to do with one word: { to } when it should become a name of the world, else null. Memoised by the caller. */
function matchWord(token, lex) {
  const lower = token.toLowerCase().replace(/ё/g, "е");
  if (token.length < 4) return null;
  if (COMMON_WORDS.has(lower) || lex.exact.has(lower)) return null;
  // a proper-looking word only: a name is written with a capital, and so is the start of a sentence
  if (token[0] !== token[0].toUpperCase() || token[0] === token[0].toLowerCase()) return null;
  const { stem, ending } = splitEnding(token);
  const tkey = nameKey(stem);
  if (tkey.length < 3) return null;
  const cap = maxEdits(tkey.length);
  let best = null, bestDist = 99, tied = false, full = false;
  for (const e of lex.entries) {
    if (e.stemKey.length < 3) continue;
    const a = e.stemKey[0], b = tkey[0];
    if (a !== b && !(VOWELS.has(a) && VOWELS.has(b))) continue;
    if (Math.abs(e.stemKey.length - tkey.length) > cap + 1) continue;
    let d = editDistance(e.stemKey, tkey, cap), useFull = false;
    // a word without an ending (a Latin spelling, or a bare stem) may also be a whole name that has one
    if (!ending && e.fullKey !== e.stemKey) { const d2 = editDistance(e.fullKey, tkey, cap); if (d2 < d) { d = d2; useFull = true; } }
    if (d > Math.min(cap, maxEdits(useFull ? e.fullKey.length : e.stemKey.length))) continue;
    if (d < bestDist) { best = e; bestDist = d; tied = false; full = useFull; }
    else if (d === bestDist && best && e.stem.toLowerCase() !== best.stem.toLowerCase()) tied = true;
  }
  if (!best || tied) return null;
  let to = full ? best.word : best.stem + ending;
  if (token === token.toUpperCase() && token.length > 1) to = to.toUpperCase();
  if (to.toLowerCase().replace(/ё/g, "е") === lower) return null;
  return { to, name: best.via, distance: bestDist };
}

/**
 * Nudge near-miss spellings of the world's names to the names. Returns { text, corrections: [{ at, from, to, name }] };
 * `at` is the offset in the original text. A word is changed only if it is capitalised, is not a common word, is not itself
 * a name of the world, has a single best match within a small edit distance (none for words of up to four letters), and the
 * match keeps the word's own case ending (Кассандру becomes Касандру). Words that a vault name already explains (Шаха for
 * Шах) are left as they are. `lexicon` may be passed to reuse it across segments; `disabled` is a Set of "from>to" to skip.
 */
function correctNames(text, nameList, { lexicon, disabled, memo } = {}) {
  const src = String(text == null ? "" : text);
  const lex = lexicon || buildLexicon(nameList);
  const cache = memo || new Map();
  const corrections = [];
  let out = "", last = 0;
  if (!lex.entries.length) return { text: src, corrections };
  for (const m of src.matchAll(WORD_RE)) {
    const token = m[0];
    let r = cache.get(token);
    if (r === undefined) { r = matchWord(token, lex); cache.set(token, r); }
    if (!r) continue;
    if (disabled && disabled.has(token + ">" + r.to)) continue;
    out += src.slice(last, m.index) + r.to;
    last = m.index + token.length;
    corrections.push({ at: m.index, from: token, to: r.to, name: r.name });
  }
  return { text: out + src.slice(last), corrections };
}

/**
 * The same over the recognised segments [{ start, end, text }]. The input is not changed: each returned segment is a copy
 * with the corrected `text` and, where something changed, the recognised text in `orig`.
 * Returns { segments, corrections: [{ index, start, from, to, name }], summary: [{ from, to, name, count }], count }.
 */
function correctSegments(segments, nameList, { disabled } = {}) {
  const lexicon = buildLexicon(nameList), memo = new Map();
  const corrections = [];
  const out = (segments || []).map((s, index) => {
    const r = correctNames(s.text, nameList, { lexicon, disabled, memo });
    if (!r.corrections.length) return Object.assign({}, s);
    for (const c of r.corrections) corrections.push({ index, start: s.start, from: c.from, to: c.to, name: c.name });
    return Object.assign({}, s, { text: r.text, orig: s.text });
  });
  const groups = new Map();
  for (const c of corrections) {
    const k = c.from + ">" + c.to;
    if (!groups.has(k)) groups.set(k, { from: c.from, to: c.to, name: c.name, count: 0 });
    groups.get(k).count++;
  }
  const summary = [...groups.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));
  return { segments: out, corrections, summary, count: corrections.length };
}

module.exports = {
  LEAD, PROMPT_TOKEN_CAP, COMMON_WORDS,
  estimateTokens, cleanTerm, collectNotes, rankNotes, glossaryTerms, buildPrompt, buildGlossary, buildNameList,
  nameKey, splitEnding, editDistance, maxEdits, buildLexicon, matchWord, correctNames, correctSegments,
};
