import {
  html, render, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, createContext, useContext,
} from './vendor/preact-htm.js';
import DOMPurify from './vendor/purify.js';
import { db, DEMO, matchesView } from './db.js';
import { similarDeals, titleMatch } from './dupes.js';
import { STAGE_NAMES } from './demo.js';
import { APP_NAME, SUPABASE_URL, PUSH_PUBLIC_KEY } from './config.js';
// tr() ist t() aus i18n.js. In app.js heißt es anders, weil t hier oft ein kurzer Variablenname ist.
import { t as tr, locale, getLang, setLang, stageLabel } from './i18n.js';

const PALETTE = ['#7fa7c9', '#d98b4f', '#a9b4ae', '#b08fd6', '#6fb58f', '#d9be90', '#e07a7a'];
// Pipeline-Farben als CSS-Variablen (44_pipeline_farben.sql). color2 ist eine optionale zweite Farbe,
// der Punkt vor dem Namen zeigt dann beide. CSS-Variablen wie var(--text) sind als Farbe erlaubt.
const pcs = (p) => `--pc:${p?.color || '#888'};--pc2:${p?.color2 || p?.color || '#888'}`;

// ---------------------------------------------------------------------------
// Helfer
// ---------------------------------------------------------------------------
const Ctx = createContext(null);
const useApp = () => useContext(Ctx);

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* egal */ } },
};

// Zurück-Navigation: innerhalb der App per history.back(), nach einem
// Direktaufruf (z. B. Link aus einer Mail) auf die passende Übersicht.
let navigatedInApp = false;
addEventListener('hashchange', () => { navigatedInApp = true; });
function go(hash, replace = false) {
  if (replace) location.replace(hash);
  else location.hash = hash;
}
function back(fallback) {
  if (navigatedInApp) history.back();
  else go(fallback, true);
}
// Ungespeicherte Änderungen (v83): Ein offenes Fenster setzt routeGuard. Wechselt die Adresse (Browser-Zurück,
// ein Link), fragt routeGuard(ziel) nach und gibt true zurück. Dann kommt die alte Adresse sofort zurück
// (pushState löst kein hashchange aus) und die übrigen Listener hören nichts. Nach „Verwerfen“ oder
// „Speichern“ führt history.back() zum Ziel, denn das liegt jetzt direkt unter dem Eintrag von pushState.
let routeGuard = null;
let lastHash = location.hash;
addEventListener('hashchange', (e) => {
  const ziel = location.hash;
  if (ziel !== lastHash && routeGuard?.(ziel)) {
    e.stopImmediatePropagation();
    history.pushState(null, '', location.pathname + location.search + lastHash);
    return;
  }
  lastHash = ziel;
});

// Adresse der App ohne index.html, Grundlage für kopierte Deal-Links (v83)
const APP_URL = location.origin + location.pathname.replace(/index\.html$/, '');
// Links auf die eigene App (z. B. ein kopierter Deal-Link in einer Mail oder Notiz) öffnen in der App,
// nicht in einem neuen Tab. Mit Strg oder Mittelklick bleibt der neue Tab möglich.
addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href]');
  if (!a || a.target !== '_blank') return;
  let u;
  try { u = new URL(a.href); } catch { return; }
  if (u.origin !== location.origin || u.pathname.replace(/index\.html$/, '') !== location.pathname.replace(/index\.html$/, '')
    || !u.hash.startsWith('#/')) return;
  e.preventDefault();
  go(u.hash);
});

// Anruf mit dem Handy (v84, wie im beQ CRM): Ein Klick auf eine Nummer merkt sich den Anruf. Verlässt man die App
// (Telefon-App) und kommt nach mindestens 3 Sekunden zurück, fragt sie „Anruf eintragen?“ (AnrufNachfrage in Main).
// Gemerkt wird höchstens 3 Stunden, auch über ein Neuladen hinweg (sessionStorage). data-akt: gewählt aus einer Anruf-Aktivität (v95).
const ANRUF_KEY = 'crm-anruf';
const ANRUF_MAX = 3 * 3600e3;
let offenerAnruf = (() => {
  try {
    const a = JSON.parse(sessionStorage.getItem(ANRUF_KEY) || 'null');
    return a && Date.now() - a.at < ANRUF_MAX ? { ...a, weg: true } : null;
  } catch { return null; }
})();
function merkeAnruf(a) {
  offenerAnruf = a;
  try { if (a) sessionStorage.setItem(ANRUF_KEY, JSON.stringify(a)); else sessionStorage.removeItem(ANRUF_KEY); } catch { /* egal */ }
}
addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="tel:"]');
  if (!a || e.defaultPrevented) return;
  merkeAnruf({ nummer: a.getAttribute('href').slice(4), personId: Number(a.dataset.person) || null,
    cardId: Number(a.dataset.card) || null, aktId: Number(a.dataset.akt) || null, at: Date.now(), weg: false });
}, true);
const anrufWeg = () => { if (offenerAnruf && !offenerAnruf.weg) merkeAnruf({ ...offenerAnruf, weg: true }); };
addEventListener('blur', anrufWeg);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') anrufWeg(); });

function useRoute() {
  const read = () => location.hash.slice(1) || '/heute';
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const f = () => setHash(read());
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  const [path, query = ''] = hash.split('?');
  return { parts: path.split('/').filter(Boolean), query: new URLSearchParams(query) };
}

function useMedia(q) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [q]);
  return m;
}

// Suche und Filter bleiben erhalten, wenn man zurück zur Liste kommt.
function useStored(key, init) {
  const [v, setV] = useState(() => { try { return sessionStorage.getItem(key) ?? init; } catch { return init; } });
  const set = useCallback((x) => {
    setV(x);
    try { sessionStorage.setItem(key, x); } catch { /* egal */ }
  }, [key]);
  return [v, set];
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function matches(q, ...fields) {
  const words = norm(q).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = norm(fields.flat().join(' '));
  return words.every((w) => hay.includes(w));
}

const ts = (x) => Date.parse(x) || 0;
const byId = (list) => new Map(list.map((x) => [x.id, x]));
const bySort = (a, b) => a.sort - b.sort || a.id - b.id;
const byUpdatedDesc = (a, b) => ts(b.updated_at) - ts(a.updated_at);
const byCreatedDesc = (a, b) => ts(b.created_at) - ts(a.created_at);
const byHeldDesc = (a, b) => ts(b.held_at) - ts(a.held_at);
const byName = (a, b) => a.name.localeCompare(b.name, 'de');
const shortDate = (iso) => new Date(iso).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit' });
const monthLabel = (iso) => new Date(iso).toLocaleDateString(locale(), { month: 'long', year: 'numeric' });

function relDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(d)) / 864e5);
  if (days <= 0) return tr('heute');
  if (days === 1) return tr('gestern');
  if (days < 7) return tr('vor {days} Tagen', { days });
  return d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit' });
}
const fullDate = (iso) => new Date(iso).toLocaleString(locale(), {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

// Dringlichkeit von Aufgaben. dueInfo beschriftet das Datum einer Aktivität (heute, morgen, überfällig).
const PRIO = {
  hoch: { label: tr('Hoch'), rank: 0 },
  mittel: { label: tr('Mittel'), rank: 1 },
  niedrig: { label: tr('Niedrig'), rank: 3 },
};
const prioRank = (c) => PRIO[c.priority]?.rank ?? 2;
// Reihenfolge offener Deals auf Übersicht, Board und in der Liste (v71): Was heute oder früher fällig ist,
// steht immer oben. Danach Dringlichkeit (hoch, mittel, ohne, niedrig), dann das Datum der nächsten Aktivität,
// zuletzt das zuletzt Geänderte. Fristen sind seit v68 Aktivitäten und zählen damit mit.
function dealOrder(idx) {
  const heute = todayStr();
  const wann = (c) => idx.nextAkt(c.id)?.faellig || '9';
  const faellig = (c) => (wann(c) <= heute ? 0 : 1);
  return (a, b) => faellig(a) - faellig(b) || prioRank(a) - prioRank(b) || wann(a).localeCompare(wann(b)) || byUpdatedDesc(a, b);
}
// Wie useStored, aber je Gerät für alle Tabs (localStorage), etwa für die Wahl „Board oder Liste“
function useGeraet(key, init) {
  const [v, setV] = useState(() => ls.get(key) ?? init);
  const set = useCallback((x) => { setV(x); ls.set(key, x); }, [key]);
  return [v, set];
}
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const daysUntil = (due) => (due ? Math.round((Date.parse(due) - Date.parse(todayStr())) / 864e5) : null);
function dueInfo(due) {
  const days = daysUntil(due);
  if (days === null) return null;
  const date = new Date(due + 'T00:00');
  if (days < 0) return { label: days === -1 ? tr('seit gestern fällig') : tr('seit {0} Tagen fällig', { 0: -days }), cls: 'late' };
  if (days === 0) return { label: tr('heute fällig'), cls: 'today' };
  if (days === 1) return { label: tr('morgen'), cls: 'soon' };
  if (days < 7) return { label: date.toLocaleDateString(locale(), { weekday: 'long' }), cls: 'soon' };
  return { label: date.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' }), cls: '' };
}

// Sales (32_verkauf.sql): Wert netto in Euro und Status je Deal, wie in Pipedrive. Ein Deal gehört zu Sales,
// sobald er eine Zeile in „verkauf“ hat, alle anderen Karten bleiben reine Aufgaben.
const VK_STATUS = [['offen', tr('In Bearbeitung')], ['gewonnen', tr('Gewonnen')], ['verloren', tr('Verloren')]];
const VK = Object.fromEntries(VK_STATUS);
const EUR = new Intl.NumberFormat(locale(), { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const eur = (n) => EUR.format(Number(n) || 0);
// Kurz für Karten und Spaltenköpfe: 22.500 € wird „22,5 Tsd. €“, 339.000 € „339 Tsd. €“, 1.250.000 € „1,25 Mio. €“
function eurKurz(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return tr('{0} Mio. €', { 0: (v / 1e6).toLocaleString(locale(), { maximumFractionDigits: 2 }) });
  if (v >= 1e4) return tr('{0} Tsd. €', { 0: (v / 1e3).toLocaleString(locale(), { maximumFractionDigits: v < 1e5 ? 1 : 0 }) });
  return eur(v);
}
// Eingabe wie „25.000“, „25000,50“, „25 Tsd.“, „25k“ oder „1,2 Mio“. Leer ergibt null, keine Zahl NaN.
function parseWert(s) {
  let t = String(s ?? '').trim().toLowerCase().replace(/€|eur|\s/g, '');
  if (!t) return null;
  let f = 1;
  const m = t.match(/(mio\.?|m|tsd\.?|t|k)$/);
  if (m) { f = m[1].startsWith('m') ? 1e6 : 1e3; t = t.slice(0, -m[1].length); }
  // Komma ist das Dezimalzeichen, Punkte trennen Tausender. Ein Punkt mit ein oder zwei Stellen dahinter gilt als Komma.
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(t)) t = t.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
  return Math.round(Number(t) * f * 100) / 100;
}
const wertText = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString(locale(), { maximumFractionDigits: 2 }));

// Aktivitäten (29_aktivitaeten.sql): geplante Schritte an Deal, Kontakt oder Firma, wie in Pipedrive.
// Die Wiedervorlage ist eine Aktivität der Art „wiedervorlage“.
const AKT_ARTEN = [['wiedervorlage', tr('Wiedervorlage'), 'bell'], ['anruf', tr('Anruf'), 'phone'], ['mail', tr('Mail'), 'mail'],
  ['termin', tr('Termin'), 'calendar'], ['aufgabe', tr('To-do'), 'check']];
const AKT = Object.fromEntries(AKT_ARTEN.map(([k, label, icon]) => [k, { label, icon }]));
const aktName = (a) => (a.titel || '').trim() || AKT[a.art]?.label || tr('Aktivität');
const aktZeit = (a) => (a.uhrzeit ? String(a.uhrzeit).slice(0, 5) : '');
const byAkt = (a, b) => a.faellig.localeCompare(b.faellig) || (aktZeit(a) || '99').localeCompare(aktZeit(b) || '99') || a.id - b.id;
const AKT_SCHRITTE = [[0, tr('Heute')], [1, tr('Morgen')], [3, tr('In 3 Tagen')], [7, tr('In 1 Woche')], [14, tr('In 2 Wochen')]];
// Ergebnis eines Anrufs (45_vorlagen_anrufe.sql, v84)
const ANRUF_ERGEBNIS = [['erreicht', tr('Erreicht')], ['nicht_erreicht', tr('Nicht erreicht')], ['mailbox', tr('Mailbox')]];
const ergebnisName = (a) => (a?.art === 'anruf' && a.ergebnis ? ANRUF_ERGEBNIS.find(([k]) => k === a.ergebnis)?.[1] || '' : '');

// Spaltenart aus dem Namen: To-Dos, Ongoing, Feedback von Anderen, Zukünftig, Erledigt
function stageKind(stage) {
  if (!stage) return null;
  if (stage.is_done) return 'done';
  const n = norm(stage.name);
  if (n.startsWith('to-do') || n.startsWith('todo')) return 'todo';
  if (n.startsWith('ongoing')) return 'doing';
  if (n.startsWith('feedback')) return 'waiting';
  if (n.startsWith('zukunft')) return 'later';
  return 'other';
}

function countLabels(list) {
  const m = new Map();
  list.forEach((x) => (x.labels || []).forEach((l) => m.set(l, (m.get(l) || 0) + 1)));
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de'));
}

// Zuständige einer Karte (17_mehrere_zustaendige.sql), Mailadressen klein geschrieben
const assigneesOf = (c) => c.assignees || (c.assignee ? [c.assignee.toLowerCase()] : []);
const sameValue = (a, b) => (Array.isArray(a) || Array.isArray(b)
  ? JSON.stringify(a || []) === JSON.stringify(b || []) : (a ?? null) === (b ?? null));

// Label-Vorschläge aus der Datenbank (16_label_vorschlaege.sql), nur für den Besitzer und ohne schon gesetzte Labels
const SUGGEST = '#vorschlag';
const suggestionsFor = (p, idx) => (idx.ownsRow(p) ? (p.label_vorschlag || []).filter((l) => !p.labels.includes(l)) : []);

const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : 'https://' + u);
// WhatsApp braucht die Nummer mit Landesvorwahl ohne „+“. Ohne Landesvorwahl gilt sie wie bisher als deutsch.
function waNumber(phone) {
  const t = telHref(phone);
  if (!t) return '';
  const d = t.slice(4).split(',')[0];
  if (d.startsWith('+')) return d.slice(1);
  return d.startsWith('0') ? '49' + d.slice(1) : d;
}

// Notizen kommen teils als HTML (Pipedrive, Meeting-Zusammenfassungen).
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});
const SAFE_HTML = {
  ALLOWED_TAGS: ['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'blockquote', 'div', 'span', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'code', 'pre'],
  ALLOWED_ATTR: ['href'],
};
const sanitize = (h) => DOMPurify.sanitize(h || '', SAFE_HTML);
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const textToHtml = (t) => escapeHtml(t.trim()).replace(/\n/g, '<br>');
function htmlToText(h) {
  const d = document.createElement('div');
  d.innerHTML = sanitize(String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n'));
  return d.textContent.replace(/ /g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function friendly(err) {
  const m = String(err?.message || err);
  if (/invalid login credentials/i.test(m)) return tr('E-Mail oder Passwort stimmt nicht.');
  if (/insufficient_aal|aal2 session is required/i.test(m)) return tr('Bitte zuerst den Code aus deiner Authenticator-App bestätigen. Lade die Seite neu, dann kommt das Feld dafür.');
  // Freigabeseite noch einmal geladen, nachdem Claude den Zugang schon bekommen hat. Neu anmelden würde ihn wieder beenden.
  if (/authorization not found/i.test(m)) return tr('Diese Freigabe ist schon erledigt. Bitte dieses Fenster schließen und in Claude weitermachen. Hier nicht neu anmelden, das würde die Verbindung zu Claude wieder trennen.');
  if (/totp|invalid.*code|code.*invalid|mfa/i.test(m)) return tr('Der Code stimmt nicht. Bitte den aktuellen Code aus der App eingeben.');
  if (/email not confirmed/i.test(m)) return tr('Bitte zuerst den Link in der Bestätigungsmail anklicken.');
  if (/already registered|already exists/i.test(m)) return tr('Für diese E-Mail gibt es schon ein Konto. Bitte anmelden.');
  if (/password should be|weak password/i.test(m)) return tr('Das Passwort ist zu kurz oder zu einfach.');
  if (/signups? not allowed|user not found/i.test(m)) return tr('Diese E-Mail-Adresse ist nicht freigeschaltet.');
  if (/rate limit|too many|security purposes/i.test(m)) return tr('Zu viele Versuche. Bitte ein paar Minuten warten.');
  if (/expired|invalid.*(otp|token)|token.*invalid/i.test(m)) return tr('Der Code ist falsch oder abgelaufen.');
  if (/row-level security|permission denied/i.test(m)) return tr('Keine Berechtigung. Ist deine E-Mail freigeschaltet?');
  if (/failed to fetch|networkerror|load failed/i.test(m)) return tr('Keine Verbindung zum Server.');
  return tr(m);
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------
const ICONS = {
  board: '<rect x="3.5" y="4" width="5" height="16" rx="1.5"/><rect x="10.5" y="4" width="5" height="11" rx="1.5"/><rect x="17.5" y="4" width="3.5" height="7" rx="1.5"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  building: '<rect x="4.5" y="3" width="15" height="18" rx="1.5"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10.5 21v-3h3v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  chat: '<path d="M4 20l1.3-3.9A8 8 0 1112 20a8 8 0 01-3.9-1z"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  down: '<path d="M5 9l7 7 7-7"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  camera: '<path d="M4 8.5A1.5 1.5 0 015.5 7h2.3l1.4-2h5.6l1.4 2h2.3A1.5 1.5 0 0120 8.5v9a1.5 1.5 0 01-1.5 1.5h-13A1.5 1.5 0 014 17.5z"/><circle cx="12" cy="12.8" r="3.3"/>',
  reply: '<path d="M10 7l-5 5 5 5"/><path d="M5 12h9a5 5 0 015 5v1.5"/>',
  clip: '<path d="M20.5 11.5l-8.4 8.4a5 5 0 01-7.1-7.1l8.6-8.6a3.3 3.3 0 014.7 4.7l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9"/>',
  share: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 20a5.5 5.5 0 0111 0M16 5a3 3 0 010 6M20.5 20a5.5 5.5 0 00-3.5-5.1"/>',
  lock: '<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 017 0v3"/>',
  file: '<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21"/>',
  home: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><path d="M14 17l2 2 4-4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  video: '<rect x="3" y="6" width="12.5" height="12" rx="2"/><path d="M15.5 10.5l5.5-3.5v10l-5.5-3.5"/>',
  edit: '<path d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3z"/><path d="M13.5 8.5l2 2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4.5A1.5 1.5 0 013 13.5v-9A1.5 1.5 0 014.5 3h9A1.5 1.5 0 0115 4.5V5"/>',
  trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15z"/><path d="M10 21a2.2 2.2 0 004 0"/>',
  users: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M15.5 5.3a3.5 3.5 0 010 6.4M18 14.9c2 .8 3.2 2.5 3.5 5.1"/>',
  lines: '<path d="M4 6.5h16M4 12h16M4 17.5h10"/>',
  spalten: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M10 4.5v15M5.5 9h2M5.5 12h2M5.5 15h2"/>',
  pin: '<path d="M12 21.5s7-6.4 7-11.5a7 7 0 10-14 0c0 5.1 7 11.5 7 11.5z"/><circle cx="12" cy="10" r="2.5"/>',
  // Stecknadel zum Anheften (v81), „pin“ oben ist die Ortsmarke
  nadel: '<path d="M8.5 3.5h7"/><path d="M10 3.5l-.6 6L6 13v1.5h12V13l-3.4-3.5-.6-6"/><path d="M12 14.5v6"/>',
  more: '<circle cx="12" cy="5.5" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="12" cy="18.5" r=".9"/>',
  archiv: '<rect x="3.5" y="4.5" width="17" height="4" rx="1"/><path d="M5 8.5v10a1.5 1.5 0 001.5 1.5h11a1.5 1.5 0 001.5-1.5v-10M10 12.5h4"/>',
  send: '<path d="M21 3L10.5 13.5"/><path d="M21 3l-6.5 18-4-7.5-7.5-4z"/>',
  essen: '<path d="M7 3.5v17M4.5 3.5V8a2.5 2.5 0 005 0V3.5M16.5 20.5v-7M16.5 13.5c-2 0-3-2-3-5s1.5-5 3-5z"/>',
  herz: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.1 4.1 0 0112 7.4a4.1 4.1 0 017.5 2.4C19.5 15.4 12 20 12 20z"/>',
  fitness: '<path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11"/>',
  sales: '<path d="M4 20h16"/><path d="M5 15.5l4.5-4.5 3.5 3.5 6-6.5"/><path d="M15 8h4v4"/>',
  // Deal-Fenster (v89)
  tag: '<path d="M3.5 12.5V4.5a1 1 0 011-1h8l8 8-9 9z"/><circle cx="8" cy="8" r="1.3"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  euro: '<path d="M17.5 6.5A7 7 0 007 12a7 7 0 0010.5 5.5M4.5 10.5h9M4.5 13.5h9"/>',
  note: '<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',

  // Postfach im Gmail-Stil (v100): neu abgleichen und gelesener Umschlag
  refresh: '<path d="M20 12a8 8 0 11-2.4-5.7L20 8.5"/><path d="M20 3.5v5h-5"/>',
  'mail-offen': '<path d="M3.5 10l8.5-6 8.5 6v9a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 19z"/><path d="M3.5 10l8.5 5.5 8.5-5.5"/>',
};
function Icon({ n }) {
  return html`<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" dangerouslySetInnerHTML=${{ __html: ICONS[n] }}></svg>`;
}

// Logo: das goldene Stratvell-Gehirn mit Schaltkreis (Wunsch 24.11.2026), Quelle Websites/stratvell/assets/favicon.svg
function BrandMark() {
  return html`<img class="brand-mark" src="icons/logo.svg" alt="" width="32" height="26" aria-hidden="true" />`;
}

// ---------------------------------------------------------------------------
// Start und Anmeldung
// ---------------------------------------------------------------------------
function App() {
  const route = useRoute();
  const [session, setSession] = useState(undefined);
  const [recovery, setRecovery] = useState(false);
  // Zwei-Faktor: null = wird geprüft, sonst { step: 'ok' | 'enroll' | 'challenge', factorId }
  const [mfa, setMfa] = useState(null);
  // Keine Verbindung: Ist auf dem Gerät eine Anmeldung gespeichert, scheitert beim Start aber das Erneuern,
  // liegt es fast immer am Netz. Dann zeigt die App spätestens nach 6 Sekunden „Keine Verbindung“ statt der
  // Anmeldeseite und versucht es bei „online“ und alle 15 Sekunden neu. Abgemeldet wird nur, wenn Supabase
  // die Anmeldung wirklich ablehnt (SIGNED_OUT, die gespeicherte Anmeldung ist dann weg).
  const [offline, setOffline] = useState(false);
  const [versuch, setVersuch] = useState(0);
  useEffect(() => {
    let alive = true;
    const wartet = setTimeout(() => { if (alive && db.hasStoredLogin()) setOffline(true); }, 6000);
    db.session()
      .then((s) => { if (alive) { setOffline(false); setSession(s ?? null); } })
      .catch(() => { if (!alive) return; if (db.hasStoredLogin()) setOffline(true); else setSession(null); })
      .finally(() => clearTimeout(wartet));
    return () => { alive = false; clearTimeout(wartet); };
  }, [versuch]);
  useEffect(() => {
    db.onAuth((s, event) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
      if (s) { setOffline(false); setSession(s); } else if (event === 'SIGNED_OUT' || !db.hasStoredLogin()) { setOffline(false); setSession(null); }
    });
  }, []);
  useEffect(() => {
    if (!offline) return undefined;
    const neu = () => setVersuch((n) => n + 1);
    window.addEventListener('online', neu);
    const t = setInterval(neu, 15000);
    return () => { window.removeEventListener('online', neu); clearInterval(t); };
  }, [offline]);
  useEffect(() => {
    setMfa(null);
    // Auch beim Zurücksetzen prüfen: Mit eingerichtetem zweitem Faktor nimmt Supabase ein neues Passwort
    // erst nach dem Code an („AAL2 session is required to update email or password when MFA is enabled“)
    if (!session) return undefined;
    let alive = true;
    db.mfaState()
      .then((s) => {
        if (!alive) return;
        if (s.current === 'aal2') setMfa({ step: 'ok' });
        else if (s.verified.length) setMfa({ step: 'challenge', factorId: s.verified[0].id });
        else setMfa({ step: 'enroll' });
      })
      .catch(() => { if (alive) setMfa({ step: 'ok' }); });
    return () => { alive = false; };
    // Nur bei Wechsel des Nutzers neu prüfen. Am Token hängen hieße: bei jeder
    // stündlichen Erneuerung und nach neuem Faktor lädt die ganze App neu.
  }, [session ? (session.user?.id || session.user?.email || 'sitzung') : null, recovery]);

  if (offline && !session) return html`<${OfflineScreen} onRetry=${() => setVersuch((n) => n + 1)} />`;
  if (session === undefined) return html`<div class="boot">${tr('Lädt …')}</div>`;
  const loginDone = (s) => { setRecovery(false); setSession(s); };
  if (!session) return html`<${Login} start="login" onDone=${loginDone} />`;
  if (!mfa) return html`<div class="boot">${tr('Lädt …')}</div>`;
  // Neues Passwort: erst der Code (falls ein Faktor eingerichtet ist), dann das Passwort,
  // ohne Faktor erst das Passwort und danach die Einrichtung
  if (mfa.step === 'challenge') {
    return html`<${MfaScreen} step=${mfa.step} factorId=${mfa.factorId} onDone=${() => setMfa({ step: 'ok' })}
      note=${recovery ? tr('Zum Festlegen des neuen Passworts zuerst den Code aus deiner Authenticator-App eingeben.') : ''} />`;
  }
  if (recovery) return html`<${Login} start="newpass" onDone=${loginDone} />`;
  if (mfa.step !== 'ok') {
    return html`<${MfaScreen} step=${mfa.step} factorId=${mfa.factorId} onDone=${() => setMfa({ step: 'ok' })} />`;
  }
  if (route.parts[0] === 'claude-freigabe') {
    return html`<${ClaudeConsent} id=${route.query.get('authorization_id')} session=${session} />`;
  }
  return html`<${Main} session=${session} />`;
}

function OfflineScreen({ onRetry }) {
  return html`<div class="login-wrap">
    <div class="login-card">
      <div class="brand"><${BrandMark} /><span class="brand-name">${APP_NAME}</span></div>
      <h1 class="login-title">${tr('Keine Verbindung')}</h1>
      <p class="muted small">${tr('Du bist weiter angemeldet. Das CRM erreicht den Server gerade nicht und versucht es von selbst wieder, sobald das Netz zurück ist.')}</p>
      <div class="form-actions"><button type="button" class="btn primary" onClick=${onRetry}>${tr('Jetzt neu versuchen')}</button></div>
    </div>
  </div>`;
}

// Freigabe für Claude: Wer den CRM-Connector in Claude verbindet, landet nach der Anmeldung
// hier und erlaubt den Zugriff. Claude darf danach genau das, was die Person in der App darf.
function ClaudeConsent({ id, session }) {
  const [info, setInfo] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  // Anfrage schon erledigt: dann kein „Mit anderem Konto anmelden“ anbieten, das würde Claude wieder trennen
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!id) { setMsg(tr('Der Link ist unvollständig. Bitte die Verbindung in Claude neu starten.')); return; }
    db.oauthDetails(id)
      .then(async (d) => {
        if (!d.redirect_url) { setInfo(d); return; }
        // Schon früher erlaubt: Supabase leitet gleich weiter. Die Freigabe trotzdem eintragen,
        // sonst lässt das CRM die neue Sitzung von Claude nicht zu (supabase/15_claude_freigabe_wiederverbinden.sql)
        await db.rpc('claude_freigeben', { auth_id: id, cid: '' });
        location.replace(d.redirect_url);
      })
      .catch((e) => { setMsg(friendly(e)); setDone(/authorization not found/i.test(String(e?.message))); });
  }, [id]);

  async function decide(approve) {
    setBusy(true); setMsg('');
    try {
      // Die Freigabe mit zweitem Faktor macht die Sitzung von Claude erst gültig (supabase/08_claude_online.sql)
      if (approve) await db.rpc('claude_freigeben', { auth_id: id, cid: info.client?.id || info.client?.client_id || '' });
      location.replace(await db.oauthDecide(id, approve));
    } catch (e) { setMsg(friendly(e)); setBusy(false); }
  }

  let target = '';
  try { target = new URL(info?.redirect_uri).host; } catch { /* ohne Ziel */ }
  return html`<div class="login-wrap">
    <div class="login-card">
      <div class="brand"><${BrandMark} /><span class="brand-name">${APP_NAME}</span></div>
      <h1 class="login-title">${tr('Zugriff freigeben')}</h1>
      ${info ? html`
        <p><strong>${info.client?.name || info.client?.client_name || tr('Ein Programm')}</strong> ${tr('möchte in deinem Namen auf das CRM zugreifen.')}</p>
        <p class="muted small">${tr('Es darf dann genau das, was du in der App darfst: lesen, Deals anlegen und ändern, Notizen schreiben. Löschen geht auf diesem Weg nicht.')}</p>
        <p class="muted small">${tr('Angemeldet als')} ${session.user?.email}${target && html`${tr(', zurück an')} ${target}`}</p>
        <div class="consent-actions">
          <button class="btn primary" disabled=${busy} onClick=${() => decide(true)}>${tr('Erlauben')}</button>
          <button class="btn" disabled=${busy} onClick=${() => decide(false)}>${tr('Ablehnen')}</button>
        </div>`
    : !msg && html`<p class="muted small">${tr('Lädt …')}</p>`}
      ${msg && html`<p class="form-error" role="alert">${msg}</p>`}
      ${!done && html`<div class="login-links"><button type="button" class="btn link sm" onClick=${() => db.signOut()}>${tr('Mit anderem Konto anmelden')}</button></div>`}
    </div>
  </div>`;
}

// Feld für den 6-stelligen Code mit Bestätigen-Knopf
function CodeField({ code, setCode, busy }) {
  return html`<label class="field"><span>${tr('Code aus der App')}</span>
      <input class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required
        value=${code} onInput=${(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
    <button class="btn primary full" disabled=${busy || code.length !== 6}>${busy ? tr('Prüfe …') : tr('Bestätigen')}</button>`;
}

// Neuen zweiten Faktor einrichten: Link fürs iPhone, QR-Code oder Schlüssel zum
// Kopieren (NordPass und andere Passwort-Manager). onDone bekommt die Faktor-ID.
function MfaSetup({ onDone }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { db.mfaEnroll().then(setSetup).catch((e) => setMsg(friendly(e))); }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      await db.mfaVerify(setup.factorId, code.trim());
      await onDone(setup.factorId);
    } catch (err) { setMsg(friendly(err)); setCode(''); } finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(setup.secret); setCopied(true); } catch { setCopied(false); }
  }

  return html`<form class="form" onSubmit=${submit}>
    ${!setup ? html`<p class="muted small">${msg ? '' : tr('Lädt …')}</p>` : html`
      <p class="small"><strong>${tr('Passwort-Manager (z. B. NordPass):')}</strong> ${tr('Schlüssel kopieren und im Eintrag fürs CRM als Zwei-Faktor-Code (2FA) einfügen.')}</p>
      <div class="mfa-key">
        <code class="mfa-secret">${setup.secret}</code>
        <button type="button" class="btn sm" onClick=${copy}>${copied ? tr('Kopiert') : tr('Kopieren')}</button>
      </div>
      <p class="small"><strong>${tr('iPhone ohne Passwort-Manager:')}</strong> <a href=${setup.uri}>${tr('hier tippen')}</a> ${tr('und „Code hinzufügen“ bestätigen, dann liegt der Code in „Passwörter“.')}</p>
      <details class="more"><summary>${tr('QR-Code zum Scannen')}</summary>
        <img class="mfa-qr" src=${setup.qr} alt=${tr('QR-Code für die Authenticator-App')} /></details>
      <p class="muted small">${tr('Danach den ersten Code aus der App hier eingeben.')}</p>
      <${CodeField} code=${code} setCode=${setCode} busy=${busy} />`}
    ${msg && html`<p class="form-error" role="alert">${msg}</p>`}
  </form>`;
}

// Zweiter Faktor bei der Anmeldung: einmal einrichten, danach jedes Mal den Code
function MfaScreen({ step, factorId, onDone, note = '' }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      await db.mfaVerify(factorId, code.trim());
      onDone();
    } catch (err) { setMsg(friendly(err)); setCode(''); } finally { setBusy(false); }
  }

  return html`<div class="login-wrap">
    <div class="login-card">
      <div class="brand"><${BrandMark} /><span class="brand-name">${APP_NAME}</span></div>
      <h1 class="login-title">${step === 'enroll' ? tr('Zwei-Faktor einrichten') : tr('Bestätigungscode')}</h1>
      ${step === 'enroll' ? html`
        <p class="muted small">${tr('Zum Schutz deiner Daten fragt das CRM nach dem Passwort zusätzlich einen 6-stelligen Code ab. Den erzeugt dein Passwort-Manager oder eine Authenticator-App.')}</p>
        <${MfaSetup} onDone=${onDone} />`
    : html`<form class="form" onSubmit=${submit}>
        <p class="muted small">${note || tr('Gib den aktuellen 6-stelligen Code aus deinem Passwort-Manager oder deiner Authenticator-App ein.')}</p>
        <${CodeField} code=${code} setCode=${setCode} busy=${busy} />
      </form>
      ${msg && html`<p class="form-error" role="alert">${msg}</p>`}`}
      <div class="login-links"><button type="button" class="btn link sm" onClick=${() => db.signOut()}>${tr('Abmelden')}</button></div>
    </div>
  </div>`;
}

// Anmeldung mit E-Mail und Passwort. Konto anlegen geht einmalig über die
// Bestätigungsmail, ein vergessenes Passwort über den Link in der Mail.
function Login({ start, onDone }) {
  const [mode, setMode] = useState(start);
  const [email, setEmail] = useState(ls.get('crm-email') || '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [info, setInfo] = useState('');
  const switchTo = (m) => { setMode(m); setMsg(''); setInfo(''); setPassword(''); };

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setMsg(''); setInfo('');
    const mail = email.trim();
    try {
      if (mode === 'login') {
        ls.set('crm-email', mail);
        onDone(await db.signIn(mail, password));
      } else if (mode === 'signup') {
        ls.set('crm-email', mail);
        const s = await db.signUp(mail, password);
        if (s) onDone(s);
        else { setInfo(tr('Fast geschafft: Bitte den Link in der Bestätigungsmail anklicken und dich dann hier anmelden.')); setMode('login'); }
      } else if (mode === 'reset') {
        await db.resetPassword(mail);
        setInfo(tr('Wir haben dir einen Link geschickt. Darüber legst du ein neues Passwort fest.'));
      } else if (mode === 'newpass') {
        onDone(await db.setPassword(password));
      }
    } catch (err) { setMsg(friendly(err)); } finally { setBusy(false); }
  }

  const titles = { login: tr('Anmelden'), signup: tr('Konto anlegen'), reset: tr('Passwort vergessen'), newpass: tr('Neues Passwort') };
  return html`<div class="login-wrap">
    <div class="login-card">
      <div class="brand"><${BrandMark} /><span class="brand-name">${APP_NAME}</span></div>
      <form class="form" onSubmit=${submit}>
        <h1 class="login-title">${titles[mode]}</h1>
        ${mode !== 'newpass' && html`<label class="field"><span>${tr('E-Mail')}</span>
          <input type="email" autocomplete="email" required value=${email} onInput=${(e) => setEmail(e.target.value)} /></label>`}
        ${mode !== 'reset' && html`<label class="field"><span>${tr('Passwort')}</span>
          <input type="password" required minlength=${mode === 'login' ? 1 : 8}
            autocomplete=${mode === 'login' ? 'current-password' : 'new-password'}
            value=${password} onInput=${(e) => setPassword(e.target.value)} /></label>`}
        ${(mode === 'signup' || mode === 'newpass') && html`<p class="muted small">${tr('Mindestens 8 Zeichen.')}</p>`}
        <button class="btn primary full" disabled=${busy}>${busy ? tr('Einen Moment …') : titles[mode]}</button>
        <div class="login-links">
          ${mode === 'login' && html`<button type="button" class="btn link sm" onClick=${() => switchTo('signup')}>${tr('Erstes Mal hier? Konto anlegen')}</button>
            <button type="button" class="btn link sm" onClick=${() => switchTo('reset')}>${tr('Passwort vergessen?')}</button>`}
          ${(mode === 'signup' || mode === 'reset') && html`<button type="button" class="btn link sm" onClick=${() => switchTo('login')}>${tr('Zurück zur Anmeldung')}</button>`}
        </div>
      </form>
      ${info && html`<p class="form-info" role="status">${info}</p>`}
      ${msg && html`<p class="form-error" role="alert">${msg}</p>`}
      <div class="login-sprache"><${SprachKnoepfe} onPick=${(v) => setLang(v)} /></div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Hauptansicht: lädt die Daten, Navigation, Routen
// ---------------------------------------------------------------------------
const TABS = [
  ['heute', tr('Übersicht'), 'home', '#/heute'],
  ['board', tr('Board'), 'board', '#/board'],
  ['sales', tr('Sales'), 'sales', '#/sales'],
  ['postfach', tr('Postfach'), 'mail', '#/postfach'],
  ['kampagnen', tr('Kampagnen'), 'send', '#/kampagnen'],
  ['kalender', tr('Kalender'), 'calendar', '#/kalender'],
  ['meetings', tr('Meetings'), 'mic', '#/meetings'],
  ['kontakte', tr('Kontakte'), 'person', '#/kontakte'],
  ['firmen', tr('Firmen'), 'building', '#/firmen'],
  ['training', tr('Training'), 'fitness', '#/training'],
  ['ernaehrung', tr('Ernährung'), 'essen', '#/ernaehrung'],
  ['gesundheit', tr('Gesundheit'), 'herz', '#/gesundheit'],
];
// Am Handy stehen unten nur diese vier, alles andere unter „Mehr“ (v75)
const TABS_HANDY = ['heute', 'board', 'kalender', 'postfach'];
const TAB_OF = {
  heute: 'heute', board: 'board', karte: 'board', sales: 'sales', postfach: 'postfach', kalender: 'kalender', termin: 'kalender',
  meetings: 'meetings', meeting: 'meetings', kontakte: 'kontakte', kontakt: 'kontakte', firmen: 'firmen', firma: 'firmen',
  kampagnen: 'kampagnen', kampagne: 'kampagnen',
  training: 'training', fitness: 'training', ernaehrung: 'ernaehrung', gesundheit: 'gesundheit',
};
// Seitenleiste am Computer (v88, Entwurf vom 06.12.2026): ersetzt die Reiter oben. Jede Pipeline steht einzeln darin,
// mit ihrer Farbe und der Zahl offener Deals. Zwischen 761 und 1100 Pixeln Breite bleiben nur die Symbole stehen.
// Am Handy bleibt es wie bisher: oben Logo und Lupe, unten die Leiste mit „Mehr“.
const SB_HAUPT = ['heute', 'postfach', 'kalender', 'meetings', 'sales', 'kampagnen'];
const SB_DATEN = ['kontakte', 'firmen'];
// Privat (60_fitness.sql, 61_ernaehrung_gesundheit.sql), jeder Login sieht nur seine eigenen Einträge
const SB_PRIVAT = ['training', 'ernaehrung', 'gesundheit'];
const IST_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
const sucheOeffnen = () => dispatchEvent(new CustomEvent('crm-suche'));
function Sidebar({ tabs, tab, navCount, boardProjekt }) {
  const { projects, cards, idx, actions, me, isGuest, isLeser } = useApp();
  const einfach = isGuest || isLeser;
  const offen = useMemo(() => {
    const m = new Map();
    for (const c of cards) if (!c.archived && !idx.stage.get(c.stage_id)?.is_done) m.set(c.project_id, (m.get(c.project_id) || 0) + 1);
    return m;
  }, [cards, idx]);
  const zahl = (key) => {
    const [n, title, cls] = navCount[key] || [];
    return n > 0 && html`<span class=${'sb-n ' + (cls === 'warn' ? 'warn' : 'neu')} title=${title}>${n > 99 ? '99+' : n}</span>`;
  };
  const link = ([key, label, icon, href]) => html`<a key=${key} href=${href} class=${'sb-i' + (tab === key ? ' on' : '')}
    title=${label} aria-current=${tab === key ? 'page' : undefined}><${Icon} n=${icon} /><span class="sb-t">${label}</span>${zahl(key)}</a>`;
  const reiter = (keys) => keys.map((k) => tabs.find(([key]) => key === k)).filter(Boolean).map(link);
  async function neuePipeline() {
    const name = prompt(tr('Name der neuen Pipeline:'));
    if (!name?.trim()) return;
    try {
      const p = await actions.addProject(name.trim(), projects.length);
      go(`#/board/${p.id}`);
    } catch { /* Meldung kommt über fail */ }
  }
  const ich = idx.userName.get(me) || me.split('@')[0];
  return html`<aside class="sidebar" aria-label=${tr('Navigation')}>
    <a class="sb-brand" href=${isGuest ? '#/geteilt' : isLeser ? '#/kontakte' : '#/heute'} title=${APP_NAME}><${BrandMark} /><span class="brand-name">${APP_NAME}</span></a>
    ${!einfach && html`<button type="button" class="sb-suche" onClick=${sucheOeffnen} title=${tr('Suchen in Deals, Kontakten, Firmen und Meetings')}>
      <${Icon} n="search" /><span class="sb-t">${tr('Suchen')}</span><kbd>${IST_MAC ? '⌘' : tr('Strg')} K</kbd></button>`}
    <nav class="sb-nav">
      ${einfach ? tabs.map(link) : html`
        ${reiter(SB_HAUPT)}
        <div class="sb-label"><span class="sb-t">${tr('Pipelines')}</span>
          <button type="button" class="sb-plus" onClick=${neuePipeline} title=${tr('Pipeline anlegen')} aria-label=${tr('Pipeline anlegen')}><${Icon} n="plus" /></button></div>
        ${projects.map((p) => {
          const fremd = !idx.ownsProject(p.id);
          const von = fremd && tr('Geteilt von {0}', { 0: idx.userName.get(idx.ownerOf(p.id)) || idx.ownerOf(p.id) });
          const n = offen.get(p.id) || 0;
          return html`<a key=${'p' + p.id} href=${`#/board/${p.id}`} style=${pcs(p)}
            class=${'sb-i sb-pipe' + (tab === 'board' && boardProjekt === p.id ? ' on' : '')}
            title=${[p.name, von, n && tr('{n} offen', { n })].filter(Boolean).join(' · ')}
            aria-current=${tab === 'board' && boardProjekt === p.id ? 'page' : undefined}>
            <span class="sb-pq" data-l=${String(p.name || '?').trim().charAt(0).toUpperCase()}></span><span class="sb-t">${p.name}</span>
            ${fremd && html`<span class="sb-geteilt"><${Icon} n="share" /></span>`}
            ${n > 0 && html`<span class="sb-n">${n}</span>`}</a>`;
        })}
        <div class="sb-label"><span class="sb-t">${tr('Daten')}</span></div>
        ${reiter(SB_DATEN)}
        <div class="sb-label"><span class="sb-t">${tr('Privat')}</span></div>
        ${reiter(SB_PRIVAT)}`}
    </nav>
    <div class="sb-fuss">
      <${Avatar} name=${ich} />
      <span class="sb-t sb-wer" title=${me}>${ich}</span>
      ${DEMO && html`<span class="badge demo">${tr('Demo')}</span>`}
      <a class="icon-btn" href="#/einstellungen" title=${tr('Einstellungen')} aria-label=${tr('Einstellungen')}><${Icon} n="settings" /></a>
    </div>
  </aside>`;
}

// Meetings ohne die (langen) Zusammenfassungen laden, die kommen erst beim Öffnen.
const MEETING_COLUMNS = 'id,title,held_at,duration_min,project_id,extra_names,fireflies_id,created_at,updated_at';
// Termine ohne Beschreibung, die kommt erst beim Öffnen
const EVENT_COLUMNS = 'id,calendar_id,calendar_name,calendar_color,ical_uid,title,start_at,end_at,all_day,location,meet_url,html_link,attendees,organizer,antwort';

function Main({ session }) {
  const route = useRoute();
  const isMobile = useMedia('(max-width: 760px)');
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [toast, setToast] = useState(null);
  // Rückfrage als kleines Fenster über allem (v83, actions.ask)
  const [ask, setAsk] = useState(null);
  const [mehr, setMehr] = useState(false);
  const lastParts = useRef(null);
  // Aktueller Stand für Aktionen, die nicht bei jeder Änderung neu entstehen
  const dataRef = useRef(null);
  dataRef.current = data;

  const fail = useCallback((e) => { console.error(e); setToast({ text: friendly(e) }); }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), toast.label ? 9000 : 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const load = useCallback(async () => {
    try {
      const [projects, stages, organizations, persons, allCards, meetings, meeting_persons, events, event_persons,
        card_shares, role, users, project_shares, card_events, card_seen, file_counts, claude, antworten, postfach_neu, einstellungen,
        aktivitaeten, verkauf, angeheftet, kampagnen, kampagne_schritte, kampagne_kontakte, sperrliste, kampagne_versand,
        mail_vorlagen] = await Promise.all([
        ...['projects', 'stages', 'organizations', 'persons', 'cards'].map((t) => db.list(t)),
        db.list('meetings', {}, MEETING_COLUMNS),
        db.list('meeting_persons'),
        db.list('events', {}, EVENT_COLUMNS),
        db.list('event_persons'),
        db.list('card_shares').catch(() => []),
        db.rpc('my_role').catch(() => 'owner'),
        db.rpc('crm_users').catch(() => []),
        db.list('project_shares').catch(() => []),
        db.list('card_events').catch(() => []),
        db.list('card_seen').catch(() => []),
        db.rpc('card_file_counts').catch(() => []),
        db.rpc('claude_status').catch(() => null),
        db.rpc('antworten_offen').catch(() => []),
        db.rpc('postfach_neu').catch(() => 0),
        db.list('nutzer_einstellungen').catch(() => []),
        db.list('aktivitaeten').catch(() => []),
        db.list('verkauf').catch(() => []),
        // Angeheftete Deals (42_angeheftet.sql), die Datenbank gibt nur die eigenen heraus
        db.list('angeheftet').catch(() => []),
        // Kampagnen (40_kampagnen.sql), vor der Einrichtung in Supabase einfach leer
        ...['kampagnen', 'kampagne_schritte', 'kampagne_kontakte', 'sperrliste'].map((t) => db.list(t).catch(() => [])),
        // Versandprotokoll (43_kampagnen_automatik.sql)
        db.list('kampagne_versand').catch(() => []),
        // Eigene Mailvorlagen (45_vorlagen_anrufe.sql)
        db.list('mail_vorlagen').catch(() => []),
      ]);
      projects.sort(bySort);
      stages.sort(bySort);
      // Ein Gast bekommt von der Datenbank ohnehin nur geteilte Karten, das hier gilt für die Demo
      const me = (session?.user?.email || '').toLowerCase();
      const mine = new Set(card_shares.filter((x) => x.email.toLowerCase() === me).map((x) => x.card_id));
      const myProjects = new Set(project_shares.filter((x) => x.email.toLowerCase() === me).map((x) => x.project_id));
      const cards = role === 'gast' ? allCards.filter((c) => mine.has(c.id) || myProjects.has(c.project_id)) : allCards;
      setData({ projects, stages, organizations, persons, cards, meetings, meeting_persons, events, event_persons,
        card_shares, role: role || 'owner', users: users || [], project_shares, card_events, card_seen, file_counts: file_counts || [], claude,
        antworten: antworten || [], postfach_neu: postfach_neu || 0, einstellungen: einstellungen?.[0]?.werte || {},
        aktivitaeten: aktivitaeten || [],
        // Werte und Status (32_verkauf.sql) bekommt ein Gast von der Datenbank nicht, in der Demo auch nicht
        verkauf: role === 'gast' ? [] : verkauf || [],
        angeheftet: angeheftet || [],
        kampagnen, kampagne_schritte, kampagne_kontakte, sperrliste, kampagne_versand,
        mail_vorlagen: (mail_vorlagen || []).sort((a, b) => a.name.localeCompare(b.name, 'de')) });
      setLoadError(null);
    } catch (e) {
      setLoadError(friendly(e));
    }
  }, []);

  // Beim Zurückkehren in die App neu laden, damit Handy und Rechner gleich sind.
  useEffect(() => {
    load();
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  // Zahlen in der Navigation und „Antwort da“ (27_nachfass.sql). Neue Mails kommen alle 5 Minuten,
  // deshalb holt die offene App diese beiden kleinen Abfragen im selben Takt nach, ohne alles neu zu laden.
  const refreshCounts = useCallback(async () => {
    const [antworten, neu, kontakte] = await Promise.all([db.rpc('antworten_offen').catch(() => null), db.rpc('postfach_neu').catch(() => null),
      db.list('kampagne_kontakte').catch(() => null)]);
    setData((d) => d && { ...d, ...(antworten ? { antworten } : {}), ...(neu !== null ? { postfach_neu: neu } : {}),
      ...(kontakte ? { kampagne_kontakte: kontakte } : {}) });
  }, []);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') refreshCounts(); }, 5 * 60e3);
    return () => clearInterval(t);
  }, [refreshCounts]);

  // Sprache aus den Einstellungen der Person (v80). Weicht sie von diesem Gerät ab, lädt die Seite einmal neu.
  useEffect(() => {
    const sprache = data?.einstellungen?.sprache;
    if ((sprache === 'de' || sprache === 'en') && sprache !== getLang()) setLang(sprache);
  }, [data?.einstellungen?.sprache]);

  const actions = useMemo(() => {
    const me = (session?.user?.email || '').toLowerCase();
    // Verlauf einer Karte neu holen, die Einträge schreibt die Datenbank selbst
    const reloadHistory = async (cardId) => {
      try {
        const rows = await db.list('card_events', { card_id: cardId });
        setData((d) => ({ ...d, card_events: [...d.card_events.filter((x) => x.card_id !== cardId), ...rows] }));
      } catch { /* Verlauf ist nicht kritisch */ }
    };
    // Die Datenbank legt beim Verschieben nach „Feedback“ selbst eine Wiedervorlage an (29_aktivitaeten.sql)
    const reloadAkt = async (cardId) => {
      try {
        const rows = await db.list('aktivitaeten', { card_id: cardId });
        setData((d) => ({ ...d, aktivitaeten: [...(d.aktivitaeten || []).filter((x) => x.card_id !== cardId), ...rows] }));
      } catch { /* nicht kritisch */ }
    };
    const put = (table, row) => setData((d) => {
      const list = d[table];
      const exists = list.some((x) => x.id === row.id);
      return { ...d, [table]: exists ? list.map((x) => (x.id === row.id ? row : x)) : [...list, row] };
    });
    // Eine Aktivität am Deal gilt als Änderung am Deal (wie in 29_aktivitaeten.sql): „Antwort da“ verschwindet,
    // der Verlauf zeigt den Schritt.
    const touchCard = (cardId) => {
      if (!cardId) return;
      const now = new Date().toISOString();
      setData((d) => ({ ...d, cards: d.cards.map((c) => (c.id === cardId ? { ...c, updated_at: now } : c)) }));
      reloadHistory(cardId);
    };
    const aktAnlegen = async (row) => {
      try {
        const saved = await db.insert('aktivitaeten', { owner: me, ...row });
        put('aktivitaeten', saved);
        touchCard(saved.card_id);
        return saved;
      } catch (e) { fail(e); throw e; }
    };
    const aktAendern = async (a, fields) => {
      setData((d) => ({ ...d, aktivitaeten: d.aktivitaeten.map((x) => (x.id === a.id ? { ...x, ...fields } : x)) }));
      try {
        const saved = await db.update('aktivitaeten', a.id, fields);
        put('aktivitaeten', saved);
        touchCard(saved.card_id);
        return saved;
      } catch (e) { fail(e); load(); return null; }
    };
    // Rückfrage statt confirm() (v83). buttons: [{ label, value, kind }], Escape und Klick daneben geben „cancel“.
    // body(done) darf eigene Knöpfe zeigen, done(wert) beendet die Rückfrage mit diesem Wert.
    const ask = (opts) => new Promise((res) => setAsk({ cancel: 'cancel', ...opts, res }));
    return {
      aktAnlegen,
      aktAendern,
      ask,
      // Gibt es diesen Deal schon? (dupes.js, v83) Vor jedem neuen Deal aufrufen. Ergebnis: 'create' (anlegen),
      // 'cancel' (nichts tun) oder 'open' (der gewählte Treffer ist schon geöffnet).
      async dealPruefen(candidate) {
        const d = dataRef.current;
        if (!d || !candidate.title?.trim()) return 'create';
        const erledigt = new Set(d.stages.filter((s) => s.is_done).map((s) => s.id));
        const hits = similarDeals(candidate, d.cards, (c) => erledigt.has(c.stage_id));
        if (!hits.length) return 'create';
        const grund = { titel: tr('gleicher Titel'), aehnlich: tr('ähnlicher Titel'), kontakt: tr('gleicher Kontakt') };
        const zeilen = hits.map((h) => ({
          id: h.card.id,
          title: h.card.title,
          sub: [d.projects.find((p) => p.id === h.card.project_id)?.name,
            stageLabel(d.stages.find((x) => x.id === h.card.stage_id)?.name || ''),
            h.archived ? tr('archiviert') : '', h.reasons.map((r) => grund[r]).join(', ')].filter(Boolean).join(' · '),
        }));
        const v = await ask({
          title: tr('Gibt es diesen Deal schon?'),
          text: hits.length === 1 ? tr('Ein ähnlicher Deal ist schon im CRM.') : tr('{n} ähnliche Deals sind schon im CRM.', { n: hits.length }),
          body: (done) => html`<ul class="dupe-hits">${zeilen.map((z) => html`<li key=${z.id}>
            <div class="dupe-main"><b>${z.title}</b><span class="muted small">${z.sub}</span></div>
            <button type="button" class="btn sm" onClick=${() => done(z.id)}>${tr('Öffnen')}</button></li>`)}</ul>`,
          buttons: [{ label: tr('Abbrechen'), value: 'cancel', kind: 'ghost' }, { label: tr('Trotzdem anlegen'), value: 'create' }],
        });
        if (typeof v === 'number') {
          routeGuard = null;
          go(`#/karte/${v}`);
          return 'open';
        }
        return v;
      },
      // Abhaken mit „Rückgängig“
      async aktErledigt(a) {
        await aktAendern(a, { erledigt_at: new Date().toISOString(), erledigt_von: me });
        setToast({ text: tr('„{0}“ erledigt', { 0: aktName(a) }), undo: () => aktAendern(a, { erledigt_at: null, erledigt_von: null }) });
      },
      async aktLoeschen(a) {
        try {
          await db.remove('aktivitaeten', a.id);
          setData((d) => ({ ...d, aktivitaeten: d.aktivitaeten.filter((x) => x.id !== a.id) }));
          touchCard(a.card_id);
        } catch (e) { fail(e); }
      },
      // „Wieder in 3 Tagen“: die offene Wiedervorlage des Deals verschieben, sonst eine neue anlegen.
      async wiederVorlegen(card, days) {
        const faellig = addDays(todayStr(), days);
        const offen = (dataRef.current?.aktivitaeten || []).filter((x) => x.card_id === card.id && !x.erledigt_at).sort(byAkt);
        const wv = offen.find((x) => x.art === 'wiedervorlage');
        if (wv) await aktAendern(wv, { faellig });
        else await aktAnlegen({ card_id: card.id, art: 'wiedervorlage', faellig });
        return faellig;
      },
      // Sales (32_verkauf.sql): Wert, Status, Verlustgrund oder Abschlussdatum eines Deals setzen.
      // Die Datenbank setzt das Abschlussdatum selbst und schreibt den Verlauf.
      async saveVerkauf(cardId, fields) {
        try {
          const saved = await db.upsert('verkauf', { card_id: cardId, ...fields }, 'card_id');
          setData((d) => ({ ...d, verkauf: [...(d.verkauf || []).filter((x) => x.card_id !== cardId), saved] }));
          reloadHistory(cardId);
          return saved;
        } catch (e) { fail(e); throw e; }
      },
      // Deal aus Sales nehmen, die Karte selbst bleibt
      async removeVerkauf(cardId) {
        const row = (dataRef.current?.verkauf || []).find((x) => x.card_id === cardId);
        if (!row) return;
        try {
          await db.remove('verkauf', row.id);
          setData((d) => ({ ...d, verkauf: d.verkauf.filter((x) => x.card_id !== cardId) }));
        } catch (e) { fail(e); throw e; }
      },
      // Kampagnen (40_kampagnen.sql): Stand eines Kontakts ersetzen, neue aufnehmen, ändern, frisch laden
      kkSetzen(row) { if (row) put('kampagne_kontakte', row); },
      async kkNeu(rows) {
        try {
          const saved = await db.insertMany('kampagne_kontakte', rows);
          setData((d) => ({ ...d, kampagne_kontakte: [...d.kampagne_kontakte, ...saved] }));
          return saved;
        } catch (e) { fail(e); throw e; }
      },
      async kkAendern(kk, fields, text) {
        setData((d) => ({ ...d, kampagne_kontakte: d.kampagne_kontakte.map((x) => (x.id === kk.id ? { ...x, ...fields } : x)) }));
        try {
          const saved = await db.update('kampagne_kontakte', kk.id, fields);
          put('kampagne_kontakte', saved);
          if (text) setToast({ text: `${kk.email} ${text}.` });
          return saved;
        } catch (e) { fail(e); load(); return null; }
      },
      // Kontakte, Stand der Kampagne und Versandprotokoll (43_kampagnen_automatik.sql). Den Stand ändert auch der Zeitplan.
      async kampagneNeuLaden(kid) {
        const [rows, k, versand] = await Promise.all([db.list('kampagne_kontakte', { kampagne_id: kid }),
          db.get('kampagnen', kid).catch(() => null), db.list('kampagne_versand').catch(() => null)]);
        setData((d) => ({ ...d, kampagne_kontakte: [...d.kampagne_kontakte.filter((x) => x.kampagne_id !== kid), ...rows],
          ...(k ? { kampagnen: d.kampagnen.map((x) => (x.id === kid ? k : x)) } : {}),
          ...(versand ? { kampagne_versand: versand } : {}) }));
      },
      kampagneSetzen(row) { if (row) put('kampagnen', row); },
      // Auf die Sperrliste. Die Datenbank sperrt betroffene Kontakte in offenen Kampagnen selbst, deshalb danach neu laden.
      async sperren(eintrag, grund = 'manuell') {
        const e = String(eintrag || '').trim().toLowerCase();
        if ((dataRef.current?.sperrliste || []).some((x) => x.eintrag === e)) { setToast({ text: tr('{e} steht schon auf der Sperrliste.', { e }) }); return null; }
        try {
          const saved = await db.insert('sperrliste', { owner: me, eintrag: e, grund });
          const kontakte = await db.list('kampagne_kontakte');
          setData((d) => ({ ...d, sperrliste: [...d.sperrliste, saved], kampagne_kontakte: kontakte }));
          setToast({ text: tr('{e} steht jetzt auf der Sperrliste.', { e }) });
          return saved;
        } catch (err) { fail(err); throw err; }
      },
      // Absender nicht mehr ins CRM holen (51_mail_ausschluss.sql, v96). Bisherige Mails von dort und Kontakte, die nur dafür
      // angelegt wurden, entfernt die Datenbank. Offene Mail-Listen laden über das Ereignis neu.
      async absenderAusschliessen(eintrag) {
        try {
          const r = await db.rpc('mail_absender_ausschliessen', { p_eintrag: eintrag });
          window.dispatchEvent(new CustomEvent('crm-absender-weg', { detail: r?.eintrag || eintrag }));
          await load();
          refreshCounts();
          const teile = [r?.mails ? (r.mails === 1 ? tr('1 Mail') : tr('{0} Mails', { 0: r.mails })) : '',
            r?.kontakte ? (r.kontakte === 1 ? tr('1 Kontakt') : tr('{0} Kontakte', { 0: r.kontakte })) : ''].filter(Boolean);
          setToast({ text: teile.length ? tr('{0} kommt nicht mehr ins CRM. Entfernt: {1}.', { 0: r.eintrag, 1: teile.join(tr(' und ')) })
            : tr('{0} kommt nicht mehr ins CRM.', { 0: r?.eintrag || eintrag }) });
          return r;
        } catch (e) { fail(e); throw e; }
      },
      load,
      fail,
      refreshCounts,
      // Postfach geöffnet: Zahl in der Navigation sofort auf null
      setPostfachNeu(n) { setData((d) => d && { ...d, postfach_neu: n }); },
      // Einstellungen je Person, auf allen Geräten gleich (28_nutzer_einstellungen.sql). patch wird eingemischt.
      async saveEinstellungen(patch) {
        const me = (session?.user?.email || '').toLowerCase();
        const werte = { ...dataRef.current?.einstellungen, ...patch };
        setData((d) => ({ ...d, einstellungen: werte }));
        try { await db.upsert('nutzer_einstellungen', { owner: me, werte }, 'owner'); } catch (e) { fail(e); load(); throw e; }
      },
      // Kurze Meldung unten, optional mit „Rückgängig“
      notify(text, undo, label) { setToast({ text, undo, label }); },
      async save(table, row) {
        const { id, created_at: _c, updated_at: _u, ...fields } = row;
        try {
          const saved = id ? await db.update(table, id, fields) : await db.insert(table, fields);
          put(table, saved);
          if (table === 'cards') { reloadHistory(saved.id); if (!id || 'stage_id' in fields) reloadAkt(saved.id); }
          return saved;
        } catch (e) { fail(e); throw e; }
      },
      // Sofort anzeigen, dann speichern (z. B. Karte verschieben).
      async patch(table, id, fields) {
        const now = new Date().toISOString();
        setData((d) => ({ ...d, [table]: d[table].map((x) => (x.id === id ? { ...x, ...fields, updated_at: now } : x)) }));
        try {
          const saved = await db.update(table, id, fields);
          put(table, saved);
          if (table === 'cards') { reloadHistory(id); if ('stage_id' in fields) reloadAkt(id); }
          return saved;
        } catch (e) { fail(e); load(); return null; }
      },
      reloadHistory,
      // Ist der Claude-Connector gerade verbunden? (20_claude_status.sql)
      async checkClaude() {
        const claude = await db.rpc('claude_status').catch(() => null);
        setData((d) => ({ ...d, claude }));
        return claude;
      },
      // Anzahl der Dateien einer Karte für die Büroklammer auf dem Board
      setFileCount(cardId, n) {
        setData((d) => ({ ...d, file_counts: [...(d.file_counts || []).filter((x) => x.card_id !== cardId), { card_id: cardId, n }] }));
      },
      // Karte als gesehen markieren, damit „Neu“ verschwindet
      async markSeen(cardId) {
        const row = { card_id: cardId, email: me, seen_at: new Date().toISOString() };
        setData((d) => ({ ...d, card_seen: [...d.card_seen.filter((x) => !(x.card_id === cardId && x.email.toLowerCase() === me)), row] }));
        try { await db.upsert('card_seen', row, 'card_id,email'); } catch { /* nicht kritisch */ }
      },
      // Anheften und lösen (42_angeheftet.sql). Höchstens 50, archivierte zählen nicht, das prüft auch die Datenbank.
      async anheften(cardId) {
        const d = dataRef.current;
        if ((d.angeheftet || []).some((x) => x.card_id === cardId)) return;
        const aktiv = (d.angeheftet || []).filter((x) => { const c = d.cards.find((k) => k.id === x.card_id); return c && !c.archived; });
        if (aktiv.length >= 50) { setToast({ text: tr('Höchstens 50 Deals lassen sich anheften. Löse zuerst einen anderen.') }); return; }
        try {
          const row = await db.insert('angeheftet', { card_id: cardId });
          setData((x) => ({ ...x, angeheftet: [...(x.angeheftet || []), row] }));
        } catch (e) { fail(e); }
      },
      async loesen(cardId) {
        const rows = (dataRef.current.angeheftet || []).filter((x) => x.card_id === cardId);
        setData((x) => ({ ...x, angeheftet: (x.angeheftet || []).filter((r) => r.card_id !== cardId) }));
        try { for (const r of rows) await db.remove('angeheftet', r.id); } catch (e) { fail(e); load(); }
      },
      async remove(table, id) {
        try { await db.remove(table, id); await load(); } catch (e) { fail(e); throw e; }
      },
      // Löschen ohne Folgen für andere Tabellen, daher ohne Neuladen.
      async drop(table, id) {
        try {
          await db.remove(table, id);
          setData((d) => ({ ...d, [table]: d[table].filter((x) => x.id !== id) }));
        } catch (e) { fail(e); throw e; }
      },
      // Notizen hängen nicht im globalen Zustand; nach einer neuen Notiz
      // rutschen Aufgabe und Kontakt trotzdem nach oben.
      touched({ card_id: cardId, person_id: personId }) {
        const now = new Date().toISOString();
        if (cardId) reloadHistory(cardId);
        setData((d) => ({
          ...d,
          cards: d.cards.map((c) => (c.id === cardId ? { ...c, updated_at: now } : c)),
          persons: d.persons.map((p) => (p.id === personId ? { ...p, updated_at: now } : p)),
        }));
      },
      async addProject(name, sort) {
        try {
          const p = await db.insert('projects', { name, color: PALETTE[sort % PALETTE.length], sort });
          for (const [i, n] of STAGE_NAMES.entries()) {
            await db.insert('stages', { project_id: p.id, name: n, sort: i, is_done: n === 'Erledigt' });
          }
          await load();
          return p;
        } catch (e) { fail(e); throw e; }
      },
    };
  }, [load, fail, refreshCounts]);

  // „Anruf eintragen?“ (v84): nach einem Anruf mit dem Handy, sobald die App wieder vorne ist. Ziel ist der Deal,
  // von dem aus angerufen wurde, sonst der einzige offene Deal des Kontakts, sonst der Kontakt selbst.
  // Seit v95 hakt das Ergebnis einen geplanten Anruf ab: den, von dem aus gewählt wurde, sonst den einzigen heute oder
  // früher fälligen offenen Anruf am Deal bzw. Kontakt. Bei „Nicht erreicht“ und „Mailbox“ bietet die App morgen an.
  useEffect(() => {
    if (!data) return undefined;
    const frag = async () => {
      const a = offenerAnruf;
      const d = dataRef.current;
      if (!a || !a.weg || document.visibilityState !== 'visible' || !d || d.role === 'gast' || d.role === 'leser') return;
      if (document.querySelector('.ask-overlay')) return;
      merkeAnruf(null);
      const alter = Date.now() - a.at;
      if (alter < 3000 || alter > ANRUF_MAX) return;
      const nr = (x) => (telHref(x) || '').slice(4).split(',')[0];
      const person = d.persons.find((p) => p.id === a.personId)
        || d.persons.find((p) => (p.phones || []).some((ph) => nr(ph) === a.nummer.split(',')[0]));
      const erledigt = new Set(d.stages.filter((x) => x.is_done).map((x) => x.id));
      let card = a.cardId ? d.cards.find((c) => c.id === a.cardId) : null;
      if (!card && person) {
        const offen = d.cards.filter((c) => c.person_id === person.id && !c.archived && !erledigt.has(c.stage_id));
        if (offen.length === 1) [card] = offen;
      }
      const offeneAnrufe = (d.aktivitaeten || []).filter((x) => x.art === 'anruf' && !x.erledigt_at);
      let plan = a.aktId ? offeneAnrufe.find((x) => x.id === a.aktId) || null : null;
      if (!plan && (card || person)) {
        const passend = offeneAnrufe.filter((x) => x.faellig <= todayStr()
          && (card ? x.card_id === card.id : !x.card_id && x.person_id === person.id));
        if (passend.length === 1) [plan] = passend;
      }
      if (!card && plan?.card_id) card = d.cards.find((c) => c.id === plan.card_id) || null;
      if (!card && !person && !plan) return;
      const zeit = new Date(a.at);
      const zwei = (n) => String(n).padStart(2, '0');
      const v = await actions.ask({
        title: tr('Anruf eintragen?'),
        text: `${tr('{name}, {zeit} Uhr.', { name: person?.name || a.nummer, zeit: `${zwei(zeit.getHours())}:${zwei(zeit.getMinutes())}` })} ${plan
          ? tr('Das Ergebnis hakt den geplanten Anruf „{0}“ ab.', { 0: aktName(plan) }) : card
            ? tr('Kommt als erledigter Anruf an den Deal „{title}“.', { title: card.title }) : tr('Kommt als erledigter Anruf an den Kontakt.')}`,
        body: (done) => html`<div class="ask-choices" role="group" aria-label=${tr('Ergebnis des Anrufs')}>${ANRUF_ERGEBNIS.map(([k, l]) => html`<button
          type="button" key=${k} class=${'btn' + (k === 'erreicht' ? ' primary' : '')} onClick=${() => done(k)}>${l}</button>`)}</div>`,
        buttons: [{ label: tr('Nicht eintragen'), value: 'cancel', kind: 'ghost' }],
      });
      if (!ANRUF_ERGEBNIS.some(([k]) => k === v)) return;
      const ziel = plan ? { card_id: plan.card_id, person_id: plan.person_id, org_id: plan.org_id, titel: plan.titel }
        : { card_id: card?.id ?? null, person_id: card ? null : person.id, org_id: card ? null : person.org_id ?? null, titel: null };
      const abhaken = { erledigt_at: new Date().toISOString(), erledigt_von: (session?.user?.email || '').toLowerCase(), ergebnis: v };
      try {
        if (plan) {
          if (!(await actions.aktAendern(plan, abhaken))) return;
        } else {
          await actions.aktAnlegen({
            ...ziel, art: 'anruf', faellig: `${zeit.getFullYear()}-${zwei(zeit.getMonth() + 1)}-${zwei(zeit.getDate())}`,
            uhrzeit: `${zwei(zeit.getHours())}:${zwei(zeit.getMinutes())}`, ...abhaken,
          });
        }
        const text = tr('Anruf eingetragen: {0}.', { 0: ANRUF_ERGEBNIS.find(([k]) => k === v)[1] });
        if (v === 'erreicht') {
          setToast({ text, undo: plan ? () => actions.aktAendern(plan, { erledigt_at: null, erledigt_von: null, ergebnis: null }) : undefined });
        } else {
          setToast({ text, label: tr('Morgen wieder anrufen'), undo: () => actions.aktAnlegen({ ...ziel, art: 'anruf', faellig: addDays(todayStr(), 1) })
            .then(() => setToast({ text: tr('Neuer Anruf für morgen geplant.') })).catch(() => {}) });
        }
      } catch { /* Meldung kommt über fail */ }
    };
    addEventListener('focus', frag);
    document.addEventListener('visibilitychange', frag);
    const t = setTimeout(frag, 800);
    return () => {
      removeEventListener('focus', frag);
      document.removeEventListener('visibilitychange', frag);
      clearTimeout(t);
    };
  }, [data === null, actions]);

  const idx = useMemo(() => {
    if (!data) return null;
    const meetingsOf = new Map();
    const peopleOf = new Map();
    data.meeting_persons.forEach((l) => {
      if (!meetingsOf.has(l.person_id)) meetingsOf.set(l.person_id, []);
      meetingsOf.get(l.person_id).push(l.meeting_id);
      if (!peopleOf.has(l.meeting_id)) peopleOf.set(l.meeting_id, []);
      peopleOf.get(l.meeting_id).push(l);
    });
    // Derselbe Termin aus mehreren Kalendern (gleiche iCal-ID und Startzeit) nur einmal zeigen
    const seen = new Map();
    const calendarsOf = new Map();
    // Ausgeblendete Kalender (Einstellungen → Kalender, je Person auf allen Geräten) zeigt die App nirgends
    const kalenderAus = new Set(data.einstellungen?.kalender_aus || []);
    const alleTermine = data.events.filter((e) => !kalenderAus.has(e.calendar_id));
    [...alleTermine].sort((a, b) => ts(a.start_at) - ts(b.start_at) || a.id - b.id).forEach((e) => {
      const k = (e.ical_uid || 'e' + e.id) + '|' + e.start_at;
      if (!seen.has(k)) seen.set(k, e);
      const first = seen.get(k);
      if (!calendarsOf.has(first.id)) calendarsOf.set(first.id, []);
      if (!calendarsOf.get(first.id).includes(e.calendar_name)) calendarsOf.get(first.id).push(e.calendar_name);
    });
    const events = [...seen.values()];
    const eventIds = new Map([...seen.entries()].map(([k, e]) => [k, e.id]));
    const eventOfRaw = new Map(alleTermine.map((e) => [e.id, eventIds.get((e.ical_uid || 'e' + e.id) + '|' + e.start_at)]));
    const eventsOf = new Map();
    const guestsOf = new Map();
    data.event_persons.forEach((l) => {
      const eid = eventOfRaw.get(l.event_id);
      if (!eid) return;
      if (!eventsOf.has(l.person_id)) eventsOf.set(l.person_id, new Set());
      eventsOf.get(l.person_id).add(eid);
      if (!guestsOf.has(eid)) guestsOf.set(eid, new Set());
      guestsOf.get(eid).add(l.person_id);
    });
    const sharesOf = new Map();
    data.card_shares.forEach((x) => {
      if (!sharesOf.has(x.card_id)) sharesOf.set(x.card_id, []);
      sharesOf.get(x.card_id).push(x);
    });
    // „claude“: Änderungen über den CRM-Zugang für Claude (tools/crm_mcp.py)
    const userName = new Map([...data.users.map((u) => [u.email.toLowerCase(), u.name]), ['claude', tr('Claude')]]);
    const projectSharesOf = new Map();
    data.project_shares.forEach((x) => {
      if (!projectSharesOf.has(x.project_id)) projectSharesOf.set(x.project_id, []);
      projectSharesOf.get(x.project_id).push(x);
    });
    const historyOf = new Map();
    [...data.card_events].sort((a, b) => ts(b.at) - ts(a.at) || b.id - a.id).forEach((e) => {
      if (!historyOf.has(e.card_id)) historyOf.set(e.card_id, []);
      historyOf.get(e.card_id).push(e);
    });
    const me = (session?.user?.email || '').toLowerCase();
    const filesOf = new Map((data.file_counts || []).map((x) => [x.card_id, x.n]));
    const seenAt = new Map(data.card_seen.filter((x) => x.email.toLowerCase() === me).map((x) => [x.card_id, ts(x.seen_at)]));
    // Neu: jemand anderes hat seit meinem letzten Öffnen etwas geändert
    // Was Claude im Auftrag des Eigentümers ändert, ist für ihn selbst nicht neu
    const byOther = (actor) => actor && actor.toLowerCase() !== me && !(data.role === 'owner' && actor.toLowerCase() === 'claude');
    const isNew = (c) => (historyOf.get(c.id) || []).some((e) => byOther(e.actor)
      && (!seenAt.has(c.id) || ts(e.at) > seenAt.get(c.id)));
    const mentionedMe = (c) => (historyOf.get(c.id) || []).some((e) => e.kind === 'erwaehnung'
      && (e.detail || '').toLowerCase() === me && (!seenAt.has(c.id) || ts(e.at) > seenAt.get(c.id)));
    // Wem gehört ein Projekt? Teilen, löschen und Deals herausschieben darf nur der Besitzer.
    // Zeilen ohne Besitzer (Demo) gehören mir.
    const project = byId(data.projects);
    const ownerOf = (pid) => (project.get(pid)?.owner || me).toLowerCase();
    const ownsProject = (pid) => ownerOf(pid) === me;
    const ownsRow = (row) => !row?.owner || row.owner.toLowerCase() === me;
    // Sieht jemand diese Karte? Besitzer des Projekts, direkt geteilt oder über ihr Projekt
    const visibleFor = (c, email) => ownerOf(c.project_id) === email
      || (sharesOf.get(c.id) || []).some((x) => x.email.toLowerCase() === email)
      || (projectSharesOf.get(c.project_id) || []).some((x) => x.email.toLowerCase() === email);
    // „Antwort da“ (27_nachfass.sql): der Kontakt hat geschrieben, seit die Aufgabe zuletzt geändert wurde.
    // Wer die Aufgabe gerade verschoben oder neu vorgelegt hat, sieht den Hinweis sofort nicht mehr.
    const cardById = byId(data.cards);
    const answerOf = new Map((data.antworten || [])
      .filter((a) => cardById.has(a.card_id) && ts(a.sent_at) > ts(cardById.get(a.card_id).updated_at))
      .map((a) => [a.card_id, a]));
    // Offene Aktivitäten, früheste zuerst, und je Deal die Liste
    const aktOffen = (data.aktivitaeten || []).filter((a) => !a.erledigt_at).sort(byAkt);
    const aktOfCard = new Map();
    aktOffen.forEach((a) => {
      if (!a.card_id) return;
      if (!aktOfCard.has(a.card_id)) aktOfCard.set(a.card_id, []);
      aktOfCard.get(a.card_id).push(a);
    });
    // Eigene Aktivität ohne Deal: mir zugewiesen oder von mir angelegt
    const aktMine = (a) => (a.zustaendig ? a.zustaendig.toLowerCase() === me : !a.owner || a.owner.toLowerCase() === me);
    // Sperrliste der Kampagnen: Adresse oder ganze Domain
    const sperre = new Set((data.sperrliste || []).map((x) => x.eintrag));
    const sperrOf = (mail) => { const m = String(mail || '').toLowerCase(); return sperre.has(m) || sperre.has('@' + (m.split('@')[1] || '')); };
    // Angeheftete Deals in der Reihenfolge des Anheftens. Deals, die ich nicht mehr sehe, fallen weg.
    const angeheftet = [...(data.angeheftet || [])].sort((a, b) => ts(a.created_at) - ts(b.created_at) || a.id - b.id)
      .map((x) => cardById.get(x.card_id)).filter(Boolean);
    const pinned = new Set(angeheftet.map((c) => c.id));
    return {
      angeheftet,
      pinned,
      sperrOf,
      answerOf,
      verkaufOf: new Map((data.verkauf || []).map((v) => [v.card_id, v])),
      aktOffen,
      aktOfCard,
      aktMine,
      nextAkt: (cardId) => aktOfCard.get(cardId)?.[0] || null,
      sharesOf,
      projectSharesOf,
      historyOf,
      filesOf,
      isNew,
      mentionedMe,
      visibleFor,
      ownerOf,
      ownsProject,
      ownsRow,
      userName,
      project,
      stage: byId(data.stages),
      org: byId(data.organizations),
      person: byId(data.persons),
      card: cardById,
      meeting: byId(data.meetings),
      event: byId(events),
      events,
      calendarsOf,
      eventsOf,
      guestsOf,
      meetingsOf,
      peopleOf,
    };
  }, [data]);

  // Zahl an „Übersicht“ und am App-Symbol: Antworten auf wartende Aufgaben und fällige Wiedervorlagen
  const attention = useMemo(() => {
    if (!data || !idx || data.role === 'gast' || data.role === 'leser') return { n: 0, title: '' };
    const f = followUpOf(myOpen(data.cards, (session?.user?.email || '').toLowerCase()), idx);
    const title = [f.answered.length && tr('{0} da', { 0: f.answered.length === 1 ? tr('1 Antwort') : tr('{n} Antworten', { n: f.answered.length }) }),
      f.dueAll.length && tr('{n} fällig', { n: f.dueAll.length })].filter(Boolean).join(', ');
    return { n: f.answered.length + f.dueAll.length, title };
  }, [data, idx]);
  const kStand = useMemo(() => (data ? kampagnenStand(data) : new Map()),
    [data?.kampagnen, data?.kampagne_schritte, data?.kampagne_kontakte]);
  // Demo: hier gibt es keinen Zeitplan in Supabase, die App spielt ihn nach. Alle 20 Sekunden je Postfach eine Mail,
  // ohne Zeitfenster und Mindestabstand, damit man zusehen kann. Grenzen und Reihenfolge wie online.
  const demoLauf = useRef({});
  demoLauf.current = { data, idx, actions };
  useEffect(() => {
    if (!DEMO) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') demoVersandTakt(demoLauf.current).catch(() => {}); }, 20e3);
    window.crmDemoVersand = () => demoVersandTakt(demoLauf.current);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!data) return;
    if (attention.n) navigator.setAppBadge?.(attention.n).catch(() => {});
    else navigator.clearAppBadge?.().catch(() => {});
  }, [attention.n, !data]);

  async function logout() {
    if (DEMO && !confirm(tr('Demo-Daten auf den Anfangszustand zurücksetzen?'))) return;
    await db.signOut();
  }

  if (!data) {
    return html`<div class="boot">${loadError ? html`<div class="boot-error">
      <p>${loadError}</p>
      <button class="btn primary" onClick=${load}>${tr('Erneut versuchen')}</button>
      <button class="btn ghost" onClick=${logout}>${tr('Abmelden')}</button>
    </div>` : tr('Lädt …')}</div>`;
  }

  const me = (session?.user?.email || '').toLowerCase();
  const isGuest = data.role === 'gast';
  // Leser (48_leser.sql, seit v93): sehen nur ihre eigenen Kontakte und können sie nur lesen
  const isLeser = data.role === 'leser';
  const einfach = isGuest || isLeser;
  // Archivierte Projekte (35_projekt_archiv.sql) stehen in keiner Auswahl, ihre Namen kennt idx.project weiter.
  // Leser stehen in keiner Auswahl für Zuständig, Teilen oder Erwähnen, ihre Namen kennt idx.userName weiter.
  const ctx = { ...data, users: data.users.filter((u) => u.role !== 'leser'),
    projects: data.projects.filter((p) => !p.archiviert), alleProjekte: data.projects,
    idx, actions, isMobile, session, me, isGuest, isLeser, kStand };
  const renderPage = ([s, id, sub]) => {
    switch (s) {
      case 'board': return html`<${Board} projectId=${id} archiv=${sub === 'archiv'} />`;
      case 'sales': return html`<${SalesPage} projectId=${id} />`;
      case 'meetings': return html`<${MeetingsList} projectId=${id} />`;
      case 'postfach': return html`<${MailboxPage} />`;
      case 'kampagnen': return html`<${KampagnenPage} />`;
      case 'kampagne': return html`<${KampagnePage} key=${'k' + id} id=${id} />`;
      case 'kalender': return html`<${CalendarPage} />`;
      case 'kontakte': return html`<${PersonsList} />`;
      case 'kontakt': return html`<${PersonPage} key=${'p' + id} person=${idx.person.get(Number(id))} />`;
      case 'firmen': return html`<${OrgsList} />`;
      case 'firma': return html`<${OrgPage} key=${'o' + id} org=${idx.org.get(Number(id))} />`;
      case 'training':
      case 'fitness': return html`<${FitnessPage} />`; // alter Link aus v101
      case 'ernaehrung': return html`<${ErnaehrungPage} />`;
      case 'gesundheit': return html`<${GesundheitPage} />`;
      default: return html`<${Overview} />`;
    }
  };
  // Aufgaben und Meetings öffnen sich über der Seite, von der man kommt.
  const [sec = 'heute', a, b] = route.parts;
  let bg = route.parts;
  let overlay = null;
  if (isGuest) {
    // Gast: nur die geteilten Karten, Einstellungen und sonst nichts
    bg = ['geteilt'];
    const newOk = a === 'neu' && (idx.projectSharesOf.get(Number(route.query.get('projekt'))) || []).length > 0;
    if (sec === 'karte' && (a !== 'neu' || newOk)) overlay = html`<${CardSheet} key=${'c' + a} id=${a} query=${route.query} />`;
    if (sec === 'einstellungen') overlay = html`<${SettingsSheet} key="settings" onLogout=${logout} />`;
    if (sec === 'claude') overlay = html`<${ClaudeSheet} key="claude" query=${route.query} />`;
  } else if (isLeser) {
    // Leser: Kontaktliste, einzelner Kontakt, Einstellungen und Claude, alles andere führt zur Liste
    bg = sec === 'kontakt' && a ? ['kontakt', a] : ['kontakte'];
    if (sec === 'einstellungen') overlay = html`<${SettingsSheet} key="settings" onLogout=${logout} />`;
    if (sec === 'claude') overlay = html`<${ClaudeSheet} key="claude" query=${route.query} />`;
  } else if (sec === 'karte') {
    const c = idx.card.get(Number(a));
    bg = lastParts.current || ['board', c?.project_id ?? route.query.get('projekt')];
    overlay = html`<${CardSheet} key=${'c' + a} id=${a} query=${route.query} />`;
  } else if (sec === 'meeting') {
    const m = idx.meeting.get(Number(a));
    bg = lastParts.current || ['meetings', m?.project_id];
    overlay = html`<${MeetingSheet} key=${'m' + a} meeting=${m} />`;
  } else if (sec === 'einstellungen') {
    bg = lastParts.current || ['heute'];
    overlay = html`<${SettingsSheet} key="settings" onLogout=${logout} />`;
  } else if (sec === 'claude') {
    bg = lastParts.current || ['heute'];
    overlay = html`<${ClaudeSheet} key="claude" query=${route.query} />`;
  } else if (sec === 'mail' && a === 'neu') {
    bg = lastParts.current || ['postfach'];
    overlay = html`<${MailSheet} key=${'mn' + route.query} query=${route.query} />`;
  } else if (sec === 'termin' && a === 'neu') {
    bg = lastParts.current || ['kalender'];
    overlay = html`<${NewEventSheet} key=${'tn' + route.query} query=${route.query} />`;
  } else if (sec === 'termin' && b === 'bearbeiten' && idx.event.get(Number(a))) {
    bg = lastParts.current || ['kalender'];
    overlay = html`<${NewEventSheet} key=${'te' + a} query=${route.query} ev=${idx.event.get(Number(a))} />`;
  } else if (sec === 'termin') {
    bg = lastParts.current || ['kalender'];
    overlay = html`<${EventSheet} key=${'t' + a} event=${idx.event.get(Number(a))} />`;
  } else {
    lastParts.current = route.parts;
    const p = sec === 'kontakt' && idx.person.get(Number(a));
    const o = sec === 'firma' && idx.org.get(Number(a));
    if (sec === 'kontakte' && a === 'neu') overlay = html`<${PersonForm} key="neu" />`;
    if (sec === 'kontakte' && a === 'visitenkarte') overlay = html`<${CardScanSheet} key="scan" />`;
    if (p && b === 'bearbeiten') overlay = html`<${PersonForm} key=${'pe' + a} person=${p} />`;
    if (sec === 'firmen' && a === 'neu') overlay = html`<${OrgForm} key="neu" />`;
    if (o && b === 'bearbeiten') overlay = html`<${OrgForm} key=${'oe' + a} org=${o} />`;
  }
  const page = isGuest ? html`<${GuestHome} />` : renderPage(bg);
  const tab = isGuest ? 'geteilt' : TAB_OF[bg[0]] || 'heute';
  const tabs = isGuest ? [['geteilt', tr('Geteilt'), 'board', '#/geteilt']]
    : isLeser ? [['kontakte', tr('Kontakte'), 'person', '#/kontakte']] : TABS;
  // Kleine Zahlen wie in Pipedrive: was auf der Übersicht ansteht, neue Mails seit dem letzten Blick ins Postfach
  const navCount = einfach ? {} : {
    heute: [attention.n, attention.title, 'warn'],
    postfach: [data.postfach_neu || 0, tr('{postfach_neu} neu seit deinem letzten Blick ins Postfach', { postfach_neu: data.postfach_neu }), ''],
    kampagnen: (() => { const n = [...kStand.values()].reduce((x, st) => x + st.dran.length, 0); return [n, tr('Heute {n} Kampagnen-Mails dran', { n }), '']; })(),
  };
  const countMark = (key) => {
    const [n, title, cls] = navCount[key] || [];
    return n > 0 && html`<span class=${'nav-count ' + cls} title=${title} aria-label=${title}>${n > 99 ? '99+' : n}</span>`;
  };

  // Welche Pipeline gerade offen ist, so wie das Board sie bestimmt: aus dem Link, sonst die zuletzt gewählte
  const boardProjekt = tab !== 'board' ? null : (ctx.projects.find((p) => p.id === Number(bg[1]))
    || ctx.projects.find((p) => p.id === Number(ls.get('crm-project'))) || ctx.projects[0])?.id ?? null;

  return html`<${Ctx.Provider} value=${ctx}>
    <div class=${'shell' + (einfach ? ' guest' : '') + (isMobile ? '' : ' mit-leiste')}>
      ${!isMobile && html`<${Sidebar} tabs=${tabs} tab=${tab} navCount=${navCount} boardProjekt=${boardProjekt} />`}
      ${isMobile && html`<header class="topbar">
        <a class="brand" href=${isGuest ? '#/geteilt' : isLeser ? '#/kontakte' : '#/heute'}><${BrandMark} /><span class="brand-name">${APP_NAME}</span></a>
        <div class="topbar-end">
          ${!einfach && html`<button type="button" class="icon-btn" onClick=${sucheOeffnen} title=${tr('Suchen')} aria-label=${tr('Suchen')}><${Icon} n="search" /></button>`}
          ${DEMO && html`<span class="badge demo">${tr('Demo')}</span>`}
          <a class="icon-btn" href="#/einstellungen" title=${tr('Einstellungen')} aria-label=${tr('Einstellungen')}><${Icon} n="settings" /></a>
        </div>
      </header>`}
      <main class="main">${page}</main>
      ${!einfach && html`<${SuchPalette} />`}
      <nav class="tabbar">
        ${(einfach ? tabs : tabs.filter(([key]) => TABS_HANDY.includes(key))).map(([key, label, icon, href]) => html`<a key=${key} href=${href}
          class=${tab === key ? 'on' : ''} onClick=${() => setMehr(false)}><span class="tab-ico"><${Icon} n=${icon} />${countMark(key)}</span><span>${label}</span></a>`)}
        ${!einfach && html`<button type="button" class=${'tab-mehr' + (mehr || !TABS_HANDY.includes(tab) || sec === 'einstellungen' ? ' on' : '')}
          aria-expanded=${mehr} onClick=${() => setMehr(!mehr)}><span class="tab-ico"><${Icon} n="more" /></span><span>${tr('Mehr')}</span></button>`}
      </nav>
      ${mehr && !einfach && html`<div class="mehr-hinten" onClick=${() => setMehr(false)}></div>
        <nav class="mehr-menue" aria-label=${tr('Weitere Bereiche')}>
          ${[...tabs.filter(([key]) => !TABS_HANDY.includes(key)), ['einstellungen', tr('Einstellungen'), 'settings', '#/einstellungen']]
            .map(([key, label, icon, href]) => html`<a key=${key} href=${href} class=${tab === key || sec === key ? 'on' : ''}
              onClick=${() => setMehr(false)}><${Icon} n=${icon} /><span>${label}</span>${countMark(key)}</a>`)}
        </nav>`}
      ${overlay}
      ${ask && html`<${AskDialog} key=${ask.title} ask=${ask} done=${(v) => { setAsk(null); ask.res(v); }} />`}
      ${toast && html`<div class="toast" role="alert" onClick=${() => setToast(null)}>
        <span>${toast.text}</span>
        ${toast.undo && html`<button class="toast-undo" onClick=${() => { toast.undo(); setToast(null); }}>${toast.label || tr('Rückgängig')}</button>`}
      </div>`}
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------
// Bausteine
// ---------------------------------------------------------------------------
// Schließt nur über den Zurück-Pfeil oder Escape, nicht per Klick daneben, damit nichts Angefangenes verloren geht.
// „action“ steht oben rechts im Kopf (z. B. Speichern).
// Offene Fenster übereinander (z. B. ein Deal über dem Archiv): Escape schließt nur das oberste.
const sheetStack = [];
// „seite“ (v88): am Computer als Seitenfenster von rechts, das Board bleibt abgedunkelt dahinter sichtbar. Am Handy wie immer ganz.
// „kopf“ (v89) ersetzt die Überschrift im Kopf, etwa durch den Pipeline-Chip im Deal.
function Sheet({ title, onClose, action, seite, kopf, children }) {
  // Escape soll immer das aktuelle onClose nehmen, nicht das vom ersten Anzeigen
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Layout-Effekt: Das Fenster meldet sich beim Zeichnen an, nicht verzögert. Sonst schließt ein schnelles
  // Escape direkt nach dem Öffnen das Fenster darunter.
  useLayoutEffect(() => {
    const me = {};
    sheetStack.push(me);
    const onKey = (e) => { if (e.key === 'Escape' && sheetStack.at(-1) === me) closeRef.current(); };
    addEventListener('keydown', onKey);
    document.body.classList.add('noscroll');
    return () => {
      removeEventListener('keydown', onKey);
      sheetStack.splice(sheetStack.indexOf(me), 1);
      if (!sheetStack.length) document.body.classList.remove('noscroll');
    };
  }, []);
  return html`<div class=${'overlay' + (seite ? ' seite' : '')}>
    <div class=${'sheet' + (seite ? ' seite' : '')} role="dialog" aria-modal="true" aria-label=${title}>
      <div class="sheet-head">
        <button class="icon-btn sheet-zurueck" onClick=${onClose} aria-label=${tr('Schließen')}><${Icon} n="back" /></button>
        ${kopf || html`<h2>${title}</h2>`}
        ${action && html`<div class="head-action">${action}</div>`}
      </div>
      <div class="sheet-body">${children}</div>
    </div>
  </div>`;
}

// Rückfrage (v83): kleines Fenster mittig, meldet sich wie ein Sheet an, damit Escape nur die Rückfrage schließt.
// Der Fokus landet auf dem Fenster selbst, so löst ein nachlaufendes Enter keinen Knopf aus.
function AskDialog({ ask, done }) {
  const boxRef = useRef(null);
  const doneRef = useRef(done);
  doneRef.current = done;
  useLayoutEffect(() => {
    const me = {};
    sheetStack.push(me);
    const onKey = (e) => { if (e.key === 'Escape' && sheetStack.at(-1) === me) doneRef.current(ask.cancel); };
    addEventListener('keydown', onKey);
    boxRef.current?.focus();
    return () => {
      removeEventListener('keydown', onKey);
      sheetStack.splice(sheetStack.indexOf(me), 1);
    };
  }, []);
  return html`<div class="ask-overlay" onClick=${(e) => { if (e.target === e.currentTarget) done(ask.cancel); }}>
    <div class="ask" role="alertdialog" aria-modal="true" aria-label=${ask.title} tabindex="-1" ref=${boxRef}>
      <h2>${ask.title}</h2>
      ${ask.text && html`<p>${ask.text}</p>`}
      ${ask.body && ask.body(done)}
      <div class="ask-buttons">${ask.buttons.map((b) => html`<button type="button" key=${b.value}
        class=${'btn' + (b.kind ? ' ' + b.kind : '')} onClick=${() => done(b.value)}>${b.label}</button>`)}</div>
    </div>
  </div>`;
}

// Farbschemas: Schlüssel für data-theme, Name, Hintergrund und Akzent fürs Farbmuster
const THEMES = [
  ['', tr('Waldgrün'), '#1c2723', '#bf9969'],
  ['anthrazit', tr('Anthrazit'), '#18191b', '#bf9969'],
  ['nacht', tr('Nachtblau'), '#121826', '#7aa2f7'],
  ['aubergine', tr('Aubergine'), '#1f1716', '#bf9969'],
  ['petrol', tr('Petrol'), '#0f1f22', '#4fb3a9'],
  ['bordeaux', tr('Bordeaux'), '#1e1215', '#e0a96d'],
  ['schiefer', tr('Schiefer'), '#1b1f24', '#e08a5a'],
  ['violett', tr('Violett'), '#18142a', '#b49bf2'],
  ['hell', tr('Hell'), '#faf9f6', '#354840'],
  ['sand', tr('Sand'), '#f6f1e7', '#9a6b2f'],
  ['nebel', tr('Nebel'), '#f3f6fa', '#2f5fb3'],
  ['salbei', tr('Salbei'), '#f2f5f0', '#4f7a5a'],
];
function applyTheme(key) {
  if (key) document.documentElement.dataset.theme = key;
  else delete document.documentElement.dataset.theme;
  const bg = (THEMES.find((t) => t[0] === key) || THEMES[0])[2];
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', bg);
}

// ---------------------------------------------------------------------------
// Mit Claude: öffnet einen neuen Chat in claude.ai im eigenen Claude-Konto, mit einer Frage zu Deal, Kontakt,
// Firma oder Mail. Claude liest dort über den eigenen Connector „CRM“ (crm-mcp) nach und darf, was man in der App darf.
// Ist der Connector nicht verbunden, führt der Knopf erst zur Anleitung (#/claude).
// ---------------------------------------------------------------------------
const MCP_URL = `${SUPABASE_URL}/functions/v1/crm-mcp`;
const claudeUrl = (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}`;
const claudeAsk = {
  deal: (c) => tr('Schau dir im CRM (Connector „CRM“) den Deal {id} „{title}“ an und fasse kurz zusammen, wo er steht und was als Nächstes zu tun ist.', { id: c.id, title: c.title }),
  person: (p) => tr('Schau dir im CRM (Connector „CRM“) den Kontakt {id} „{name}“ an und fasse zusammen, was mit der Person läuft und was offen ist.', { id: p.id, name: p.name }),
  org: (o) => tr('Schau dir im CRM (Connector „CRM“) die Firma {id} „{name}“ an und fasse zusammen, welche Kontakte und Deals es gibt und was offen ist.', { id: o.id, name: o.name }),
  mail: (m) => tr('Lies im CRM (Connector „CRM“) die Mail {id} „{1}“ und schlag mir eine Antwort und die nächsten Schritte vor.', { id: m.id, 1: m.subject || tr('ohne Betreff') }),
};

function ClaudeButton({ prompt, cls = 'btn sm', label = tr('Mit Claude') }) {
  const { claude } = useApp();
  const ok = !!claude?.verbunden;
  return html`<a class=${cls} href=${ok ? claudeUrl(prompt) : `#/claude?frage=${encodeURIComponent(prompt)}`}
    target=${ok ? '_blank' : null} rel=${ok ? 'noopener' : null} aria-label=${tr('Mit Claude besprechen')}
    title=${ok ? tr('In Claude besprechen: neuer Chat in deinem Claude-Konto') : tr('Claude ist noch nicht mit dem CRM verbunden')}
    onClick=${(e) => e.stopPropagation()}><${Icon} n="spark" />${label}</a>`;
}

function ClaudeSheet({ query }) {
  const { claude, actions } = useApp();
  const [busy, setBusy] = useState(false);
  const frage = query.get('frage') || '';
  // Stand beim Öffnen und beim Zurückkommen aus claude.ai frisch holen
  useEffect(() => {
    actions.checkClaude();
    const onShow = () => { if (document.visibilityState === 'visible') actions.checkClaude(); };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, []);
  const st = claude || {};
  const state = st.verbunden ? 'ok' : st.freigabe ? 'getrennt' : 'neu';
  async function check() {
    setBusy(true);
    const c = await actions.checkClaude();
    setBusy(false);
    actions.notify(c?.verbunden ? tr('Claude ist mit dem CRM verbunden.') : tr('Claude ist noch nicht verbunden.'));
  }
  async function copy() {
    try { await navigator.clipboard.writeText(MCP_URL); actions.notify(tr('Adresse kopiert.')); } catch { actions.notify(MCP_URL); }
  }
  return html`<${Sheet} title=${tr('Claude und CRM')} onClose=${() => back('#/heute')}>
    <section class="form claude-connect">
      <div class=${'notice claude-' + state}>${state === 'ok'
    ? html`<strong>${tr('Verbunden.')}</strong> ${tr('Claude arbeitet in deinem eigenen Claude-Konto mit dem CRM')}${st.zuletzt ? tr(', zuletzt genutzt {0}', { 0: fullDate(st.zuletzt) }) : ''}.`
    : state === 'getrennt'
      ? html`<strong>${tr('Verbindung getrennt.')}</strong> ${tr('Das passiert nach jeder neuen Anmeldung mit Code im CRM. In Claude einmal neu verbinden, dann geht es weiter.')}`
      : html`<strong>${tr('Noch nicht verbunden.')}</strong> ${tr('Einmal einrichten, dann kann Claude in deinem eigenen Claude-Konto mit dem CRM arbeiten.')}`}</div>
      ${state !== 'ok' && html`<ol class="steps">
        <li><a href="https://claude.ai/settings/connectors" target="_blank" rel="noopener">${tr('claude.ai → Einstellungen → Konnektoren')}</a> ${tr('öffnen. Dort muss dein eigenes Claude-Konto angemeldet sein.')}</li>
        ${state === 'neu' ? html`
          <li>${tr('„Benutzerdefinierten Konnektor hinzufügen“ mit dem Namen')} <code>${tr('CRM')}</code> ${tr('und dieser Adresse:')}
            <span class="copy-line"><code>${MCP_URL}</code><button type="button" class="btn xs" onClick=${copy}>${tr('Kopieren')}</button></span></li>
          <li>${tr('Beim Connector „Verbinden“ klicken. Es öffnet sich das CRM: mit deiner CRM-Anmeldung und dem Code anmelden, dann „Erlauben“.')}</li>`
    : html`<li>${tr('Beim Connector „CRM“ auf „Verbinden“ klicken. Die Freigabe springt von selbst zurück zu Claude. Danach im CRM nicht noch einmal mit Code anmelden, sonst trennt sich Claude wieder.')}</li>`}
        <li>${tr('Hierher zurückkommen, der Stand aktualisiert sich von selbst.')}</li>
      </ol>`}
      <div class="form-actions">
        ${frage && html`<a class=${'btn' + (state === 'ok' ? ' primary' : '')} href=${claudeUrl(frage)} target="_blank" rel="noopener">
          <${Icon} n="spark" />${state === 'ok' ? tr('Frage in Claude öffnen') : tr('Trotzdem in Claude öffnen')}</a>`}
        <button type="button" class="btn ghost" disabled=${busy} onClick=${check}>${busy ? tr('Prüft …') : tr('Verbindung prüfen')}</button>
      </div>
      ${frage && html`<p class="muted small">${tr('Frage an Claude:')} ${frage}</p>`}
      <p class="muted small">${tr('Die Knöpfe „Mit Claude“ bei Deals, Kontakten, Firmen und Mails öffnen einen neuen Chat mit einer passenden Frage. Claude sieht im CRM genau das, was du in der App siehst, und gibt nichts ohne deinen Auftrag frei.')}</p>
    </section>
  <//>`;
}

// App installieren (v79, wie im beQ-CRM). Chrome und Edge melden mit „beforeinstallprompt“, dass sich das CRM
// installieren lässt. Das Ereignis wird hier festgehalten, der Knopf in den Einstellungen zeigt dann die Abfrage des
// Browsers. Am iPhone geht Installieren nur über „Teilen“ und „Zum Home-Bildschirm“, dafür steht eine Anleitung da.
let installEreignis = null;
const installHoerer = new Set();
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEreignis = e; installHoerer.forEach((f) => f()); });
addEventListener('appinstalled', () => { installEreignis = null; installHoerer.forEach((f) => f()); });
const istIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const alsApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function installAnleitung() {
  const u = navigator.userAgent;
  if (istIos()) {
    if (/CriOS/.test(u)) return tr('In Chrome rechts in der Adresszeile auf das Teilen-Symbol (Quadrat mit Pfeil) tippen, dann auf „Zum Home-Bildschirm“ und „Hinzufügen“.');
    if (/EdgiOS/.test(u)) return tr('In Edge unten auf das Menü tippen, dann auf „Teilen“ und „Zum Home-Bildschirm“.');
    if (/FxiOS/.test(u)) return tr('In Firefox unten auf das Menü tippen, dann auf „Teilen“ und „Zum Home-Bildschirm“.');
    return tr('In Safari unten auf „Teilen“ (Quadrat mit Pfeil) tippen, dann auf „Zum Home-Bildschirm“ und „Hinzufügen“.');
  }
  if (/Android/.test(u)) return tr('In Chrome oben rechts auf das Menü (drei Punkte) tippen, dann auf „App installieren“ oder „Zum Startbildschirm hinzufügen“.');
  return tr('In Chrome oder Edge rechts in der Adresszeile auf das Symbol „App installieren“ klicken.');
}

function InstallSettings() {
  const { actions } = useApp();
  const [, neuZeichnen] = useState(0);
  useEffect(() => {
    const f = () => neuZeichnen((n) => n + 1);
    installHoerer.add(f);
    return () => installHoerer.delete(f);
  }, []);
  if (alsApp()) return null;
  async function installieren() {
    const e = installEreignis;
    if (!e) return;
    installEreignis = null;
    neuZeichnen((n) => n + 1);
    try {
      await e.prompt();
      if ((await e.userChoice)?.outcome === 'accepted') actions.notify(tr('Das CRM wird als App installiert.'));
    } catch { /* abgebrochen */ }
  }
  return html`<div class="field"><span>${tr('App')}</span>
    <p class="small">${istIos()
    ? tr('Als App auf dem Home-Bildschirm öffnet sich das CRM ohne Adressleiste. Erinnerungen kommen am iPhone nur in der App an.')
    : tr('Als App öffnet sich das CRM in einem eigenen Fenster ohne Adressleiste.')}</p>
    ${installEreignis ? html`<div class="form-actions"><button type="button" class="btn primary" onClick=${installieren}><${Icon} n="home" />${tr('App installieren')}</button></div>`
    : html`<p class="muted small">${installAnleitung()}</p>`}
  </div>`;
}

// Erinnerungen per Push-Mitteilung (21_wiedervorlagen.sql, Funktion „erinnerung“), je Gerät einzuschalten.
// Am iPhone nur, wenn das CRM als App auf dem Home-Bildschirm liegt.
const PUSH_OK = 'serviceWorker' in navigator && tr('PushManager') in window && tr('Notification') in window;
const pushKey = (s) => {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const deviceName = () => {
  const u = navigator.userAgent;
  return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? tr('Android')
    : /Windows/.test(u) ? tr('Windows') : /Mac/.test(u) ? tr('Mac') : tr('Gerät');
};

function PushSettings() {
  const { actions, isGuest, einstellungen } = useApp();
  const [state, setState] = useState('lädt');
  const [busy, setBusy] = useState(false);
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const current = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();
  useEffect(() => {
    if (DEMO || !PUSH_OK) { setState('nicht'); return; }
    if (Notification.permission === 'denied') { setState('blockiert'); return; }
    current().then((s) => setState(s && Notification.permission === 'granted' ? 'an' : 'aus')).catch(() => setState('aus'));
  }, []);
  async function on() {
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setState(perm === 'denied' ? 'blockiert' : 'aus'); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription())
        || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey(PUSH_PUBLIC_KEY) });
      const j = sub.toJSON();
      await db.upsert('push_abos', { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, geraet: deviceName() }, 'endpoint');
      setState('an');
      actions.notify(tr('Erinnerungen sind auf diesem Gerät eingeschaltet. „Test senden“ zeigt, ob sie ankommen.'));
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }
  async function off() {
    setBusy(true);
    try {
      const sub = await current();
      if (sub) {
        for (const row of await db.list('push_abos', { endpoint: sub.endpoint })) await db.remove('push_abos', row.id);
        await sub.unsubscribe();
      }
      setState('aus');
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }
  async function test() {
    setBusy(true);
    try {
      const r = await db.pushTest();
      const bad = (r.geraete || []).filter((g) => g.fehler);
      actions.notify(bad.length ? tr('Nicht angekommen auf: {0}', { 0: bad.map((g) => `${g.geraet} (${g.fehler})`).join(', ') }) : tr('Mitteilung ist unterwegs.'));
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }
  return html`<div class="field"><span>${tr('Erinnerungen')}</span>
    ${state === 'nicht' ? html`<p class="small">${DEMO ? tr('Im Demo-Modus gibt es keine Mitteilungen.') : ios
      ? tr('Am iPhone kommen Mitteilungen nur an, wenn das CRM als App auf dem Home-Bildschirm liegt. {0} Danach das CRM von dort öffnen und hier einschalten.', { 0: installAnleitung() })
      : tr('Dieser Browser kann keine Mitteilungen empfangen.')}</p>`
    : state === 'blockiert' ? html`<p class="small">${tr('Mitteilungen sind für das CRM blockiert. In den Einstellungen des Browsers oder des iPhones für das CRM erlauben, dann hier einschalten.')}</p>`
      : html`<p class="small">${state === 'an' ? tr('Auf diesem Gerät eingeschaltet. ') : tr('Auf diesem Gerät aus. ')}${tr('Mo bis Fr um 7:30 Uhr kommt eine Mitteilung, wenn Wiedervorlagen fällig sind, sonst nichts.')}</p>
      <div class="form-actions">
        ${state === 'an' ? html`
          <button type="button" class="btn" disabled=${busy} onClick=${test}>${tr('Test senden')}</button>
          <button type="button" class="btn ghost" disabled=${busy} onClick=${off}>${tr('Ausschalten')}</button>`
        : html`<button type="button" class="btn primary" disabled=${busy || state === 'lädt'} onClick=${on}>${tr('Erinnerungen einschalten')}</button>`}
      </div>`}
    ${!isGuest && html`<label class="check-line"><input type="checkbox" checked=${einstellungen?.push_angeheftet !== false}
        onChange=${(e) => actions.saveEinstellungen({ push_angeheftet: e.target.checked }).catch(() => {})} />
      ${tr('Auch melden, wenn jemand anderes einen angehefteten Deal ändert')}</label>
    <p class="muted small">${tr('Gilt für dich auf allen Geräten mit eingeschalteten Erinnerungen. Je Deal kommt höchstens alle 30 Minuten eine Mitteilung.')}</p>`}
  </div>`;
}

// Terminlink für den Knopf im Mailfenster: ein Standard-Link, auf Wunsch ein eigener je Postfach, und der Satz davor
// Mailvorlagen (v84): eigene Vorlagen mit Platzhaltern, nur für die Person selbst (45_vorlagen_anrufe.sql)
// Ausgeschlossene Absender (51_mail_ausschluss.sql, v96): der Abgleich holt ihre Mails nicht mehr ins CRM
function MailAusschlussSettings() {
  const { actions } = useApp();
  const [liste, setListe] = useState(null);
  const [neu, setNeu] = useState('');
  const [busy, setBusy] = useState(false);
  const laden = () => db.list('mail_ausschluss').then((r) => setListe([...r].sort((a, b) => a.eintrag.localeCompare(b.eintrag)))).catch(() => setListe([]));
  useEffect(() => {
    laden();
    window.addEventListener('crm-absender-weg', laden);
    return () => window.removeEventListener('crm-absender-weg', laden);
  }, []);
  const gueltig = /^(@[^@\s]+\.[^@\s]+|[^@\s]+@[^@\s]+\.[^@\s]+)$/.test(neu.trim());
  async function hinzu() {
    if (!gueltig || busy) return;
    const e = neu.trim().toLowerCase();
    const v = await actions.ask({
      title: tr('{0} ausschließen?', { 0: e }),
      text: tr('Neue Mails von dort kommen nicht mehr ins CRM. Bisherige Mails von dort verschwinden aus dem CRM, in Gmail bleiben sie.'),
      buttons: [{ label: tr('Abbrechen'), value: 'cancel', kind: 'ghost' }, { label: tr('Ausschließen'), value: 'ok', kind: 'danger' }],
    });
    if (v !== 'ok') return;
    setBusy(true);
    try { await actions.absenderAusschliessen(e); setNeu(''); } catch { /* Meldung kommt über fail */ } finally { setBusy(false); }
  }
  async function entfernen(x) {
    try {
      await db.remove('mail_ausschluss', x.id);
      setListe((l) => l.filter((y) => y.id !== x.id));
      actions.notify(tr('Neue Mails von {0} kommen wieder ins CRM.', { 0: x.eintrag }));
    } catch (e) { actions.fail(e); }
  }
  return html`<div class="field"><span>${tr('Ausgeschlossene Absender')}</span>
    <p class="muted small">${tr('Mails von diesen Adressen oder Domains holt der Abgleich nicht ins CRM. In Gmail ändert sich nichts. Am schnellsten geht es über „Absender ausschließen“ in einer geöffneten Mail.')}</p>
    ${liste === null ? html`<p class="muted small">${tr('Lädt …')}</p>`
    : liste.length > 0 && html`<ul class="ausschluss-liste">${liste.map((x) => html`<li key=${x.id}>
      <span class="ell">${x.eintrag}</span>
      <button type="button" class="btn link sm" onClick=${() => entfernen(x)} title=${tr('Mails von {0} wieder ins CRM holen', { 0: x.eintrag })}>${tr('Wieder zulassen')}</button></li>`)}</ul>`}
    <div class="ausschluss-neu">
      <input type="text" value=${neu} placeholder=${tr('Adresse oder @firma.de')} aria-label=${tr('Adresse oder Domain')}
        onInput=${(e) => setNeu(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); hinzu(); } }} />
      <button type="button" class="btn" disabled=${!gueltig || busy} onClick=${hinzu}>${tr('Ausschließen')}</button>
    </div>
  </div>`;
}

function MailVorlagenSettings() {
  const { mail_vorlagen: vorlagen = [], actions } = useApp();
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  async function save() {
    if (!form.name.trim() || !form.text.trim() || busy) return;
    setBusy(true);
    try {
      await actions.save('mail_vorlagen', { ...(form.id ? { id: form.id } : {}), name: form.name.trim(), betreff: form.betreff.trim() || null, text: form.text.trim() });
      setForm(null);
    } catch { /* Meldung kommt über fail */ } finally { setBusy(false); }
  }
  async function remove() {
    const v = await actions.ask({
      title: tr('Vorlage löschen?'), text: tr('„{name}“ ist danach weg. Gesendete Mails bleiben, wie sie sind.', { name: form.name }),
      buttons: [{ label: tr('Abbrechen'), value: 'cancel', kind: 'ghost' }, { label: tr('Löschen'), value: 'ok', kind: 'danger' }],
    });
    if (v !== 'ok') return;
    try { await actions.drop('mail_vorlagen', form.id); setForm(null); } catch { /* Meldung kommt über fail */ }
  }
  return html`<div class="field"><span>${tr('Mailvorlagen')}</span>
    <p class="muted small">${tr('Eigene Vorlagen für Mails. Im Mailfenster setzt „Vorlage“ sie ein. Andere CRM-Nutzer sehen deine Vorlagen nicht.')}</p>
    ${vorlagen.map((v) => (form?.id === v.id ? null : html`<button type="button" key=${v.id} class="vorlage-zeile" onClick=${() => setForm({ ...v, betreff: v.betreff || '' })}>
      <b>${v.name}</b><span class="muted small">${v.betreff || String(v.text).split('\n')[0]}</span></button>`))}
    ${form ? html`<div class="vorlage-form">
      <label class="field"><span>${tr('Name')}</span><input value=${form.name} maxlength="120" onInput=${(e) => set('name', e.target.value)} /></label>
      <label class="field"><span>${tr('Betreff')}</span><input value=${form.betreff} maxlength="500" onInput=${(e) => set('betreff', e.target.value)} /></label>
      <label class="field"><span>${tr('Text')}</span><textarea rows="8" value=${form.text} onInput=${(e) => set('text', e.target.value)}
        placeholder=${tr('Hallo {{vorname|zusammen}},\n\n…')}></textarea></label>
      <p class="muted small">${tr('Platzhalter: {{vorname}}, {{nachname}}, {{name}}, {{firma}}, {{deal}} und {{ich}} für deinen Vornamen. Mit {{vorname|Ersatz}} steht der Ersatz da, wenn der Vorname fehlt. Die Werte kommen vom ersten Empfänger, wenn er Kontakt im CRM ist, und vom Deal, aus dem du die Mail schreibst.')}</p>
      <div class="form-actions">
        <button type="button" class="btn primary" disabled=${busy || !form.name.trim() || !form.text.trim()} onClick=${save}>${tr('Speichern')}</button>
        <button type="button" class="btn link" onClick=${() => setForm(null)}>${tr('Abbrechen')}</button>
        ${form.id && html`<span class="spacer"></span><button type="button" class="btn ghost danger" onClick=${remove}>${tr('Löschen')}</button>`}
      </div></div>`
    : html`<div class="form-actions"><button type="button" class="btn" onClick=${() => setForm({ name: '', betreff: '', text: '' })}>
      <${Icon} n="plus" />${tr('Neue Vorlage')}</button></div>`}
  </div>`;
}

function TerminLinkSettings() {
  const { einstellungen, actions } = useApp();
  const konten = useGoogleKonten().filter((k) => k.darf_senden);
  const [link, setLink] = useState(einstellungen.terminlink || '');
  const [satz, setSatz] = useState(einstellungen.terminsatz ?? TERMIN_SATZ);
  const [je, setJe] = useState(einstellungen.terminlinks || {});
  const [busy, setBusy] = useState(false);
  const gleich = link === (einstellungen.terminlink || '') && satz === (einstellungen.terminsatz ?? TERMIN_SATZ)
    && JSON.stringify(je) === JSON.stringify(einstellungen.terminlinks || {});
  async function save() {
    const std = alsLink(link);
    const eigene = Object.fromEntries(Object.entries(je).map(([k, v]) => [k, alsLink(v)]).filter(([, v]) => v));
    const falsch = [std, ...Object.values(eigene)].find((v) => v && !istLink(v));
    if (falsch) { actions.fail(new Error(tr('Das sieht nicht wie ein Link aus: {falsch}', { falsch }))); return; }
    setBusy(true);
    try {
      await actions.saveEinstellungen({ terminlink: std, terminsatz: satz.trim(), terminlinks: eigene });
      setLink(std);
      setJe(eigene);
      actions.notify(tr('Terminlink gespeichert.'));
    } catch { /* Meldung kommt über fail */ } finally { setBusy(false); }
  }
  return html`<div class="field"><span>${tr('Terminlink')}</span>
    <p class="muted small">${tr('Der Knopf „Terminlink“ im Mailfenster fügt Satz und Link dort ein, wo der Cursor steht. Zum Beispiel dein Calendly-Link. Gilt auf allen Geräten.')}</p>
    <input type="url" inputmode="url" placeholder="https://calendly.com/dein-name/30min" value=${link} onInput=${(e) => setLink(e.target.value)} aria-label=${tr('Terminlink')} />
    <input value=${satz} onInput=${(e) => setSatz(e.target.value)} placeholder=${tr('Ohne Satz, nur der Link')} aria-label=${tr('Satz vor dem Link')} />
    <p class="muted small">${tr('Satz vor dem Link. Leer lassen, wenn nur der Link eingefügt werden soll.')}</p>
    ${konten.length > 1 && html`<details class="more" open=${Object.keys(einstellungen.terminlinks || {}).length > 0}>
      <summary>${tr('Je Postfach ein anderer Link')}</summary>
      ${konten.map((k) => html`<label class="field" key=${k.address}><span>${k.address}</span>
        <input type="url" inputmode="url" placeholder=${tr('wie oben')} value=${je[k.address] || ''}
          onInput=${(e) => setJe({ ...je, [k.address]: e.target.value })} /></label>`)}
    </details>`}
    <div class="form-actions"><button type="button" class="btn" disabled=${busy || gleich} onClick=${save}>${busy ? tr('Speichert …') : tr('Terminlink speichern')}</button></div>
  </div>`;
}

// Kalender ein- und ausblenden (Wunsch 13.11.2026, Q96). Gilt je Person auf allen Geräten (nutzer_einstellungen.kalender_aus).
// Ausgeblendete Kalender stehen nirgends: nicht im Kalender, nicht in der Übersicht, nicht beim Kontakt, nicht beim Einladen.
function KalenderSettings() {
  const { events, einstellungen, actions } = useApp();
  const aus = new Set(einstellungen.kalender_aus || []);
  const kalender = [...new Map(events.map((e) => [e.calendar_id, e.calendar_name || e.calendar_id])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1], 'de'));
  if (!kalender.length) return null;
  async function umschalten(id) {
    const neu = aus.has(id) ? [...aus].filter((x) => x !== id) : [...aus, id];
    try { await actions.saveEinstellungen({ kalender_aus: neu }); } catch { /* Meldung kommt über fail */ }
  }
  return html`<div class="field"><span>${tr('Kalender')}</span>
    <div class="chips">${kalender.map(([id, name]) => html`<button type="button" key=${id}
      class=${'chip toggle' + (aus.has(id) ? '' : ' on')} title=${id} onClick=${() => umschalten(id)}>${name}</button>`)}</div>
    <p class="muted small">${tr('Ausgeschaltete Kalender zeigt das CRM nirgends mehr, auf allen deinen Geräten. Abgeglichen werden sie weiter, Einschalten holt sie sofort zurück.')}</p>
  </div>`;
}

// Projekte archivieren (35_projekt_archiv.sql): weg aus jeder Auswahl, die Deals ins Archiv, nichts wird gelöscht.
// Zurückholen holt genau die Deals zurück, die mit dem Projekt ins Archiv kamen.
function ProjekteSettings() {
  const { alleProjekte, cards, idx, actions } = useApp();
  const eigene = alleProjekte.filter((p) => idx.ownsProject(p.id));
  const [busy, setBusy] = useState(null);
  if (!eigene.length) return null;
  async function umschalten(p) {
    const offen = cards.filter((c) => c.project_id === p.id && !c.archived).length;
    if (!p.archiviert && !confirm(tr('„{name}“ archivieren? Die Pipeline verschwindet aus der Auswahl, {1} ins Archiv. Gelöscht wird nichts.', { name: p.name, 1: offen === 1 ? tr('ihr offener Deal kommt') : tr('ihre {offen} offenen Deals kommen', { offen }) }))) return;
    setBusy(p.id);
    try {
      const n = await db.rpc('projekt_archivieren', { pid: p.id, an: !p.archiviert });
      await actions.load();
      actions.notify(p.archiviert ? tr('„{name}“ ist zurück, {1} wieder auf dem Board.', { name: p.name, 1: n === 1 ? tr('1 Deal') : tr('{n} Deals', { n }) })
        : tr('„{name}“ archiviert, {1} im Archiv.', { name: p.name, 1: n === 1 ? tr('1 Deal') : tr('{n} Deals', { n }) }));
    } catch (e) { actions.fail(e); } finally { setBusy(null); }
  }
  // Farben der Pipeline (v83): erste Farbe und optional eine zweite, gespeichert erst beim Schließen der Farbauswahl
  const farbe = (p, feld, wert) => actions.save('projects', { id: p.id, [feld]: wert }).catch(() => {});
  return html`<div class="field"><span>${tr('Pipelines')}</span>
    ${eigene.map((p) => html`<div class="projekt-zeile" key=${p.id} style=${pcs(p)}>
      <span class="pchip"><span class="dot"></span>${p.name}${p.archiviert ? html` <span class="muted">${tr('· archiviert')}</span>` : ''}</span>
      <span class="projekt-aktionen">
        <span class="pfarben">
          <input type="color" value=${toHex(p.color || '#888888')} onChange=${(e) => farbe(p, 'color', e.target.value)}
            title=${tr('Farbe von „{name}“', { name: p.name })} aria-label=${tr('Farbe von „{name}“', { name: p.name })} />
          <input type="color" class=${p.color2 ? '' : 'leer'} value=${toHex(p.color2 || p.color || '#888888')} onChange=${(e) => farbe(p, 'color2', e.target.value)}
            title=${tr('Zweite Farbe von „{name}“', { name: p.name })} aria-label=${tr('Zweite Farbe von „{name}“', { name: p.name })} />
          ${p.color2 && html`<button type="button" class="icon-btn" onClick=${() => farbe(p, 'color2', null)}
            title=${tr('Zweite Farbe entfernen')} aria-label=${tr('Zweite Farbe entfernen')}><${Icon} n="close" /></button>`}
          ${!p.color2 && html`<span class="pfarben-platz"></span>`}
        </span>
        <button type="button" class="btn ghost xs" disabled=${busy === p.id} onClick=${() => umschalten(p)}>
          ${busy === p.id ? '…' : p.archiviert ? tr('Zurückholen') : tr('Archivieren')}</button>
      </span>
    </div>`)}
    <p class="muted small">${tr('Eine archivierte Pipeline steht in keiner Auswahl mehr. Ihre Deals bleiben über die Suche, bei Kontakt und Firma und in Sales auffindbar.')}</p>
  </div>`;
}

// Sprache der Oberfläche (v80): gilt je Person auf allen Geräten (nutzer_einstellungen.werte.sprache).
// Die Überschrift steht absichtlich in beiden Sprachen da, damit man immer zurückfindet.
function SpracheSettings() {
  const { actions } = useApp();
  const [busy, setBusy] = useState(false);
  async function pick(v) {
    if (v === getLang() || busy) return;
    setBusy(true);
    try {
      await actions.saveEinstellungen({ sprache: v });
    } catch {
      setBusy(false);
      return;
    }
    setLang(v);
  }
  return html`<div class="field"><span>Sprache · Language</span>
    <${SprachKnoepfe} busy=${busy} onPick=${pick} />
    <p class="muted small">${tr('Gilt für dich auf allen Geräten. Inhalte wie Deals, Notizen und Mails bleiben, wie sie geschrieben wurden.')}</p>
  </div>`;
}

function SprachKnoepfe({ busy, onPick }) {
  return html`<div class="seg small" role="group" aria-label="Sprache · Language">
    ${[['de', 'Deutsch'], ['en', 'English']].map(([k, name]) => html`<button type="button" key=${k} lang=${k}
      class=${'seg-btn' + (getLang() === k ? ' on' : '')} disabled=${busy} onClick=${() => onPick(k)}>${name}</button>`)}
  </div>`;
}

function SettingsSheet({ onLogout }) {
  const { session, actions, claude, isGuest, isLeser } = useApp();
  const [theme, setTheme] = useState(ls.get('crm-theme') || '');
  const [ownTiles, setOwnTiles] = useState(() => Object.keys(tileColors()).length > 0);
  const [newFactor, setNewFactor] = useState(false);
  // Neuer Faktor bestätigt: alle älteren Faktoren entfernen, ihre Codes gelten dann nicht mehr
  async function factorDone(factorId) {
    await db.mfaRemoveOthers(factorId);
    setNewFactor(false);
    actions.notify(tr('Neuer zweiter Faktor aktiv. Alte Codes gelten nicht mehr.'));
  }
  const pick = (key) => {
    setTheme(key);
    ls.set('crm-theme', key);
    applyTheme(key);
  };
  return html`<${Sheet} title=${tr('Einstellungen')} onClose=${() => back('#/heute')}>
    <section class="form">
      <${SpracheSettings} />
      <div class="field"><span>${tr('Farbschema')}</span>
        <div class="themes">
          ${THEMES.map(([key, name, s1, s2]) => html`<button type="button" key=${name}
            class=${'theme-opt' + (theme === key ? ' on' : '')} onClick=${() => pick(key)}>
            <span class="swatch" style=${`--s1:${s1};--s2:${s2}`}></span>${name}</button>`)}
        </div>
        <p class="muted small">${tr('Gilt für dieses Gerät.')}</p>
      </div>
      <div class="field"><span>${tr('Claude')}</span>
        <p class="small">${claude?.verbunden ? tr('Mit dem CRM verbunden.') : claude?.freigabe ? tr('Verbindung getrennt, einmal neu verbinden.') : tr('Noch nicht mit dem CRM verbunden.')}</p>
        <div class="form-actions"><a class="btn" href="#/claude"><${Icon} n="spark" />${claude?.verbunden ? tr('Claude und CRM') : tr('Claude verbinden')}</a></div>
      </div>
      ${!isLeser && html`<div class="field"><span>${tr('Kacheln der Übersicht')}</span>
        <p class="muted small">${tr('Jede Kachel hat oben rechts einen Farbpunkt. Antippen öffnet die Farbauswahl, die Farbe gilt für dieses Gerät.')}</p>
        ${ownTiles && html`<div class="form-actions"><button type="button" class="btn" onClick=${() => {
    ls.set('crm-tiles', '{}');
    setOwnTiles(false);
    actions.notify(tr('Die Kacheln haben wieder ihre Standardfarben.'));
  }}>${tr('Kachelfarben zurücksetzen')}</button></div>`}
      </div>`}
      <div class="field"><span>${tr('Konto')}</span>
        <p class="small">${DEMO ? tr('Demo-Modus, Daten nur in diesem Browser') : tr('Angemeldet als {0}, mit Zwei-Faktor-Anmeldung', { 0: session.user?.email || '' })}</p>
        <div class="form-actions">
          <button type="button" class="btn" onClick=${onLogout}>${DEMO ? tr('Demo zurücksetzen') : tr('Abmelden')}</button>
        </div>
      </div>
      <${InstallSettings} />
      ${!isLeser && html`<${PushSettings} />`}
      ${!isLeser && html`<${GoogleAccounts} />`}
      ${!isGuest && !isLeser && html`<${KalenderSettings} />`}
      ${!isGuest && !isLeser && html`<${TerminLinkSettings} />`}
      ${!isGuest && !isLeser && html`<${MailVorlagenSettings} />`}
      ${!isGuest && !isLeser && html`<${MailAusschlussSettings} />`}
      ${!isGuest && !isLeser && html`<${ProjekteSettings} />`}
      <div class="field"><span>${tr('Zwei-Faktor')}</span>
        ${newFactor ? html`
          <p class="muted small">${tr('Neuen Faktor einrichten. Bis du den ersten Code bestätigst, gilt der bisherige weiter.')}</p>
          <${MfaSetup} onDone=${factorDone} />
          <div class="form-actions"><button type="button" class="btn link sm" onClick=${() => setNewFactor(false)}>${tr('Abbrechen')}</button></div>`
        : html`<p class="muted small">${tr('Für einen anderen Passwort-Manager, ein neues Handy oder wenn der alte Code weg ist.')}</p>
          <div class="form-actions"><button type="button" class="btn" onClick=${() => setNewFactor(true)}>${tr('Zweiten Faktor neu einrichten')}</button></div>`}
      </div>
    </section>
  <//>`;
}

// Eigene Postfächer, einmal geladen und für alle Stellen geteilt (Antworten, Kontakt, Deal, Einstellungen).
// Gäste bekommen eine leere Liste, sie sehen weiter nur die mailto-Links.
let googleKonten = [];
let kontenLaden = null;
const kontenHoerer = new Set();
function ladeKonten(neu = false) {
  if (!kontenLaden || neu) {
    kontenLaden = db.rpc('meine_google_konten').then((l) => {
      googleKonten = l || [];
      kontenHoerer.forEach((f) => f(googleKonten));
      return googleKonten;
    }).catch(() => { kontenLaden = null; return []; });
  }
  return kontenLaden;
}
function useGoogleKonten() {
  const [list, setList] = useState(googleKonten);
  useEffect(() => {
    kontenHoerer.add(setList);
    ladeKonten();
    return () => { kontenHoerer.delete(setList); };
  }, []);
  return list;
}
const useKannSenden = () => useGoogleKonten().some((k) => k.darf_senden);

// Postfach und Kalender bei Google verbinden, jede Person mit ihrem eigenen Konto. Der Abgleich läuft
// online bei Supabase (supabase/functions/google-abgleich), Mails und Termine gehören der Person.
// Senden ist je Postfach einzeln freizuschalten, ohne das bleibt es bei reinem Lesen.
function GoogleAccounts() {
  const { session, actions } = useApp();
  const route = useRoute();
  const [list, setList] = useState(null);
  const [address, setAddress] = useState(session.user?.email || '');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState(null);
  const [alle, setAlle] = useState(null);
  const linkRef = useRef(null);
  // Der Link erscheint beim Postfach, und zwar sichtbar, damit klar ist, dass der Klick angekommen ist
  useEffect(() => { linkRef.current?.scrollIntoView({ block: 'nearest' }); }, [link]);
  const load = () => ladeKonten(true).then(setList);
  // Zurück aus dem Inkognito-Fenster: das neue Konto erscheint von selbst
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onShow);
    addEventListener('focus', onShow);
    return () => { document.removeEventListener('visibilitychange', onShow); removeEventListener('focus', onShow); };
  }, []);
  useEffect(() => {
    load();
    // Zurück von der Google-Anmeldung
    const g = route.query.get('google');
    const senden = route.query.get('senden');
    if (g === 'verbunden' && senden === 'ja') actions.notify(tr('{0} ist verbunden und darf senden.', { 0: route.query.get('info') }));
    else if (g === 'verbunden' && senden === 'fehlt') actions.notify(tr('{0} ist verbunden, aber bei Google wurde das Senderecht nicht erteilt.', { 0: route.query.get('info') }));
    else if (g === 'verbunden') actions.notify(tr('{0} ist verbunden. Mails und Termine kommen in den nächsten Minuten.', { 0: route.query.get('info') }));
    if (g === 'fehler') actions.fail(new Error(route.query.get('info') || tr('Verbinden hat nicht geklappt.')));
  }, []);

  async function connect() {
    setBusy(true);
    try { location.href = await db.googleStart(address.trim()); } catch (e) { actions.fail(e); setBusy(false); }
  }
  // Anmeldung im Inkognito-Fenster: nur den Link holen. Das CRM bleibt hier angemeldet, im Inkognito-Fenster braucht
  // es keine neue Anmeldung mit Code, die den Claude-Connector trennen würde.
  async function incognito(addr = address.trim(), senden = false, zweck = '', kid = null) {
    setBusy(true);
    setAlle(null);
    try {
      const url = await db.googleStart(addr, senden);
      const kopiert = await navigator.clipboard.writeText(url).then(() => true).catch(() => false);
      setLink({ url, address: addr, zweck, kid, kopiert });
      if (kopiert) actions.notify(tr('Link kopiert. Er gilt 15 Minuten.'));
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }
  const linkBlock = link && html`<div class="google-link" ref=${linkRef}>
    <label class="field"><span>${tr('Link für')} ${link.address}${tr(', 15 Minuten gültig')}${link.kopiert ? tr(', schon kopiert') : ''}</span>
      <input readonly value=${link.url} onFocus=${(e) => e.target.select()} /></label>
    <p class="muted small">${tr('In Chrome ein Inkognito-Fenster öffnen (Strg+Umschalt+N), den Link einfügen, mit diesem Postfach anmelden und zustimmen. Danach kann das Fenster zu, auch wenn es die CRM-Anmeldung zeigt. Hier erscheint das Konto dann von selbst.')}</p>
    ${link.zweck === 'senden' && html`<p class="muted small">${tr('Bei Google steht dann zusätzlich, dass das CRM in deinem Namen Mails senden, Mails lesen, ändern und löschen sowie Termine in deinen Kalendern ändern darf. Verschickt, gelöscht oder archiviert wird trotzdem nur, was du hier selbst auslöst. Gelöschte Mails landen in Gmail im Papierkorb. Claude kann weder senden noch löschen.')}</p>`}
    ${link.zweck === 'lesen' && html`<p class="muted small">${tr('Danach hat das CRM für dieses Postfach wieder nur Leserechte.')}</p>`}
  </div>`;

  // Alle auf einmal freischalten (v99): ein Link je Postfach, dem noch Rechte fehlen. Jeder Link hat in google-abgleich
  // seine eigene Anmeldung, sie gelten also nebeneinander, jeweils 15 Minuten. Abgehakt wird über die Liste, die sich
  // beim Zurückkommen aus dem Inkognito-Fenster von selbst neu lädt.
  const voll = (k) => k.darf_senden && k.darf_termine && k.darf_aendern;
  const offen = (list || []).filter((k) => !voll(k));
  const erledigt = (l) => { const k = (list || []).find((x) => x.id === l.kid); return !!k && voll(k); };
  async function linkHolen(addr) { return { url: await db.googleStart(addr, true), zeit: Date.now() }; }
  async function kopieren(l, auto = false) {
    try {
      // Kurz vor Ablauf lieber einen frischen Link holen, die Anmeldung bei Google braucht auch noch einen Moment
      const frisch = Date.now() - l.zeit > 13 * 60_000 ? await linkHolen(l.address) : { url: l.url, zeit: l.zeit };
      const ok = await navigator.clipboard.writeText(frisch.url).then(() => true).catch(() => false);
      setAlle((cur) => cur && cur.map((x) => (x.kid === l.kid ? { ...x, ...frisch, kopiert: x.kopiert || ok, zeigen: !ok && !auto } : x)));
      if (ok) actions.notify(tr('Link für {0} kopiert.', { 0: l.address }));
    } catch (e) { actions.fail(e); }
  }
  async function alleHolen() {
    setBusy(true);
    setLink(null);
    try {
      const links = await Promise.all(offen.map(async (k) => ({ kid: k.id, address: k.address, ...(await linkHolen(k.address)) })));
      setAlle(links);
      await kopieren(links[0], true);
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }
  const naechster = alle?.find((l) => !erledigt(l));
  const alleBlock = alle && html`<div class="google-link google-alle">
    <strong>${naechster ? tr('Links für {0} Postfächer, je 15 Minuten gültig', { 0: alle.length }) : tr('Alle Postfächer sind freigeschaltet.')}</strong>
    ${naechster && html`<p class="muted small">${tr('In Chrome ein Inkognito-Fenster öffnen (Strg+Umschalt+N) und die Links nacheinander dort einfügen. Bei jedem meldest du dich mit dem genannten Postfach an und stimmst zu. Das Fenster kann dazwischen offen bleiben. Nach jeder Zustimmung zeigt es die CRM-Anmeldung, die brauchst du dort nicht. Zurück im CRM wird das Postfach abgehakt, und der nächste Link ist dran.')}</p>
      <p class="muted small">${tr('Bei Google steht dann zusätzlich, dass das CRM in deinem Namen Mails senden, Mails lesen, ändern und löschen sowie Termine in deinen Kalendern ändern darf. Verschickt, gelöscht oder archiviert wird trotzdem nur, was du hier selbst auslöst. Gelöschte Mails landen in Gmail im Papierkorb. Claude kann weder senden noch löschen.')}</p>`}
    <ol class="google-alle-liste">${alle.map((l) => {
      const ok = erledigt(l);
      return html`<li key=${l.kid} class=${ok ? 'fertig' : l === naechster ? 'naechster' : ''}>
        <span class="ga-adresse">${l.address}</span>
        ${ok ? html`<span class="ga-status"><${Icon} n="check" />${tr('Freigeschaltet')}</span>`
          : html`<button type="button" class=${'btn xs' + (l === naechster ? ' primary' : '')} onClick=${() => kopieren(l)}>${l.kopiert ? tr('Nochmal kopieren') : tr('Link kopieren')}</button>`}
        ${l.zeigen && !ok && html`<input readonly value=${l.url} onFocus=${(e) => e.target.select()} />`}
      </li>`;
    })}</ol>
    <div><button type="button" class="btn ghost xs" onClick=${() => setAlle(null)}>${naechster ? tr('Abbrechen') : tr('Schließen')}</button></div>
  </div>`;
  async function syncNow() {
    setBusy(true);
    try { await db.googleSync(); await load(); actions.notify(tr('Abgeglichen.')); } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }
  async function disconnect(k) {
    if (!confirm(tr('{address} trennen? Bisherige Mails und Termine bleiben im CRM, neue kommen nicht mehr dazu.', { address: k.address }))) return;
    try { await db.rpc('google_konto_trennen', { kid: k.id }); await load(); } catch (e) { actions.fail(e); }
  }

  return html`<div class="field"><span>${tr('Postfach und Kalender')}</span>
    ${list === null ? html`<p class="muted small">${tr('Lädt …')}</p>` : list.map((k) => html`<div key=${k.id}><div class="google-acc">
      <div><strong>${k.address}</strong>
        <div class="muted small">${k.status === 'fehler' ? tr('Fehler: {fehler}', { fehler: k.fehler })
          : k.letzter_lauf ? tr('{mails} Mails, {termine} Termine, zuletzt {2}', { mails: k.mails, termine: k.termine, 2: relDate(k.letzter_lauf) }) : tr('Wird gleich zum ersten Mal abgeglichen.')}</div>
        <div class="muted small">${k.darf_senden && k.darf_termine && k.darf_aendern ? tr('Kann senden, Termine anlegen und Mails löschen oder archivieren')
    : k.darf_senden && k.darf_termine ? tr('Kann senden und Termine anlegen') : k.darf_senden ? tr('Kann senden') : tr('Nur lesen')}</div></div>
      <div class="google-acc-actions">
        ${!(k.darf_senden && k.darf_termine && k.darf_aendern) && html`<button type="button" class="btn xs" disabled=${busy} onClick=${() => incognito(k.address, true, 'senden', k.id)}>${!k.darf_senden ? tr('Senden, Termine und Löschen freischalten') : !k.darf_termine ? tr('Termine und Löschen freischalten') : tr('Löschen und Archivieren freischalten')}</button>`}
        ${k.darf_senden && html`<button type="button" class="btn ghost xs" disabled=${busy} onClick=${() => incognito(k.address, false, 'lesen', k.id)}>${tr('Nur noch lesen')}</button>`}
        <button type="button" class="btn ghost xs danger" onClick=${() => disconnect(k)}>${tr('Trennen')}</button>
      </div>
    </div>${link?.kid === k.id && linkBlock}<${WeitereKalender} konto=${k} onChange=${load} /></div>`)}
    ${alleBlock || (offen.length > 1 && html`<div class="form-actions"><button type="button" class="btn" disabled=${busy} onClick=${alleHolen}>${tr('Alle {0} Postfächer freischalten', { 0: offen.length })}</button></div>`)}
    <p class="muted small">${tr('Verbinde dein Google-Konto, dann holt das CRM alle paar Minuten deine Mails (ohne Newsletter) und Termine, auch wenn kein Rechner läuft. Nur du siehst sie.')}</p>
    <label class="field"><span>${tr('Google-Adresse')}</span>
      <input type="email" value=${address} onInput=${(e) => setAddress(e.target.value)} /></label>
    <div class="form-actions">
      <button type="button" class="btn primary" disabled=${busy || !address.includes('@')} onClick=${connect}>${tr('Mit Google verbinden')}</button>
      <button type="button" class="btn" disabled=${busy || !address.includes('@')} onClick=${() => incognito()}>${tr('Link fürs Inkognito-Fenster')}</button>
      ${list?.length > 0 && html`<button type="button" class="btn" disabled=${busy} onClick=${syncNow}>${tr('Jetzt abgleichen')}</button>`}
    </div>
    ${link && !link.kid && linkBlock}
  </div>`;
}

// Weitere Kalender je Postfach (38_kalender_einladungen_abos.sql). Kalender von Kolleginnen und Kollegen derselben Domain
// holt der Abgleich nur, wenn sie hier eingeschaltet sind, sonst stünden schnell Hunderte fremder Termine im CRM.
// Kalender anderer Firmen kommen ohne Einschalten mit. Abonniert wird in Google, weil nur Google beim Besitzer um
// Zugriff bitten kann. Das CRM öffnet Google Kalender dafür im richtigen Konto mit der Adresse.
function WeitereKalender({ konto, onChange }) {
  const { actions } = useApp();
  const [adresse, setAdresse] = useState('');
  const [busy, setBusy] = useState(null);
  const liste = (konto.kalender || []).filter((c) => c.kollege).sort((a, b) => String(a.name).localeCompare(String(b.name), 'de'));
  const an = new Set((konto.kalender_an || []).map((x) => String(x).toLowerCase()));
  const ist = (c) => an.has(String(c.id).toLowerCase());
  async function umschalten(c) {
    const ein = !ist(c);
    if (!ein && !confirm(tr('„{name}“ ausschalten? Die Termine daraus verschwinden aus dem CRM, in Google bleibt alles.', { name: c.name }))) return;
    setBusy(c.id);
    try {
      await db.rpc('kalender_abo', { p_kid: konto.id, p_kalender: c.id, p_an: ein });
      await onChange();
      await actions.load();
      if (ein) {
        actions.notify(tr('„{name}“ ist eingeschaltet. Die Termine kommen in den nächsten Minuten.', { name: c.name }));
        db.googleSync().then(() => actions.load()).catch(() => {});
      } else actions.notify(tr('„{name}“ ist ausgeschaltet.', { name: c.name }));
    } catch (e) { actions.fail(e); } finally { setBusy(null); }
  }
  const abonnieren = () => {
    const url = `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(adresse.trim())}&authuser=${encodeURIComponent(konto.address)}`;
    window.open(url, '_blank', 'noopener');
  };
  return html`<details class="weitere-kal">
    <summary>${tr('Weitere Kalender')}${liste.length ? tr(' ({0} von {n} eingeschaltet)', { 0: liste.filter(ist).length, n: liste.length }) : ''}</summary>
    ${konto.kalender == null ? html`<p class="muted small">${tr('Die Liste kommt mit dem nächsten Abgleich, spätestens in ein paar Minuten.')}</p>`
    : liste.length === 0 ? html`<p class="muted small">${tr('In diesem Google-Konto ist kein Kalender von Kolleginnen oder Kollegen abonniert.')}</p>`
      : html`<div class="chips">${liste.map((c) => html`<button type="button" key=${c.id}
          class=${'chip toggle cal' + (ist(c) ? ' on' : '')} style=${`--cc:${c.farbe || '#a9b4ae'}`}
          disabled=${busy === c.id || c.rolle === 'freeBusyReader'} onClick=${() => umschalten(c)}
          title=${c.rolle === 'freeBusyReader' ? tr('Nur frei oder belegt freigegeben, Termine lassen sich nicht abgleichen') : c.id}>
          <span class="dot"></span>${c.name}${c.rolle === 'freeBusyReader' ? tr(' (nur frei/belegt)') : ''}</button>`)}</div>
        <p class="muted small">${tr('Eingeschaltete Kalender gleicht das CRM ab wie deine eigenen. Ausschalten nimmt ihre Termine wieder heraus.')}</p>`}
    <label class="field"><span>${tr('Kalender abonnieren')}</span>
      <div class="abo-row">
        <input type="email" placeholder=${tr('adresse@firma.de')} value=${adresse} onInput=${(e) => setAdresse(e.target.value)}
          onKeyDown=${(e) => { if (e.key === 'Enter' && adresse.includes('@')) { e.preventDefault(); abonnieren(); } }} />
        <button type="button" class="btn sm" disabled=${!adresse.includes('@')} onClick=${abonnieren}>${tr('In Google öffnen')}</button>
      </div></label>
    <p class="muted small">${tr('Google Kalender öffnet sich im Konto')} ${konto.address} ${tr('und fügt den Kalender hinzu. Darfst du ihn noch nicht sehen, bittet Google den Besitzer um Zugriff. Danach erscheint er hier beim nächsten Abgleich. Kalender von Kolleginnen und Kollegen schaltest du dann oben ein, Kalender anderer Firmen kommen von selbst.')}</p>
  </details>`;
}

function Avatar({ name, size, square }) {
  const initials = String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const hue = [...String(name || '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return html`<span class=${['avatar', size, square && 'sq'].filter(Boolean).join(' ')} style=${`--h:${hue}`}>${initials || '?'}</span>`;
}

function SearchBox({ value, onInput, placeholder }) {
  return html`<label class="search"><${Icon} n="search" />
    <input type="search" placeholder=${placeholder} value=${value} onInput=${(e) => onInput(e.target.value)} /></label>`;
}

// Suche als Fenster in der Mitte (v88, ersetzt das Feld oben in der Leiste): Strg+K, / oder „Suchen“ in der Seitenleiste
// öffnet sie, am Handy die Lupe. Treffer stehen in Gruppen, dazu „als Deal anlegen“ und „in den Mails suchen“.
// Ohne Eingabe bietet sie Neues zum Anlegen und die Bereiche an. Pfeile wählen, Enter öffnet, Escape leert erst und schließt dann.
function SuchPalette() {
  const { cards, persons, organizations, meetings, projects, stages, idx, actions, isMobile } = useApp();
  const [auf, setAuf] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const ref = useRef(null);
  const listRef = useRef(null);
  const vorher = useRef(null);
  const aufRef = useRef(false);
  aufRef.current = auf;
  // Nur Setter und Refs, damit die Tastenkürzel unten mit der ersten Fassung auskommen
  const zu = (fokusZurueck) => {
    setAuf(false); setQ(''); setActive(0);
    const el = vorher.current;
    vorher.current = null;
    if (fokusZurueck && el?.focus && document.contains(el)) setTimeout(() => el.focus(), 0);
  };
  useEffect(() => {
    const oeffnen = () => {
      if (aufRef.current) { ref.current?.focus(); return; }
      vorher.current = document.activeElement;
      setQ(''); setActive(0); setAuf(true);
    };
    const onKey = (e) => {
      const el = document.activeElement;
      const typing = /^(input|textarea|select)$/i.test(el?.tagName || '') || el?.isContentEditable;
      if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) {
        e.preventDefault();
        if (aufRef.current) zu(true); else oeffnen();
      } else if (e.key === '/' && !typing && !aufRef.current) {
        e.preventDefault();
        oeffnen();
      } else if (e.key === 'Escape' && aufRef.current) {
        e.stopPropagation();
        zu(true);
      }
    };
    addEventListener('keydown', onKey);
    addEventListener('crm-suche', oeffnen);
    return () => { removeEventListener('keydown', onKey); removeEventListener('crm-suche', oeffnen); };
  }, []);
  // Wie ein Sheet: meldet sich oben auf dem Stapel an, damit Escape nicht das Fenster darunter schließt
  useLayoutEffect(() => {
    if (!auf) return undefined;
    const ich = {};
    sheetStack.push(ich);
    document.body.classList.add('noscroll');
    ref.current?.focus();
    return () => {
      const i = sheetStack.indexOf(ich);
      if (i >= 0) sheetStack.splice(i, 1);
      if (!sheetStack.length) document.body.classList.remove('noscroll');
    };
  }, [auf]);
  useEffect(() => { listRef.current?.querySelector('.pal-i.on')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const t = q.trim();
  const ziel = useMemo(() => {
    const saved = Number(ls.get('crm-quick-project'));
    return projects.find((p) => p.id === saved) || projects.find((p) => norm(p.name) === 'allgemein') || projects[0];
  }, [projects]);
  const zielSpalte = useMemo(() => {
    if (!ziel) return null;
    const cols = stages.filter((s) => s.project_id === ziel.id).sort(bySort);
    return cols.find((s) => stageKind(s) === 'todo') || cols[0] || null;
  }, [ziel, stages]);
  const optionen = useMemo(() => {
    if (!auf) return [];
    const out = [];
    const add = (gruppe, o) => out.push({ gruppe, ...o });
    const bereiche = [...TABS.filter(([k]) => k !== 'board').map(([k, label, icon, href]) => ({ key: 'b-' + k, icon, label, href })),
      ...projects.map((p) => ({ key: 'b-p' + p.id, icon: 'board', label: p.name, sub: tr('Pipeline'), href: `#/board/${p.id}`, farbe: pcs(p) })),
      { key: 'b-einstellungen', icon: 'settings', label: tr('Einstellungen'), href: '#/einstellungen' }];
    if (!t) {
      const neu = tr('Neu anlegen');
      if (ziel && zielSpalte) add(neu, { key: 'n-deal', icon: 'plus', label: tr('Neuer Deal'), sub: tr('in {name}', { name: ziel.name }), href: `#/karte/neu?projekt=${ziel.id}&spalte=${zielSpalte.id}` });
      add(neu, { key: 'n-kontakt', icon: 'person', label: tr('Neuer Kontakt'), href: '#/kontakte/neu' });
      add(neu, { key: 'n-firma', icon: 'building', label: tr('Neue Firma'), href: '#/firmen/neu' });
      add(neu, { key: 'n-termin', icon: 'calendar', label: tr('Neuer Termin'), href: '#/termin/neu' });
      add(neu, { key: 'n-mail', icon: 'mail', label: tr('Neue Mail'), href: '#/mail/neu' });
      bereiche.forEach((b) => add(tr('Springen zu'), b));
      return out;
    }
    bereiche.filter((b) => matches(t, b.label)).slice(0, 4).forEach((b) => add(tr('Springen zu'), b));
    if (t.length >= 2) {
      const done = (c) => (c.archived ? 2 : idx.stage.get(c.stage_id)?.is_done ? 1 : 0);
      cards.filter((c) => matches(t, c.title, c.labels || [], idx.person.get(c.person_id)?.name, idx.org.get(c.org_id)?.name))
        .sort((a, b) => done(a) - done(b) || byUpdatedDesc(a, b)).slice(0, 6)
        .forEach((c) => add(tr('Deals'), { key: 'c' + c.id, icon: 'board', label: c.title, href: `#/karte/${c.id}`,
          farbe: pcs(idx.project.get(c.project_id)),
          sub: [idx.project.get(c.project_id)?.name, stageLabel(idx.stage.get(c.stage_id)?.name), c.archived ? tr('archiviert') : ''].filter(Boolean).join(' · ') }));
      persons.filter((p) => matches(t, p.name, p.emails, p.phones, idx.org.get(p.org_id)?.name)).sort(byUpdatedDesc).slice(0, 5)
        .forEach((p) => add(tr('Kontakte'), { key: 'p' + p.id, icon: 'person', label: p.name, href: `#/kontakt/${p.id}`,
          sub: [idx.org.get(p.org_id)?.name, p.emails?.[0]].filter(Boolean).join(' · ') }));
      organizations.filter((o) => matches(t, o.name, o.website)).sort(byUpdatedDesc).slice(0, 4)
        .forEach((o) => add(tr('Firmen'), { key: 'o' + o.id, icon: 'building', label: o.name, href: `#/firma/${o.id}`, sub: o.website || tr('Firma') }));
      meetings.filter((m) => matches(t, m.title)).sort(byHeldDesc).slice(0, 3)
        .forEach((m) => add(tr('Meetings'), { key: 'm' + m.id, icon: 'mic', label: m.title, href: `#/meeting/${m.id}`,
          sub: [shortDate(m.held_at), idx.project.get(m.project_id)?.name].filter(Boolean).join(' · ') }));
    }
    const akt = tr('Aktionen');
    if (ziel && zielSpalte) add(akt, { key: 'neu', icon: 'plus', act: true, label: tr('„{t}“ als Deal anlegen', { t }), sub: tr('in {name}, Spalte To-Dos', { name: ziel.name }) });
    add(akt, { key: 'mail', icon: 'mail', act: true, label: tr('„{t}“ in den Mails suchen', { t }), sub: tr('öffnet das Postfach mit diesem Suchbegriff') });
    return out;
  }, [auf, t, cards, persons, organizations, meetings, projects, idx, ziel, zielSpalte]);
  const treffer = optionen.filter((o) => !o.act && !o.key.startsWith('b-')).length;
  async function pick(o) {
    if (!o) return;
    if (o.key === 'neu') {
      const title = t;
      zu(false);
      if ((await actions.dealPruefen({ title })) !== 'create') return;
      try {
        const card = await actions.save('cards', { title, project_id: ziel.id, stage_id: zielSpalte.id });
        actions.notify(tr('„{title}“ in {name} angelegt.', { title, name: ziel.name }), () => actions.remove('cards', card.id));
      } catch { /* Meldung kommt über fail */ }
      return;
    }
    if (o.key === 'mail') {
      try { sessionStorage.setItem('crm-postfach-q', t); sessionStorage.setItem('crm-postfach-ansicht', ''); } catch { /* egal */ }
      zu(false);
      go('#/postfach');
      return;
    }
    zu(false);
    go(o.href);
  }
  function onKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((x) => Math.min(x + 1, optionen.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((x) => Math.max(x - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(optionen[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (q) { setQ(''); setActive(0); } else zu(true); }
    else if (e.key === 'Tab') e.preventDefault();
  }
  if (!auf) return null;
  // Fundstelle hervorheben, ohne Akzente und Umlaute umzurechnen: nur wenn sie wörtlich vorkommt
  const hervor = (s) => {
    const i = t ? String(s).toLowerCase().indexOf(t.toLowerCase()) : -1;
    return i < 0 ? s : html`${s.slice(0, i)}<mark>${s.slice(i, i + t.length)}</mark>${s.slice(i + t.length)}`;
  };
  const zeilen = [];
  let gruppe = null;
  optionen.forEach((o, i) => {
    if (o.gruppe !== gruppe) {
      gruppe = o.gruppe;
      zeilen.push(html`<div key=${'g' + gruppe} class="pal-g" role="presentation">${gruppe}</div>`);
    }
    zeilen.push(html`<div key=${o.key} id=${'pal-' + o.key} role="option" aria-selected=${i === active}
        class=${'pal-i' + (i === active ? ' on' : '') + (o.act ? ' pal-act' : '')}
        onMouseMove=${() => { if (i !== active) setActive(i); }} onClick=${() => pick(o)}>
      <span class=${'pal-pic' + (o.farbe ? ' pal-farbe' : '')} style=${o.farbe || ''}><${Icon} n=${o.icon} /></span>
      <span class="pal-m"><span class="pal-t">${o.act ? o.label : hervor(o.label)}</span>${o.sub && html`<span class="pal-s">${o.sub}</span>`}</span>
      ${i === active && !isMobile && html`<kbd>↵</kbd>`}
    </div>`);
  });
  const hinweis = t.length === 1 ? tr('Ab zwei Zeichen wird gesucht.')
    : t.length >= 2 && !treffer ? tr('Nichts gefunden in Deals, Kontakten, Firmen und Meetings.') : '';
  return html`<div class="pal-hinten" onMouseDown=${(e) => { if (e.target === e.currentTarget) zu(true); }}>
    <div class="pal" role="dialog" aria-modal="true" aria-label=${tr('Suche')}
      onMouseDown=${(e) => { if (e.target !== ref.current) e.preventDefault(); }}>
      <div class="pal-in">
        <${Icon} n="search" />
        <input ref=${ref} type="text" value=${q} placeholder=${tr('Suchen oder neuer Deal')} autocomplete="off" spellcheck=${false}
          role="combobox" aria-expanded="true" aria-controls="pal-liste" aria-label=${tr('Im CRM suchen')}
          aria-activedescendant=${optionen[active] ? 'pal-' + optionen[active].key : undefined}
          onInput=${(e) => { setQ(e.target.value); setActive(0); }} onKeyDown=${onKey} />
        ${isMobile ? html`<button type="button" class="btn link sm" onClick=${() => zu(true)}>${tr('Abbrechen')}</button>`
          : html`<kbd>Esc</kbd>`}
      </div>
      <div class="pal-liste" id="pal-liste" role="listbox" ref=${listRef}>
        ${hinweis && html`<div class="pal-leer">${hinweis}</div>`}
        ${zeilen}
      </div>
      ${!isMobile && html`<div class="pal-f">
        <span><kbd>↑</kbd><kbd>↓</kbd> ${tr('auswählen')}</span><span><kbd>↵</kbd> ${tr('öffnen')}</span><span><kbd>Esc</kbd> ${tr('schließen')}</span>
      </div>`}
    </div>
  </div>`;
}

function SortToggle({ value, onChange }) {
  return html`<div class="seg small" role="group" aria-label=${tr('Sortierung')}>
    <button class=${'seg-btn' + (value === 'neu' ? ' on' : '')} onClick=${() => onChange('neu')}>${tr('Neueste')}</button>
    <button class=${'seg-btn' + (value === 'az' ? ' on' : '')} onClick=${() => onChange('az')}>A–Z</button>
  </div>`;
}

function LabelFilter({ labels, value, onChange, suggestN }) {
  return html`<div class="label-filter">
    <button class=${'chip toggle' + (!value ? ' on' : '')} onClick=${() => onChange('')}>${tr('Alle')}</button>
    ${suggestN > 0 && html`<button class=${'chip toggle dashed' + (value === SUGGEST ? ' on' : '')}
      onClick=${() => onChange(value === SUGGEST ? '' : SUGGEST)}>${tr('Vorschlag offen')}<span class="chip-n">${suggestN}</span></button>`}
    ${labels.map(([l, n]) => html`<button key=${l} class=${'chip toggle' + (value === l ? ' on' : '')}
      onClick=${() => onChange(value === l ? '' : l)}>${l}${n ? html`<span class="chip-n">${n}</span>` : null}</button>`)}
  </div>`;
}

function PageHead({ title, count, action }) {
  return html`<div class="page-head"><h1>${title}</h1>${count != null && html`<span class="count">${count}</span>`}
    ${action && html`<div class="page-action">${action}</div>`}</div>`;
}

function Fab({ href, label }) {
  return html`<a class="fab" href=${href} aria-label=${label} title=${label}><${Icon} n="plus" /></a>`;
}

function NotFound({ what, href }) {
  return html`<div class="empty-state"><h2>${what} ${tr('nicht gefunden')}</h2><a class="btn" href=${href}>${tr('Zur Übersicht')}</a></div>`;
}

// Auswahlliste mit Häkchen (z. B. mehrere Zuständige). Bleibt offen, bis man daneben klickt oder Escape drückt.
// Kleine Klappliste an einem Knopf (v89, Deal-Fenster): schließt bei Klick daneben und mit Escape, ohne dabei
// das Fenster dahinter zu schließen. children darf eine Funktion sein, sie bekommt „zu“ zum Schließen nach der Wahl.
// onZu läuft beim Schließen, etwa um einen angefangenen Wert zu sichern.
// oben: klappt nach oben auf, etwa in der Leiste unten am Handy
function Klapp({ label, cls = '', titel, rechts, oben, style, onZu, children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const zuRef = useRef(onZu);
  zuRef.current = onZu;
  const zu = () => { setOpen(false); zuRef.current?.(); };
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (!ref.current?.contains(e.target)) zu(); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  // Am schmalen Bildschirm nicht über den Rand hinaus: notfalls zur Seite schieben
  const boxRef = useRef(null);
  useLayoutEffect(() => {
    const b = boxRef.current;
    if (!open || !b) return;
    b.style.transform = '';
    const r = b.getBoundingClientRect();
    if (r.right > innerWidth - 8) b.style.transform = `translateX(${-Math.min(r.right - innerWidth + 8, r.left - 8)}px)`;
    else if (r.left < 8) b.style.transform = `translateX(${8 - r.left}px)`;
  }, [open]);
  return html`<div class=${'klapp' + (rechts ? ' rechts' : '') + (oben ? ' oben' : '') + (open ? ' offen' : '')} ref=${ref} style=${style}
    onKeyDown=${(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); zu(); ref.current?.querySelector('button')?.focus(); } }}>
    <button type="button" class=${cls} aria-haspopup="true" aria-expanded=${open} title=${titel}
      aria-label=${cls.includes('icon-btn') ? titel : undefined}
      onClick=${() => (open ? zu() : setOpen(true))}>${label}</button>
    ${open && html`<div class="klapp-box" ref=${boxRef}>${typeof children === 'function' ? children(zu) : children}</div>`}
  </div>`;
}

function MultiPick({ options, value, onToggle, empty }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  const chosen = options.filter((o) => value.includes(o.value));
  return html`<div class="combo multi-pick" ref=${ref}
    onKeyDown=${(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
    <button type="button" class="multi-pick-btn" aria-haspopup="listbox" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <span class=${'ell' + (chosen.length ? '' : ' muted')}>${chosen.length ? chosen.map((o) => o.short || o.label).join(', ') : empty}</span>
      <${Icon} n="down" />
    </button>
    ${open && html`<ul class="combo-list" role="listbox" aria-multiselectable="true">
      ${options.map((o) => html`<li key=${o.value}><label class="check-line">
        <input type="checkbox" checked=${value.includes(o.value)} onChange=${() => onToggle(o.value)} />${o.label}</label></li>`)}
    </ul>`}
  </div>`;
}

// still (v89): „Ändern“ als Stift statt als Wort, für die ruhige Liste im Deal
function Combobox({ items, value, onChange, label, sub, placeholder, onCreate, href, still }) {
  const selected = value != null ? items.find((i) => i.id === value) : null;
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const shown = useMemo(() => (q.trim()
    ? items.filter((i) => matches(q, label(i), (sub && sub(i)) || ''))
    : [...items].sort(byUpdatedDesc)).slice(0, 8), [q, items]);
  useEffect(() => { if (editing) inputRef.current?.focus(); }, [editing]);

  if (selected && !editing) {
    const s = sub && sub(selected);
    return html`<div class="combo-selected">
      ${href ? html`<a href=${href(selected)}>${label(selected)}</a>` : html`<span>${label(selected)}</span>`}
      ${s && html`<span class="muted ell">· ${s}</span>`}
      <span class="spacer"></span>
      ${still ? html`<button type="button" class="icon-btn" aria-label=${tr('Ändern')} title=${tr('Ändern')} onClick=${() => { setQ(''); setEditing(true); setOpen(true); }}><${Icon} n="edit" /></button>`
    : html`<button type="button" class="btn ghost xs" onClick=${() => { setQ(''); setEditing(true); setOpen(true); }}>${tr('Ändern')}</button>`}
      <button type="button" class="icon-btn" aria-label=${tr('Entfernen')} onClick=${() => onChange(null)}><${Icon} n="close" /></button>
    </div>`;
  }

  const options = [...shown.map((i) => ({ id: i.id, item: i })), ...(onCreate && q.trim() ? [{ create: true }] : [])];
  const choose = (id) => { onChange(id); setQ(''); setOpen(false); setEditing(false); };
  const create = async () => {
    const name = q.trim();
    if (!name) return;
    try { choose(await onCreate(name)); } catch { /* Meldung kommt über fail */ }
  };
  const pick = (o) => (o.create ? create() : choose(o.id));
  function onKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((x) => Math.min(x + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((x) => Math.max(x - 1, 0)); }
    else if (e.key === 'Enter') { if (open && options[active]) { e.preventDefault(); pick(options[active]); } }
    else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); setEditing(false); }
  }
  return html`<div class="combo">
    <input ref=${inputRef} type="text" value=${q} placeholder=${placeholder} autocomplete="off"
      onInput=${(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
      onFocus=${() => setOpen(true)}
      onBlur=${() => setTimeout(() => { setOpen(false); setEditing(false); }, 150)}
      onKeyDown=${onKey} />
    ${open && options.length > 0 && html`<ul class="combo-list" role="listbox">
      ${options.map((o, i) => html`<li key=${o.create ? 'neu' : o.id} class=${i === active ? 'on' : ''}
          onMouseDown=${(e) => { e.preventDefault(); pick(o); }}>
        ${o.create
    ? html`<span class="combo-new">+ „${q.trim()}${tr('“ neu anlegen')}</span>`
    : html`<span>${label(o.item)}</span>${sub && sub(o.item) && html`<span class="muted"> · ${sub(o.item)}</span>`}`}
      </li>`)}
    </ul>`}
  </div>`;
}

function MultiField({ label, type, values, onChange }) {
  const setAt = (i, v) => onChange(values.map((x, j) => (j === i ? v : x)));
  return html`<div class="field"><span>${label}</span>
    ${values.map((v, i) => html`<div class="multi-row" key=${i}>
      <input type=${type} value=${v} onInput=${(e) => setAt(i, e.target.value)} />
      ${values.length > 1 && html`<button type="button" class="icon-btn" aria-label=${tr('Entfernen')}
        onClick=${() => onChange(values.filter((_, j) => j !== i))}><${Icon} n="close" /></button>`}
    </div>`)}
    <button type="button" class="btn link sm" onClick=${() => onChange([...values, ''])}>${tr('+ weitere')}</button>
  </div>`;
}

// Alle Labels aus Kontakten, Firmen und Deals, häufigste zuerst, damit überall dieselben Begriffe zur Wahl stehen
function useAllLabels() {
  const { persons, organizations, cards } = useApp();
  return useMemo(() => countLabels([...persons, ...organizations, ...cards]).map(([l]) => l), [persons, organizations, cards]);
}

// Labels direkt auf der Seite vergeben und entfernen, ohne das Bearbeiten-Fenster.
// „+ Label“ öffnet eine Klappliste mit den vorhandenen Begriffen. Wer etwas Neues tippt, sieht darin
// „+ „…“ als neues Label anlegen“ (Wunsch 08.11.2026, die Browser-Vorschlagsliste zeigte das nicht).
// Groß- und Kleinschreibung zählt nicht doppelt: „kunde“ wählt das vorhandene „Kunde“.
function InlineLabels({ value, onChange }) {
  const all = useAllLabels();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  // Ohne Tippen ist nichts markiert, ein versehentliches Enter vergibt also kein Label
  const [active, setActive] = useState(-1);
  const inputRef = useRef(null);
  useEffect(() => { if (adding) inputRef.current?.focus(); }, [adding]);
  const t = q.trim();
  const has = (list, l) => list.some((x) => x.toLowerCase() === l.toLowerCase());
  const free = all.filter((l) => !has(value, l));
  const hits = (t ? free.filter((l) => matches(t, l)) : free).slice(0, 12);
  const exact = [...all, ...value].find((l) => l.toLowerCase() === t.toLowerCase());
  const options = [...hits.map((l) => ({ label: l })), ...(t && !exact ? [{ label: t, create: true }] : [])];
  const close = () => { setQ(''); setAdding(false); setActive(-1); };
  const pick = (l) => {
    if (l && !has(value, l)) onChange([...value, l]);
    close();
  };
  // Enter: markierter Eintrag. Weggetippt oder getippt ohne Liste: der getippte Begriff, vorhandene Schreibweise zuerst
  const typed = () => pick(exact || t);
  function onKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((x) => Math.min(x + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((x) => Math.max(x - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0 && options[active]) pick(options[active].label); else typed(); }
    else if (e.key === 'Escape') { e.stopPropagation(); close(); }
  }
  return html`<div class="chips inline-labels">
    ${value.map((l) => html`<span class="chip" key=${l}>${l}<button type="button" class="chip-x" title=${tr('„{l}“ entfernen', { l })}
      aria-label=${tr('Label {l} entfernen', { l })} onClick=${() => onChange(value.filter((x) => x !== l))}>×</button></span>`)}
    ${adding ? html`<div class="combo label-combo">
        <input ref=${inputRef} class="chip-input" value=${q} placeholder=${tr('Label suchen oder neu')} autocomplete="off" aria-label=${tr('Label')}
          onInput=${(e) => { setQ(e.target.value); setActive(e.target.value.trim() ? 0 : -1); }}
          onBlur=${() => setTimeout(() => { if (inputRef.current && document.activeElement !== inputRef.current) typed(); }, 150)}
          onKeyDown=${onKey} />
        <ul class="combo-list" role="listbox">
          ${!t && html`<li class="combo-hint" aria-disabled="true">${tr('Neues Label: einfach eintippen')}</li>`}
          ${options.map((o, i) => html`<li key=${(o.create ? '+' : '') + o.label} role="option" class=${i === active ? 'on' : ''}
              onMouseDown=${(e) => { e.preventDefault(); pick(o.label); }}>
            ${o.create ? html`<span class="combo-new">+ „${o.label}${tr('“ als neues Label anlegen')}</span>` : o.label}</li>`)}
          ${t && !options.length && html`<li class="combo-hint" aria-disabled="true">„${exact}${tr('“ ist schon vergeben')}</li>`}
        </ul>
      </div>`
    : html`<button type="button" class="chip dashed label-add" onClick=${() => setAdding(true)}>${tr('+ Label')}</button>`}
  </div>`;
}

function LabelPicker({ all, value, onChange }) {
  const [q, setQ] = useState('');
  const options = [...new Set([...all, ...value])];
  const toggle = (l) => onChange(value.includes(l) ? value.filter((x) => x !== l) : [...value, l]);
  const add = () => {
    const l = q.trim();
    if (l && !value.includes(l)) onChange([...value, l]);
    setQ('');
  };
  return html`<div class="label-picker">
    ${options.map((l) => html`<button type="button" key=${l} class=${'chip toggle' + (value.includes(l) ? ' on' : '')}
      onClick=${() => toggle(l)}>${l}</button>`)}
    <input class="chip-input" placeholder=${tr('+ Label')} value=${q} onInput=${(e) => setQ(e.target.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} onBlur=${add} />
  </div>`;
}

// Nummer zum Wählen: am Handy öffnet der Link direkt den Anruf. Hinweise wie „Tel.:“ und „(0)“ fallen weg,
// „00“ wird „+“, eine abgesetzte 0 nach der Landesvorwahl entfällt (+49 0171 wird +49171, nicht bei Italien),
// eine Durchwahl hinter „Durchwahl“, „DW“ oder „ext“ wählt das Telefon nach einer Pause.
// Nummern ohne Landesvorwahl bleiben, wie sie sind: Ob 089 … deutsch oder irisch ist, lässt sich nicht sagen.
// Mehr als 15 Ziffern sind nicht wählbar (meist zwei Nummern in einem Feld), dann gibt es keinen Link (null).
function telHref(ph) {
  let s = String(ph || '').trim();
  let durchwahl = '';
  const dw = s.match(/(?:durchwahl|\bdw|\bext\.?)\s*[:.]?\s*(\d+)\s*$/i);
  if (dw) { durchwahl = dw[1]; s = s.slice(0, dw.index); }
  s = s.replace(/\(\s*0\s*\)/g, ' ').replace(/^[^\d+]+/, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  const null0 = s.match(/^\+(\d{1,3})[\s./-]+0(?=\d)/);
  if (null0 && !['39', '378', '379'].includes(null0[1])) s = '+' + null0[1] + s.slice(null0[0].length);
  const d = (s.startsWith('+') ? '+' : '') + s.replace(/\D/g, '');
  const ziffern = d.replace('+', '').length;
  if (ziffern < 3 || ziffern > 15) return null;
  return 'tel:' + d + (durchwahl ? ',' + durchwahl : '');
}
// Kleines Telefon-Symbol am Ende einer Zeile in Kontaktliste und Firma (Wunsch 08.11.2026)
const RowCall = ({ phone, name, personId }) => (telHref(phone) ? html`<a class="icon-btn row-call" href=${telHref(phone)} data-person=${personId || ''}
  title=${`${name} anrufen: ${phone}`} aria-label=${`${name} anrufen`}><${Icon} n="phone" /></a>` : null);

// Anrufen direkt aus einer offenen Anruf-Aktivität (v95). Gewählt wird der Kontakt der Aktivität, sonst der Kontakt des
// Deals, sonst die Kontakte der Firma. Mehrere Nummern klappen als kleine Auswahl auf. Nach dem Gespräch fragt die App wie
// sonst „Anruf eintragen?“ und hakt dabei genau diese Aktivität mit dem Ergebnis ab (data-akt).
function aktNummern(a, idx, persons) {
  const card = a.card_id ? idx.card.get(a.card_id) : null;
  const p = idx.person.get(a.person_id || card?.person_id);
  const mit = (x) => (x?.phones || []).filter((ph) => telHref(ph)).map((nummer) => ({ person: x, nummer }));
  const orgId = a.org_id || card?.org_id || p?.org_id;
  if (mit(p).length || !orgId) return mit(p);
  return persons.filter((x) => x.org_id === orgId).sort(byName).flatMap(mit).slice(0, 8);
}
function AktAnruf({ akt }) {
  const { idx, persons } = useApp();
  const ref = useRef(null);
  useEffect(() => {
    const zu = (e) => { if (ref.current?.open && !ref.current.contains(e.target)) ref.current.open = false; };
    document.addEventListener('click', zu);
    return () => document.removeEventListener('click', zu);
  }, []);
  if (akt?.art !== 'anruf' || akt.erledigt_at) return null;
  const nummern = aktNummern(akt, idx, persons);
  if (!nummern.length) return null;
  const halt = (e) => e.stopPropagation();
  const link = ({ person, nummer }, inhalt, cls) => html`<a key=${person.id + nummer} class=${cls} href=${telHref(nummer)}
    data-person=${person.id} data-card=${akt.card_id || ''} data-akt=${akt.id} onKeyDown=${halt}
    onClick=${(e) => { e.stopPropagation(); if (ref.current) ref.current.open = false; }}
    title=${tr('{0} anrufen: {1}', { 0: person.name, 1: nummer })} aria-label=${tr('{0} anrufen', { 0: person.name })}>${inhalt}</a>`;
  if (nummern.length === 1) return link(nummern[0], html`<${Icon} n="phone" />`, 'icon-btn akt-call');
  return html`<details class="akt-call-menu" ref=${ref} onClick=${halt} onKeyDown=${halt}>
    <summary class="icon-btn akt-call" title=${tr('Anrufen')} aria-label=${tr('Anrufen')}><${Icon} n="phone" /></summary>
    <div class="akt-call-list">${nummern.map((x) => link(x, html`<span class="ell">${x.person.name}</span><span class="nr">${x.nummer}</span>`, 'akt-call-item'))}</div>
  </details>`;
}

function ContactActions({ phones = [], emails = [], website, personId }) {
  const kannSenden = useKannSenden();
  if (!phones.length && !emails.length && !website) return null;
  return html`<div class="contact-actions">
    ${phones.map((ph) => html`<span class="btn-group" key=${'t' + ph}>
      ${telHref(ph) ? html`<a class="btn" href=${telHref(ph)} data-person=${personId || ''}><${Icon} n="phone" />${ph}</a>`
    : html`<span class="btn static" title=${tr('Nicht wählbar, bitte die Nummer prüfen')}><${Icon} n="phone" />${ph}</span>`}
      ${waNumber(ph) && html`<a class="btn" href=${'https://wa.me/' + waNumber(ph)} target="_blank" rel="noopener" title=${tr('WhatsApp')} aria-label=${tr('WhatsApp')}><${Icon} n="chat" /></a>`}
    </span>`)}
    ${emails.map((m) => html`<a class="btn" key=${'m' + m} href=${kannSenden ? `#/mail/neu?an=${encodeURIComponent(m)}` : 'mailto:' + m}><${Icon} n="mail" />${m}</a>`)}
    ${website && html`<a class="btn" href=${safeUrl(website)} target="_blank" rel="noopener"><${Icon} n="link" />${website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>`}
  </div>`;
}

// ---------------------------------------------------------------------------
// Übersicht: was zu tun ist, worauf ich warte, letzte Meetings
// ---------------------------------------------------------------------------
// Kacheln der Übersicht mit eigener Farbe, je Gerät gespeichert wie das Farbschema.
// Der Farbpunkt im Kopf öffnet die Farbauswahl des Browsers, die Kachel färbt sich schon beim Ziehen.
const TILE_COLORS = { todo: 'var(--gold)', wiedervorlagen: '#d98b4f', team: '#7fa7c9', termine: '#6fb58f', meetings: '#b08fd6' };
const tileColors = () => { try { return JSON.parse(ls.get('crm-tiles') || '{}'); } catch { return {}; } };
// Farbwähler brauchen #rrggbb, Standardfarben dürfen auch CSS-Variablen des Farbschemas sein
const toHex = (c) => {
  const v = c.startsWith('var(') ? getComputedStyle(document.documentElement).getPropertyValue(c.slice(4, -1)).trim() : c;
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#bf9969';
};

function Tile({ id, title, cls = '', children }) {
  const [own, setOwn] = useState(() => tileColors()[id] || '');
  const color = own || TILE_COLORS[id];
  function pick(v) {
    setOwn(v);
    ls.set('crm-tiles', JSON.stringify({ ...tileColors(), [id]: v }));
  }
  // Der Griff links im Kopf verschiebt die Kachel (Übersicht, Ziehen per Maus oder Finger). Mit der Maus geht der ganze Kopf.
  return html`<section class=${'tile colored ' + cls} style=${`--tc:${color}`}>
    <h2><span class="tile-grip-h" title=${tr('Ziehen, um die Kachel zu verschieben')} aria-hidden="true">⠿</span>${title}<label class="tile-color" title=${tr('Farbe der Kachel ändern')}>
      <input type="color" value=${toHex(color)} onInput=${(e) => pick(e.target.value)} aria-label=${tr('Farbe der Kachel')} /></label></h2>
    ${children}
  </section>`;
}

// Wiedervorlagen (21_wiedervorlagen.sql): was fällig ist, aus allen Spalten außer „Erledigt“, was in den
// nächsten 7 Tagen kommt und was sonst noch auf Antwort wartet. Ersetzt „Warte auf Rückmeldung“.
// „Wieder in …“ setzt das Datum ab heute neu. Die Zahl des Fälligen steht auch am App-Symbol.
const FOLLOW_STEPS = [[3, tr('3 Tagen')], [7, tr('1 Woche')], [14, tr('2 Wochen')]];

// Meine offenen Karten: nicht archiviert und mir oder niemandem zugewiesen
const myOpen = (cards, me) => cards.filter((c) => !c.archived && (assigneesOf(c).length === 0 || assigneesOf(c).includes(me)));

// Gruppen der Kachel „Wiedervorlagen“. „Antwort da“ steht vorn und taucht in den anderen Gruppen nicht noch einmal auf.
// Seit 08.11.2026 nichts doppelt (Sebastians Wunsch): To-dos und Ongoing stehen nur unter „Zu erledigen“, auch mit Datum.
// Die Wiedervorlagen sind das Nachhaken aus den übrigen Spalten (Feedback, Zukünftig, eigene). dueAll zählt für die Zahl
// an „Übersicht“ und am App-Symbol trotzdem alles Fällige, auch To-dos.
const isWorkList = (kind) => kind === 'todo' || kind === 'doing';
// Seit 08.11.2026 mit Aktivitäten: Jeder Deal steht einmal da, sein nächster Schritt hängt an ihm (Sebastians Regel).
// Datum eines Deals ist seine früheste offene Aktivität. Ein eigenes Fälligkeitsdatum am Deal gibt es seit
// 13.11.2026 nicht mehr (34_faelligkeit_als_aktivitaet.sql). Aktivitäten ohne Deal stehen als eigene Zeile.
// Einträge sind { card, date } oder { akt, date }.
function followUpOf(open, idx) {
  const today = todayStr();
  const soon = addDays(today, 7);
  const kind = (c) => stageKind(idx.stage.get(c.stage_id));
  const dateOf = (c) => idx.nextAkt(c.id)?.faellig || null;
  const byDate = (a, b) => a.date.localeCompare(b.date) || (a.card ? byUpdatedDesc(a.card, b.card || a.card) : 0);
  const active = open.filter((c) => kind(c) !== 'done');
  const answered = active.filter((c) => idx.answerOf.has(c.id))
    .sort((a, b) => ts(idx.answerOf.get(b.id).sent_at) - ts(idx.answerOf.get(a.id).sent_at));
  const rest = active.filter((c) => !idx.answerOf.has(c.id));
  const follow = rest.filter((c) => !isWorkList(kind(c)));
  const entries = [...follow.map((c) => ({ card: c, date: dateOf(c) })),
    ...idx.aktOffen.filter((a) => !a.card_id && idx.aktMine(a)).map((a) => ({ akt: a, date: a.faellig }))];
  const due = entries.filter((e) => e.date && e.date <= today).sort(byDate);
  const next = entries.filter((e) => e.date && e.date > today && e.date <= soon).sort(byDate);
  const waiting = follow.filter((c) => kind(c) === 'waiting' && !(dateOf(c) && dateOf(c) <= soon))
    .sort((a, b) => (dateOf(a) || '9').localeCompare(dateOf(b) || '9') || ts(a.updated_at) - ts(b.updated_at));
  // Für die Zahl an „Übersicht“: alles Fällige, je Deal einmal, auch To-dos mit fälliger Aktivität
  const workDue = rest.filter((c) => isWorkList(kind(c)) && (dateOf(c) || '9') <= today);
  return { answered, due, next, waiting, dueAll: [...due, ...workDue], dateOf };
}

function FollowUpTile({ open }) {
  const { idx } = useApp();
  const [all, setAll] = useState(false);
  const { answered, due, next, waiting } = followUpOf(open, idx);
  const shownWaiting = all ? waiting : waiting.slice(0, 6);
  const head = [answered.length > 0 && html`<span class="count answer-count">${answered.length === 1 ? tr('1 Antwort') : tr('{n} Antworten', { n: answered.length })}</span>`,
    due.length > 0 && html`<span class="count">${due.length} ${tr('fällig')}</span>`];
  // Deal-Zeile oder eigene Zeile für eine Aktivität ohne Deal
  const row = (pre) => (e) => (e.card ? html`<${TodoRow} key=${pre + 'c' + e.card.id} card=${e.card} follow />`
    : html`<${AktRow} key=${pre + 'a' + e.akt.id} akt=${e.akt} />`);
  return html`<${Tile} id="wiedervorlagen" cls=${due.length || answered.length ? 'has-due' : ''}
      title=${html`${tr('Wiedervorlagen')} ${head}`}>
    ${answered.length > 0 && html`<div class="todo-group"><h3 class="group-answer">${tr('Antwort da')} <span class="count">${answered.length}</span></h3>
      <p class="group-hint">${tr('Hier hat der Kontakt geschrieben, seit du den Deal zuletzt geändert hast.')}</p>
      ${answered.map((c) => html`<${TodoRow} key=${'a' + c.id} card=${c} follow answer=${idx.answerOf.get(c.id)} />`)}</div>`}
    ${due.length > 0 && html`<div class="todo-group"><h3 class="group-late">${tr('Fällig')} <span class="count">${due.length}</span></h3>
      <p class="group-hint">${tr('Wiedervorlagen, die heute oder schon früher dran waren.')}</p>
      ${due.map(row('f'))}</div>`}
    ${next.length > 0 && html`<div class="todo-group"><h3 class="group-normal">${tr('Nächste 7 Tage')} <span class="count">${next.length}</span></h3>
      <p class="group-hint">${tr('Diese Wiedervorlagen kommen in der nächsten Woche.')}</p>
      ${next.map(row('n'))}</div>`}
    ${waiting.length > 0 && html`<div class="todo-group"><h3 class="group-normal">${tr('Wartet auf Antwort')} <span class="count">${waiting.length}</span></h3>
      <p class="group-hint">${tr('Deals in „Feedback von Anderen“, für die in den nächsten sieben Tagen keine Wiedervorlage ansteht.')}</p>
      ${shownWaiting.map((c) => html`<${TodoRow} key=${'w' + c.id} card=${c} waiting />`)}
      ${waiting.length > 6 && html`<button class="btn link sm" onClick=${() => setAll(!all)}>${all ? tr('Weniger anzeigen') : tr('Alle {n} anzeigen', { n: waiting.length })}</button>`}</div>`}
    ${!answered.length && !due.length && !next.length && !waiting.length && html`<p class="muted small">${tr('Nichts zum Nachhaken. Leg im Deal oder beim Kontakt eine Aktivität an oder schieb einen Deal nach „Feedback von Anderen“, dann kommt er hier rechtzeitig wieder hoch.')}</p>`}
  <//>`;
}

// Aktivität ohne Deal (am Kontakt oder an der Firma) als eigene Zeile in den Wiedervorlagen
function AktRow({ akt }) {
  const { idx, actions } = useApp();
  const p = idx.person.get(akt.person_id);
  const o = idx.org.get(akt.org_id) || idx.org.get(p?.org_id);
  const href = p ? `#/kontakt/${p.id}` : o ? `#/firma/${o.id}` : null;
  const di = dueInfo(akt.faellig);
  const meta = [AKT[akt.art]?.label, p?.name, o?.name].filter(Boolean).join(' · ');
  const later = (e, days) => { e.stopPropagation(); actions.aktAendern(akt, { faellig: addDays(todayStr(), days) }); };
  return html`<div class="todo akt-todo" role="link" tabindex="0" onClick=${() => href && go(href)}
      onKeyDown=${(e) => { if (e.key === 'Enter' && href) go(href); }}>
    <button class="check" type="button" onClick=${(e) => { e.stopPropagation(); actions.aktErledigt(akt); }}
      aria-label=${tr('Aktivität erledigt')} title=${tr('Aktivität erledigt')}><${Icon} n="check" /></button>
    <div class="todo-main">
      <div class="todo-title"><span class="akt-ico"><${Icon} n=${AKT[akt.art]?.icon || 'bell'} /></span>${aktName(akt)}</div>
      <div class="todo-meta"><span>${meta}</span>${di && html`<span class="badges"><span class=${'due ' + di.cls}>${di.label}${aktZeit(akt) ? ` ${aktZeit(akt)}` : ''}</span></span>`}</div>
      <div class="todo-later" role="group" aria-label=${tr('Verschieben')}><span>${tr('Wieder in')}</span>
        ${FOLLOW_STEPS.map(([d, l]) => html`<button type="button" key=${d} onClick=${(e) => later(e, d)}>${l}</button>`)}</div>
    </div>
    <${AktAnruf} akt=${akt} />
  </div>`;
}

// Team: was andere seit meinem letzten Blick geändert haben, und was bei anderen liegt
function TeamTile() {
  const { cards, idx, me, users } = useApp();
  if (users.length < 2) return null;
  const open = cards.filter((c) => !c.archived);
  const fresh = open.filter((c) => idx.isNew(c)).sort(byUpdatedDesc);
  const elsewhere = open.filter((c) => assigneesOf(c).length > 0 && !assigneesOf(c).includes(me)
    && stageKind(idx.stage.get(c.stage_id)) !== 'done').sort(byUpdatedDesc);
  return html`<${Tile} id="team" title=${tr('Team')}>
    <div class="todo-group"><h3 class="group-normal">${tr('Neu seit deinem letzten Blick')} <span class="count">${fresh.length}</span></h3>
      <p class="group-hint">${tr('Deals, an denen jemand anderes etwas geändert hat, seit du sie zuletzt geöffnet hast.')}</p>
      ${fresh.slice(0, 8).map((c) => html`<${TodoRow} key=${'n' + c.id} card=${c} />`)}
      ${fresh.length === 0 && html`<p class="muted small">${tr('Keine Änderungen von anderen.')}</p>`}</div>
    <div class="todo-group"><h3 class="group-normal">${tr('Liegt bei anderen')} <span class="count">${elsewhere.length}</span></h3>
      <p class="group-hint">${tr('Offene Deals, für die nur andere zuständig sind.')}</p>
      ${elsewhere.slice(0, 8).map((c) => html`<${TodoRow} key=${'a' + c.id} card=${c} waiting />`)}
      ${elsewhere.length === 0 && html`<p class="muted small">${tr('Gerade liegt nichts bei anderen.')}</p>`}</div>
  <//>`;
}

function Overview() {
  const { projects, cards, meetings, idx, me, users, isMobile, einstellungen, actions } = useApp();
  const [showAll, setShowAll] = useState({});
  const kind = (c) => stageKind(idx.stage.get(c.stage_id));
  // Was nur anderen zugewiesen ist, steht nicht auf meiner Liste, sondern unter „Team“
  const open = myOpen(cards, me);
  const todo = open.filter((c) => kind(c) === 'todo' || kind(c) === 'doing');

  // Eine Gruppe je Pipeline, in der Reihenfolge der Pipelines (Spalte sort). Darin wie auf dem Board (dealOrder):
  // Fälliges oben, dann Dringlichkeit, dann das Datum der nächsten Aktivität
  const order = dealOrder(idx);
  const sections = projects.map((p) => [p, todo.filter((c) => c.project_id === p.id).sort(order)])
    .filter(([, list]) => list.length > 0);
  const recent = [...meetings].sort(byHeldDesc).slice(0, 6);
  const today = new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });

  // Kacheln anordnen (Wunsch 08.11.2026): Reihenfolge und Spalte je Person, auf allen Geräten gleich
  const [arrange, setArrange] = useState(false);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const lay = tileLayout(einstellungen.kacheln);
  const avail = (id) => id !== 'team' || users.length > 1;
  const f = followUpOf(open, idx);
  let reihe = lay.reihe.filter(avail);
  // Ohne eigene Anordnung rückt am Handy wie bisher die Wiedervorlagen nach oben, sobald dort etwas ansteht
  if (isMobile && !lay.eigen && !arrange && (f.due.length || f.answered.length)) reihe = ['wiedervorlagen', ...reihe.filter((x) => x !== 'wiedervorlagen')];
  // Für pdDrop: Reihenfolge, wie sie gerade zu sehen ist, sonst landet eine Kachel am Handy an der falschen Stelle
  if (isMobile && !lay.eigen) lay.reihe = [...reihe, ...lay.reihe.filter((x) => !reihe.includes(x))];
  const isLeft = (id) => lay.breit.includes(id);
  const left = reihe.filter(isLeft);
  const right = reihe.filter((x) => !isLeft(x));
  const save = (next) => actions.saveEinstellungen({ kacheln: next }).catch(() => {});
  // Nach oben oder unten innerhalb der eigenen Spalte, am Handy in der einen Reihe
  const colOf = (id) => (isMobile ? reihe : isLeft(id) ? left : right);
  function move(id, dir) {
    const col = colOf(id);
    const other = col[col.indexOf(id) + dir];
    if (!other) return;
    const r = [...lay.reihe];
    const a = r.indexOf(id);
    const b = r.indexOf(other);
    [r[a], r[b]] = [r[b], r[a]];
    save({ reihe: r, breit: lay.breit });
  }
  const side = (id) => save({ reihe: lay.reihe, breit: isLeft(id) ? lay.breit.filter((x) => x !== id) : [...lay.breit, id] });
  // Ziehen am Rechner: vor der Ziel-Kachel einfügen, ohne Ziel ans Ende der Spalte
  function dropOn(target, toLeft) {
    const id = drag;
    setDrag(null);
    setOver(null);
    if (!id || id === target) return;
    const r = lay.reihe.filter((x) => x !== id);
    r.splice(target ? r.indexOf(target) : r.length, 0, id);
    save({ reihe: r, breit: toLeft ? [...new Set([...lay.breit, id])] : lay.breit.filter((x) => x !== id) });
  }
  const dragProps = (target, toLeft) => (isMobile ? {} : {
    onDragOver: (e) => { if (drag) { e.preventDefault(); if (over !== (target || (toLeft ? ':links' : ':rechts'))) setOver(target || (toLeft ? ':links' : ':rechts')); } },
    onDrop: (e) => { e.preventDefault(); e.stopPropagation(); dropOn(target, toLeft); },
  });
  const ghost = (id) => {
    const col = colOf(id);
    const i = col.indexOf(id);
    return html`<div key=${id} class=${'tile-ghost' + (drag === id ? ' dragging' : '') + (over === id && drag !== id ? ' over' : '')}
        style=${`--tc:${tileColors()[id] || TILE_COLORS[id]}`} draggable=${!isMobile}
        onDragStart=${(e) => { setDrag(id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); }}
        onDragEnd=${() => { setDrag(null); setOver(null); }} ...${dragProps(id, isLeft(id))}>
      ${!isMobile && html`<span class="tile-grip" aria-hidden="true">⠿</span>`}
      <span class="tile-ghost-name">${TILE_NAMES[id]}</span>
      <span class="tile-moves">
        <button type="button" class="icon-btn sm" disabled=${i <= 0} onClick=${() => move(id, -1)} title=${tr('Nach oben')} aria-label=${tr('{0} nach oben', { 0: TILE_NAMES[id] })}>↑</button>
        <button type="button" class="icon-btn sm" disabled=${i >= col.length - 1} onClick=${() => move(id, 1)} title=${tr('Nach unten')} aria-label=${tr('{0} nach unten', { 0: TILE_NAMES[id] })}>↓</button>
        ${!isMobile && html`<button type="button" class="icon-btn sm" onClick=${() => side(id)}
          title=${isLeft(id) ? tr('In die rechte Spalte') : tr('In die linke Spalte')} aria-label=${`${TILE_NAMES[id]} ${isLeft(id) ? tr('in die rechte Spalte') : tr('in die linke Spalte')}`}>${isLeft(id) ? '→' : '←'}</button>`}
      </span>
    </div>`;
  };
  const dropEnd = (toLeft) => html`<div class=${'tile-drop' + (over === (toLeft ? ':links' : ':rechts') ? ' over' : '')} ...${dragProps(null, toLeft)}>
    ${drag ? tr('Hier ablegen') : (toLeft ? left : right).length ? '' : tr('Leere Spalte, Kachel hierher ziehen')}</div>`;

  const tiles = {
    todo: () => html`<${Tile} id="todo" cls="tile-main" title=${html`${tr('Übersicht Deals')} <span class="count">${todo.length}</span>`}>
        ${todo.length > 0 && html`<p class="group-hint tile-hint">${tr('Deals aus To-Dos und Ongoing, die dir oder niemandem zugewiesen sind. Was heute dran ist, steht oben, danach geht es nach Dringlichkeit.')}</p>`}
        ${sections.map(([p, list]) => {
    // Hoch und Mittel immer ganz, vom Rest bis mindestens 8 Zeilen, alles Weitere nach „Alle anzeigen“.
    // Was heute fällig oder überfällig ist, steht nie hinter „Alle anzeigen“, es kommt ja nicht mehr doppelt
    // bei den Wiedervorlagen vor.
    const limit = Math.max(8, list.filter((c) => prioRank(c) < 2).length);
    const dueNow = (c) => (idx.nextAkt(c.id)?.faellig || '9') <= todayStr();
    const collapsed = list.filter((c, i) => i < limit || dueNow(c));
    const shown = showAll[p.id] ? list : collapsed;
    return html`<div class="todo-group" key=${p.id} style=${pcs(p)}>
            <h3 class="group-project">${p.name} <span class="count">${list.length}</span></h3>
            ${shown.map((c) => html`<${TodoRow} key=${c.id} card=${c} noProject />`)}
            ${list.length > collapsed.length ? html`<button class="btn link sm" onClick=${() => setShowAll({ ...showAll, [p.id]: !showAll[p.id] })}>
              ${showAll[p.id] ? tr('Weniger anzeigen') : tr('Alle {n} anzeigen', { n: list.length })}</button>` : null}
          </div>`;
  })}
        ${todo.length === 0 && html`<p class="muted small">${tr('Nichts offen. Neue Deals in der Suche (Strg+K) eintippen und „als Deal anlegen“ wählen.')}</p>`}
      <//>`,
    wiedervorlagen: () => html`<${FollowUpTile} open=${open} />`,
    team: () => html`<${TeamTile} />`,
    termine: () => html`<${TodayEvents} />`,
    meetings: () => html`<${Tile} id="meetings" title=${tr('Letzte Meetings')}>
          ${recent.map((m) => {
    const pr = idx.project.get(m.project_id);
    return html`<a key=${m.id} class="mini-card" href=${`#/meeting/${m.id}`} style=${pcs(pr)}>
              <span class="mini-title">${m.title}</span>
              <span class="mini-meta"><span class="dot"></span>${shortDate(m.held_at)}${pr ? ` · ${pr.name}` : ''}</span>
            </a>`;
  })}
          ${recent.length === 0 && html`<p class="muted small">${tr('Noch keine Meetings.')}</p>`}
          <a class="btn link sm" href="#/meetings">${tr('Alle Meetings')}</a>
        <//>`,
  };
  // Direkt ziehen (Wunsch 08.11.2026): ohne „Anordnen“ eine Kachel am Kopf packen und woanders ablegen.
  // Pointer-Ereignisse statt HTML-Drag, damit es auch am Handy geht: dort am Griff ⠿, mit der Maus am ganzen Kopf.
  // Die gezogene Kachel folgt dem Zeiger, ein Strich zeigt, wo sie landet. Am Rand scrollt die Seite mit.
  const [pd, setPd] = useState(null);
  const pdRef = useRef(null);
  function pdOver(x, y, self) {
    const els = document.elementsFromPoint(x, y);
    const slotEl = els.map((el) => el.closest?.('.tile-slot')).find((s) => s && s !== self);
    if (slotEl) {
      const r = slotEl.getBoundingClientRect();
      return { id: slotEl.dataset.id, after: y > r.top + r.height / 2 };
    }
    const col = els.map((el) => el.closest?.('[data-col]')).find(Boolean);
    return col ? { col: col.dataset.col } : null;
  }
  function pdDrop(id, to) {
    if (!to || to.id === id) return;
    const r = lay.reihe.filter((x) => x !== id);
    let toLeft;
    if (to.id) {
      r.splice(r.indexOf(to.id) + (to.after ? 1 : 0), 0, id);
      toLeft = isLeft(to.id);
    } else {
      toLeft = to.col === 'links';
      const inCol = r.filter((x) => avail(x) && isLeft(x) === toLeft);
      const last = inCol[inCol.length - 1];
      r.splice(last ? r.indexOf(last) + 1 : r.length, 0, id);
    }
    const breit = isMobile ? lay.breit : toLeft ? [...new Set([...lay.breit, id])] : lay.breit.filter((x) => x !== id);
    save({ reihe: r, breit });
  }
  const slotProps = (id) => ({
    'data-id': id,
    onPointerDown: (e) => {
      if (e.button !== 0 || !e.target.closest('.tile > h2') || e.target.closest('input, button, a, label')) return;
      if (e.pointerType !== 'mouse' && !e.target.closest('.tile-grip-h')) return;
      pdRef.current = { id, x: e.clientX, y: e.clientY, sy: scrollY, pid: e.pointerId, el: e.currentTarget, moved: false, to: null };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ohne Capture geht es trotzdem, solange der Zeiger auf der Kachel bleibt */ }
    },
    onPointerMove: (e) => {
      const s = pdRef.current;
      if (!s || e.pointerId !== s.pid) return;
      if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) return;
      e.preventDefault();
      if (e.clientY < 70) scrollBy(0, -14);
      else if (e.clientY > innerHeight - 70) scrollBy(0, 14);
      s.el.style.transform = `translate(${e.clientX - s.x}px, ${e.clientY - s.y + scrollY - s.sy}px)`;
      s.to = pdOver(e.clientX, e.clientY, s.el);
      const key = s.to ? (s.to.id ? `${s.to.id}:${s.to.after}` : `:${s.to.col}`) : '';
      if (!s.moved || key !== s.key) { s.moved = true; s.key = key; setPd({ id, to: s.to }); }
    },
    onPointerUp: (e) => {
      const s = pdRef.current;
      if (!s || e.pointerId !== s.pid) return;
      pdRef.current = null;
      s.el.style.transform = '';
      if (s.moved) { pdDrop(s.id, s.to); setPd(null); }
    },
    onPointerCancel: () => {
      const s = pdRef.current;
      pdRef.current = null;
      if (s) s.el.style.transform = '';
      setPd(null);
    },
  });
  const slot = (id) => html`<div key=${id} ...${slotProps(id)}
      class=${'tile-slot' + (pd?.id === id ? ' lifting' : '') + (pd?.to?.id === id ? (pd.to.after ? ' over-after' : ' over-before') : '')}>${tiles[id]()}</div>`;
  // Beim Ziehen zeigt sich auch eine leere Spalte, damit man hineinziehen kann
  const colBox = (list, name) => html`<div class=${'tile-col' + (pd?.to?.col === name ? ' over-end' : '')} data-col=${name}>
    ${list.map(slot)}${pd && html`<div class="tile-drop-end">${list.length ? '' : tr('Hierher ziehen')}</div>`}</div>`;

  // Begrüßung und vier Zahlen über den Kacheln (v88, Entwurf vom 06.12.2026). Die Kacheln darunter bleiben, wie sie sind.
  const stunde = new Date().getHours();
  const gruss = stunde < 11 ? tr('Guten Morgen') : stunde < 18 ? tr('Guten Tag') : tr('Guten Abend');
  const vorname = String(idx.userName.get(me) || '').split(/\s+/)[0];
  const heute = todayStr();
  const datumVon = (x) => (x.card || x.akt ? x.date : f.dateOf(x));
  const ueberfaellig = f.dueAll.filter((x) => (datumVon(x) || heute) < heute).length;
  const wertListe = cards.filter((c) => !c.archived && idx.verkaufOf.get(c.id)?.status === 'offen' && idx.verkaufOf.get(c.id)?.wert != null);
  const wertSumme = wertListe.reduce((n, c) => n + Number(idx.verkaufOf.get(c.id).wert || 0), 0);
  const termineHeute = idx.events.filter((e) => eventDay(e) === heute);
  const naechster = termineHeute.filter((e) => !e.all_day && new Date(e.start_at) > new Date()).sort((a, b) => a.start_at.localeCompare(b.start_at))[0];
  const letzteAntwort = f.answered[0] && idx.answerOf.get(f.answered[0].id);
  const stats = [
    { k: tr('Heute dran'), v: f.dueAll.length, s: ueberfaellig ? tr('davon {n} überfällig', { n: ueberfaellig }) : f.dueAll.length ? tr('nichts überfällig') : tr('alles erledigt'), acc: f.dueAll.length > 0 },
    { k: tr('Antworten da'), v: f.answered.length, s: letzteAntwort ? tr('zuletzt von {0}', { 0: letzteAntwort.from_name || letzteAntwort.from_email }) : tr('keine offenen') },
    { k: tr('Offener Wert'), v: eurKurz(wertSumme), s: wertListe.length === 1 ? tr('in 1 Deal') : tr('in {n} Deals', { n: wertListe.length }), href: '#/sales' },
    { k: tr('Termine heute'), v: termineHeute.length, href: '#/kalender',
      s: naechster ? tr('nächster um {0}', { 0: hm(naechster.start_at) }) : termineHeute.length ? tr('alle vorbei') : idx.events.length ? tr('heute frei') : tr('kein Kalender verbunden') },
  ];
  const stat = (x) => html`<${x.href ? 'a' : 'div'} key=${x.k} class="stat" href=${x.href}>
    <span class="stat-k">${x.k}</span><span class=${'stat-v' + (x.acc ? ' acc' : '')}>${x.v}</span><span class="stat-s">${x.s}</span><//>`;

  return html`<div class="page overview">
    <div class="page-head"><h1 class="hallo">${vorname ? tr('{0}, {1}', { 0: gruss, 1: vorname }) : gruss}</h1><span class="muted"><span class="datum-lang">${today}</span><span class="datum-kurz">${new Date().toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })}</span></span>
      <div class="page-action">${arrange ? html`
        ${lay.eigen && html`<button type="button" class="btn sm ghost" onClick=${() => save(null)} title=${tr('Kacheln wieder wie am Anfang anordnen')}>${tr('Standard')}</button>`}
        <button type="button" class="btn sm primary" onClick=${() => setArrange(false)}>${tr('Fertig')}</button>`
    : html`<button type="button" class="btn sm ghost" onClick=${() => setArrange(true)} title=${tr('Kacheln verschieben und anders anordnen')}>
        <${Icon} n="board" />${tr('Anordnen')}</button>`}</div>
    </div>
    ${!arrange && html`<div class="stats">${stats.map(stat)}</div>`}
    ${arrange && html`<p class="muted small arrange-hint">${isMobile
    ? tr('Mit den Pfeilen nach oben oder unten verschieben.')
    : tr('Kacheln ziehen oder mit den Pfeilen verschieben, ← und → wechseln die Spalte.')} ${tr('Die Anordnung gilt auf allen deinen Geräten. Ohne „Anordnen“ geht es auch direkt: Kachel am Griff ⠿ links im Kopf packen und ziehen.')}</p>`}
    ${arrange
    ? (isMobile ? html`<div class="tiles arranging">${reihe.map(ghost)}</div>`
      : html`<div class="tiles arranging">
          <div class="tile-col">${left.map(ghost)}${dropEnd(true)}</div>
          <div class="tile-col">${right.map(ghost)}${dropEnd(false)}</div>
        </div>`)
    : isMobile ? html`<div class=${'tiles' + (pd ? ' dragging' : '')}>${reihe.map(slot)}</div>`
      : html`<div class=${'tiles' + (pd ? ' dragging' : '') + (!pd && (!left.length || !right.length) ? ' one' : '')}>
          ${(left.length > 0 || pd) && colBox(left, 'links')}
          ${(right.length > 0 || pd) && colBox(right, 'rechts')}
        </div>`}
  </div>`;
}

// Kacheln der Übersicht: Reihenfolge (reihe) und welche in der breiten linken Spalte stehen (breit).
// Gespeichert in nutzer_einstellungen.werte.kacheln. Neue Kacheln hängen sich hinten an, unbekannte fallen weg.
const TILE_IDS = ['todo', 'wiedervorlagen', 'team', 'termine', 'meetings'];
const TILE_NAMES = { todo: tr('Übersicht Deals'), wiedervorlagen: tr('Wiedervorlagen'), team: tr('Team'), termine: tr('Termine heute und morgen'), meetings: tr('Letzte Meetings') };
function tileLayout(k) {
  const saved = (k?.reihe || []).filter((id) => TILE_IDS.includes(id));
  return {
    reihe: [...saved, ...TILE_IDS.filter((id) => !saved.includes(id))],
    breit: (k?.breit || ['todo']).filter((id) => TILE_IDS.includes(id)),
    eigen: !!k,
  };
}

function TodoRow({ card, waiting, follow, noProject, answer }) {
  const { idx, stages, actions } = useApp();
  const [done, setDone] = useState(false);
  const pr = idx.project.get(card.project_id);
  const person = idx.person.get(card.person_id);
  const meta = answer
    ? [noProject ? '' : pr?.name, tr('{0} hat {1} geschrieben', { 0: answer.from_name || answer.from_email, 1: relDate(answer.sent_at).replace(/^\d/, tr('am $&')) })].filter(Boolean).join(' · ')
    : [noProject ? '' : pr?.name, follow ? stageLabel(idx.stage.get(card.stage_id)?.name) : '', person?.name,
      waiting ? tr('seit {0}', { 0: relDate(card.updated_at).replace(/^vor /, '') }) : ''].filter(Boolean).join(' · ');
  // Wiedervorlage ab heute neu setzen, z. B. nach dem Nachhaken. Seit 08.11.2026 als Aktivität am Deal.
  async function later(e, days) {
    e.stopPropagation();
    const due = await actions.wiederVorlegen(card, days);
    actions.notify(tr('„{title}“ kommt {1} wieder.', { title: card.title, 1: dueInfo(due)?.label || tr('später') }));
  }
  // In den Wiedervorlagen hakt der Kreis die nächste Aktivität ab, sonst (und in „Zu erledigen“) den Deal
  const akt = follow ? idx.nextAkt(card.id) : null;
  // Ist der nächste Schritt ein Anruf, wählt das Telefon rechts direkt (v95)
  const naechste = idx.nextAkt(card.id);

  async function complete(e) {
    e.stopPropagation();
    if (akt) { actions.aktErledigt(akt); return; }
    const doneStage = stages.find((s) => s.project_id === card.project_id && s.is_done);
    if (!doneStage) return;
    const before = card.stage_id;
    setDone(true);
    await new Promise((r) => setTimeout(r, 350));
    await actions.patch('cards', card.id, { stage_id: doneStage.id });
    actions.notify(tr('„{title}“ erledigt', { title: card.title }), () => actions.patch('cards', card.id, { stage_id: before }));
  }
  return html`<div class=${'todo' + (done ? ' done' : '')} role="link" tabindex="0"
      onClick=${() => go(`#/karte/${card.id}`)} onKeyDown=${(e) => { if (e.key === 'Enter') go(`#/karte/${card.id}`); }}
      style=${pcs(pr)}>
    <button class="check" type="button" onClick=${complete} aria-label=${akt ? tr('{0} erledigt', { 0: aktName(akt) }) : tr('Als erledigt markieren')}
      title=${akt ? tr('{0} erledigt, der Deal bleibt', { 0: aktName(akt) }) : tr('Erledigt')}><${Icon} n="check" /></button>
    <div class="todo-main">
      <div class="todo-title">${card.title}</div>
      <div class="todo-meta"><span class="dot"></span><span>${meta}</span><${CardBadges} card=${card} noAnswer=${!!answer} /><${TeamMarks} card=${card} /></div>
      ${answer && html`<div class="todo-answer" title=${answer.subject || ''}>${tr('„{0}“', { 0: answer.subject || tr('ohne Betreff') })}</div>`}
      ${follow && html`<div class="todo-later" role="group" aria-label=${tr('Wieder vorlegen')}>
        <span>${tr('Wieder in')}</span>
        ${FOLLOW_STEPS.map(([d, l]) => html`<button type="button" key=${d} onClick=${(e) => later(e, d)}>${l}</button>`)}
      </div>`}
    </div>
    <${AktAnruf} akt=${naechste} />
  </div>`;
}

// ---------------------------------------------------------------------------
// Training (privat, 60_fitness.sql, in v101 noch „Fitness“): grob nach der Einheit eintragen, Körpergewicht wöchentlich.
// Nur der eigene Login sieht die Zeilen (owner = my_email()), getrennt von den Geschäftsdaten.
// ---------------------------------------------------------------------------
// Gespeichert wird immer der deutsche Schlüssel, übersetzt nur die Anzeige. Sonst passen Einträge nach einem Sprachwechsel nicht mehr zusammen.
const FIT_ARTEN = [['Oberkörper', tr('Oberkörper')], ['Unterkörper', tr('Unterkörper')], ['Ganzkörper', tr('Ganzkörper')],
  ['Zuhause', tr('Zuhause')], ['Sonstiges', tr('Sonstiges')]];
const FIT_GEFUEHL = [['gut', tr('Gut')], ['mittel', tr('Mittel')], ['platt', tr('Platt')]];
const fitArt = (a) => (FIT_ARTEN.find(([k]) => k === a) || [])[1] || a;
const fitLeer = () => ({ name: '', gewicht: '', wdh: '' });
const fitText = (v) => String(v ?? '').trim();
// „80“, „82,5“ und „80 kg“ sind gültig, alles andere ergibt null
const fitKg = (v) => {
  const m = fitText(v).match(/^(\d+(?:[.,]\d+)?)\s*(?:kg)?$/i);
  return m ? Number(m[1].replace(',', '.')) : null;
};
const fitZahl = (n) => (n == null ? '–' : n.toLocaleString(locale(), { maximumFractionDigits: 1 }));
const fitDatum = (d) => new Date(d + 'T12:00:00').toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
const fitTag = (d) => new Date(d + 'T12:00:00').toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
// Montag der Woche als Text, damit man Einheiten je Woche zählen kann
function fitWoche(d) {
  const t = new Date(d + 'T12:00:00');
  t.setDate(t.getDate() - ((t.getDay() + 6) % 7));
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

// Kleine Linie ohne Achsen für den Verlauf
function FitLinie({ werte }) {
  if (werte.length < 2) return null;
  const min = Math.min(...werte), max = Math.max(...werte);
  const span = max - min || 1;
  const pts = werte.map((v, i) => `${(i / (werte.length - 1)) * 100},${28 - ((v - min) / span) * 24}`).join(' ');
  return html`<svg class="fit-linie" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
    <polyline points=${pts} fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round" /></svg>`;
}

function FitnessPage() {
  const [einheiten, setEinheiten] = useState(null);
  const [koerper, setKoerper] = useState([]);
  const [fehler, setFehler] = useState('');
  const [busy, setBusy] = useState(false);
  const [offen, setOffen] = useState(false);
  // Leeres Datum heißt „heute“. So bleibt kein altes Datum stehen, wenn die Seite tagelang offen ist.
  const [datum, setDatum] = useState('');
  const [art, setArt] = useState('');
  const [uebungen, setUebungen] = useState([fitLeer()]);
  const [gefuehl, setGefuehl] = useState('');
  const [notiz, setNotiz] = useState('');
  const [kgDatum, setKgDatum] = useState('');
  const [kg, setKg] = useState('');
  const [kgFehler, setKgFehler] = useState('');
  const heute = todayStr();

  async function laden() {
    try {
      const [e, k] = await Promise.all([db.list('fitness_einheiten'), db.list('fitness_koerper')]);
      setEinheiten(e.sort((a, b) => b.datum.localeCompare(a.datum) || b.id - a.id));
      setKoerper(k.sort((a, b) => a.datum.localeCompare(b.datum)));
    } catch (err) {
      setFehler(friendly(err));
      setEinheiten([]);
    }
  }
  useEffect(() => { laden(); }, []);

  const liste = einheiten || [];
  // Übungen der letzten Einheit derselben Art vorschlagen, dann muss man meist nur das Gewicht anpassen
  function artWaehlen(a) {
    setArt(a);
    const leer = uebungen.every((u) => !fitText(u.name) && !fitText(u.gewicht) && !fitText(u.wdh));
    const letzte = liste.find((e) => e.art === a && (e.uebungen || []).length);
    if (leer && letzte) {
      setUebungen(letzte.uebungen.map((u) => ({
        name: u.name || '', gewicht: u.gewicht == null ? '' : u.gewicht.toLocaleString(locale(), { useGrouping: false }), wdh: u.wdh || '',
      })));
    }
  }
  const setU = (i, feld, v) => setUebungen((l) => l.map((u, j) => (j === i ? { ...u, [feld]: v } : u)));
  const alleNamen = useMemo(() => [...new Set(liste.flatMap((e) => (e.uebungen || []).map((u) => u.name)).filter(Boolean))].sort(), [einheiten]);

  function zuruecksetzen() {
    setDatum(''); setArt(''); setUebungen([fitLeer()]); setGefuehl(''); setNotiz(''); setOffen(false); setFehler('');
  }
  async function speichern(ev) {
    ev.preventDefault();
    if (!art) { setFehler(tr('Bitte wähle, was du trainiert hast.')); return; }
    // Ganz leere Zeilen fallen weg. Bei halb ausgefüllten nachfragen, statt etwas still zu verwerfen.
    const voll = uebungen.filter((u) => fitText(u.name) || fitText(u.gewicht) || fitText(u.wdh));
    if (voll.some((u) => !fitText(u.name))) { setFehler(tr('Bei einer Übung fehlt der Name.')); return; }
    const falsch = voll.find((u) => fitText(u.gewicht) && fitKg(u.gewicht) == null);
    if (falsch) { setFehler(tr('Das Gewicht bei „{0}“ bitte als Zahl eintragen, zum Beispiel 82,5.', { 0: fitText(falsch.name) })); return; }
    setBusy(true); setFehler('');
    try {
      const row = {
        datum: datum || todayStr(), art, gefuehl: gefuehl || null, notiz: notiz.trim() || null,
        uebungen: voll.map((u) => ({ name: fitText(u.name), gewicht: fitKg(u.gewicht), wdh: fitText(u.wdh) })),
      };
      const neu = await db.insert('fitness_einheiten', row);
      setEinheiten((l) => [neu, ...(l || [])].sort((a, b) => b.datum.localeCompare(a.datum) || b.id - a.id));
      zuruecksetzen();
    } catch (err) { setFehler(friendly(err)); }
    setBusy(false);
  }
  async function loeschen(e) {
    if (!confirm(tr('Diese Einheit vom {0} löschen?', { 0: fitDatum(e.datum) }))) return;
    try {
      await db.remove('fitness_einheiten', e.id);
      setEinheiten((l) => l.filter((x) => x.id !== e.id));
    } catch (err) { setFehler(friendly(err)); }
  }
  async function gewichtSpeichern(ev) {
    ev.preventDefault();
    const n = fitKg(kg);
    if (n == null || n < 30 || n > 250) { setKgFehler(tr('Bitte ein Gewicht in kg eintragen.')); return; }
    setKgFehler('');
    try {
      const r = await db.upsert('fitness_koerper', { datum: kgDatum || todayStr(), gewicht: n }, 'owner,datum');
      setKoerper((l) => [...l.filter((x) => x.datum !== r.datum), r].sort((a, b) => a.datum.localeCompare(b.datum)));
      setKg(''); setKgDatum('');
    } catch (err) { setKgFehler(friendly(err)); }
  }

  // Kennzahlen
  const dieseWoche = liste.filter((e) => fitWoche(e.datum) === fitWoche(heute)).length;
  const vor28 = addDays(heute, -27);
  const in4Wochen = liste.filter((e) => e.datum >= vor28).length;
  const kgWerte = koerper.filter((k) => k.gewicht != null);
  // Vergleich mit der letzten Messung, die mindestens vier Wochen vor der neuesten liegt. Das Datum steht dabei.
  const kgLetzte = kgWerte[kgWerte.length - 1];
  const kgJetzt = kgLetzte ? Number(kgLetzte.gewicht) : null;
  const kgFrueher = kgLetzte && kgWerte.filter((k) => k.datum <= addDays(kgLetzte.datum, -28)).pop();
  const kgDiff = kgFrueher ? kgJetzt - Number(kgFrueher.gewicht) : null;

  // Fortschritt je Übung: höchstes Gewicht je Einheit, älteste zuerst
  const fortschritt = useMemo(() => {
    const m = new Map();
    for (const e of [...liste].reverse()) {
      for (const u of e.uebungen || []) {
        if (!u.name || u.gewicht == null) continue;
        const l = m.get(u.name) || [];
        const last = l[l.length - 1];
        if (last && last.datum === e.datum) last.kg = Math.max(last.kg, u.gewicht);
        else l.push({ datum: e.datum, kg: u.gewicht });
        m.set(u.name, l);
      }
    }
    return [...m.entries()].map(([name, l]) => ({ name, l, letzte: l[l.length - 1].datum }))
      .sort((a, b) => b.l.length - a.l.length || b.letzte.localeCompare(a.letzte)).slice(0, 8);
  }, [einheiten]);

  if (!einheiten) return html`<div class="page"><${PageHead} title=${tr('Training')} /><p class="muted">${tr('Lädt …')}</p></div>`;

  return html`<div class="page fitness-page">
    <${PageHead} title=${tr('Training')} action=${!offen && html`<button type="button" class="btn primary" onClick=${() => setOffen(true)}>
      <${Icon} n="plus" /> ${tr('Training eintragen')}</button>`} />
    <p class="muted small fit-privat"><${Icon} n="lock" /> ${tr('Nur für dich sichtbar.')}</p>
    ${fehler && !offen && html`<p class="form-error fit-fehler" role="alert">${fehler}</p>`}

    <div class="sales-kpis fit-kpis">
      <div class="kpi"><span class="kpi-label">${tr('Diese Woche')}</span><b class="kpi-num">${dieseWoche}</b>
        <span class="kpi-sub">${dieseWoche === 1 ? tr('Einheit') : tr('Einheiten')}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Letzte 4 Wochen')}</span><b class="kpi-num">${fitZahl(in4Wochen / 4)}</b>
        <span class="kpi-sub">${tr('Einheiten pro Woche')}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Gewicht')}</span><b class="kpi-num">${kgJetzt == null ? '–' : `${fitZahl(kgJetzt)} kg`}</b>
        <span class="kpi-sub">${kgDiff == null ? tr('Noch kein Vergleich') : tr('{0} kg seit {1}', { 0: (kgDiff > 0 ? '+' : '') + fitZahl(kgDiff), 1: fitTag(kgFrueher.datum) })}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Zuletzt')}</span><b class="kpi-num fit-klein">${liste[0] ? fitDatum(liste[0].datum) : '–'}</b>
        <span class="kpi-sub">${liste[0] ? fitArt(liste[0].art) : tr('Noch nichts eingetragen')}</span></div>
    </div>

    ${offen && html`<form class="tile fit-form" onSubmit=${speichern}>
      <h2>${tr('Training eintragen')}</h2>
      <label class="field"><span>${tr('Datum')}</span><input type="date" value=${datum || heute} max=${heute} onInput=${(e) => setDatum(e.target.value)} /></label>
      <div class="field"><span>${tr('Was')}</span>
        <div class="seg wrap">${FIT_ARTEN.map(([k, l]) => html`<button type="button" key=${k} class=${'btn sm' + (art === k ? ' primary' : ' ghost')}
          aria-pressed=${art === k} onClick=${() => artWaehlen(k)}>${l}</button>`)}</div></div>
      <div class="field"><span>${tr('Übungen')}</span>
        <datalist id="fit-namen">${alleNamen.map((n) => html`<option key=${n} value=${n} />`)}</datalist>
        ${/* Enter in einem Feld soll kein halb ausgefülltes Training speichern */''}
        <div class="fit-uebungen" onKeyDown=${(e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault(); }}>
          ${uebungen.map((u, i) => html`<div class="fit-u" key=${i}>
            <input class="fit-u-name" list="fit-namen" placeholder=${tr('Übung, z. B. Bankdrücken')} aria-label=${tr('Übung')} value=${u.name} onInput=${(e) => setU(i, 'name', e.target.value)} />
            <input class="fit-u-kg" inputmode="decimal" placeholder="kg" aria-label=${tr('Gewicht in kg')} value=${u.gewicht} onInput=${(e) => setU(i, 'gewicht', e.target.value)} />
            <input class="fit-u-wdh" placeholder="3x8" aria-label=${tr('Sätze und Wiederholungen')} value=${u.wdh} onInput=${(e) => setU(i, 'wdh', e.target.value)} />
            <button type="button" class="icon-btn" aria-label=${tr('Übung entfernen')} title=${tr('Übung entfernen')}
              onClick=${() => setUebungen((l) => (l.length > 1 ? l.filter((_, j) => j !== i) : [fitLeer()]))}><${Icon} n="close" /></button>
          </div>`)}
        </div>
        <button type="button" class="btn link sm" onClick=${() => setUebungen((l) => [...l, fitLeer()])}>+ ${tr('Übung')}</button>
      </div>
      <div class="field"><span>${tr('Gefühl')}</span>
        <div class="seg">${FIT_GEFUEHL.map(([k, l]) => html`<button type="button" key=${k} class=${'btn sm' + (gefuehl === k ? ' primary' : ' ghost')}
          aria-pressed=${gefuehl === k} onClick=${() => setGefuehl(gefuehl === k ? '' : k)}>${l}</button>`)}</div></div>
      <label class="field"><span>${tr('Notiz')}</span><input value=${notiz} placeholder=${tr('optional')} onInput=${(e) => setNotiz(e.target.value)} /></label>
      ${fehler && html`<p class="form-error fit-fehler" role="alert">${fehler}</p>`}
      <div class="form-actions">
        <button type="button" class="btn ghost" onClick=${zuruecksetzen}>${tr('Abbrechen')}</button>
        <button class="btn primary" disabled=${busy}>${busy ? tr('Einen Moment …') : tr('Speichern')}</button>
      </div>
    </form>`}

    <div class="sales-grid fit-grid">
      <section class="tile">
        <h2>${tr('Verlauf')} <span class="count">${liste.length}</span></h2>
        ${liste.length === 0 && html`<p class="muted small">${tr('Noch keine Einheit. Tipp nach dem Training auf „Training eintragen“, das dauert eine Minute.')}</p>`}
        ${liste.slice(0, 30).map((e) => html`<div class="fit-eintrag" key=${e.id}>
          <div class="fit-e-kopf">
            <b>${fitDatum(e.datum)}</b><span class="fit-e-art">${fitArt(e.art)}</span>
            ${e.gefuehl && html`<span class=${'fit-gefuehl ' + e.gefuehl}>${(FIT_GEFUEHL.find(([k]) => k === e.gefuehl) || [])[1]}</span>`}
            <button type="button" class="icon-btn fit-e-weg" aria-label=${tr('Löschen')} title=${tr('Löschen')} onClick=${() => loeschen(e)}><${Icon} n="trash" /></button>
          </div>
          ${(e.uebungen || []).length > 0 && html`<ul class="fit-e-liste">${e.uebungen.map((u, i) => html`<li key=${i}>
            <span>${u.name}</span><span class="muted">${[u.gewicht != null && `${fitZahl(u.gewicht)} kg`, u.wdh].filter(Boolean).join(' · ')}</span></li>`)}</ul>`}
          ${e.notiz && html`<p class="muted small">${e.notiz}</p>`}
        </div>`)}
      </section>
      <div class="sales-side">
        <section class="tile">
          <h2>${tr('Körpergewicht')}</h2>
          <form class="fit-kg-form" onSubmit=${gewichtSpeichern}>
            <input type="date" value=${kgDatum || heute} max=${heute} onInput=${(e) => setKgDatum(e.target.value)} aria-label=${tr('Datum')} />
            <input inputmode="decimal" placeholder="kg" value=${kg} onInput=${(e) => setKg(e.target.value)} aria-label=${tr('Gewicht in kg')} />
            <button class="btn primary sm">${tr('Speichern')}</button>
          </form>
          ${kgFehler && html`<p class="form-error fit-fehler" role="alert">${kgFehler}</p>`}
          ${kgWerte.length >= 2 && html`<div class="fit-kg-linie"><${FitLinie} werte=${kgWerte.slice(-26).map((k) => Number(k.gewicht))} /></div>`}
          ${kgWerte.slice(-5).reverse().map((k) => html`<div class="fit-kg-zeile" key=${k.id}><span>${fitDatum(k.datum)}</span><b>${fitZahl(Number(k.gewicht))} kg</b></div>`)}
          ${kgWerte.length === 0 && html`<p class="muted small">${tr('Einmal pro Woche reicht, am besten morgens.')}</p>`}
        </section>
        <section class="tile">
          <h2>${tr('Fortschritt je Übung')}</h2>
          ${fortschritt.length === 0 && html`<p class="muted small">${tr('Erscheint, sobald du Übungen mit Gewicht einträgst.')}</p>`}
          ${fortschritt.map((f) => {
            const erst = f.l[0].kg, jetzt = f.l[f.l.length - 1].kg;
            const d = jetzt - erst;
            return html`<div class="fit-fort" key=${f.name}>
              <div class="fit-fort-kopf"><span>${f.name}</span><b>${fitZahl(jetzt)} kg</b></div>
              <div class="fit-fort-unter"><${FitLinie} werte=${f.l.slice(-20).map((x) => x.kg)} />
                <span class=${'fit-diff' + (d > 0 ? ' plus' : d < 0 ? ' minus' : '')}>${f.l.length < 2 ? tr('erster Wert') : `${d > 0 ? '+' : ''}${fitZahl(d)} kg`}</span></div>
            </div>`;
          })}
        </section>
      </div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Ernährung und Gesundheit (privat, 61_ernaehrung_gesundheit.sql), Aufbau wie beim Training
// ---------------------------------------------------------------------------
// Lädt eine private Tabelle und hält die Liste aktuell. ordnung sortiert die neuesten Einträge nach oben.
function usePrivat(tabelle, ordnung) {
  const [zeilen, setZeilen] = useState(null);
  const [fehler, setFehler] = useState('');
  useEffect(() => {
    db.list(tabelle).then((l) => setZeilen(l.sort(ordnung)), (e) => { setFehler(friendly(e)); setZeilen([]); });
  }, []);
  // Beide geben true zurück, wenn es geklappt hat
  async function anlegen(row) {
    setFehler('');
    try {
      const neu = await db.insert(tabelle, row);
      setZeilen((l) => [neu, ...(l || [])].sort(ordnung));
      return true;
    } catch (e) { setFehler(friendly(e)); return false; }
  }
  async function loeschen(id, frage) {
    if (frage && !confirm(frage)) return false;
    try {
      await db.remove(tabelle, id);
      setZeilen((l) => l.filter((x) => x.id !== id));
      return true;
    } catch (e) { setFehler(friendly(e)); return false; }
  }
  return { zeilen, fehler, setFehler, anlegen, loeschen };
}
const Auswahl = ({ liste, wert, onWahl }) => html`<div class="seg wrap">${liste.map(([k, l]) => html`<button type="button" key=${k}
  class=${'btn sm' + (wert === k ? ' primary' : ' ghost')} aria-pressed=${wert === k} onClick=${() => onWahl(k)}>${l}</button>`)}</div>`;
const Loeschknopf = ({ onClick }) => html`<button type="button" class="icon-btn fit-e-weg" aria-label=${tr('Löschen')} title=${tr('Löschen')}
  onClick=${onClick}><${Icon} n="trash" /></button>`;
const NurFuerDich = () => html`<p class="muted small fit-privat"><${Icon} n="lock" /> ${tr('Nur für dich sichtbar.')}</p>`;
const PrivatLaedt = ({ title }) => html`<div class="page"><${PageHead} title=${title} /><p class="muted">${tr('Lädt …')}</p></div>`;

const MAHLZEITEN = [['fruehstueck', tr('Frühstück')], ['mittag', tr('Mittagessen')], ['abend', tr('Abendessen')], ['snack', tr('Snack')]];
const MZ_RANG = Object.fromEntries(MAHLZEITEN.map(([k], i) => [k, i]));
const MZ_NAME = Object.fromEntries(MAHLZEITEN);
// Vorschlag nach der Uhrzeit
function mahlzeitJetzt() {
  const h = new Date().getHours();
  return h < 11 ? 'fruehstueck' : h < 15 ? 'mittag' : h < 17 ? 'snack' : 'abend';
}
// „35“, „35,5“ und „35 g“ sind gültig, alles andere ergibt null
const eiweissZahl = (v) => {
  const m = fitText(v).match(/^(\d{1,3}(?:[.,]\d+)?)\s*g?$/i);
  return m ? Number(m[1].replace(',', '.')) : null;
};
const eiweissSumme = (l) => {
  const mit = l.filter((x) => x.eiweiss != null);
  return mit.length ? mit.reduce((s, x) => s + Number(x.eiweiss), 0) : null;
};

// Trinken (62_trinken.sql): eine Zeile je Glas oder Tasse, die Menge ist ein üblicher Richtwert
const GETRAENKE = [['wasser', tr('Wasser'), 350], ['kaffee', tr('Kaffee'), 100], ['tee', tr('Tee'), 250], ['sonstiges', tr('Sonstiges'), 250]];
const literText = (l) => tr('{0} l', { 0: (l.reduce((s, x) => s + x.ml, 0) / 1000).toLocaleString(locale(), { maximumFractionDigits: 2 }) });
const getraenkeText = (l) => GETRAENKE.map(([k, name]) => [l.filter((x) => x.art === k).length, name]).filter(([n]) => n).map(([n, name]) => `${n} × ${name}`).join(', ');

function TrinkenKachel({ trinken, heute }) {
  const [datum, setDatum] = useState('');
  const [busy, setBusy] = useState(false);
  const tag = datum || heute;
  const desTages = (trinken.zeilen || []).filter((z) => z.datum === tag);
  async function weniger(art) {
    const letzte = desTages.find((z) => z.art === art);
    if (!letzte) return;
    setBusy(true);
    await trinken.loeschen(letzte.id);
    setBusy(false);
  }
  return html`<section class="tile">
    <h2>${tr('Trinken')} <input type="date" class="trink-datum" value=${tag} max=${heute} aria-label=${tr('Datum')} onInput=${(e) => setDatum(e.target.value)} /></h2>
    ${GETRAENKE.map(([k, name, ml]) => {
      const n = desTages.filter((z) => z.art === k).length;
      return html`<div class="privat-zeile" key=${k}>
        <div><span>${name}</span><span class="muted small">${ml} ml</span></div>
        <button type="button" class="icon-btn trink-knopf" disabled=${!n || busy} aria-label=${tr('{0}: eins weniger', { 0: name })} onClick=${() => weniger(k)}>−</button>
        <b class="trink-n" aria-live="polite">${n}</b>
        <button type="button" class="icon-btn trink-knopf plus" aria-label=${tr('{0}: eins mehr', { 0: name })} onClick=${() => trinken.anlegen({ datum: tag, art: k, ml })}>+</button></div>`;
    })}
    ${trinken.fehler && html`<p class="form-error fit-fehler" role="alert">${trinken.fehler}</p>`}
  </section>`;
}

function ErnaehrungPage() {
  const trinken = usePrivat('trinken', (a, b) => b.datum.localeCompare(a.datum) || b.id - a.id);
  const { zeilen, fehler, setFehler, anlegen, loeschen } = usePrivat('ernaehrung',
    (a, b) => b.datum.localeCompare(a.datum) || MZ_RANG[a.mahlzeit] - MZ_RANG[b.mahlzeit] || a.id - b.id);
  const [datum, setDatum] = useState('');
  const [mahlzeit, setMahlzeit] = useState('');
  const [text, setText] = useState('');
  const [eiweiss, setEiweiss] = useState('');
  const [busy, setBusy] = useState(false);
  const heute = todayStr();
  const liste = zeilen || [];
  const mz = mahlzeit || mahlzeitJetzt();

  const tage = useMemo(() => {
    const m = new Map();
    for (const z of liste) m.set(z.datum, [...(m.get(z.datum) || []), z]);
    // Auch Tage zeigen, an denen nur Getränke eingetragen sind
    for (const z of trinken.zeilen || []) if (!m.has(z.datum)) m.set(z.datum, []);
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [zeilen, trinken.zeilen]);
  const getrunken = (d) => (trinken.zeilen || []).filter((z) => z.datum === d);
  // Schon einmal eingetragene Mahlzeiten, jeweils mit dem zuletzt genannten Eiweiß
  const frueher = useMemo(() => {
    const m = new Map();
    for (const z of liste) if (!m.has(z.text) || (m.get(z.text) == null && z.eiweiss != null)) m.set(z.text, z.eiweiss);
    return m;
  }, [zeilen]);
  function textSetzen(v) {
    setText(v);
    const g = frueher.get(v);
    if (g != null && !fitText(eiweiss)) setEiweiss(Number(g).toLocaleString(locale()));
  }

  async function speichern(ev) {
    ev.preventDefault();
    if (!text.trim()) { setFehler(tr('Bitte eintragen, was du gegessen hast.')); return; }
    const g = eiweissZahl(eiweiss);
    if (fitText(eiweiss) && g == null) { setFehler(tr('Das Eiweiß bitte in Gramm als Zahl eintragen, zum Beispiel 35.')); return; }
    setBusy(true);
    if (await anlegen({ datum: datum || todayStr(), mahlzeit: mz, text: text.trim(), eiweiss: g })) {
      setText(''); setEiweiss(''); setMahlzeit(''); setDatum('');
    }
    setBusy(false);
  }

  if (!zeilen || !trinken.zeilen) return html`<${PrivatLaedt} title=${tr('Ernährung')} />`;
  const heuteListe = liste.filter((z) => z.datum === heute);
  const ab7 = addDays(heute, -6);
  // Schnitt nur über Tage, an denen Eiweiß eingetragen ist, sonst zählen Lücken als null Gramm
  const summen = tage.filter(([d]) => d >= ab7 && d <= heute).map(([, l]) => eiweissSumme(l)).filter((n) => n != null);
  const schnitt = summen.length ? summen.reduce((a, b) => a + b, 0) / summen.length : null;
  const gramm = (n) => (n == null ? '–' : `${Math.round(n).toLocaleString(locale())} g`);

  return html`<div class="page privat-page">
    <${PageHead} title=${tr('Ernährung')} />
    <${NurFuerDich} />
    <div class="sales-kpis fit-kpis">
      <div class="kpi"><span class="kpi-label">${tr('Getrunken heute')}</span><b class="kpi-num">${literText(getrunken(heute))}</b>
        <span class="kpi-sub">${getraenkeText(getrunken(heute)) || tr('Noch nichts eingetragen')}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Eiweiß heute')}</span><b class="kpi-num">${gramm(eiweissSumme(heuteListe))}</b>
        <span class="kpi-sub">${heuteListe.length === 1 ? tr('1 Mahlzeit') : tr('{n} Mahlzeiten', { n: heuteListe.length })}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Eiweiß pro Tag')}</span><b class="kpi-num">${gramm(schnitt)}</b>
        <span class="kpi-sub">${summen.length ? tr('Schnitt der letzten 7 Tage, {n} mit Angabe', { n: summen.length }) : tr('Noch ohne Angabe')}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Letzte 7 Tage')}</span><b class="kpi-num">${tage.filter(([d]) => d >= ab7 && d <= heute).length}</b>
        <span class="kpi-sub">${tr('Tage mit Einträgen')}</span></div>
    </div>
    <div class="sales-grid fit-grid">
      <div class="sales-side">
      <${TrinkenKachel} trinken=${trinken} heute=${heute} />
      <form class="tile fit-form" onSubmit=${speichern}>
        <h2>${tr('Mahlzeit eintragen')}</h2>
        <div class="field"><span>${tr('Mahlzeit')}</span><${Auswahl} liste=${MAHLZEITEN} wert=${mz} onWahl=${setMahlzeit} /></div>
        <label class="field"><span>${tr('Was')}</span>
          <datalist id="essen-frueher">${[...frueher.keys()].slice(0, 100).map((t) => html`<option key=${t} value=${t} />`)}</datalist>
          <input list="essen-frueher" maxlength="500" placeholder=${tr('z. B. Hähnchen mit Reis und Salat')} value=${text} onInput=${(e) => textSetzen(e.target.value)} /></label>
        <div class="field-row">
          <label class="field"><span>${tr('Eiweiß in g')}</span><input inputmode="decimal" placeholder=${tr('optional')} value=${eiweiss} onInput=${(e) => setEiweiss(e.target.value)} /></label>
          <label class="field"><span>${tr('Datum')}</span><input type="date" value=${datum || heute} max=${heute} onInput=${(e) => setDatum(e.target.value)} /></label>
        </div>
        ${fehler && html`<p class="form-error fit-fehler" role="alert">${fehler}</p>`}
        <div class="form-actions"><button class="btn primary" disabled=${busy}>${busy ? tr('Einen Moment …') : tr('Speichern')}</button></div>
      </form>
      </div>
      <section class="tile">
        <h2>${tr('Verlauf')}</h2>
        ${tage.length === 0 && html`<p class="muted small">${tr('Noch nichts eingetragen. Ein kurzer Satz reicht.')}</p>`}
        ${tage.slice(0, 30).map(([d, l]) => html`<div class="fit-eintrag" key=${d}>
          <div class="fit-e-kopf"><b>${fitDatum(d)}</b>${eiweissSumme(l) != null && html`<span class="fit-e-art">${tr('{0} Eiweiß', { 0: gramm(eiweissSumme(l)) })}</span>`}</div>
          ${getrunken(d).length > 0 && html`<p class="muted small trink-tag">${tr('Getrunken: {0}', { 0: `${literText(getrunken(d))} (${getraenkeText(getrunken(d))})` })}</p>`}
          ${l.map((z) => html`<div class="privat-zeile" key=${z.id}>
            <div><span class="muted small">${MZ_NAME[z.mahlzeit] || z.mahlzeit}</span><span>${z.text}</span></div>
            ${z.eiweiss != null && html`<span class="muted">${fitZahl(Number(z.eiweiss))} g</span>`}
            <${Loeschknopf} onClick=${() => loeschen(z.id, tr('„{0}“ löschen?', { 0: z.text }))} /></div>`)}
        </div>`)}
      </section>
    </div>
  </div>`;
}

const GES_ARTEN = [['beschwerde', tr('Beschwerde')], ['termin', tr('Arzttermin')], ['blutwert', tr('Blutwert')]];
const GES_NAME = Object.fromEntries(GES_ARTEN);
const GES_STAERKE = [['leicht', tr('Leicht')], ['mittel', tr('Mittel')], ['stark', tr('Stark')]];
const GES_FELD = {
  beschwerde: [tr('Was'), tr('z. B. Rückenschmerzen')],
  termin: [tr('Bei wem oder wofür'), tr('z. B. Hausarzt, Blutabnahme')],
  blutwert: [tr('Name des Werts'), tr('z. B. Vitamin D')],
};
const gesLeer = () => ({ titel: '', staerke: '', uhrzeit: '', wert: '', einheit: '', referenz: '', notiz: '' });
// Laborwerte dürfen auch „<0,5“ heißen
const istLaborwert = (v) => /^[<>≤≥]?\s*\d+(?:[.,]\d+)?$/.test(fitText(v));
const laborZahl = (v) => (/^\d/.test(fitText(v)) ? Number(fitText(v).replace(',', '.')) : null);

function GesundheitPage() {
  const { zeilen, fehler, setFehler, anlegen, loeschen } = usePrivat('gesundheit',
    (a, b) => b.datum.localeCompare(a.datum) || String(b.uhrzeit || '').localeCompare(String(a.uhrzeit || '')) || b.id - a.id);
  const [art, setArt] = useState('beschwerde');
  const [datum, setDatum] = useState('');
  const [f, setF] = useState(gesLeer);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const heute = todayStr();
  const liste = zeilen || [];
  const feld = (k) => ({ value: f[k], onInput: (e) => { const v = e.target.value; setF((x) => ({ ...x, [k]: v })); } });

  // Blutwerte je Name, älteste zuerst. Groß- und Kleinschreibung ist egal.
  const werte = useMemo(() => {
    const m = new Map();
    for (const z of [...liste].reverse()) {
      if (z.art !== 'blutwert') continue;
      const k = z.titel.toLowerCase();
      m.set(k, [...(m.get(k) || []), z]);
    }
    return m;
  }, [zeilen]);
  // Maßeinheit und Normbereich vom letzten Mal übernehmen
  function titelSetzen(v) {
    const alt = art === 'blutwert' && werte.get(v.trim().toLowerCase())?.slice(-1)[0];
    setF((x) => ({ ...x, titel: v, ...(alt ? { einheit: x.einheit || alt.einheit || '', referenz: x.referenz || alt.referenz || '' } : {}) }));
  }
  function artWaehlen(a) {
    setArt(a); setF(gesLeer()); setDatum(''); setFehler('');
  }

  async function speichern(ev) {
    ev.preventDefault();
    if (!f.titel.trim()) { setFehler(tr('Bitte das Feld „{0}“ ausfüllen.', { 0: GES_FELD[art][0] })); return; }
    if (art === 'blutwert' && !istLaborwert(f.wert)) { setFehler(tr('Den Wert bitte als Zahl eintragen, zum Beispiel 32,5 oder <0,5.')); return; }
    const row = { datum: datum || todayStr(), art, titel: f.titel.trim(), notiz: f.notiz.trim() || null };
    if (art === 'beschwerde') row.staerke = f.staerke || null;
    if (art === 'termin') row.uhrzeit = f.uhrzeit || null;
    if (art === 'blutwert') Object.assign(row, { wert: fitText(f.wert), einheit: f.einheit.trim() || null, referenz: f.referenz.trim() || null });
    setBusy(true);
    if (await anlegen(row)) {
      setF(gesLeer());
      // Ein Laborbefund hat meist mehrere Werte, deshalb bleibt das Datum dann stehen
      if (art !== 'blutwert') setDatum('');
    }
    setBusy(false);
  }
  const weg = (z) => loeschen(z.id, tr('„{0}“ löschen?', { 0: z.titel }));

  if (!zeilen) return html`<${PrivatLaedt} title=${tr('Gesundheit')} />`;
  const kommend = liste.filter((z) => z.art === 'termin' && z.datum >= heute)
    .sort((a, b) => a.datum.localeCompare(b.datum) || String(a.uhrzeit || '').localeCompare(String(b.uhrzeit || '')));
  const verlauf = liste.filter((z) => !(z.art === 'termin' && z.datum >= heute) && (!filter || z.art === filter));
  const beschwerden30 = liste.filter((z) => z.art === 'beschwerde' && z.datum >= addDays(heute, -29)).length;
  const letzterWert = liste.find((z) => z.art === 'blutwert');
  const uhr = (z) => (z.uhrzeit ? tr('{0} Uhr', { 0: String(z.uhrzeit).slice(0, 5) }) : '');
  const [feldName, feldBeispiel] = GES_FELD[art];
  const titelListe = [...new Set(liste.filter((z) => z.art === art).map((z) => z.titel))];

  return html`<div class="page privat-page">
    <${PageHead} title=${tr('Gesundheit')} />
    <${NurFuerDich} />
    <div class="sales-kpis fit-kpis drei">
      <div class="kpi"><span class="kpi-label">${tr('Nächster Arzttermin')}</span><b class="kpi-num fit-klein">${kommend[0] ? fitDatum(kommend[0].datum) : '–'}</b>
        <span class="kpi-sub">${kommend[0] ? [uhr(kommend[0]), kommend[0].titel].filter(Boolean).join(' · ') : tr('Keiner eingetragen')}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Beschwerden')}</span><b class="kpi-num">${beschwerden30}</b>
        <span class="kpi-sub">${tr('in den letzten 30 Tagen')}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Letzte Blutwerte')}</span><b class="kpi-num fit-klein">${letzterWert ? shortDate(letzterWert.datum) : '–'}</b>
        <span class="kpi-sub">${werte.size === 1 ? tr('1 Wert im Verlauf') : tr('{n} Werte im Verlauf', { n: werte.size })}</span></div>
    </div>
    <div class="sales-grid fit-grid">
      <div class="sales-side">
        <form class="tile fit-form" onSubmit=${speichern}>
          <h2>${tr('Eintragen')}</h2>
          <${Auswahl} liste=${GES_ARTEN} wert=${art} onWahl=${artWaehlen} />
          <label class="field"><span>${feldName}</span>
            <datalist id="ges-titel">${titelListe.map((t) => html`<option key=${t} value=${t} />`)}</datalist>
            <input list="ges-titel" maxlength="200" placeholder=${feldBeispiel} value=${f.titel} onInput=${(e) => titelSetzen(e.target.value)} /></label>
          ${art === 'beschwerde' && html`<div class="field"><span>${tr('Stärke')}</span>
            <${Auswahl} liste=${GES_STAERKE} wert=${f.staerke} onWahl=${(k) => setF((x) => ({ ...x, staerke: x.staerke === k ? '' : k }))} /></div>`}
          ${art === 'blutwert' && html`<div class="field-row">
            <label class="field"><span>${tr('Wert')}</span><input inputmode="decimal" ...${feld('wert')} /></label>
            <label class="field"><span>${tr('Maßeinheit')}</span><input placeholder=${tr('z. B. ng/ml')} ...${feld('einheit')} /></label></div>
            <label class="field"><span>${tr('Normbereich laut Labor')}</span><input placeholder=${tr('optional')} ...${feld('referenz')} /></label>`}
          <div class="field-row">
            <label class="field"><span>${tr('Datum')}</span><input type="date" value=${datum || heute} max=${art === 'termin' ? undefined : heute} onInput=${(e) => setDatum(e.target.value)} /></label>
            ${art === 'termin' && html`<label class="field"><span>${tr('Uhrzeit')}</span><input type="time" ...${feld('uhrzeit')} /></label>`}
          </div>
          <label class="field"><span>${tr('Notiz')}</span><input placeholder=${tr('optional')} ...${feld('notiz')} /></label>
          ${fehler && html`<p class="form-error fit-fehler" role="alert">${fehler}</p>`}
          <div class="form-actions"><button class="btn primary" disabled=${busy}>${busy ? tr('Einen Moment …') : tr('Speichern')}</button></div>
        </form>
        <section class="tile">
          <h2>${tr('Blutwerte')}</h2>
          ${werte.size === 0 && html`<p class="muted small">${tr('Hier erscheint je Wert der Verlauf über die Zeit.')}</p>`}
          ${[...werte.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, l]) => {
            const z = l[l.length - 1];
            // Eine Linie nur, wenn alles dieselbe Maßeinheit hat, sonst wäre sie irreführend
            const zahlen = l.every((x) => (x.einheit || '') === (z.einheit || '')) ? l.map((x) => laborZahl(x.wert)).filter((n) => n != null) : [];
            return html`<div class="fit-fort" key=${k}>
              <div class="fit-fort-kopf"><span>${z.titel}</span><b>${[z.wert.replace('.', getLang() === 'en' ? '.' : ','), z.einheit].filter(Boolean).join(' ')}</b></div>
              <div class="muted small">${[shortDate(z.datum), z.referenz && tr('Normbereich {0}', { 0: z.referenz })].filter(Boolean).join(' · ')}</div>
              <${FitLinie} werte=${zahlen} /></div>`;
          })}
        </section>
      </div>
      <div class="sales-side">
        ${kommend.length > 0 && html`<section class="tile"><h2>${tr('Kommende Arzttermine')}</h2>
          ${kommend.map((z) => html`<div class="privat-zeile" key=${z.id}>
            <div><span class="muted small">${[fitDatum(z.datum), uhr(z)].filter(Boolean).join(' · ')}</span><span>${z.titel}</span>
              ${z.notiz && html`<span class="muted small">${z.notiz}</span>`}</div>
            <${Loeschknopf} onClick=${() => weg(z)} /></div>`)}</section>`}
        <section class="tile">
          <h2>${tr('Verlauf')}</h2>
          <${Auswahl} liste=${[['', tr('Alle')], ...GES_ARTEN]} wert=${filter} onWahl=${setFilter} />
          ${verlauf.length === 0 && html`<p class="muted small">${tr('Hier ist noch nichts eingetragen.')}</p>`}
          ${verlauf.slice(0, 60).map((z) => html`<div class="privat-zeile" key=${z.id}>
            <div><span class="muted small">${[fitDatum(z.datum), GES_NAME[z.art], uhr(z)].filter(Boolean).join(' · ')}</span><span>${z.titel}</span>
              ${z.notiz && html`<span class="muted small">${z.notiz}</span>`}</div>
            <span class="muted">${z.art === 'blutwert' ? [z.wert, z.einheit].filter(Boolean).join(' ') : (GES_STAERKE.find(([k]) => k === z.staerke) || [])[1]}</span>
            <${Loeschknopf} onClick=${() => weg(z)} /></div>`)}
        </section>
      </div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Sales (32_verkauf.sql): wie viel Geld offen liegt, was gewonnen und verloren ist und worauf es ankommt
// ---------------------------------------------------------------------------
const VK_ZEITRAUM = [['monat', tr('Dieser Monat')], ['quartal', tr('Quartal')], ['jahr', tr('Dieses Jahr')], ['12m', tr('12 Monate')], ['alle', tr('Alles')]];
function zeitraumAb(z) {
  const d = new Date();
  const ymd = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}-01`;
  if (z === 'monat') return ymd(d.getFullYear(), d.getMonth());
  if (z === 'quartal') return ymd(d.getFullYear(), d.getMonth() - (d.getMonth() % 3));
  if (z === 'jahr') return ymd(d.getFullYear(), 0);
  if (z === '12m') return addDays(todayStr(), -365);
  return '';
}
const dealsText = (n) => (n === 1 ? tr('1 Deal') : tr('{n} Deals', { n }));

function SalesPage({ projectId }) {
  const { projects, verkauf, idx } = useApp();
  const [zeit, setZeit] = useStored('crm-sales-zeit', 'jahr');
  const project = projectId ? idx.project.get(Number(projectId)) : null;
  const ab = zeitraumAb(zeit);
  const zeitName = { monat: tr('diesen Monat'), quartal: tr('dieses Quartal'), jahr: tr('dieses Jahr'), '12m': tr('in 12 Monaten'), alle: tr('insgesamt') }[zeit] || '';
  const alle = verkauf.map((v) => ({ v, c: idx.card.get(v.card_id) })).filter((x) => x.c);
  const rows = alle.filter((x) => !project || x.c.project_id === project.id);
  const wert = (x) => Number(x.v.wert) || 0;
  const sum = (l) => l.reduce((n, x) => n + wert(x), 0);
  // Offen und noch in Arbeit. Liegt ein offener Deal schon in „Erledigt“ oder im Archiv, fehlt nur das Ergebnis.
  const fertig = (c) => c.archived || idx.stage.get(c.stage_id)?.is_done;
  const offen = rows.filter((x) => x.v.status === 'offen');
  const laufend = offen.filter((x) => !fertig(x.c));
  const ohneErgebnis = offen.filter((x) => fertig(x.c)).sort((a, b) => wert(b) - wert(a));
  const imZeitraum = (x) => !ab || (x.v.abgeschlossen_am || '') >= ab;
  const byAbschluss = (a, b) => (b.v.abgeschlossen_am || '').localeCompare(a.v.abgeschlossen_am || '');
  const gewonnen = rows.filter((x) => x.v.status === 'gewonnen' && imZeitraum(x));
  const verloren = rows.filter((x) => x.v.status === 'verloren' && imZeitraum(x));
  const abgeschlossen = [...gewonnen, ...verloren].sort(byAbschluss);
  const quote = gewonnen.length + verloren.length ? Math.round((100 * gewonnen.length) / (gewonnen.length + verloren.length)) : null;
  // Fokus: größte offene Deals zuerst, Deals ohne Wert ans Ende
  const fokus = [...laufend].sort((a, b) => wert(b) - wert(a) || byUpdatedDesc(a.c, b.c));
  const ohneSchritt = laufend.filter((x) => !idx.nextAkt(x.c.id)).length;
  const maxWert = Math.max(0, ...laufend.map(wert));
  const jeProjekt = projects.map((p) => {
    const l = alle.filter((x) => x.v.status === 'offen' && !fertig(x.c) && x.c.project_id === p.id);
    return { p, n: l.length, sum: sum(l) };
  }).filter((x) => x.n > 0).sort((a, b) => b.sum - a.sum);
  const maxProjekt = Math.max(1, ...jeProjekt.map((x) => x.sum));
  const offenJe = new Map(jeProjekt.map((x) => [x.p.id, x.n]));
  const offenAlle = jeProjekt.reduce((n, x) => n + x.n, 0);

  return html`<div class="page sales-page">
    <${PageHead} title=${tr('Sales')} />
    <div class="project-tabs filter">
      <a href="#/sales" class=${'ptab all' + (!project ? ' on' : '')}>${tr('Alle')}<span class="ptab-n">${offenAlle}</span></a>
      ${projects.map((p) => html`<a key=${p.id} href=${`#/sales/${p.id}`} class=${'ptab' + (project?.id === p.id ? ' on' : '')}
        style=${pcs(p)}><span class="dot"></span>${p.name}<span class="ptab-n">${offenJe.get(p.id) || 0}</span></a>`)}
    </div>
    <div class="sales-kpis">
      <div class="kpi"><span class="kpi-label">${tr('Offen')}</span><b class="kpi-num">${eur(sum(laufend))}</b>
        <span class="kpi-sub">${dealsText(laufend.length)} ${tr('in Bearbeitung')}</span></div>
      <div class="kpi"><span class="kpi-label"><span class="kpi-dot gewonnen"></span>${tr('Gewonnen')}</span><b class="kpi-num">${eur(sum(gewonnen))}</b>
        <span class="kpi-sub">${dealsText(gewonnen.length)} ${zeitName}</span></div>
      <div class="kpi"><span class="kpi-label"><span class="kpi-dot verloren"></span>${tr('Verloren')}</span><b class="kpi-num">${eur(sum(verloren))}</b>
        <span class="kpi-sub">${dealsText(verloren.length)} ${zeitName}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Gewinnquote')}</span><b class="kpi-num">${quote === null ? '–' : `${quote}%`}</b>
        <span class="kpi-sub">${quote === null ? (zeit === 'alle' ? tr('Noch nichts abgeschlossen')
          : tr('{0} nichts abgeschlossen', { 0: `${zeitName[0].toUpperCase()}${zeitName.slice(1)}`, 1: zeitName })) : tr('{n} von {1} abgeschlossenen', { n: gewonnen.length, 1: gewonnen.length + verloren.length })}</span></div>
    </div>
    <div class="sales-zeit"><span class="muted small">${tr('Gewonnen und verloren')}</span>
      <div class="seg small">${VK_ZEITRAUM.map(([k, l]) => html`<button type="button" key=${k} class=${'seg-btn' + (zeit === k ? ' on' : '')}
        onClick=${() => setZeit(k)}>${l}</button>`)}</div></div>
    <div class="sales-grid">
      <section class="tile sales-focus">
        <h2>${tr('Größte offene Deals')} <span class="count">${fokus.length}</span>
          ${ohneSchritt > 0 && html`<span class="count no-step-count" title=${tr('Offene Deals ohne geplante Aktivität')}>${ohneSchritt} ${tr('ohne nächsten Schritt')}</span>`}</h2>
        ${fokus.map((x) => html`<${SalesRow} key=${x.v.id} v=${x.v} card=${x.c} max=${maxWert} />`)}
        ${fokus.length === 0 && html`<p class="muted small">${tr('Noch keine offenen Deals in Sales. Trag im Deal unter „Wert netto“ einen Betrag ein oder tipp auf „In Bearbeitung“, dann steht er hier, die größten zuerst.')}</p>`}
      </section>
      <div class="sales-side">
        ${ohneErgebnis.length > 0 && html`<section class="tile sales-hint">
          <h2>${tr('Erledigt, aber ohne Ergebnis')} <span class="count">${ohneErgebnis.length}</span></h2>
          <p class="muted small">${tr('Diese Deals liegen in „Erledigt“ oder im Archiv und zählen nicht mehr als offen. Gewonnen oder verloren?')}</p>
          ${ohneErgebnis.map((x) => html`<${SalesRow} key=${x.v.id} v=${x.v} card=${x.c} ergebnis />`)}
        </section>`}
        ${!project && jeProjekt.length > 0 && html`<section class="tile">
          <h2>${tr('Offen je Pipeline')}</h2>
          ${jeProjekt.map((x) => html`<a key=${x.p.id} class="vk-bar-row" href=${`#/sales/${x.p.id}`} style=${pcs(x.p)}
              title=${tr('{name}: {1} in {2}', { name: x.p.name, 1: eur(x.sum), 2: dealsText(x.n) })}>
            <span class="vk-bar-name"><span class="dot"></span>${x.p.name}<span class="muted"> · ${dealsText(x.n)}</span></span>
            <b>${eur(x.sum)}</b>
            <span class="vk-bar"><i style=${`width:${Math.max(1.5, (100 * x.sum) / maxProjekt)}%`}></i></span>
          </a>`)}
        </section>`}
        <section class="tile">
          <h2>${tr('Abgeschlossen')} ${zeitName} <span class="count">${abgeschlossen.length}</span></h2>
          ${abgeschlossen.map((x) => html`<a key=${x.v.id} class="vk-done-row" href=${`#/karte/${x.c.id}`}>
            <span class=${'kpi-dot ' + x.v.status} title=${VK[x.v.status]}></span>
            <span class="vk-done-main"><span class="row-title">${x.c.title}</span>
              <span class="row-sub">${VK[x.v.status]} ${tr('am')} ${x.v.abgeschlossen_am ? shortDate(x.v.abgeschlossen_am + 'T12:00') : '–'}${x.v.verlustgrund ? ` · ${x.v.verlustgrund}` : ''}</span></span>
            <b class=${x.v.status === 'verloren' ? 'muted' : ''}>${x.v.wert != null ? eur(x.v.wert) : '–'}</b>
          </a>`)}
          ${abgeschlossen.length === 0 && html`<p class="muted small">${tr('Im Deal unter „Sales“ auf „Gewonnen“ oder „Verloren“ tippen, dann steht er hier und zählt für die Gewinnquote.')}</p>`}
        </section>
      </div>
    </div>
  </div>`;
}

// Zeile in Sales: Titel, Projekt, Spalte und Kontakt, nächster Schritt, Wert mit Balken im Verhältnis zum größten Deal.
// ergebnis: Knöpfe „Gewonnen“ und „Verloren“ für Deals, die schon erledigt sind.
function SalesRow({ v, card, max = 0, ergebnis = false }) {
  const { idx, actions } = useApp();
  const pr = idx.project.get(card.project_id);
  const st = idx.stage.get(card.stage_id);
  const wer = idx.person.get(card.person_id)?.name || idx.org.get(card.org_id)?.name;
  const akt = idx.nextAkt(card.id);
  const ai = akt && dueInfo(akt.faellig);
  const meta = [pr?.name, card.archived ? tr('Archiv') : stageLabel(st?.name), wer].filter(Boolean).join(' · ');
  const open = () => go(`#/karte/${card.id}`);
  async function setze(e, status) {
    e.stopPropagation();
    try {
      await actions.saveVerkauf(card.id, { status });
      actions.notify(tr('„{title}“ als {1} markiert.', { title: card.title, 1: VK[status].toLowerCase() }), () => actions.saveVerkauf(card.id, { status: 'offen' }));
    } catch { /* Meldung kommt über fail */ }
  }
  return html`<div class="sales-row" role="link" tabindex="0" onClick=${open} onKeyDown=${(e) => { if (e.key === 'Enter') open(); }}
      style=${pcs(pr)}>
    <div class="sales-row-main">
      <div class="row-title">${card.title}</div>
      <div class="row-sub"><span class="dot"></span>${meta}</div>
      ${ergebnis ? html`<div class="sales-actions">
          <button type="button" class="btn sm" onClick=${(e) => setze(e, 'gewonnen')}><${Icon} n="check" />${tr('Gewonnen')}</button>
          <button type="button" class="btn sm ghost" onClick=${(e) => setze(e, 'verloren')}>${tr('Verloren')}</button></div>`
    : html`<div class="sales-next">${akt ? html`<span class=${'akt-badge ' + ai.cls} title=${AKT[akt.art]?.label}>
          <${Icon} n=${AKT[akt.art]?.icon || 'bell'} />${aktName(akt)} · ${ai.label}</span>`
      : html`<span class="badge no-step" title=${tr('Keine offene Aktivität an diesem Deal')}>${tr('Kein nächster Schritt')}</span>`}
        ${idx.answerOf.has(card.id) && html`<span class="badge answer-badge">${tr('Antwort da')}</span>`}</div>`}
    </div>
    <div class="sales-val"><b>${v.wert != null ? eur(v.wert) : html`<span class="muted">${tr('ohne Wert')}</span>`}</b>
      ${!ergebnis && max > 0 && v.wert != null && html`<span class="vk-bar"><i style=${`width:${Math.max(1.5, (100 * Number(v.wert)) / max)}%`}></i></span>`}</div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------
// Menü einer Spalte: umbenennen, verschieben, daneben anlegen, löschen. „Erledigt“ bleibt immer und bleibt hinten.
function ColMenu({ stage, canLeft, canRight, label, onRename, onMove, onAdd, onDelete }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  const item = (text, run, cls = '') => html`<li role="none"><button type="button" role="menuitem" class=${cls}
    onClick=${() => { setOpen(false); run(); }}>${text}</button></li>`;
  return html`<div class="col-menu" ref=${ref} onKeyDown=${(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
    <button type="button" class=${label ? 'btn sm' : 'icon-btn'} aria-haspopup="menu" aria-expanded=${open} title=${tr('Spalte bearbeiten')}
      aria-label=${tr('Spalte {name} bearbeiten', { name: stageLabel(stage.name) })} onClick=${() => setOpen(!open)}>
      <${Icon} n="more" />${label}</button>
    ${open && html`<ul class="col-menu-list" role="menu">
      ${item(tr('Umbenennen'), onRename)}
      ${canLeft && item(tr('Nach links'), () => onMove(-1))}
      ${canRight && item(tr('Nach rechts'), () => onMove(1))}
      ${item(stage.is_done ? tr('Neue Spalte davor') : tr('Neue Spalte rechts daneben'), onAdd)}
      ${stage.is_done ? html`<li role="none" class="col-menu-note">${tr('Die Spalte für Erledigtes bleibt immer.')}</li>` : item(tr('Spalte löschen'), onDelete, 'danger')}
    </ul>`}
  </div>`;
}

// Angeheftete Deals (v81, Vorbild beQ-CRM): Leiste oben auf dem Board, in jeder Pipeline dieselbe, nur für mich.
// Darin stehen auch geteilte Deals aus fremden Pipelines. Der grüne Punkt heißt: Jemand anderes hat seit meinem
// letzten Öffnen etwas geändert (wie „Neu“ an den Karten). Archivierte Deals stehen nicht in der Leiste.
function AngeheftetLeiste() {
  const { idx } = useApp();
  const list = idx.angeheftet.filter((c) => !c.archived);
  if (!list.length) return null;
  return html`<nav class="pin-leiste" aria-label=${tr('Angeheftete Deals')}>
    <span class="pin-kopf"><${Icon} n="nadel" />${tr('Angeheftet')}</span>
    ${list.map((c) => {
    const neu = idx.isNew(c);
    const ort = [idx.project.get(c.project_id)?.name, stageLabel(idx.stage.get(c.stage_id)?.name)].filter(Boolean).join(' · ');
    return html`<a key=${c.id} class=${'pin-deal' + (neu ? ' neu' : '')} href=${`#/karte/${c.id}`}
        title=${neu ? `${c.title} (${tr('Jemand anderes hat seit deinem letzten Öffnen etwas geändert')})` : c.title}>
      ${neu && html`<span class="pin-punkt"><span class="sr-only">${tr('Neu')}</span></span>`}
      <span class="pin-titel">${c.title}</span>
      <span class="pin-ort">${ort}</span>
    </a>`;
  })}
  </nav>`;
}

function Board({ projectId, archiv = false }) {
  const { projects, stages, cards, idx, isMobile, isGuest, actions, session } = useApp();
  const [q, setQ] = useState('');
  const [labelPick, setLabel] = useStored('crm-l-board', '');
  const [dragId, setDragId] = useState(null);
  const [over, setOver] = useState(null);
  // Spalten ziehen (v83): welche Spalte gerade gezogen wird und wo sie landen würde ({ id, side })
  const [dragCol, setDragCol] = useState(null);
  const [colOver, setColOver] = useState(null);
  const [showAll, setShowAll] = useState({});
  const [mobileStage, setMobileStage] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [adding, setAdding] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [colBusy, setColBusy] = useState(false);
  const [ansicht, setAnsicht] = useGeraet('crm-board-ansicht', 'board');
  const renameCancelled = useRef(false);
  const aktiv = (id) => projects.find((p) => p.id === Number(id));
  const project = aktiv(projectId) || aktiv(ls.get('crm-project')) || projects[0];
  const cols = useMemo(() => (project ? stages.filter((s) => s.project_id === project.id).sort(bySort) : []), [stages, project]);
  const tabsRef = useRef(null);
  useEffect(() => {
    if (!project) return;
    ls.set('crm-project', String(project.id));
    tabsRef.current?.querySelector('.ptab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [project?.id]);

  async function newProject() {
    const name = prompt(tr('Name der neuen Pipeline:'));
    if (!name?.trim()) return;
    try {
      const p = await actions.addProject(name.trim(), projects.length);
      go(`#/board/${p.id}`);
    } catch { /* Meldung kommt über fail */ }
  }

  if (!project) {
    return html`<div class="empty-state">
      <h2>${tr('Noch keine Pipelines')}</h2>
      <p class="muted">${tr('Lege eine Pipeline an oder importiere deine Daten aus Pipedrive.')}</p>
      ${!DEMO && html`<p class="muted small">${tr('Angemeldet als')} ${session.user?.email}${tr('. Wenn hier Daten sein müssten: Ist diese Adresse in der Datenbank freigeschaltet?')}</p>`}
      <button class="btn primary" onClick=${newProject}>${tr('Pipeline anlegen')}</button>
    </div>`;
  }

  const projectCards = cards.filter((c) => c.project_id === project.id && !c.archived);
  // Label-Filter nur mit Labels, die es in diesem Projekt gibt
  const boardLabels = countLabels(projectCards);
  const label = boardLabels.some(([l]) => l === labelPick) ? labelPick : '';
  const visible = projectCards.filter((c) => (!label || (c.labels || []).includes(label))
    && matches(q, c.title, idx.person.get(c.person_id)?.name || '', idx.org.get(c.org_id)?.name || '', c.labels || []));
  const byStage = new Map(cols.map((s) => [s.id, []]));
  visible.forEach((c) => byStage.get(c.stage_id)?.push(c));
  // Offene Spalten wie die Übersicht, „Erledigt“ mit dem zuletzt Geänderten oben
  const order = dealOrder(idx);
  byStage.forEach((l, sid) => l.sort(idx.stage.get(sid)?.is_done ? byUpdatedDesc : order));
  // Archiv (33_archiv_erledigte.sql): nach 30 Tagen in „Erledigt“ archiviert die Datenbank selbst.
  // Unter „Erledigt“ führt ein Link ins Archiv, die Suche auf dem Board zeigt Treffer dort mit an.
  const archivCards = cards.filter((c) => c.project_id === project.id && c.archived);
  const archivHits = q ? archivCards.filter((c) => matches(q, c.title, idx.person.get(c.person_id)?.name || '',
    idx.org.get(c.org_id)?.name || '', c.labels || [])).length : 0;
  const archivHref = `#/board/${project.id}/archiv${q ? `?q=${encodeURIComponent(q)}` : ''}`;
  const archivLink = (s) => s.is_done && archivCards.length > 0 && html`<a class="archiv-link" href=${archivHref}>
    <${Icon} n="archiv" />${tr('Archiv:')} ${archivCards.length === 1 ? tr('1 älterer Deal') : tr('{n} ältere Deals', { n: archivCards.length })}</a>`;
  const archivSheet = archiv && html`<${ArchivSheet} project=${project} list=${archivCards} />`;

  const move = (cardId, stageId) => {
    const c = idx.card.get(cardId);
    if (c && c.stage_id !== stageId) actions.patch('cards', cardId, { stage_id: stageId });
  };
  const newHref = (s) => `#/karte/neu?projekt=${project.id}&spalte=${s.id}`;
  // Offener Wert je Spalte wie in Pipedrive (32_verkauf.sql)
  const colSum = (list) => list.reduce((n, c) => {
    const v = idx.verkaufOf.get(c.id);
    return v && v.status === 'offen' && v.wert ? n + Number(v.wert) : n;
  }, 0);

  // Spalten anlegen, umbenennen und löschen darf, wem das Projekt gehört
  const editCols = !isGuest && idx.ownsProject(project.id);
  // Neue Spalte standardmäßig vor „Erledigt“, damit Erledigtes hinten bleibt
  const startAdd = (after) => {
    setRenaming(null);
    const open = cols.filter((x) => !x.is_done);
    const anchor = after && !after.is_done ? after : open.at(-1);
    setAdding({ afterId: anchor?.id ?? null, name: '' });
  };
  async function commitAdd() {
    const name = adding?.name.trim();
    if (!name || colBusy) return;
    const at = adding.afterId ? cols.findIndex((x) => x.id === adding.afterId) + 1 : 0;
    const sort = cols[at]?.sort ?? (cols.at(-1)?.sort ?? -1) + 1;
    setColBusy(true);
    try {
      for (const x of cols.slice(at)) await actions.save('stages', { id: x.id, sort: x.sort + 1 });
      const n = await actions.save('stages', { project_id: project.id, name, sort });
      setMobileStage(n.id);
      setAdding(null);
    } catch { /* Meldung kommt über fail */ } finally { setColBusy(false); }
  }
  const startRename = (s) => { setAdding(null); renameCancelled.current = false; setRenaming({ id: s.id, name: s.name }); };
  async function commitRename(s, value) {
    setRenaming(null);
    const name = value.trim();
    if (!name || name === s.name) return;
    try { await actions.save('stages', { id: s.id, name }); } catch { /* Meldung kommt über fail */ }
  }
  // Tauschen und dabei die Reihenfolge sauber durchnummerieren, falls alte Spalten dieselbe Nummer tragen
  async function moveStage(s, dir) {
    const order = [...cols];
    const i = order.findIndex((x) => x.id === s.id);
    const other = order[i + dir];
    if (!other || other.is_done || s.is_done) return;
    [order[i], order[i + dir]] = [other, s];
    try {
      for (let n = 0; n < order.length; n++) if (order[n].sort !== n) await actions.save('stages', { id: order[n].id, sort: n });
    } catch { /* Meldung kommt über fail */ }
  }
  // Spalte per Ziehen am Kopf verschieben (v83): vor oder hinter die Zielspalte, je nach Hälfte.
  // „Erledigt“ bleibt immer hinten. Die neue Reihenfolge steht sofort da und wird danach gespeichert.
  function colDragOver(e, s) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const b = e.currentTarget.getBoundingClientRect();
    const side = s.is_done || e.clientX < b.left + b.width / 2 ? 'before' : 'after';
    const next = s.id === dragCol ? null : { id: s.id, side };
    if (next?.id !== colOver?.id || next?.side !== colOver?.side) setColOver(next);
  }
  async function dropStage(ziel) {
    const moving = cols.find((x) => x.id === dragCol);
    setDragCol(null);
    setColOver(null);
    if (!moving || moving.is_done || !ziel || ziel.id === moving.id) return;
    const order = cols.filter((x) => x.id !== moving.id);
    let i = order.findIndex((x) => x.id === ziel.id) + (ziel.side === 'after' ? 1 : 0);
    const doneAt = order.findIndex((x) => x.is_done);
    if (doneAt >= 0 && i > doneAt) i = doneAt;
    order.splice(i, 0, moving);
    if (order.every((x, n) => x.id === cols[n].id)) return;
    await Promise.all(order.map((x, n) => (x.sort !== n ? actions.patch('stages', x.id, { sort: n }) : null)));
  }
  const colDrag = (s) => (editCols && !s.is_done && renaming?.id !== s.id && !isMobile ? {
    draggable: true,
    title: tr('Zum Verschieben ziehen'),
    onDragStart: (e) => {
      if (e.target.closest?.('a, input')) { e.preventDefault(); return; }
      e.dataTransfer.setData('application/x-crm-stage', String(s.id));
      e.dataTransfer.effectAllowed = 'move';
      setDragCol(s.id);
    },
    onDragEnd: () => { setDragCol(null); setColOver(null); },
  } : {});
  // Liegen noch Aufgaben drin (auch archivierte), fragt die App, wohin sie sollen. Die Datenbank lehnt das Löschen sonst ab
  async function removeStage(s) {
    if (s.is_done) return;
    try {
      const rows = await db.list('cards', { stage_id: s.id }, 'id,archived');
      if (rows.length) {
        const target = cols.find((x) => x.id !== s.id && !x.is_done) || cols.find((x) => x.id !== s.id);
        if (!target) { actions.notify(tr('Das ist die einzige Spalte, sie lässt sich nicht löschen.')); return; }
        setRemoving({ stage: s, ids: rows.map((r) => r.id), archived: rows.filter((r) => r.archived).length, target: target.id });
        return;
      }
      if (confirm(tr('Spalte „{name}“ löschen?', { name: s.name }))) await actions.drop('stages', s.id);
    } catch (e) { actions.fail(e); }
  }
  async function confirmRemove() {
    if (colBusy) return;
    setColBusy(true);
    try {
      for (const id of removing.ids) await db.update('cards', id, { stage_id: removing.target });
      await actions.drop('stages', removing.stage.id);
      await actions.load();
      const n = removing.ids.length;
      actions.notify(tr('Spalte gelöscht, {0} verschoben.', { 0: n === 1 ? tr('1 Deal') : tr('{n} Deals', { n }) }));
      setRemoving(null);
    } catch (e) { actions.fail(e); actions.load(); } finally { setColBusy(false); }
  }
  // Beim Ziehen nahe am Rand das Board mitscrollen, damit auch Spalten außerhalb des Bildes erreichbar sind
  const edgeScroll = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    if (e.clientX > b.right - 70) e.currentTarget.scrollLeft += 24;
    else if (e.clientX < b.left + 70) e.currentTarget.scrollLeft -= 24;
  };

  const projectTabs = html`<div class="project-tabs" ref=${tabsRef}>
    ${projects.map((p) => html`<a key=${p.id} href=${`#/board/${p.id}`} class=${'ptab' + (p.id === project.id ? ' on' : '')}
      style=${pcs(p)} title=${idx.ownsProject(p.id) ? '' : tr('Geteilt von {0}', { 0: idx.userName.get(idx.ownerOf(p.id)) || idx.ownerOf(p.id) })}>
      <span class="dot"></span>${p.name}${!idx.ownsProject(p.id) && html` <${Icon} n="share" />`}</a>`)}
    <button class="ptab add" onClick=${newProject} title=${tr('Pipeline anlegen')} aria-label=${tr('Pipeline anlegen')}>+</button>
  </div>`;
  // Am Computer stehen die Pipelines in der Seitenleiste (v88), oben dann nur Name, Zahl und offener Wert
  const offenAlle = cols.filter((s) => !s.is_done).flatMap((s) => byStage.get(s.id) || []);
  const boardTitel = html`<div class="board-titel" style=${pcs(project)}>
    <span class="bt-pq"></span><h1>${project.name}</h1>
    <span class="bt-info">${tr('{n} offen', { n: offenAlle.length })}${colSum(offenAlle) > 0 ? ' · ' + eurKurz(colSum(offenAlle)) : ''}</span>
  </div>`;
  const search = html`<${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Deals durchsuchen')} />`;
  const share = html`<${ProjectShare} project=${project} />`;
  const labelFilter = boardLabels.length > 0 && html`<${LabelFilter} labels=${boardLabels} value=${label} onChange=${setLabel} />`;
  const liste = ansicht === 'liste';
  const ansichtSchalter = html`<div class="seg ansicht-seg" role="group" aria-label=${tr('Ansicht')}>
    <button type="button" class=${'seg-btn' + (!liste ? ' on' : '')} aria-pressed=${!liste} onClick=${() => setAnsicht('board')}><${Icon} n="board" />${tr('Board')}</button>
    <button type="button" class=${'seg-btn' + (liste ? ' on' : '')} aria-pressed=${liste} onClick=${() => setAnsicht('liste')}><${Icon} n="lines" />${tr('Liste')}</button>
  </div>`;
  const ersteOffene = cols.find((x) => !x.is_done) || cols[0];

  const colMenu = (s, label) => {
    const i = cols.findIndex((x) => x.id === s.id);
    return html`<${ColMenu} stage=${s} label=${label} canLeft=${!s.is_done && i > 0} canRight=${!s.is_done && cols[i + 1] && !cols[i + 1].is_done}
      onRename=${() => startRename(s)} onMove=${(dir) => moveStage(s, dir)} onAdd=${() => startAdd(s)} onDelete=${() => removeStage(s)} />`;
  };
  // Enter speichert gleich, das Verlassen des Felds speichert dann nicht noch einmal
  const renameInput = (s) => html`<input class="col-rename" value=${renaming.name} aria-label=${tr('Name der Spalte')} ref=${(el) => el?.focus()}
    onFocus=${(e) => e.target.select()} onInput=${(e) => setRenaming({ ...renaming, name: e.target.value })}
    onKeyDown=${(e) => {
      if (e.key === 'Enter') { e.preventDefault(); renameCancelled.current = true; commitRename(s, e.target.value); }
      if (e.key === 'Escape') { e.stopPropagation(); renameCancelled.current = true; setRenaming(null); }
    }}
    onBlur=${(e) => { if (!renameCancelled.current) commitRename(s, e.target.value); }} />`;
  const addForm = html`<form class="col-new-form" onSubmit=${(e) => { e.preventDefault(); commitAdd(); }}
      onKeyDown=${(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAdding(null); } }}>
    <input class="col-rename" value=${adding?.name || ''} placeholder=${tr('Name der neuen Spalte')} aria-label=${tr('Name der neuen Spalte')}
      ref=${(el) => el?.focus()} onInput=${(e) => setAdding({ ...adding, name: e.target.value })} />
    <div class="col-new-actions">
      <button type="submit" class="btn primary sm" disabled=${colBusy || !adding?.name.trim()}>${colBusy ? tr('Legt an …') : tr('Anlegen')}</button>
      <button type="button" class="btn ghost sm" onClick=${() => setAdding(null)}>${tr('Abbrechen')}</button>
    </div>
  </form>`;
  const removeSheet = removing && html`<${Sheet} title=${tr('Spalte löschen')} onClose=${() => { if (!colBusy) setRemoving(null); }}>
    <div class="form">
      <p>${removing.ids.length === 1 ? tr('In „{name}“ liegt noch 1 Deal', { name: stageLabel(removing.stage.name) }) : tr('In „{name}“ liegen noch {n} Deals', { name: stageLabel(removing.stage.name), n: removing.ids.length })}${removing.archived ? tr(', davon {n} archiviert', { n: removing.archived }) : ''}${tr('. Wohin sollen sie?')}</p>
      <label class="field"><span>${tr('Verschieben nach')}</span>
        <select value=${removing.target} onChange=${(e) => setRemoving({ ...removing, target: Number(e.target.value) })}>
          ${cols.filter((x) => x.id !== removing.stage.id).map((x) => html`<option key=${x.id} value=${x.id}>${x.name}</option>`)}
        </select></label>
      <div class="form-actions">
        <button type="button" class="btn primary" disabled=${colBusy} onClick=${confirmRemove}>${colBusy ? tr('Verschiebt …') : tr('Verschieben und Spalte löschen')}</button>
        <button type="button" class="btn ghost" disabled=${colBusy} onClick=${() => setRemoving(null)}>${tr('Abbrechen')}</button>
      </div>
    </div>
  <//>`;

  const cardList = (s, list) => {
    const limit = s.is_done && !showAll[s.id] && !q ? 15 : Infinity;
    return html`
      ${list.slice(0, limit).map((c) => html`<${CardItem} key=${c.id} card=${c} dragging=${dragId === c.id}
        onDragStart=${() => setDragId(c.id)} onDragEnd=${() => { setDragId(null); setOver(null); }} />`)}
      ${list.length > limit && html`<button class="btn ghost sm full" onClick=${() => setShowAll({ ...showAll, [s.id]: true })}>
        ${tr('Alle {n} anzeigen', { n: list.length })}</button>`}
      ${list.length === 0 && html`<div class="col-empty">${q ? tr('Keine Treffer') : tr('Keine Deals')}</div>`}
      ${archivLink(s)}`;
  };
  const archivHint = archivHits > 0 && html`<a class="archiv-hint" href=${archivHref}><${Icon} n="search" />
    ${archivHits === 1 ? tr('1 weiterer Treffer') : tr('{archivHits} weitere Treffer', { archivHits })} ${tr('im Archiv')}</a>`;

  if (isMobile) {
    const active = cols.find((s) => s.id === mobileStage) || cols[0];
    if (!active) return html`<div class="board-page">${projectTabs}<p class="muted pad">${tr('Diese Pipeline hat keine Spalten.')}</p></div>`;
    if (liste) {
      return html`<div class="board-page">
        ${projectTabs}
        ${search}
        <${AngeheftetLeiste} />
        ${share}
        ${labelFilter}
        ${ansichtSchalter}
        ${archivHint}
        <${DealListe} list=${visible} cols=${cols} />
        <${Fab} href=${newHref(ersteOffene)} label=${tr('Neuer Deal')} />
        ${archivSheet}
      </div>`;
    }
    return html`<div class="board-page">
      ${projectTabs}
      ${search}
      <${AngeheftetLeiste} />
      ${share}
      ${labelFilter}
      ${ansichtSchalter}
      ${archivHint}
      <div class="stage-tabs">
        ${cols.map((s) => html`<button key=${s.id} class=${'stab' + (s.id === active.id ? ' on' : '')}
          onClick=${() => (s.id === active.id && editCols ? startRename(s) : setMobileStage(s.id))}
          title=${s.id === active.id && editCols ? tr('Spalte umbenennen') : ''}>
          ${stageLabel(s.name)}<span class="count">${byStage.get(s.id).length}</span></button>`)}
        ${editCols && html`<button class="stab add" onClick=${() => startAdd()} title=${tr('Spalte hinzufügen')} aria-label=${tr('Spalte hinzufügen')}>+</button>`}
      </div>
      ${editCols && html`<div class="col-tools">
        ${adding ? addForm : renaming?.id === active.id ? renameInput(active) : colMenu(active, tr('Spalte bearbeiten'))}
      </div>`}
      <div class="mobile-list">${cardList(active, byStage.get(active.id))}</div>
      <${Fab} href=${newHref(active)} label=${tr('Neuer Deal')} />
      ${removeSheet}
      ${archivSheet}
    </div>`;
  }

  if (liste) {
    return html`<div class="board-page">
      <div class="board-head">${boardTitel}${search}${ansichtSchalter}${share}</div>
      <${AngeheftetLeiste} />
      ${labelFilter}
      ${archivHint}
      <${DealListe} list=${visible} cols=${cols} neuHref=${newHref(ersteOffene)} />
      ${archivSheet}
    </div>`;
  }
  return html`<div class="board-page">
    <div class="board-head">${boardTitel}${search}${ansichtSchalter}${share}</div>
    <${AngeheftetLeiste} />
    ${labelFilter}
    ${archivHint}
    <div class="board" style=${`--cols:${cols.length + (adding ? 1 : 0)};${pcs(project)}`} onDragOver=${edgeScroll}>
      ${adding && adding.afterId === null && html`<section class="column col-new">${addForm}</section>`}
      ${cols.map((s) => html`<section key=${s.id} class=${'column' + (over === s.id ? ' over' : '')
          + (dragCol === s.id ? ' col-dragging' : '') + (colOver?.id === s.id ? ' col-drop-' + colOver.side : '')}
          onDragOver=${(e) => {
            if (dragCol) { colDragOver(e, s); return; }
            e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== s.id) setOver(s.id);
          }}
          onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setOver(null); if (colOver?.id === s.id) setColOver(null); } }}
          onDrop=${(e) => {
            e.preventDefault();
            if (dragCol) { dropStage(colOver); return; }
            setOver(null); move(Number(e.dataTransfer.getData('text/plain')), s.id);
          }}>
        <header class="col-head" ...${colDrag(s)}>
          ${renaming?.id === s.id ? renameInput(s) : html`
            ${editCols ? html`<button type="button" class="col-name" onClick=${() => startRename(s)}
              title=${tr('Spalte umbenennen') + ': ' + stageLabel(s.name)}><span class="col-name-t">${stageLabel(s.name)}</span><${Icon} n="edit" /></button>`
            : html`<span class="col-name" title=${stageLabel(s.name)}><span class="col-name-t">${stageLabel(s.name)}</span></span>`}
            <span class="col-meta"><span class="count">${byStage.get(s.id).length}</span>
            ${colSum(byStage.get(s.id)) > 0 && html`<span class="col-sum" title=${tr('Offener Wert in „{name}“: {1}', { name: stageLabel(s.name), 1: eur(colSum(byStage.get(s.id))) })}>${eurKurz(colSum(byStage.get(s.id)))}</span>`}</span>
            <a class="icon-btn" href=${newHref(s)} title=${tr('Deal hinzufügen')} aria-label=${tr('Deal hinzufügen')}><${Icon} n="plus" /></a>
            ${editCols && colMenu(s)}`}
        </header>
        <div class="col-body">${cardList(s, byStage.get(s.id))}</div>
      </section>${adding?.afterId === s.id ? html`<section class="column col-new">${addForm}</section>` : null}`)}
      ${editCols && !adding && html`<button type="button" class="col-add" onClick=${() => startAdd()} title=${tr('Spalte hinzufügen')}>
        <${Icon} n="plus" />${tr('Spalte')}</button>`}
    </div>
    ${removeSheet}
    ${archivSheet}
  </div>`;
}

// Archiv eines Projekts: archivierte Deals mit Suche, die jüngsten zuerst, nach Monat gruppiert.
// Ein Deal öffnet sich darüber, „Wiederherstellen“ dort holt ihn aufs Board zurück.
function ArchivSheet({ project, list }) {
  const { idx } = useApp();
  const route = useRoute();
  const [q, setQ] = useState(() => route.query.get('q') || '');
  const [limit, setLimit] = useState(60);
  const hits = list.filter((c) => matches(q, c.title, idx.person.get(c.person_id)?.name || '', idx.org.get(c.org_id)?.name || '', c.labels || []))
    .sort(byUpdatedDesc);
  const rows = [];
  let month = '';
  hits.slice(0, limit).forEach((c) => {
    const label = monthLabel(c.updated_at);
    if (label !== month) {
      rows.push(html`<div class="month-head" key=${'h' + label}>${label}</div>`);
      month = label;
    }
    const st = idx.stage.get(c.stage_id);
    const wer = [idx.person.get(c.person_id)?.name, idx.org.get(c.org_id)?.name].filter(Boolean).join(' · ');
    rows.push(html`<a key=${c.id} class="row archiv-row" href=${`#/karte/${c.id}`}>
      <div class="row-main"><div class="row-title">${c.title}</div>
        <div class="row-sub">${[st && !st.is_done ? stageLabel(st.name) : '', wer, tr('zuletzt {0}', { 0: shortDate(c.updated_at) })].filter(Boolean).join(' · ')}</div></div>
      <${CardBadges} card=${c} noAnswer />
    </a>`);
  });
  return html`<${Sheet} title=${tr('Archiv {name}', { name: project.name })} onClose=${() => back(`#/board/${project.id}`)}>
    <p class="muted small">${tr('Was 30 Tage unverändert in „Erledigt“ liegt, kommt jede Nacht hierher. Die Suche (Strg+K) findet diese Deals auch.')}</p>
    <div class="toolbar"><${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Archiv durchsuchen')} /></div>
    <div class="list">
      ${rows}
      ${hits.length > limit && html`<button class="btn ghost full" onClick=${() => setLimit(limit + 100)}>${tr('Weitere anzeigen')}</button>`}
      ${hits.length === 0 && html`<p class="muted pad">${q ? tr('Keine Treffer im Archiv.') : tr('Das Archiv ist leer.')}</p>`}
    </div>
  <//>`;
}

// Ganze Projekte lassen sich nicht teilen, nur einzelne Deals (in der Karte unter „Teilen“).
// Bei einem fremden Projekt steht hier, von wem die geteilten Deals darin kommen.
function ProjectShare({ project }) {
  const { isGuest, idx } = useApp();
  if (isGuest || !project || idx.ownsProject(project.id)) return null;
  const owner = idx.ownerOf(project.id);
  return html`<div class="project-share"><span class="muted small"><${Icon} n="share" /> ${tr('Geteilt von')} ${idx.userName.get(owner) || owner}</span></div>`;
}

// Dringlichkeit als drei Balken (v88): hoch alle drei rot, mittel zwei, niedrig einer. Auf Board-Karten steht sie vor dem Titel.
function PrioBalken({ prio, label }) {
  const p = PRIO[prio];
  if (!p) return null;
  const t = tr('Dringlichkeit: {0}', { 0: p.label });
  return html`<span class=${'prio-bars pb-' + prio} title=${label ? undefined : t} role=${label ? undefined : 'img'}
    aria-label=${label ? undefined : t} aria-hidden=${label ? 'true' : undefined}><i></i><i></i><i></i></span>`;
}

function CardBadges({ card, noAnswer, ohnePrio, ohneWert }) {
  const { idx } = useApp();
  const p = !ohnePrio && PRIO[card.priority];
  const a = !noAnswer && idx.answerOf.get(card.id);
  // Nächste Aktivität des Deals, wie in Pipedrive: Symbol der Art und wann, rot wenn überfällig
  const akt = idx.nextAkt(card.id);
  const ai = akt && dueInfo(akt.faellig);
  const mehr = akt ? (idx.aktOfCard.get(card.id) || []).length - 1 : 0;
  // Wert aus Sales, bei gewonnen und verloren mit Haken oder durchgestrichen
  const vk = !ohneWert && idx.verkaufOf.get(card.id);
  if (!p && !a && !akt && !vk) return null;
  return html`<span class="badges">
    ${vk && html`<span class=${'vk-badge ' + vk.status} title=${tr('Sales: {0}{1}', { 0: VK[vk.status], 1: vk.wert != null ? `, ${eur(vk.wert)}` : '' })}>
      ${vk.status === 'gewonnen' && html`<${Icon} n="check" />`}${vk.wert != null ? eurKurz(vk.wert) : VK[vk.status]}</span>`}
    ${a && html`<span class="badge answer-badge" title=${`${a.from_name || a.from_email}: ${a.subject || tr('ohne Betreff')}`}>${tr('Antwort da')}</span>`}
    ${akt && html`<span class=${'akt-badge ' + ai.cls} title=${`${AKT[akt.art]?.label}${akt.titel ? `: ${akt.titel}` : ''}${mehr > 0 ? ` (dazu ${mehr} weitere)` : ''}`}>
      <${Icon} n=${AKT[akt.art]?.icon || 'bell'} />${ai.label}${aktZeit(akt) ? ` ${aktZeit(akt)}` : ''}</span>`}
    ${p && html`<span class=${'prio prio-' + card.priority}><${PrioBalken} prio=${card.priority} label />${p.label}</span>`}
  </span>`;
}

// Kleine Hinweise an Karten: neu seit dem letzten Öffnen, wer außer mir zuständig ist
function TeamMarks({ card }) {
  const { idx, me, users } = useApp();
  if (users.length < 2) return null;
  const name = (e) => (e === me ? 'Du' : idx.userName.get(e) || e);
  const all = assigneesOf(card);
  const others = all.filter((e) => e !== me).map(name);
  return html`${idx.mentionedMe(card) && html`<span class="badge mention-badge" title=${tr('Du wurdest in einer Notiz erwähnt')}>${tr('@ dich')}</span>`}
    ${idx.isNew(card) && html`<span class="badge new" title=${tr('Jemand anderes hat seit deinem letzten Öffnen etwas geändert')}>${tr('Neu')}</span>`}
    ${others.length > 0 && html`<span class="badge assignee" title=${tr('Zuständig: {0}', { 0: all.map(name).join(', ') })}>${others.map((n) => n.split(' ')[0]).join(', ')}</span>`}`;
}

// Board als Liste (v71): dieselben Deals mit denselben Filtern als sortierbare Tabelle, am Handy als Zeilen
// mit „Sortieren“. Die Sortierung merkt sich das Gerät. Höchstens 100 Zeilen, dann „Alle anzeigen“.
// Leere Werte (ohne Zuständige, ohne Aktivität, ohne Wert) stehen in beiden Richtungen hinten.
const LISTE_SPALTEN = [
  ['deal', tr('Deal')], ['spalte', tr('Spalte')], ['zustaendig', tr('Zuständig')], ['naechste', tr('Nächste Aktivität')],
  ['dringlichkeit', tr('Dringlichkeit')], ['wert', tr('Wert')], ['geaendert', tr('Geändert')],
];
const LISTE_ABSTEIGEND = new Set(['wert', 'geaendert']);
function DealListe({ list, cols, neuHref }) {
  const { idx, isMobile, isGuest, users, me } = useApp();
  const [sort, setSort] = useGeraet('crm-liste-sort', 'naechste');
  const [alle, setAlle] = useState(false);
  const spalten = LISTE_SPALTEN.filter(([k]) => !(k === 'wert' && isGuest) && !(k === 'zustaendig' && users.length < 2));
  const key = spalten.some(([k]) => k === sort.replace(/^-/, '')) ? sort.replace(/^-/, '') : 'naechste';
  const umgekehrt = sort.startsWith('-') && key === sort.slice(1);
  const stageNr = new Map(cols.map((x, i) => [x.id, i]));
  const name = (e) => (e === me ? 'Du' : idx.userName.get(e) || e);
  const zust = (c) => assigneesOf(c).map(name).join(', ');
  const wert = (c) => { const v = idx.verkaufOf.get(c.id); return v?.wert != null ? Number(v.wert) : null; };
  const wann = (c) => idx.nextAkt(c.id)?.faellig || '';
  const order = dealOrder(idx);
  const vergleich = {
    deal: (a, b) => a.title.localeCompare(b.title, 'de'),
    spalte: (a, b) => (stageNr.get(a.stage_id) ?? 99) - (stageNr.get(b.stage_id) ?? 99),
    zustaendig: (a, b) => zust(a).localeCompare(zust(b), 'de'),
    naechste: (a, b) => wann(a).localeCompare(wann(b)),
    dringlichkeit: (a, b) => prioRank(a) - prioRank(b),
    wert: (a, b) => (wert(b) ?? 0) - (wert(a) ?? 0),
    geaendert: byUpdatedDesc,
  }[key];
  const leer = { zustaendig: (c) => !zust(c), naechste: (c) => !wann(c), wert: (c) => wert(c) == null }[key] || (() => false);
  const sorted = [...list].sort((a, b) => (leer(a) - leer(b)) || (umgekehrt ? -vergleich(a, b) : vergleich(a, b)) || order(a, b));
  const shown = alle ? sorted : sorted.slice(0, 100);
  const pick = (k) => setSort(k === key && !umgekehrt ? '-' + k : k);
  const pfeil = (k) => (k !== key ? '' : (LISTE_ABSTEIGEND.has(k) !== umgekehrt ? '↓' : '↑'));
  const ariaSort = (k) => (k !== key ? 'none' : (LISTE_ABSTEIGEND.has(k) !== umgekehrt ? 'descending' : 'ascending'));

  const zelle = (c, k) => {
    if (k === 'spalte') return stageLabel(idx.stage.get(c.stage_id)?.name) || '';
    if (k === 'zustaendig') return zust(c) || html`<span class="muted">${tr('Niemand')}</span>`;
    if (k === 'naechste') {
      const a = idx.nextAkt(c.id);
      if (!a) return html`<span class="muted">${tr('Nichts geplant')}</span>`;
      const di = dueInfo(a.faellig);
      return html`<span class=${'akt-badge ' + (di?.cls || '')} title=${aktName(a)}><${Icon} n=${AKT[a.art]?.icon || 'bell'} />${di?.label}</span>
        <span class="liste-akt">${aktName(a)}</span>`;
    }
    if (k === 'dringlichkeit') return PRIO[c.priority] ? html`<span class=${'prio prio-' + c.priority}>${PRIO[c.priority].label}</span>` : '';
    if (k === 'wert') {
      const v = idx.verkaufOf.get(c.id);
      return v ? html`<span class=${'vk-badge ' + v.status} title=${tr('Sales: {0}', { 0: VK[v.status] })}>${v.status === 'gewonnen' && html`<${Icon} n="check" />`}${v.wert != null ? eurKurz(v.wert) : VK[v.status]}</span>` : '';
    }
    if (k === 'geaendert') return relDate(c.updated_at);
    return '';
  };
  const unter = (c) => [idx.person.get(c.person_id)?.name, idx.org.get(c.org_id)?.name].filter(Boolean).join(' · ');
  const mehr = sorted.length > shown.length && html`<button class="btn ghost sm full" onClick=${() => setAlle(true)}>${tr('Alle {n} anzeigen', { n: sorted.length })}</button>`;
  const leerText = list.length === 0 && html`<p class="muted pad">${tr('Keine Deals.')}</p>`;

  if (isMobile) {
    return html`<div class="deal-liste mobil">
      <div class="liste-sort">
        <label>${tr('Sortieren')}
          <select value=${key} onChange=${(e) => setSort(e.target.value)}>
            ${spalten.map(([k, l]) => html`<option key=${k} value=${k}>${l}</option>`)}
          </select></label>
        <button type="button" class="btn ghost sm" onClick=${() => pick(key)} aria-label=${tr('Reihenfolge umdrehen')} title=${tr('Reihenfolge umdrehen')}>${pfeil(key)}</button>
      </div>
      ${shown.map((c) => html`<a key=${c.id} class="liste-zeile" href=${`#/karte/${c.id}`}>
        <span class="card-title">${c.title}</span>
        ${unter(c) && html`<span class="card-meta">${unter(c)}</span>`}
        <span class="liste-zeile-foot"><span class="muted">${stageLabel(idx.stage.get(c.stage_id)?.name)}</span><${CardBadges} card=${c} /></span>
      </a>`)}
      ${mehr}${leerText}
    </div>`;
  }
  return html`<div class="deal-liste">
    <table class="liste-tab">
      <thead><tr>
        ${spalten.map(([k, l]) => html`<th key=${k} aria-sort=${ariaSort(k)} class=${'th-' + k}>
          <button type="button" class="liste-th" onClick=${() => pick(k)}>${l}<span class="liste-pfeil">${pfeil(k)}</span></button></th>`)}
      </tr></thead>
      <tbody>
        ${shown.map((c) => html`<tr key=${c.id} onClick=${(e) => { if (!e.target.closest('a')) go(`#/karte/${c.id}`); }}>
          ${spalten.map(([k]) => (k === 'deal'
    ? html`<td key=${k} class="td-deal"><a href=${`#/karte/${c.id}`}>${c.title}</a>${unter(c) && html`<span class="card-meta">${unter(c)}</span>`}</td>`
    : html`<td key=${k} class=${'td-' + k}>${zelle(c, k)}</td>`))}
        </tr>`)}
      </tbody>
    </table>
    ${leerText}
    <div class="liste-fuss">${mehr}${neuHref && html`<a class="btn sm" href=${neuHref}><${Icon} n="plus" />${tr('Neuer Deal')}</a>`}
      <span class="muted small">${sorted.length === 1 ? tr('1 Deal') : tr('{n} Deals', { n: sorted.length })}</span></div>
  </div>`;
}

// Karte auf dem Board (v88, Entwurf vom 06.12.2026): Balken der Dringlichkeit vor dem Titel, darunter Kontakt und Firma.
// Unten links, was ansteht (nächste Aktivität, Antwort, Neu), rechts Wert und die anderen Zuständigen.
function CardItem({ card, dragging, onDragStart, onDragEnd }) {
  const { idx, users, me } = useApp();
  const person = idx.person.get(card.person_id);
  const org = idx.org.get(card.org_id);
  const meta = [person?.name, org?.name].filter(Boolean).join(' · ');
  const vk = idx.verkaufOf.get(card.id);
  const dateien = idx.filesOf.get(card.id) || 0;
  const geteilt = (idx.sharesOf.get(card.id) || []).length > 0 || (idx.projectSharesOf.get(card.project_id) || []).length > 0;
  const andere = users.length < 2 ? [] : assigneesOf(card).filter((e) => e !== me);
  const name = (e) => idx.userName.get(e) || e;
  return html`<a class=${'card' + (dragging ? ' dragging' : '')} href=${`#/karte/${card.id}`} draggable="true"
      onDragStart=${(e) => { e.dataTransfer.setData('text/plain', String(card.id)); e.dataTransfer.effectAllowed = 'move'; onDragStart(); }}
      onDragEnd=${onDragEnd}>
    <div class="card-title"><${PrioBalken} prio=${card.priority} /><span>${card.title}</span></div>
    ${meta && html`<div class="card-meta" title=${meta}>${meta}</div>`}
    ${(card.labels || []).length > 0 && html`<div class="card-labels">${card.labels.slice(0, 3).map((l) => html`<span class="chip" key=${l}>${l}</span>`)}</div>`}
    <div class="card-foot">
      <${CardBadges} card=${card} ohnePrio ohneWert />
      ${idx.mentionedMe(card) && html`<span class="badge mention-badge" title=${tr('Du wurdest in einer Notiz erwähnt')}>${tr('@ dich')}</span>`}
      ${idx.isNew(card) && html`<span class="badge new" title=${tr('Jemand anderes hat seit deinem letzten Öffnen etwas geändert')}>${tr('Neu')}</span>`}
      <span class="card-end">
        ${dateien > 0 && html`<span class="files-mark" title=${dateien === 1 ? tr('1 Datei') : tr('{0} Dateien', { 0: dateien })}><${Icon} n="clip" />${dateien}</span>`}
        ${geteilt && html`<span class="shared-mark" title=${tr('Geteilt')}><${Icon} n="share" /></span>`}
        ${idx.pinned.has(card.id) && html`<span class="pin-mark" title=${tr('Angeheftet')}><${Icon} n="nadel" /></span>`}
        ${vk && html`<span class=${'card-wert ' + vk.status} title=${tr('Sales: {0}{1}', { 0: VK[vk.status], 1: vk.wert != null ? `, ${eur(vk.wert)}` : '' })}>
          ${vk.status === 'gewonnen' && html`<${Icon} n="check" />`}${vk.wert != null ? eurKurz(vk.wert) : VK[vk.status]}</span>`}
        ${andere.length > 0 && html`<span class="card-avs" title=${tr('Zuständig: {0}', { 0: assigneesOf(card).map((e) => (e === me ? tr('Du') : name(e))).join(', ') })}>
          ${andere.slice(0, 3).map((e) => html`<${Avatar} key=${e} name=${name(e)} />`)}</span>`}
      </span>
    </div>
  </a>`;
}

// Dateien an einer Karte (Storage-Bucket „dateien“, Pfad karten/<id>/<zeit>-<name>)
const fileLabel = (name) => name.replace(/^\d{10,}-/, '').replace(/_/g, ' ');
// Storage erlaubt nur einfache Zeichen: Umlaute ausschreiben, Akzente weg, Leerzeichen als _
const safeFileName = (name) => name.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae')
  .replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/\s+/g, '_').replace(/[^A-Za-z0-9._-]+/g, '-').slice(-120);
const fileSize = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

// Dateien einer Karte: laden, hochladen (Auswahl oder Ziehen und Ablegen), öffnen, löschen.
// Die Anzahl fürs Board wird dabei mitgeführt.
function useCardFiles(card) {
  const { actions } = useApp();
  const [files, setFiles] = useState(null);
  const [busy, setBusy] = useState(false);
  const prefix = card ? `karten/${card.id}` : '';
  async function load() {
    try {
      const list = await db.listFiles(prefix);
      setFiles(list);
      actions.setFileCount(card.id, list.length);
    } catch (e) { actions.fail(e); setFiles([]); }
  }
  useEffect(() => { if (card) load(); }, [card?.id]);

  async function upload(list) {
    if (!card || !list.length) return;
    setBusy(true);
    try {
      for (const f of list) {
        if (f.size > 25e6) { actions.notify(tr('„{name}“ ist größer als 25 MB.', { name: f.name })); continue; }
        await db.uploadFile(`${prefix}/${Date.now()}-${safeFileName(f.name)}`, f);
        await db.rpc('log_file', { cid: card.id, fname: f.name }).catch(() => {});
      }
      await load();
      actions.reloadHistory(card.id);
    } catch (err) { actions.fail(err); } finally { setBusy(false); }
  }
  async function open(f) {
    // Fenster sofort öffnen, sonst blockt das iPhone es nach dem Warten auf den Link
    const w = window.open('', '_blank');
    try {
      const url = await db.fileUrl(`${prefix}/${f.name}`);
      if (w) w.location.href = url; else location.href = url;
    } catch (e) { if (w) w.close(); actions.fail(e); }
  }
  async function del(f) {
    if (!confirm(tr('„{0}“ löschen?', { 0: fileLabel(f.name) }))) return;
    try { await db.removeFile(`${prefix}/${f.name}`); await load(); } catch (e) { actions.fail(e); }
  }
  return { files, busy, upload, open, del };
}

function FilesPanel({ card, cf }) {
  const { isGuest, idx } = useApp();
  const { files, busy, upload, open, del } = cf;
  const pick = (e) => { const list = [...e.target.files]; e.target.value = ''; upload(list); };
  return html`<section class="files">
    <h3><${Icon} n="clip" />${tr('Dateien')} ${files && html`<span class="count">${files.length}</span>`}
      <label class=${'btn sm' + (busy ? ' disabled' : '')}><${Icon} n="plus" />${busy ? tr('Lädt hoch …') : tr('Datei hinzufügen')}
        <input type="file" multiple hidden disabled=${busy} onChange=${pick} /></label></h3>
    ${files === null ? html`<p class="muted small">${tr('Lädt …')}</p>`
    : files.length === 0 ? html`<p class="files-empty">${tr('Word, PDF, Excel oder Fotos hierher ziehen oder „Datei hinzufügen“, bis 25 MB pro Datei.')}</p>`
      : files.map((f) => html`<div class="file-row" key=${f.name}>
        <button type="button" class="file-open" onClick=${() => open(f)}><${Icon} n="file" /><span class="ell">${fileLabel(f.name)}</span></button>
        <span class="muted small">${fileSize(f.metadata?.size || 0)} · ${shortDate(f.created_at)}</span>
        ${!isGuest && idx.ownsProject(card.project_id) && html`<button type="button" class="btn ghost xs danger" onClick=${() => del(f)}>${tr('Löschen')}</button>`}
      </div>`)}
  </section>`;
}

// Verlaufseintrag als Satz
function historyText(e, idx) {
  const d = e.detail;
  switch (e.kind) {
    case 'angelegt': return tr('hat den Deal angelegt');
    case 'spalte': return tr('hat ihn nach „{d}“ verschoben', { d });
    case 'dringlichkeit': return d ? tr('hat die Dringlichkeit auf „{0}“ gesetzt', { 0: PRIO[d]?.label || d }) : tr('hat die Dringlichkeit entfernt');
    case 'faellig': return d ? tr('hat „fällig am {0}“ gesetzt', { 0: new Date(d + 'T12:00').toLocaleDateString(locale()) }) : tr('hat die Fälligkeit entfernt');
    case 'zustaendig': return d ? tr('hat {0} zuständig gemacht', { 0: idx.userName.get(d.toLowerCase()) || d }) : tr('hat die Zuständigkeit entfernt');
    case 'nicht_zustaendig': return tr('hat {0} als zuständig entfernt', { 0: idx.userName.get((d || '').toLowerCase()) || d });
    case 'titel': return tr('hat den Titel geändert: „{d}“', { d });
    case 'projekt': return tr('hat ihn in die Pipeline „{d}“ verschoben', { d });
    case 'archiv': return d === 'ja' ? tr('hat ihn archiviert') : tr('hat ihn wiederhergestellt');
    case 'notiz': return tr('hat eine Notiz geschrieben');
    case 'erwaehnung': return tr('hat {0} erwähnt', { 0: idx.userName.get((d || '').toLowerCase()) || d });
    case 'datei': return tr('hat „{d}“ hochgeladen', { d });
    // Aktivitäten (29_aktivitaeten.sql), detail „art|datum|text“ bzw. „art|text“
    case 'aktivitaet':
    case 'aktivitaet_verschoben': {
      const [art, tag, text] = String(d || '').split('|');
      const was = text || AKT[art]?.label || tr('Aktivität');
      const wann = tag ? new Date(tag + 'T12:00').toLocaleDateString(locale()) : '';
      return e.kind === 'aktivitaet' ? tr('hat „{was}“ für {wann} geplant', { was, wann }) : tr('hat „{was}“ auf {wann} verschoben', { was, wann });
    }
    case 'aktivitaet_erledigt': {
      const [art, text] = String(d || '').split('|');
      return tr('hat „{0}“ erledigt', { 0: text || AKT[art]?.label || tr('Aktivität') });
    }
    // Sales (32_verkauf.sql), detail „alt|neu“ bzw. „status|grund“
    case 'verkauf_wert': {
      const [alt, neu] = String(d || '').split('|');
      if (!neu) return tr('hat den Wert entfernt');
      return alt ? tr('hat den Wert von {0} auf {1} geändert', { 0: eur(alt), 1: eur(neu) }) : tr('hat den Wert auf {0} gesetzt', { 0: eur(neu) });
    }
    case 'verkauf_status': {
      const [st, grund] = String(d || '').split('|');
      if (st === 'gewonnen') return tr('hat den Deal als gewonnen markiert');
      if (st === 'verloren') return tr('hat den Deal als verloren markiert{0}', { 0: grund ? tr(', Grund: „{grund}“', { grund }) : '' });
      return tr('hat den Deal auf „In Bearbeitung“ gesetzt');
    }
    default: return e.kind;
  }
}

// Deal-Fenster (v89, Entwurf „6 Deal innen“): oben Pipeline und Spalte als Chip, groß der Titel, darunter Dringlichkeit
// und Wert als Chips, dann eine ruhige Liste der Eigenschaften und Reiter für Zeitleiste, Notizen, Aktivitäten, Mails
// und Dateien. An einem bestehenden Deal gilt jede Änderung sofort, wie in Linear und Attio, mit „Rückgängig“ unten.
// Ein neuer Deal sammelt die Angaben und entsteht erst mit „Anlegen“, nach der Dublettenprüfung.
// Verlaufseinträge, die in der Zeitleiste schon als Notiz oder erledigte Aktivität stehen
const VERLAUF_DOPPELT = new Set(['notiz', 'erwaehnung', 'aktivitaet_erledigt']);
// Verlauf als Satz mit Person vorne. Auf Deutsch heißt es bei mir „Du hast“, nicht „Du hat“.
function verlaufSatz(actor, text, idx, me) {
  if (!actor) return html`<b>${tr('System')}</b> ${text}`;
  if (actor.toLowerCase() === me) return html`<b>${tr('Du')}</b> ${locale() === 'de-DE' ? text.replace(/^hat /, 'hast ') : text}`;
  return html`<b>${idx.userName.get(actor.toLowerCase()) || actor}</b> ${text}`;
}

function CardSheet({ id, query }) {
  const { idx, projects, stages, persons, organizations, cards, actions, isGuest, users, me, project_shares, aktivitaeten } = useApp();
  const kannSenden = useKannSenden();
  const isNew = id === 'neu';
  const card = isNew ? null : idx.card.get(Number(id));
  // Mails zum Deal: vom Kontakt, ohne Kontakt von allen Kontakten der Firma. Gäste sehen nie Mails.
  // Der eigene Kontakt bleibt außen vor, an ihm hängt sonst jede eigene Mail.
  const myName = norm(users.find((u) => u.email?.toLowerCase() === me)?.name);
  const notMe = (p) => p && !(myName && norm(p.name) === myName) && !(p.emails || []).some((e) => e.toLowerCase() === me);
  const mailPeople = (!card || isGuest ? [] : card.person_id ? [idx.person.get(card.person_id)]
    : card.org_id ? persons.filter((p) => p.org_id === card.org_id) : []).filter(notMe).map((p) => p.id);
  const firstStage = (pid) => stages.filter((s) => s.project_id === pid).sort(bySort)[0]?.id ?? null;
  // Bei einem bestehenden Deal steht hier nur der Titel beim Tippen, alles andere kommt direkt aus dem Deal.
  // Bei einem neuen Deal sammelt form alle Angaben bis „Anlegen“.
  const [form, setForm] = useState(() => {
    if (card) return { title: card.title, beschreibung: card.beschreibung || '' };
    const aktiv = (id) => projects.find((p) => p.id === Number(id))?.id;
    const pid = aktiv(query.get('projekt')) || aktiv(ls.get('crm-project')) || projects[0]?.id;
    const person = idx.person.get(Number(query.get('kontakt')));
    return {
      // Aus einer Mail angelegt: Betreff als Vorschlag für den Titel
      title: query.get('titel') || '',
      project_id: pid,
      stage_id: Number(query.get('spalte')) || firstStage(pid),
      person_id: person?.id ?? null,
      org_id: Number(query.get('firma')) || person?.org_id || null,
      priority: null,
      assignees: [],
      labels: [],
      beschreibung: '',
    };
  });
  const [busy, setBusy] = useState(false);
  // Sales (32_verkauf.sql): Wert und Verlustgrund als Text im Feld, gespeichert beim Verlassen des Felds
  // oder beim Zuklappen. Der Status speichert sofort, bei einem neuen Deal erst mit „Anlegen“.
  const vk = card ? idx.verkaufOf.get(card.id) : null;
  const [wertIn, setWertIn] = useState(() => wertText(vk?.wert));
  const [grundIn, setGrundIn] = useState(() => vk?.verlustgrund || '');
  const [neuStatus, setNeuStatus] = useState(null);
  const vkGesichert = useRef('');
  const [reiter, setReiter] = useState('alles');
  // Erhöhen öffnet im Reiter „Aktivitäten“ das Formular für eine neue
  const [aktNeu, setAktNeu] = useState(0);
  const [mehr, setMehr] = useState(30);
  const titleRef = useRef(null);
  const beschreibungRef = useRef(null);
  // Angefangene Notiz, damit Schließen nachfragt statt sie zu verlieren
  const noteRef = useRef(null);
  const cf = useCardFiles(card);
  const notizen = useNotes(card ? { card_id: card.id } : null);
  const mailDaten = useMails(card && !isGuest ? mailPeople : null);
  // Dateien ins Fenster ziehen: Hinweis zeigen, beim Ablegen hochladen. Daneben Abgelegtes öffnet der Browser nicht.
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  useEffect(() => {
    const stop = (e) => { if (hasFiles(e)) e.preventDefault(); };
    addEventListener('dragover', stop);
    addEventListener('drop', stop);
    return () => { removeEventListener('dragover', stop); removeEventListener('drop', stop); };
  }, []);
  const dropProps = card ? {
    onDragEnter: (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current += 1; setDropping(true); },
    onDragOver: (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } },
    onDragLeave: (e) => {
      if (!hasFiles(e)) return;
      dragDepth.current -= 1;
      if (dragDepth.current <= 0) { dragDepth.current = 0; setDropping(false); }
    },
    onDrop: (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDropping(false);
      cf.upload([...e.dataTransfer.files]);
    },
  } : {};
  useEffect(() => { if (isNew) titleRef.current?.focus(); }, []);
  // Öffnen zählt als gesehen, damit „Neu“ verschwindet
  useEffect(() => { if (card) actions.markSeen(card.id); }, [card?.id]);
  // Von außen geändert (anderes Gerät, Claude, Rückgängig): übernehmen, solange hier niemand im Feld tippt
  useEffect(() => {
    if (card && document.activeElement !== titleRef.current) setForm((f) => ({ ...f, title: card.title }));
  }, [card?.title]);
  useEffect(() => {
    if (card && document.activeElement !== beschreibungRef.current) setForm((f) => ({ ...f, beschreibung: card.beschreibung || '' }));
  }, [card?.beschreibung]);
  useEffect(() => {
    if (!card) return;
    setWertIn(wertText(vk?.wert));
    setGrundIn(vk?.verlustgrund || '');
  }, [vk?.wert, vk?.verlustgrund]);
  // Der Titel wächst mit dem Text
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
  }, [form.title, reiter]);
  // Angefangenes schützen: Browser-Zurück und Links fragen bei einer angefangenen Notiz oder einem
  // noch nicht angelegten Deal nach. Strg+S sichert, was gerade im Feld steht.
  // Die Funktionen kommen über leaveRef, damit die Listener immer den aktuellen Stand sehen.
  const leaveRef = useRef(null);
  useEffect(() => {
    const guard = () => {
      const l = leaveRef.current;
      l?.flush();
      if (!l || !l.unsaved()) return false;
      l.frage().then((ok) => { if (ok) { routeGuard = null; window.history.back(); } });
      return true;
    };
    routeGuard = guard;
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's' || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (!document.querySelector('.ask-overlay')) leaveRef.current?.speichern();
    };
    addEventListener('keydown', onKey);
    return () => {
      if (routeGuard === guard) routeGuard = null;
      removeEventListener('keydown', onKey);
    };
  }, []);
  const close = () => {
    routeGuard = null;
    back(isGuest ? '#/geteilt' : card ? `#/board/${card.project_id}` : `#/board/${form.project_id}`);
  };

  if (!isNew && !card) {
    return html`<${Sheet} title=${tr('Deal')} onClose=${close} seite><p class="muted">${tr('Diesen Deal gibt es nicht mehr.')}</p><//>`;
  }

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  // Der aktuelle Stand: beim bestehenden Deal aus dem Deal selbst, beim neuen aus dem Formular
  const cur = card ? {
    title: form.title, project_id: card.project_id, stage_id: card.stage_id, person_id: card.person_id ?? null,
    org_id: card.org_id ?? null, priority: card.priority ?? null, assignees: assigneesOf(card), labels: card.labels || [],
  } : form;
  // Bestehender Deal: sofort speichern, mit Meldung und „Rückgängig“. Neuer Deal: nur im Formular merken.
  function aendern(fields, meldung) {
    if (!card) { setForm((f) => ({ ...f, ...fields })); return; }
    const vorher = Object.fromEntries(Object.keys(fields).map((k) => [k, card[k] ?? null]));
    actions.patch('cards', card.id, fields);
    if (meldung) actions.notify(meldung, () => actions.patch('cards', card.id, vorher));
  }
  const fromMeeting = card?.meeting_id ? idx.meeting.get(card.meeting_id) : null;
  const wertNeu = parseWert(wertIn);
  const wertFalsch = Number.isNaN(wertNeu);
  const grundNeu = grundIn.trim() || null;
  const vkStatus = card ? vk?.status || (wertNeu > 0 ? 'offen' : null) : neuStatus || (wertNeu > 0 ? 'offen' : null);
  const vkDirty = !isGuest && !wertFalsch && (card
    ? (wertNeu !== (vk?.wert != null ? Number(vk.wert) : null) || (vk?.status === 'verloren' && grundNeu !== (vk.verlustgrund || null)))
    : !!vkStatus);
  // Schon beim Tippen ähnliche Deals zeigen (v83), ab 4 Zeichen. Ein Klick öffnet den vorhandenen Deal.
  const aehnliche = isNew && form.title.trim().length >= 4
    ? similarDeals({ title: form.title, person_id: form.person_id }, cards, (c) => idx.stage.get(c.stage_id)?.is_done, 3) : [];
  // Wert und Grund sichern, Status nur, wenn es die Zeile noch nicht gibt (dann „In Bearbeitung“).
  // Verlassen des Felds und Zuklappen kommen oft kurz nacheinander, dasselbe wird nur einmal gesendet.
  async function saveVk(cardId) {
    if (!vkDirty) return;
    const st = card ? vk?.status || 'offen' : vkStatus;
    const row = { wert: wertNeu, status: st, ...(st === 'verloren' ? { verlustgrund: grundNeu } : {}) };
    const sig = JSON.stringify([cardId, row]);
    if (vkGesichert.current === sig) return;
    vkGesichert.current = sig;
    try { await actions.saveVerkauf(cardId, row); } catch (e) { vkGesichert.current = ''; throw e; }
  }
  const setLabels = (labels) => aendern({ labels });
  const projStages = stages.filter((s) => s.project_id === cur.project_id).sort(bySort);

  function changeProject(pid) {
    if (pid === cur.project_id) return;
    const same = stages.find((s) => s.project_id === pid && s.name === idx.stage.get(cur.stage_id)?.name);
    aendern({ project_id: pid, stage_id: same?.id ?? firstStage(pid) },
      tr('In die Pipeline „{0}“ verschoben.', { 0: idx.project.get(pid)?.name || '' }));
  }
  function pickStage(sid) {
    if (sid === cur.stage_id) return;
    aendern({ stage_id: sid }, tr('Nach „{name}“ verschoben.', { name: stageLabel(idx.stage.get(sid)?.name || '') }));
  }
  function setPrio(k) {
    if (k === cur.priority) return;
    aendern({ priority: k }, k ? tr('Dringlichkeit auf „{0}“ gesetzt.', { 0: PRIO[k].label }) : tr('Dringlichkeit entfernt.'));
  }
  // Sales-Status: sofort gespeichert, ein angefangener Wert gleich mit. Gewonnen oder verloren schiebt den Deal
  // wie in Pipedrive aus der laufenden Arbeit nach „Erledigt“, mit „Rückgängig“.
  async function pickStatus(st) {
    if (!card) { setNeuStatus(st); return; }
    if (wertFalsch) { actions.notify(tr('Beim Wert steht keine Zahl. Bitte z. B. 25.000 eintragen.')); return; }
    const before = vk ? { status: vk.status, wert: vk.wert, verlustgrund: vk.verlustgrund ?? null, abgeschlossen_am: vk.abgeschlossen_am ?? null } : null;
    try {
      await actions.saveVerkauf(card.id, { status: st, wert: wertNeu, ...(st === 'verloren' ? { verlustgrund: grundNeu } : {}) });
    } catch { return; }
    if (st === 'offen') return;
    const doneStage = projStages.find((s) => s.is_done);
    const prevStage = card.stage_id;
    const undo = async () => {
      if (before) await actions.saveVerkauf(card.id, before); else await actions.removeVerkauf(card.id);
      if (prevStage !== doneStage?.id) await actions.patch('cards', card.id, { stage_id: prevStage });
    };
    if (doneStage && prevStage !== doneStage.id) {
      await actions.patch('cards', card.id, { stage_id: doneStage.id });
      actions.notify(tr('Als {0} markiert und nach „{name}“ verschoben.', { 0: VK[st].toLowerCase(), name: stageLabel(doneStage.name) }), undo);
    } else actions.notify(tr('Als {0} markiert.', { 0: VK[st].toLowerCase() }), undo);
  }
  // Wert oder Grund beim Verlassen des Felds sichern
  function blurVk() {
    if (!wertFalsch) setWertIn(wertText(wertNeu));
    if (card && vkDirty) saveVk(card.id).catch(() => {});
  }
  async function outOfSales() {
    if (!confirm(tr('Diesen Deal aus Sales nehmen? Wert und Status werden gelöscht, der Deal bleibt.'))) return;
    try {
      await actions.removeVerkauf(card.id);
      vkGesichert.current = '';
      setWertIn('');
      setGrundIn('');
    } catch { /* Meldung kommt über fail */ }
  }
  // „Warte auf Antwort“: nach „Feedback …“ schieben und die Wiedervorlage setzen, beides sofort gespeichert
  const waitStage = projStages.find((s) => stageKind(s) === 'waiting');
  const toWait = waitStage && cur.stage_id !== waitStage.id;
  // „Wieder vorlegen in …“: seit 08.11.2026 eine Aktivität „Wiedervorlage“ am Deal. Erst die Aktivität,
  // dann die Spalte, sonst legt die Datenbank beim Verschieben nach „Feedback“ noch eine in 7 Tagen an.
  async function followUp(days) {
    if (!card) return;
    const stageId = toWait ? waitStage.id : cur.stage_id;
    const due = await actions.wiederVorlegen(card, days);
    if (stageId !== card.stage_id) await actions.patch('cards', card.id, { stage_id: stageId });
    actions.notify(tr('Wiedervorlage {0} angelegt.', { 0: dueInfo(due)?.label || '' }));
  }
  function pickPerson(pid) {
    const p = idx.person.get(pid);
    aendern({ person_id: pid, ...(pid && !cur.org_id && p?.org_id ? { org_id: p.org_id } : {}) },
      pid ? tr('Kontakt geändert.') : tr('Kontakt entfernt.'));
  }
  const pickOrg = (oid) => aendern({ org_id: oid }, oid ? tr('Firma geändert.') : tr('Firma entfernt.'));
  // Titel: gespeichert beim Verlassen des Felds oder mit Enter. Leer geht nicht, dann bleibt der alte.
  function saveTitle() {
    if (!card || isGuest) return;
    const t = form.title.trim();
    if (!t || t === card.title) { if (form.title !== card.title) set('title', card.title); return; }
    set('title', t);
    aendern({ title: t }, tr('Titel geändert.'));
  }
  // Beschreibung (v94, 49_deal_beschreibung.sql): wie der Titel beim Verlassen des Felds gespeichert, leer löscht sie
  function saveBeschreibung() {
    if (!card || isGuest) return;
    const b = (form.beschreibung || '').trim();
    if (b === (card.beschreibung || '')) return;
    aendern({ beschreibung: b || null }, b ? tr('Beschreibung geändert.') : tr('Beschreibung entfernt.'));
  }
  // Was noch im Feld steht, sichern (beim Schließen und vor dem Wechsel auf eine andere Seite)
  function flush() {
    if (!card) return;
    saveTitle();
    saveBeschreibung();
    if (vkDirty) saveVk(card.id).catch(() => {});
  }
  // Neuer Deal: anlegen mit Wert, vorher die Dublettenprüfung (v83). Ergebnis: der Deal oder null.
  async function persist() {
    const title = form.title.trim();
    if (!title || busy) return null;
    if ((await actions.dealPruefen({ title, person_id: form.person_id })) !== 'create') return null;
    setBusy(true);
    try {
      const saved = await actions.save('cards', { ...form, title, beschreibung: form.beschreibung.trim() || null });
      await saveVk(saved.id);
      return saved;
    } catch { return null; /* Meldung kommt über fail */ } finally { setBusy(false); }
  }
  // Ein neuer Deal bekommt nach dem Anlegen seine eigene Adresse und öffnet sich dort mit allen Reitern
  async function anlegen(e) {
    e?.preventDefault();
    const saved = await persist();
    if (saved) { routeGuard = null; go(`#/karte/${saved.id}`, true); }
  }
  async function speichern() {
    if (isNew) { anlegen(); return; }
    document.activeElement?.blur?.();
    flush();
    if (noteRef.current?.pending() && !(await noteRef.current.save())) return;
    actions.notify(tr('Alles gespeichert.'));
  }
  // „Speichern und schließen“ (v94): sichert alles, auch eine angefangene Notiz, und schließt ohne Rückfrage.
  // Ein neuer Deal wird angelegt und das Fenster geht zu, mit „Rückgängig“ in der Meldung.
  async function fertig() {
    if (isNew) {
      const saved = await persist();
      if (!saved) return;
      close();
      actions.notify(tr('„{title}“ in {name} angelegt.', { title: saved.title, name: idx.project.get(saved.project_id)?.name || '' }),
        () => actions.remove('cards', saved.id));
      return;
    }
    document.activeElement?.blur?.();
    flush();
    if (noteRef.current?.pending() && !(await noteRef.current.save())) return;
    close();
  }
  const unsaved = () => (isNew ? !!form.title.trim() : !!noteRef.current?.pending());
  // Rückfrage bei Angefangenem (v83, statt confirm). true heißt: weitergehen, weil gespeichert oder verworfen.
  async function frage() {
    const v = await actions.ask({
      title: isNew ? tr('Deal anlegen?') : tr('Notiz speichern?'),
      text: isNew ? tr('Der neue Deal ist noch nicht angelegt.') : tr('Deine Notiz an „{title}“ ist noch nicht gespeichert.', { title: card.title }),
      buttons: [
        { label: tr('Weiter bearbeiten'), value: 'cancel', kind: 'ghost' },
        { label: tr('Verwerfen'), value: 'discard', kind: 'danger' },
        { label: isNew ? tr('Anlegen') : tr('Notiz speichern'), value: 'save', kind: 'primary' },
      ],
    });
    if (v === 'discard') return true;
    if (v === 'save') return isNew ? !!(await persist()) : !!(await noteRef.current?.save());
    return false;
  }
  leaveRef.current = { unsaved, frage, speichern, flush };
  // Schließen, Zurück-Pfeil und Escape: Felder sichern, Angefangenes nur nach Rückfrage verwerfen
  async function leave() {
    flush();
    if (!unsaved() || (await frage())) close();
  }
  async function archive() {
    const an = !card.archived;
    try {
      await actions.save('cards', { id: card.id, archived: an });
      actions.notify(an ? tr('Archiviert.') : tr('Wiederhergestellt.'), () => actions.save('cards', { id: card.id, archived: !an }).catch(() => {}));
    } catch { /* fail */ }
  }
  // Deal-Link (v83): öffnet den Deal direkt, in der App auch aus Notizen und Mails heraus
  async function kopiereLink() {
    const url = `${APP_URL}#/karte/${card.id}`;
    try {
      await navigator.clipboard.writeText(url);
      actions.notify(tr('Link auf „{title}“ kopiert.', { title: card.title }));
    } catch { actions.notify(url); }
  }
  // Löschen gibt es seit v79 nicht mehr (wie im beQ-CRM): Ein Deal kommt ins Archiv und lässt sich von dort zurückholen.
  // Teilen mit Gästen (z. B. Geschäftspartner): sie sehen nur diese Karte.
  // Teilen und in andere Pipelines schieben darf nur, wem die Pipeline des Deals gehört.
  const ownProject = !card || idx.ownsProject(card.project_id);
  const guests = users.filter((u) => u.email !== me);
  const shares = card ? idx.sharesOf.get(card.id) || [] : [];
  async function toggleShare(u) {
    const row = shares.find((x) => x.email.toLowerCase() === u.email);
    try {
      if (row) await actions.drop('card_shares', row.id);
      else await actions.save('card_shares', { card_id: card.id, email: u.email });
    } catch { /* fail */ }
  }
  const sharedNames = shares.map((x) => idx.userName.get(x.email.toLowerCase()) || x.email);
  // Zuständig: mehrere möglich, jedes Häkchen wird sofort gespeichert.
  // Sieht eine neu eingetragene Person die Karte noch nicht, wird sie nur nach Rückfrage geteilt.
  async function toggleAssignee(email) {
    const list = cur.assignees.includes(email) ? cur.assignees.filter((x) => x !== email) : [...cur.assignees, email];
    if (!card) { set('assignees', list); return; }
    await actions.patch('cards', card.id, { assignees: list });
    if (!list.includes(email)) return;
    const u = users.find((x) => x.email === email);
    if (!isGuest && ownProject && u && !idx.visibleFor(card, email)
        && confirm(tr('{name} sieht diesen Deal noch nicht. Für {name} freigeben?', { name: u.name }))) {
      try {
        await actions.save('card_shares', { card_id: card.id, email });
        actions.notify(tr('{name} sieht diesen Deal jetzt auch.', { name: u.name }));
      } catch { /* fail */ }
    }
  }
  // Ich zuerst, dann alle anderen Nutzer nach Namen
  const assigneeOptions = [...users].sort((a, b) => (b.email === me) - (a.email === me) || a.name.localeCompare(b.name, 'de'))
    .map((u) => ({ value: u.email, label: u.email === me ? `${u.name} (ich)` : u.name, short: u.email === me ? tr('Ich') : u.name }));
  const history = card ? idx.historyOf.get(card.id) || [] : [];
  const guestProjects = new Set(project_shares.filter((x) => x.email.toLowerCase() === me).map((x) => x.project_id));
  const person = idx.person.get(cur.person_id);
  const org = idx.org.get(cur.org_id);
  const answer = card && !isGuest ? idx.answerOf.get(card.id) : null;
  const proj = idx.project.get(cur.project_id);
  const stage = idx.stage.get(cur.stage_id);
  // In welche Pipelines darf der Deal? Gäste nur beim Anlegen in ganz geteilte, sonst nur, wem die Pipeline gehört.
  const pipelines = (isGuest && !isNew) || !ownProject ? [] : projects.filter((p) => !isGuest || guestProjects.has(p.id));
  const akts = card ? aktivitaeten.filter((a) => a.card_id === card.id) : [];
  const offen = akts.filter((a) => !a.erledigt_at).sort(byAkt);
  const zeigeMails = !!card && !isGuest && mailPeople.length > 0;
  const zuReiter = (k) => { setReiter(k); setAktNeu(0); };
  const neueAkt = () => { setReiter('akt'); setAktNeu((n) => n + 1); };

  // ---- Kopf: Pipeline und Spalte als Chip, rechts die Knöpfe ----
  const ort = html`<${Klapp} cls="chip ort-chip" style=${pcs(proj)} titel=${tr('Pipeline und Spalte ändern')}
    label=${html`<span class="ort-punkt"></span><span class="ell">${proj?.name || tr('Pipeline')}</span><span class="leise">/</span><span class="ell ort-spalte">${stage ? stageLabel(stage.name) : tr('Spalte')}</span><${Icon} n="down" />`}>
    ${(zu) => html`
      <div class="klapp-h">${tr('Spalte')}</div>
      ${projStages.map((s) => html`<button type="button" key=${s.id} class=${'klapp-i' + (s.id === cur.stage_id ? ' on' : '')}
        onClick=${() => { zu(); pickStage(s.id); }}><span class="ell">${stageLabel(s.name)}</span>${s.id === cur.stage_id && html`<${Icon} n="check" />`}</button>`)}
      ${pipelines.length > 1 && html`<div class="klapp-h">${tr('Pipeline')}</div>
        ${pipelines.map((p) => html`<button type="button" key=${'p' + p.id} class=${'klapp-i' + (p.id === cur.project_id ? ' on' : '')} style=${pcs(p)}
          onClick=${() => { zu(); changeProject(p.id); }}><span class="ort-punkt"></span><span class="ell">${p.name}${p.archiviert ? tr(' (archiviert)') : ''}</span>${p.id === cur.project_id && html`<${Icon} n="check" />`}</button>`)}`}`}
  <//>`;
  const pinned = card && idx.pinned.has(card.id);
  // Anheften (v81): nur für mich, ändert nichts am Deal
  const pinBtn = card && !isGuest && html`<button type="button" class=${'icon-btn pin-btn' + (pinned ? ' on' : '')}
    aria-pressed=${pinned} aria-label=${pinned ? tr('Angeheftet') : tr('Anheften')} onClick=${() => (pinned ? actions.loesen(card.id) : actions.anheften(card.id))}
    title=${pinned ? tr('Lösen, dann verschwindet der Deal aus der Leiste oben auf dem Board') : tr('Anheften, dann steht der Deal oben auf dem Board. Das siehst nur du.')}>
    <${Icon} n="nadel" /></button>`;
  const schliessen = html`<button type="button" class="icon-btn nur-breit" onClick=${leave} aria-label=${tr('Schließen')} title=${tr('Schließen (Esc)')}><${Icon} n="close" /></button>`;
  // Statt des X beim bestehenden Deal (v94), damit niemand glaubt, Schließen verwerfe etwas. Am Handy nur das Häkchen.
  const fertigBtn = html`<button type="button" class="btn primary sm deal-fertig" disabled=${busy || (isNew && !form.title.trim())}
    onClick=${fertig} title=${tr('Speichern und schließen')} aria-label=${tr('Speichern und schließen')}><${Icon} n="check" /><span class="lang">${tr('Speichern und schließen')}</span></button>`;
  const headActions = card ? html`${pinBtn}
    <button type="button" class="icon-btn nur-breit" onClick=${kopiereLink} aria-label=${tr('Link kopieren')}
      title=${tr('Link auf diesen Deal kopieren, etwa für eine Mail oder Notiz')}><${Icon} n="link" /></button>
    <${ClaudeButton} prompt=${claudeAsk.deal(card)} cls="icon-btn" label="" />
    <${Klapp} cls="icon-btn" rechts titel=${tr('Mehr')} label=${html`<${Icon} n="more" />`}>
      ${(zu) => html`
        <button type="button" class="klapp-i" onClick=${() => { zu(); kopiereLink(); }}><${Icon} n="link" />${tr('Link kopieren')}</button>
        ${!isGuest && html`<button type="button" class="klapp-i" onClick=${() => { zu(); archive(); }}><${Icon} n="archiv" />${card.archived ? tr('Wiederherstellen') : tr('Archivieren')}</button>`}
        <p class="klapp-meta">${tr('Angelegt')} ${fullDate(card.created_at)}<br />${tr('Zuletzt geändert')} ${relDate(card.updated_at)}</p>`}
    <//>
    ${fertigBtn}`
    : html`${fertigBtn}${schliessen}`;

  // ---- Dringlichkeit und Wert als Chips ----
  const prioChip = html`<${Klapp} cls=${'chip pill' + (cur.priority ? '' : ' leer')} titel=${tr('Dringlichkeit')}
    label=${html`${cur.priority ? html`<${PrioBalken} prio=${cur.priority} label />${PRIO[cur.priority].label}` : tr('Dringlichkeit')}<${Icon} n="down" />`}>
    ${(zu) => [...Object.entries(PRIO), [null, { label: tr('Keine') }]].map(([k, p]) => html`<button type="button" key=${k || 'keine'}
      class=${'klapp-i' + (cur.priority === k ? ' on' : '')} onClick=${() => { zu(); setPrio(k); }}>
      ${k ? html`<${PrioBalken} prio=${k} label />` : html`<span class="prio-bars"><i></i><i></i><i></i></span>`}<span class="ell">${p.label}</span>${cur.priority === k && html`<${Icon} n="check" />`}</button>`)}
  <//>`;
  const vkZeigen = card ? vk : vkStatus ? { wert: wertFalsch ? null : wertNeu, status: vkStatus } : null;
  const wertChip = !isGuest && html`<${Klapp} cls=${'chip pill' + (vkZeigen ? ' vk-' + vkZeigen.status : ' leer')} titel=${tr('Wert und Status')} onZu=${blurVk}
    label=${vkZeigen ? html`<span class="vk-punkt"></span>${vkZeigen.wert ? eur(vkZeigen.wert) : tr('ohne Wert')} · ${VK[vkZeigen.status]}<${Icon} n="down" />`
      : html`<${Icon} n="euro" />${tr('Wert')}<${Icon} n="down" />`}>
    <div class="wert-box">
      <label class="field"><span>${tr('Wert netto')}</span>
        <div class="money-input">
          <input inputmode="decimal" value=${wertIn} placeholder="z. B. 25.000" aria-invalid=${wertFalsch ? 'true' : 'false'}
            onInput=${(e) => setWertIn(e.target.value)} onBlur=${blurVk}
            onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }} />
          <span aria-hidden="true">€</span>
        </div></label>
      ${wertFalsch && html`<p class="small vk-fehler">${tr('Bitte eine Zahl eintragen, z. B. 25.000 oder 1,2 Mio.')}</p>`}
      <div class="field"><span>${tr('Sales')}</span>
        <div class="seg wrap">${VK_STATUS.map(([k, l]) => html`<button type="button" key=${k}
          class=${'seg-btn vk-btn vk-' + k + (vkStatus === k ? ' on' : '')} onClick=${() => pickStatus(k)}>${l}</button>`)}</div>
      </div>
      ${vkStatus === 'verloren' && html`<label class="field"><span>${tr('Grund für verloren')}</span>
        <input value=${grundIn} placeholder=${tr('z. B. Preis, Zeitpunkt, anderer Anbieter')} onInput=${(e) => setGrundIn(e.target.value)} onBlur=${blurVk}
          onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }} /></label>`}
      ${vk && html`<p class="muted small vk-meta">${vk.status === 'offen' ? tr('Steht im Reiter Sales unter den offenen Deals.')
        : tr('{0} am', { 0: VK[vk.status] })}
        ${vk.status !== 'offen' && html`<input type="date" class="vk-datum" value=${vk.abgeschlossen_am || ''} aria-label=${tr('Abschlussdatum')}
          onChange=${(e) => actions.saveVerkauf(card.id, { abgeschlossen_am: e.target.value || null }).catch(() => {})} />`}
        <button type="button" class="btn link sm" onClick=${outOfSales}>${tr('Aus Sales nehmen')}</button></p>`}
    </div>
  <//>`;

  // ---- Eigenschaften: links die Bezeichnung, rechts der Wert zum Anklicken ----
  const zeile = (icon, label, inhalt, cls = '') => html`<div class=${'eig-z' + (cls ? ' ' + cls : '')}><dt><${Icon} n=${icon} />${label}</dt><dd>${inhalt}</dd></div>`;
  const anrufe = person ? (person.phones || []).filter((ph) => telHref(ph)).slice(0, 2) : [];
  const kontaktKnoepfe = person && html`<span class="eig-knoepfe">
    ${anrufe.map((ph) => html`<a key=${ph} class="icon-btn" href=${telHref(ph)} title=${tr('{0} anrufen: {1}', { 0: person.name, 1: ph })}
      aria-label=${tr('{0} anrufen', { 0: person.name })} data-person=${person.id} data-card=${card?.id || ''}><${Icon} n="phone" /></a>`)}
    ${person.emails?.[0] && html`<a class="icon-btn" href=${kannSenden && card ? `#/mail/neu?an=${encodeURIComponent(person.emails[0])}&karte=${card.id}` : 'mailto:' + person.emails[0]}
      title=${tr('Mail an {0} schreiben', { 0: person.name })} aria-label=${tr('Mail an {0} schreiben', { 0: person.name })}><${Icon} n="mail" /></a>`}
  </span>`;
  const naechste = offen[0];
  const naechsteInfo = naechste && dueInfo(naechste.faellig);
  // Feste Leiste am Handy (v90, Entwurf „Handy“): Anrufen, Mail und Notiz unten, wo der Daumen ist.
  // Mehrere Nummern klappen nach oben auf. Notiz springt zum Notizfeld, nötigenfalls erst in den Reiter „Alles“.
  const alleAnrufe = person ? (person.phones || []).filter((ph) => telHref(ph)) : [];
  const mailHref = person?.emails?.[0] ? (kannSenden && card ? `#/mail/neu?an=${encodeURIComponent(person.emails[0])}&karte=${card.id}` : 'mailto:' + person.emails[0]) : null;
  function notizSchreiben() {
    if (reiter === 'alles' || reiter === 'notizen') noteRef.current?.focus();
    else { zuReiter('alles'); setTimeout(() => noteRef.current?.focus()); }
  }
  const leiste = card && html`<div class="deal-leiste">
    ${alleAnrufe.length > 1 ? html`<${Klapp} cls="btn" oben titel=${tr('Anrufen')} label=${html`<${Icon} n="phone" />${tr('Anrufen')}`}>
        ${(zu) => alleAnrufe.map((ph) => html`<a key=${ph} class="klapp-i" href=${telHref(ph)} data-person=${person.id} data-card=${card.id} onClick=${zu}><${Icon} n="phone" />${ph}</a>`)}
      <//>`
    : alleAnrufe.length ? html`<a class="btn" href=${telHref(alleAnrufe[0])} data-person=${person.id} data-card=${card.id}
        title=${tr('{0} anrufen: {1}', { 0: person.name, 1: alleAnrufe[0] })}><${Icon} n="phone" />${tr('Anrufen')}</a>`
      : html`<button type="button" class="btn" disabled title=${tr('Am Kontakt steht keine Telefonnummer.')}><${Icon} n="phone" />${tr('Anrufen')}</button>`}
    ${mailHref ? html`<a class="btn" href=${mailHref} title=${tr('Mail an {0} schreiben', { 0: person.name })}><${Icon} n="mail" />${tr('Mail')}</a>`
      : html`<button type="button" class="btn" disabled title=${tr('Am Kontakt steht keine Mailadresse.')}><${Icon} n="mail" />${tr('Mail')}</button>`}
    <button type="button" class="btn primary" onClick=${notizSchreiben}><${Icon} n="edit" />${tr('Notiz')}</button>
  </div>`;
  // Beschreibung über den Reitern (v94): worum es bei dem Deal allgemein geht. Gäste lesen sie nur, leer sehen sie nichts.
  const beschreibungFeld = isGuest && !isNew
    ? (card.beschreibung && html`<section class="deal-beschreibung"><h3>${tr('Beschreibung')}</h3><p class="beschreibung-text">${card.beschreibung}</p></section>`)
    : html`<section class="deal-beschreibung"><label for="deal-beschreibung">${tr('Beschreibung')}</label>
      <textarea id="deal-beschreibung" ref=${beschreibungRef} rows="2" value=${form.beschreibung} placeholder=${tr('Worum geht es bei diesem Deal allgemein?')}
        onInput=${(e) => set('beschreibung', e.target.value)} onBlur=${saveBeschreibung}
        onKeyDown=${(e) => { if (e.key === 'Escape' && card) { e.stopPropagation(); set('beschreibung', card.beschreibung || ''); setTimeout(() => e.target.blur()); } }}></textarea></section>`;
  const eigenschaften = html`<dl class="eig">
    ${isGuest && !isNew
    ? zeile('person', tr('Kontakt'), (person || org) ? html`<span class="ell">${[person?.name, org?.name].filter(Boolean).join(' · ')}</span>${kontaktKnoepfe}`
      : html`<span class="leer-t">${tr('Niemand')}</span>`)
    : html`
      ${zeile('person', tr('Kontakt'), html`<${Combobox} still items=${persons} value=${cur.person_id} onChange=${pickPerson} placeholder=${tr('Kontakt suchen oder neu anlegen')}
        label=${(p) => p.name} sub=${(p) => idx.org.get(p.org_id)?.name} href=${(p) => `#/kontakt/${p.id}`}
        onCreate=${async (name) => (await actions.save('persons', { name })).id} />${kontaktKnoepfe}`)}
      ${zeile('building', tr('Firma'), html`<${Combobox} still items=${organizations} value=${cur.org_id} onChange=${pickOrg} placeholder=${tr('Firma suchen oder neu anlegen')}
        label=${(o) => o.name} href=${(o) => `#/firma/${o.id}`}
        onCreate=${async (name) => (await actions.save('organizations', { name })).id} />`)}`}
    ${users.length > 1 && zeile('users', tr('Zuständig'), html`<${MultiPick} options=${assigneeOptions} value=${cur.assignees} onToggle=${toggleAssignee} empty=${tr('Niemand')} />`)}
    ${card && zeile('clock', tr('Nächster Schritt'), naechste
      ? html`<button type="button" class=${'akt-badge naechste ' + (naechsteInfo?.cls || '')} onClick=${() => zuReiter('akt')} title=${tr('Zu den Aktivitäten')}>
          <span class="ell">${aktName(naechste)}</span> · ${naechsteInfo?.label}${aktZeit(naechste) ? ` ${aktZeit(naechste)}` : ''}</button>`
      : html`<button type="button" class="eig-leer" onClick=${neueAkt}>${tr('Nichts geplant')} · <span class="eig-plan">${tr('Planen')}</span></button>`)}
    ${zeile('tag', tr('Labels'), html`<${InlineLabels} value=${cur.labels} onChange=${setLabels} />`)}
    ${card && !isGuest && ownProject && guests.length > 0 && zeile('share', tr('Geteilt mit'), html`<div class="chips">${guests.map((u) => html`<button type="button" key=${u.email}
        class=${'chip toggle share' + (shares.some((x) => x.email.toLowerCase() === u.email) ? ' on' : '')} aria-pressed=${shares.some((x) => x.email.toLowerCase() === u.email)}
        onClick=${() => toggleShare(u)}>${u.name}</button>`)}</div>`, 'eig-teilen')}
    ${card && !isGuest && ownProject && guests.length > 0 && html`<p class="eig-hinweis muted small">${sharedNames.length
      ? tr('{0} sieht diesen Deal und seine Notizen, außer denen mit Schloss. Mails, Meetings und andere Deals nicht.', { 0: sharedNames.join(', ') })
      : tr('Nur du siehst diesen Deal. Antippen, um ihn zu teilen.')}</p>`}
    ${card && !isGuest && !ownProject && zeile('share', tr('Geteilt von'), html`<span>${idx.userName.get(idx.ownerOf(card.project_id)) || idx.ownerOf(card.project_id)}</span>`)}
    ${fromMeeting && zeile('video', tr('Meeting'), html`<a class="ell" href=${`#/meeting/${fromMeeting.id}`}>${fromMeeting.title}</a><span class="muted small">${shortDate(fromMeeting.held_at)}</span>`)}
  </dl>`;

  // ---- Reiter: Alles als Zeitleiste, dazu Notizen, Aktivitäten, Mails und Dateien ----
  const REITER = card ? [
    ['alles', tr('Alles'), null],
    ['notizen', tr('Notizen'), notizen.notes?.length],
    ['akt', tr('Aktivitäten'), offen.length],
    ...(zeigeMails ? [['mails', tr('Mails'), mailDaten.mails?.length]] : []),
    ['dateien', tr('Dateien'), cf.files?.length],
  ] : [];
  const feed = card && reiter === 'alles' ? [
    ...(notizen.notes || []).map((n) => ({ k: 'n' + n.id, t: ts(n.created_at), n })),
    ...(zeigeMails ? mailDaten.mails || [] : []).map((m) => ({ k: 'm' + m.id, t: ts(m.sent_at), m })),
    ...akts.filter((a) => a.erledigt_at).map((a) => ({ k: 'a' + a.id, t: ts(a.erledigt_at), a })),
    ...history.filter((e) => !VERLAUF_DOPPELT.has(e.kind)).map((e) => ({ k: 'h' + e.id, t: ts(e.at), e })),
  ].sort((a, b) => b.t - a.t) : [];
  const laedt = notizen.notes === null || (zeigeMails && mailDaten.mails === null);
  const zl = (icon, k, inhalt, cls = '') => html`<div class=${'zl' + (cls ? ' ' + cls : '')} key=${k}><span class="zl-ico"><${Icon} n=${icon} /></span><div class="zl-main">${inhalt}</div></div>`;
  const zeitleiste = html`<div class="zeitleiste">
    ${offen.map((a) => {
    const di = dueInfo(a.faellig);
    return zl(AKT[a.art]?.icon || 'bell', 'o' + a.id, html`<div class="zl-zeile">
        <button type="button" class="zl-text zl-link" onClick=${() => zuReiter('akt')} title=${tr('Ändern')}><b>${aktName(a)}</b>
          <span class=${'akt-when ' + (di?.cls || '')}>${di?.label}${aktZeit(a) ? ` ${aktZeit(a)}` : ''}</span></button>
        <${AktAnruf} akt=${a} />
        <button type="button" class="check" onClick=${() => actions.aktErledigt(a)} title=${tr('Erledigt')} aria-label=${tr('{0} erledigt', { 0: aktName(a) })}><${Icon} n="check" /></button>
      </div>`, 'geplant');
  })}
    ${feed.slice(0, mehr).map((x) => (x.n ? zl('note', x.k, html`<${NoteItem} note=${x.n} onSave=${notizen.update} onDelete=${notizen.remove} />`, 'zl-notiz')
    : x.m ? zl('mail', x.k, html`<${EmailItem} mail=${x.m} people=${mailDaten.people.get(x.m.id)} />`, 'zl-mail')
      : x.a ? zl(AKT[x.a.art]?.icon || 'check', x.k, html`<div class="zl-zeile"><span class="zl-text">${verlaufSatz(x.a.erledigt_von, tr('hat „{0}“ erledigt', { 0: aktName(x.a) }), idx, me)}
          ${ergebnisName(x.a) && html` <span class=${'akt-erg erg-' + x.a.ergebnis}>${ergebnisName(x.a)}</span>`}</span><span class="zl-wann">${relDate(x.a.erledigt_at)}</span></div>`, 'klein')
        : zl('lines', x.k, html`<div class="zl-zeile"><span class="zl-text">${verlaufSatz(x.e.actor, historyText(x.e, idx), idx, me)}</span>
          <span class="zl-wann" title=${fullDate(x.e.at)}>${relDate(x.e.at)}</span></div>`, 'klein')))}
    ${feed.length > mehr && html`<button type="button" class="btn link sm" onClick=${() => setMehr(mehr + 50)}>${tr('Ältere anzeigen')}</button>`}
    ${laedt && html`<p class="muted small">${tr('Lädt …')}</p>`}
  </div>`;
  const composer = card && html`<${NotesPanel} filter=${{ card_id: card.id }} daten=${notizen} pendingRef=${noteRef} ohneListe
    defaults=${{ card_id: card.id, person_id: card.person_id, org_id: card.org_id }}
    extra=${html`<button type="button" class="btn ghost sm" onClick=${neueAkt}><${Icon} n="clock" />${tr('Aktivität')}</button>
      <label class=${'btn ghost sm' + (cf.busy ? ' disabled' : '')}><${Icon} n="clip" />${tr('Datei')}
        <input type="file" multiple hidden disabled=${cf.busy} onChange=${(e) => { const l = [...e.target.files]; e.target.value = ''; zuReiter('dateien'); cf.upload(l); }} /></label>`} />`;

  return html`<${Sheet} title=${isNew ? tr('Neuer Deal') : card.title} kopf=${ort} onClose=${leave} action=${headActions} seite>
    <div class="drop-zone deal-innen" ...${dropProps}>
    ${dropping && html`<div class="drop-hint"><${Icon} n="clip" />${tr('Dateien hier ablegen, sie hängen dann an „')}${card.title}“</div>`}
    ${card?.archived && html`<div class="notice">${tr('Dieser Deal ist archiviert und erscheint nicht auf dem Board. Du findest ihn über die Suche und im Archiv der Pipeline unter „Erledigt“.')}
      ${!isGuest && html`<div class="notice-actions"><button type="button" class="btn sm" onClick=${archive}>${tr('Wiederherstellen')}</button></div>`}</div>`}
    ${answer && html`<div class="notice answer-notice">
      <strong>${tr('Antwort da:')}</strong> ${tr('{name} hat {wann} geschrieben, „{betreff}“.', { name: answer.from_name || answer.from_email, wann: relDate(answer.sent_at).replace(/^\d/, tr('am $&')), betreff: answer.subject || tr('ohne Betreff') })}
      ${tr('Der Hinweis verschwindet, sobald du den Deal änderst, eine Notiz schreibst oder antwortest.')}
      ${kannSenden && html`<div class="notice-actions"><a class="btn sm" href=${`#/mail/neu?antwort=${answer.email_id}`}><${Icon} n="reply" />${tr('Antworten')}</a></div>`}
    </div>`}
    <div class="deal-kopf">
      ${isGuest && !isNew ? html`<h2 class="deal-titel">${cur.title}</h2>` : html`
      <textarea ref=${titleRef} rows="1" class="deal-titel" value=${form.title} placeholder=${tr('Was ist zu tun?')} aria-label=${tr('Titel')}
        onInput=${(e) => set('title', e.target.value)} onBlur=${saveTitle}
        onKeyDown=${(e) => {
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (isNew) anlegen(); else e.target.blur(); }
          if (e.key === 'Escape' && card) { e.stopPropagation(); set('title', card.title); setTimeout(() => e.target.blur()); }
        }}></textarea>
      ${aehnliche.length > 0 && html`<p class="dupe-hint"><${Icon} n="copy" /><span>${tr('Gibt es schon ähnlich:')} ${aehnliche.map((h, i) => html`${i ? ', ' : ''}<a key=${h.card.id}
        href=${`#/karte/${h.card.id}`} onClick=${() => { routeGuard = null; }}>${h.card.title}</a>${h.archived ? html` <span class="muted">${tr('(archiviert)')}</span>` : ''}`)}</span></p>`}`}
      <div class="deal-pills">${prioChip}${wertChip}</div>
    </div>
    ${eigenschaften}
    ${beschreibungFeld}
    ${isNew ? html`<div class="deal-neu-fuss">
        <p class="muted small"><${Icon} n="clip" /> ${tr('Notizen, Aktivitäten und Dateien kannst du ergänzen, sobald der Deal angelegt ist.')}</p>
        <div class="form-actions"><button type="button" class="btn primary" disabled=${busy || !form.title.trim()} onClick=${fertig}>${tr('Speichern und schließen')}</button>
          <button type="button" class="btn" disabled=${busy || !form.title.trim()} onClick=${anlegen}>${tr('Anlegen und weiter bearbeiten')}</button></div>
      </div>`
    : html`<div class="reiter-block">
      <div class="reiter" role="tablist" aria-label=${tr('Bereiche')}>${REITER.map(([k, l, n]) => html`<button type="button" key=${k} role="tab"
        aria-selected=${reiter === k} class=${'reiter-k' + (reiter === k ? ' on' : '')} onClick=${() => zuReiter(k)}>${l}${n > 0 && html`<span class="reiter-n">${n}</span>`}</button>`)}</div>
      <div class="reiter-neu" hidden=${!(reiter === 'alles' || reiter === 'notizen')}>${composer}</div>
      <div class="reiter-inhalt" role="tabpanel">
        ${reiter === 'alles' && zeitleiste}
        ${reiter === 'notizen' && (notizen.notes === null ? html`<p class="muted small">${tr('Lädt …')}</p>`
      : notizen.notes.length ? html`<div class="notes">${notizen.notes.map((n) => html`<${NoteItem} key=${n.id} note=${n} onSave=${notizen.update} onDelete=${notizen.remove} />`)}</div>`
        : html`<p class="muted small">${tr('Noch keine Notizen.')}</p>`)}
        ${reiter === 'akt' && html`<${AktivitaetenPanel} cls="im-reiter" list=${akts} neu=${{ card_id: card.id }} oeffnen=${aktNeu}>
          <div class="field wieder-field"><span>${toWait ? tr('Warte auf Antwort, wieder vorlegen') : tr('Wieder vorlegen')}</span>
            <div class="seg wrap">${FOLLOW_STEPS.map(([d, l]) => html`<button type="button" key=${d} class="seg-btn" onClick=${() => followUp(d)}>${tr('in')} ${l}</button>`)}</div>
            <p class="muted small">${toWait ? tr('Schiebt den Deal nach „{name}“ und legt', { name: stageLabel(waitStage.name) }) : tr('Legt')} ${tr('eine Aktivität „Wiedervorlage“ an oder verschiebt die vorhandene. Sie kommt rechtzeitig auf der Übersicht hoch.')}</p>
          </div>
        <//>`}
        ${reiter === 'mails' && (mailDaten.mails?.length === 0 ? html`<p class="muted small">${tr('Keine Mails mit diesem Kontakt.')}</p>` : html`<${EmailsPanel} daten=${mailDaten} />`)}
        ${reiter === 'dateien' && html`<${FilesPanel} card=${card} cf=${cf} />`}
      </div>
    </div>`}
    ${leiste}
    </div>
  <//>`;
}

// Aktivitäten an Deal, Kontakt oder Firma (29_aktivitaeten.sql), wie in Pipedrive: oben das Geplante mit Haken,
// darunter aufklappbar das Erledigte. Nach dem Abhaken fragt der Bereich nach dem nächsten Schritt.
// list: alle Aktivitäten, die hier gelten (auch erledigte). neu: Verknüpfung für neue ({ card_id } oder { person_id } …).
// mitDeal: bei Kontakt und Firma steht dabei, an welchem Deal oder Kontakt die Aktivität hängt.
// oeffnen (v89): Zahl, die beim Erhöhen das Formular für eine neue Aktivität öffnet, etwa aus dem Deal-Fenster.
function AktivitaetenPanel({ list, neu, mitDeal = false, cls = '', oeffnen = 0, children }) {
  const { idx, actions } = useApp();
  const [form, setForm] = useState(null);
  const [weiter, setWeiter] = useState(false);
  const [busy, setBusy] = useState(false);
  const textRef = useRef(null);
  useEffect(() => { if (form) textRef.current?.focus(); }, [form?.id, form === null]);
  useEffect(() => { if (oeffnen) start(); }, [oeffnen]);
  const today = todayStr();
  const offen = list.filter((a) => !a.erledigt_at).sort(byAkt);
  const erledigt = list.filter((a) => a.erledigt_at).sort((a, b) => ts(b.erledigt_at) - ts(a.erledigt_at));
  const start = (a, art = 'wiedervorlage') => setForm(a
    ? { id: a.id, art: a.art, faellig: a.faellig, uhrzeit: aktZeit(a), titel: a.titel || '', ergebnis: a.ergebnis || null }
    : { art, faellig: addDays(today, 3), uhrzeit: '', titel: '', ergebnis: null });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  async function save() {
    if (!form.faellig || busy) return;
    const row = { art: form.art, faellig: form.faellig, uhrzeit: form.uhrzeit || null, titel: form.titel.trim() || null,
      ergebnis: form.art === 'anruf' ? form.ergebnis || null : null };
    setBusy(true);
    try {
      if (form.id) await actions.aktAendern(list.find((x) => x.id === form.id), row);
      else await actions.aktAnlegen({ ...neu, ...row });
      setForm(null);
      setWeiter(false);
    } catch { /* Meldung kommt über fail */ } finally { setBusy(false); }
  }
  async function done(a) {
    await actions.aktErledigt(a);
    setWeiter(true);
  }
  async function remove() {
    const a = list.find((x) => x.id === form.id);
    if (!a || !confirm(tr('„{0}“ löschen?', { 0: aktName(a) }))) return;
    await actions.aktLoeschen(a);
    setForm(null);
  }
  const keys = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    if (e.key === 'Escape') { e.stopPropagation(); setForm(null); }
  };
  // Wo hängt die Aktivität? Bei Kontakt und Firma der Deal oder der Kontakt
  const bezug = (a) => {
    if (!mitDeal) return null;
    const c = a.card_id && idx.card.get(a.card_id);
    if (c) return html`<a class="akt-bezug" href=${`#/karte/${c.id}`} onClick=${(e) => e.stopPropagation()}>${c.title}</a>`;
    const p = a.person_id && idx.person.get(a.person_id);
    return p && neu.person_id !== p.id ? html`<a class="akt-bezug" href=${`#/kontakt/${p.id}`} onClick=${(e) => e.stopPropagation()}>${p.name}</a>` : null;
  };
  return html`<section class=${'panel akt-panel' + (cls ? ' ' + cls : '')}>
    <h3><${Icon} n="bell" />${tr('Aktivitäten')} ${offen.length > 0 && html`<span class="count">${offen.length}</span>`}
      ${!form && html`<button type="button" class="btn sm ghost akt-add" onClick=${() => start()}><${Icon} n="plus" />${tr('Aktivität')}</button>`}</h3>
    ${weiter && !form && html`<div class="akt-weiter"><span>${tr('Erledigt. Nächsten Schritt planen?')}</span>
      <button type="button" class="btn sm primary" onClick=${() => { setWeiter(false); start(); }}>${tr('Planen')}</button>
      <button type="button" class="btn sm link" onClick=${() => setWeiter(false)}>${tr('Nein')}</button></div>`}
    ${form && html`<div class="akt-form">
      <div class="seg wrap" role="group" aria-label=${tr('Art')}>${AKT_ARTEN.map(([k, l, i]) => html`<button type="button" key=${k}
        class=${'seg-btn' + (form.art === k ? ' on' : '')} onClick=${() => set('art', k)}><${Icon} n=${i} />${l}</button>`)}</div>
      <div class="akt-when-pick">
        ${AKT_SCHRITTE.map(([d, l]) => html`<button type="button" key=${d} class=${'chip toggle' + (form.faellig === addDays(today, d) ? ' on' : '')}
          onClick=${() => set('faellig', addDays(today, d))}>${l}</button>`)}
        <input type="date" value=${form.faellig} onInput=${(e) => set('faellig', e.target.value)} aria-label=${tr('Datum')} />
        <input type="time" value=${form.uhrzeit} onInput=${(e) => set('uhrzeit', e.target.value)} aria-label=${tr('Uhrzeit, wenn nötig')} title=${tr('Uhrzeit, wenn nötig')} />
      </div>
      <input ref=${textRef} class="akt-text" value=${form.titel} onInput=${(e) => set('titel', e.target.value)} onKeyDown=${keys}
        placeholder=${tr('Worum geht es? Leer heißt „{0}“', { 0: AKT[form.art]?.label })} />
      ${form.art === 'anruf' && html`<div class="akt-ergebnis" role="group" aria-label=${tr('Ergebnis des Anrufs')}>
        <span class="muted small">${tr('Ergebnis')}</span>
        ${ANRUF_ERGEBNIS.map(([k, l]) => html`<button type="button" key=${k} class=${'chip toggle' + (form.ergebnis === k ? ' on' : '')}
          onClick=${() => set('ergebnis', form.ergebnis === k ? null : k)}>${l}</button>`)}</div>`}
      <div class="form-actions">
        <button type="button" class="btn primary sm" disabled=${busy || !form.faellig} onClick=${save}>${form.id ? tr('Speichern') : tr('Anlegen')}</button>
        <button type="button" class="btn link sm" onClick=${() => setForm(null)}>${tr('Abbrechen')}</button>
        ${form.id && html`<span class="spacer"></span><button type="button" class="btn ghost sm danger" onClick=${remove}>${tr('Löschen')}</button>`}
      </div>
    </div>`}
    ${offen.map((a) => {
    const di = dueInfo(a.faellig);
    return html`<div class=${'akt-row' + (form?.id === a.id ? ' editing' : '')} key=${a.id}>
        <button type="button" class="check" onClick=${() => done(a)} title=${tr('Erledigt')} aria-label=${tr('{0} erledigt', { 0: aktName(a) })}><${Icon} n="check" /></button>
        <button type="button" class="akt-main" onClick=${() => start(a)} title=${tr('Ändern')}>
          <span class="akt-ico"><${Icon} n=${AKT[a.art]?.icon || 'bell'} /></span>
          <span class="akt-title">${aktName(a)}</span>
          <span class=${'akt-when ' + (di?.cls || '')}>${di?.label}${aktZeit(a) ? ` ${aktZeit(a)}` : ''}</span>
        </button>
        <${AktAnruf} akt=${a} />
        ${bezug(a)}
      </div>`;
  })}
    ${!offen.length && !form && !weiter && html`<p class="muted small">${tr('Nichts geplant. Eine Aktivität ist der nächste Schritt mit Datum, zum Beispiel eine Wiedervorlage oder ein Anruf. Fällige stehen auf der Übersicht.')}</p>`}
    ${erledigt.length > 0 && html`<details class="more akt-done"><summary>${tr('Erledigt')} <span class="count">${erledigt.length}</span></summary>
      ${erledigt.slice(0, 30).map((a) => html`<div class="akt-row done" key=${a.id}>
        <span class="akt-ico"><${Icon} n=${AKT[a.art]?.icon || 'bell'} /></span>
        <button type="button" class="akt-title akt-title-btn" onClick=${() => start(a)} title=${tr('Ändern')}>${aktName(a)}</button>
        ${ergebnisName(a) && html`<span class=${'akt-erg erg-' + a.ergebnis}>${ergebnisName(a)}</span>`}
        <span class="muted small">${shortDate(a.erledigt_at)}</span>
        ${bezug(a)}
        <button type="button" class="btn link sm" onClick=${() => actions.aktAendern(a, { erledigt_at: null, erledigt_von: null })}>${tr('Wieder öffnen')}</button>
      </div>`)}
    </details>`}
    ${children}
  </section>`;
}

function CardsPanel({ cards, newHref }) {
  const { idx } = useApp();
  const [showArchived, setShowArchived] = useState(false);
  const isDone = (c) => (idx.stage.get(c.stage_id)?.is_done ? 1 : 0);
  const sorted = [...cards].sort((a, b) => isDone(a) - isDone(b) || byUpdatedDesc(a, b));
  const active = sorted.filter((c) => !c.archived);
  const archivedCount = cards.length - active.length;
  const list = showArchived ? sorted : active;
  return html`<section class="panel">
    <h3>${tr('Deals')} <span class="count">${active.length}</span>
      <a class="icon-btn" href=${newHref} title=${tr('Deal hinzufügen')} aria-label=${tr('Deal hinzufügen')}><${Icon} n="plus" /></a></h3>
    ${list.map((c) => {
    const st = idx.stage.get(c.stage_id);
    const pr = idx.project.get(c.project_id);
    return html`<a key=${c.id} class=${'mini-card' + (c.archived ? ' archived' : '') + (st?.is_done ? ' done' : '')}
        href=${`#/karte/${c.id}`} style=${pcs(pr)}>
      <span class="mini-title">${c.title}</span>
      <span class="mini-meta"><span class="dot"></span>${pr?.name} · ${st?.name}${c.archived ? tr(' · archiviert') : ''}</span>
    </a>`;
  })}
    ${list.length === 0 && html`<p class="muted small">${tr('Keine Deals.')}</p>`}
    ${archivedCount > 0 && html`<button class="btn link sm" onClick=${() => setShowArchived(!showArchived)}>
      ${showArchived ? tr('Archiv ausblenden') : tr('Archiv anzeigen ({archivedCount})', { archivedCount })}</button>`}
  </section>`;
}

// Startseite für Gäste: was ihnen zugewiesen ist und alle geteilten Karten nach Projekten
function GuestHome() {
  const { cards, idx, users, me, project_shares } = useApp();
  const list = cards.filter((c) => !c.archived).sort(byUpdatedDesc);
  const owners = users.filter((u) => u.role === 'owner').map((u) => u.name).join(', ');
  const mine = list.filter((c) => idx.mentionedMe(c)
    || (assigneesOf(c).includes(me) && stageKind(idx.stage.get(c.stage_id)) !== 'done'));
  const fullProjects = new Set(project_shares.filter((x) => x.email.toLowerCase() === me).map((x) => x.project_id));
  const byProject = new Map();
  list.forEach((c) => {
    if (!byProject.has(c.project_id)) byProject.set(c.project_id, []);
    byProject.get(c.project_id).push(c);
  });
  fullProjects.forEach((pid) => { if (!byProject.has(pid)) byProject.set(pid, []); });
  const row = (c) => {
    const st = idx.stage.get(c.stage_id);
    const pr = idx.project.get(c.project_id);
    const person = idx.person.get(c.person_id);
    return html`<a key=${c.id} class=${'mini-card' + (st?.is_done ? ' done' : '')} href=${`#/karte/${c.id}`} style=${pcs(pr)}>
      <span class="mini-title">${c.title}</span>
      <span class="mini-meta"><span class="dot"></span>${[st?.name, person?.name].filter(Boolean).join(' · ')} · ${relDate(c.updated_at)}</span>
      <span class="badges"><${CardBadges} card=${c} /><${TeamMarks} card=${c} /></span>
    </a>`;
  };
  return html`<div class="page">
    <${PageHead} title=${tr('Mit dir geteilt')} count=${list.length} />
    ${owners && html`<p class="muted small">${tr('Von')} ${owners}${tr('. Du kannst Notizen schreiben, Aktivitäten planen und Spalte, Dringlichkeit und Zuständigkeit ändern. In ganz geteilten Pipelines kannst du auch Deals anlegen.')}</p>`}
    ${mine.length > 0 && html`<section class="panel"><h3>${tr('Für dich')} <span class="count">${mine.length}</span></h3>${mine.map(row)}</section>`}
    ${byProject.size === 0
    ? html`<div class="empty-state"><h2>${tr('Noch nichts geteilt')}</h2><p class="muted">${tr('Sobald ein Deal mit dir geteilt wird, steht er hier.')}</p></div>`
    : [...byProject.entries()].map(([pid, cs]) => html`<section class="panel" key=${pid}>
        <h3>${idx.project.get(pid)?.name || tr('Pipeline')} <span class="count">${cs.length}</span>
          ${fullProjects.has(pid) && html`<a class="icon-btn" href=${`#/karte/neu?projekt=${pid}`} title=${tr('Deal anlegen')} aria-label=${tr('Deal anlegen')}><${Icon} n="plus" /></a>`}</h3>
        ${cs.map(row)}
        ${cs.length === 0 && html`<p class="muted small">${tr('Noch keine Deals.')}</p>`}
      </section>`)}
  </div>`;
}

// ---------------------------------------------------------------------------
// Notizen
// ---------------------------------------------------------------------------
// @Erwähnungen: „@Vorname“ oder „@Vorname Nachname“ eines CRM-Nutzers
const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function mentionPattern(u) {
  const full = u.name.trim();
  const first = full.split(/\s+/)[0];
  return new RegExp(`@(${escapeRe(full)}|${escapeRe(first)})(?![\\p{L}])`, 'iu');
}
function findMentions(text, users, me) {
  return users.filter((u) => u.email !== me && mentionPattern(u).test(text)).map((u) => u.email);
}
// Erwähnungen in einer (schon bereinigten) Notiz hervorheben
function highlightMentions(htmlText, users) {
  return users.reduce((out, u) => out.replace(new RegExp(mentionPattern(u).source, 'giu'),
    (m) => `<span class="mention">${m}</span>`), htmlText);
}
// Kopierte Deal-Links in Notizen (v83): klickbar und mit dem Titel des Deals statt der langen Adresse.
// Nur im Text, nicht in Tags und nicht in schon vorhandenen Links.
const DEAL_LINK_RE = new RegExp(`${escapeRe(APP_URL)}(?:index\\.html)?#/karte/(\\d+)`, 'g');
function linkDeals(htmlText, idx) {
  let inA = 0;
  return htmlText.split(/(<[^>]+>)/).map((part) => {
    if (part.startsWith('<')) {
      if (/^<a\b/i.test(part)) inA += 1;
      else if (/^<\/a>/i.test(part)) inA = Math.max(0, inA - 1);
      return part;
    }
    if (inA) return part;
    return part.replace(DEAL_LINK_RE, (m, id) => {
      const c = idx.card.get(Number(id));
      return `<a href="#/karte/${id}" class="deal-link">${escapeHtml(c ? tr('Deal: {title}', { title: c.title }) : tr('Deal {id}', { id }))}</a>`;
    });
  }).join('');
}

// Notizen zu einem Filter laden (v89 aus NotesPanel gelöst), damit das Deal-Fenster sie auch in der Zeitleiste zeigt.
// filter null lädt nichts.
function useNotes(filter) {
  const { actions, isGuest } = useApp();
  const [notes, setNotes] = useState(null);
  const key = filter ? JSON.stringify(filter) : '';
  useEffect(() => {
    if (!filter) return undefined;
    let alive = true;
    setNotes(null);
    db.list('notes', filter)
      // Für Gäste filtert die Datenbank Notizen mit Schloss heraus, das hier gilt für die Demo
      .then((n) => { if (alive) setNotes(n.filter((x) => !isGuest || !x.private).sort(byCreatedDesc)); })
      .catch((e) => { actions.fail(e); if (alive) setNotes([]); });
    return () => { alive = false; };
  }, [key]);
  async function update(note, fields) {
    const n = await db.update('notes', note.id, typeof fields === 'string' ? { content: fields } : fields);
    setNotes((l) => l.map((x) => (x.id === n.id ? n : x)));
  }
  async function remove(note) {
    await db.remove('notes', note.id);
    setNotes((l) => l.filter((x) => x.id !== note.id));
  }
  return { notes, setNotes, update, remove };
}

// daten: Notizen aus useNotes von außen (Deal-Fenster). ohneListe: nur das Eingabefeld. extra: weitere Knöpfe neben „Notiz speichern“.
function NotesPanel({ filter, defaults, pendingRef, daten, ohneListe, extra }) {
  const { actions, isMobile, isGuest, users, me, idx } = useApp();
  const eigene = useNotes(daten ? null : filter);
  const { notes, setNotes, update, remove } = daten || eigene;
  const [text, setText] = useState('');
  const [priv, setPriv] = useState(false);
  const [busy, setBusy] = useState(false);
  const textRef = useRef(null);
  const others = users.filter((u) => u.email !== me);
  const insertMention = (u) => {
    const tag = `@${u.name.split(/\s+/)[0]} `;
    setText((t) => (t && !/\s$/.test(t) ? `${t} ${tag}` : `${t}${tag}`));
    textRef.current?.focus();
  };

  // Gibt zurück, ob gespeichert wurde (für „Speichern“ oben in der Karte)
  async function add(e) {
    e?.preventDefault();
    if (!text.trim()) return true;
    setBusy(true);
    try {
      const isPrivate = !isGuest && priv;
      // Notizen mit Schloss erwähnen niemanden, die sieht ja nur, wer sie schreibt
      const mentions = filter.card_id && !isPrivate ? findMentions(text, users, me) : [];
      const n = await db.insert('notes', { ...defaults, content: textToHtml(text), source: 'manual', private: isPrivate, mentions });
      setNotes((l) => [n, ...(l || [])]);
      setText('');
      setPriv(false);
      // Wird jemand erwähnt, der die Karte nicht sieht, nur nach Rückfrage teilen (wenn mir das Projekt gehört)
      const card = idx.card.get(filter.card_id);
      for (const email of mentions) {
        const u = users.find((x) => x.email === email);
        if (card && !isGuest && u && idx.ownsProject(card.project_id) && !idx.visibleFor(card, email)
            && confirm(tr('{name} sieht diesen Deal noch nicht und bekommt die Erwähnung erst mit der Freigabe. Für {name} freigeben?', { name: u.name }))) {
          await actions.save('card_shares', { card_id: card.id, email });
          actions.notify(tr('{name} sieht diesen Deal jetzt auch.', { name: u.name }));
        }
      }
      actions.touched(defaults);
      return true;
    } catch (err) { actions.fail(err); return false; } finally { setBusy(false); }
  }
  if (pendingRef) pendingRef.current = { pending: () => !!text.trim(), save: () => add(),
    focus: () => { textRef.current?.scrollIntoView({ block: 'center' }); textRef.current?.focus(); } };

  return html`<section class=${'notes' + (ohneListe ? ' nur-neu' : '')}>
    ${!ohneListe && html`<h3>${tr('Notizen')} ${notes && html`<span class="count">${notes.length}</span>`}</h3>`}
    <form class="note-new" onSubmit=${add}>
      <textarea ref=${textRef} rows="3" placeholder=${filter.card_id && others.length ? tr('Notiz schreiben … mit @Name erwähnst du jemanden') : tr('Notiz schreiben …')}
        value=${text} onInput=${(e) => setText(e.target.value)}
        onKeyDown=${(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) add(e); }}></textarea>
      ${filter.card_id && others.length > 0 && html`<div class="mention-row">
        <span class="muted small">${tr('Erwähnen:')}</span>
        ${others.map((u) => html`<button type="button" key=${u.email} class="chip" onClick=${() => insertMention(u)}>@${u.name.split(/\s+/)[0]}</button>`)}
      </div>`}
      <div class="note-new-actions">
        ${!isGuest && filter.card_id && html`<label class="check-line small" title=${tr('Nur du siehst diese Notiz, alle anderen mit Zugriff auf den Deal nicht')}>
          <input type="checkbox" checked=${priv} onChange=${(e) => setPriv(e.target.checked)} /><${Icon} n="lock" />${tr('Nur für mich')}</label>`}
        ${!isMobile && html`<span class="hint">${tr('Strg + Enter speichert')}</span>`}
        ${extra}
        <button class="btn primary sm" disabled=${busy || !text.trim()}>${tr('Notiz speichern')}</button>
      </div>
    </form>
    ${ohneListe ? null : notes === null
    ? html`<p class="muted small">${tr('Lädt …')}</p>`
    : notes.map((n) => html`<${NoteItem} key=${n.id} note=${n} showCard=${!filter.card_id} onSave=${update} onDelete=${remove} />`)}
  </section>`;
}

function NoteItem({ note, showCard, onSave, onDelete }) {
  const { idx, actions, isGuest, me, users } = useApp();
  // Bei Notizen von Claude zeigt schon die Plakette „Claude“, wer geschrieben hat
  const author = note.author && note.author.toLowerCase() !== me && note.source !== 'claude'
    ? idx.userName.get(note.author.toLowerCase()) || note.author : null;
  // Ändern und löschen darf nur, wem die Notiz gehört
  const mine = idx.ownsRow(note);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const clean = useMemo(() => linkDeals(highlightMentions(sanitize(note.content), users), idx), [note.content, users, idx]);
  const long = clean.length > 700;
  const card = showCard && note.card_id ? idx.card.get(note.card_id) : null;

  async function save() {
    try { await onSave(note, textToHtml(text)); setEditing(false); } catch (e) { actions.fail(e); }
  }
  async function del() {
    if (!confirm(tr('Notiz löschen?'))) return;
    try { await onDelete(note); } catch (e) { actions.fail(e); }
  }

  return html`<article class="note">
    <header class="note-head">
      <span>${fullDate(note.created_at)}</span>
      ${note.source === 'meeting' && html`<span class="badge">${tr('Meeting')}</span>`}
      ${note.source === 'claude' && html`<span class="badge">${tr('Claude')}</span>`}
      ${card && html`<a class="badge link" href=${`#/karte/${card.id}`} title=${card.title}>${card.title}</a>`}
      ${author && html`<span class="badge author">${author}</span>`}
      ${note.private && html`<span class="badge private" title=${tr('Nur du siehst diese Notiz')}><${Icon} n="lock" />${tr('Nur für mich')}</span>`}
      <span class="spacer"></span>
      ${!isGuest && mine && note.card_id && !editing && html`<button class="btn ghost xs" title=${note.private ? tr('Für alle sichtbar machen, die den Deal sehen') : tr('Nur für mich')}
        onClick=${async () => { try { await onSave(note, { private: !note.private }); } catch (e) { actions.fail(e); } }}>
        ${note.private ? tr('Freigeben') : html`<${Icon} n="lock" />`}</button>`}
      ${!editing && note.source !== 'meeting' && mine && html`<button class="btn ghost xs"
        onClick=${() => { setText(htmlToText(note.content)); setEditing(true); }}>${tr('Bearbeiten')}</button>`}
      ${!isGuest && mine && html`<button class="btn ghost xs danger" onClick=${del}>${tr('Löschen')}</button>`}
    </header>
    ${editing ? html`<div class="note-edit">
        <textarea rows="5" value=${text} onInput=${(e) => setText(e.target.value)}></textarea>
        <div class="row-actions">
          <button class="btn primary sm" onClick=${save} disabled=${!text.trim()}>${tr('Speichern')}</button>
          <button class="btn ghost sm" onClick=${() => setEditing(false)}>${tr('Abbrechen')}</button>
        </div>
      </div>` : html`
      <div class=${'note-body' + (long && !open ? ' clamped' : '')} dangerouslySetInnerHTML=${{ __html: clean }}></div>
      ${long && html`<button class="btn link sm" onClick=${() => setOpen(!open)}>${open ? tr('Weniger anzeigen') : tr('Ganze Notiz anzeigen')}</button>`}`}
  </article>`;
}

// ---------------------------------------------------------------------------
// Termine (kommen über tools/kalender_abgleich.py aus allen Kalendern)
// ---------------------------------------------------------------------------
const localDay = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const eventDay = (e) => (e.all_day ? e.start_at.slice(0, 10) : localDay(e.start_at));
const addDays = (day, n) => localDay(Date.parse(day + 'T12:00:00') + n * 864e5);
function dayLabel(day) {
  const diff = Math.round((Date.parse(day) - Date.parse(todayStr())) / 864e5);
  if (diff === 0) return tr('Heute');
  if (diff === 1) return tr('Morgen');
  if (diff === -1) return tr('Gestern');
  return new Date(day + 'T00:00').toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
}
const hm = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const timeRange = (e) => (e.all_day ? tr('ganztägig') : e.end_at ? `${hm(e.start_at)}–${hm(e.end_at)}` : hm(e.start_at));
const isPast = (e) => ts(e.end_at || e.start_at) < Date.now();

function EventRow({ ev }) {
  const { idx } = useApp();
  const guests = [...(idx.guestsOf.get(ev.id) || [])].map((id) => idx.person.get(id)?.name).filter(Boolean);
  const cals = idx.calendarsOf.get(ev.id) || [ev.calendar_name];
  const who = guests.slice(0, 3).join(', ') + (guests.length > 3 ? ` +${guests.length - 3}` : '');
  const open = () => go('#/termin/' + ev.id);
  return html`<div class=${'ev' + (isPast(ev) ? ' past' : '') + einladungCls(ev)} role="link" tabindex="0"
      style=${`--cc:${ev.calendar_color || '#a9b4ae'}`} onClick=${open} onKeyDown=${(e) => { if (e.key === 'Enter') open(); }}>
    <div class="ev-time">${timeRange(ev).split('–').map((t, i) => html`<span key=${i} class=${i ? 'ev-bis' : 'ev-von'}>${i ? html`<span class="ev-strich">–</span>` : ''}${t}</span>`)}</div>
    <div class="ev-main">
      <div class="ev-title">${ev.title}${ev.antwort === 'needsAction' && !isPast(ev) && html` <span class="badge einladung-badge">${tr('Einladung offen')}</span>`}</div>
      <div class="ev-meta"><span class="dot"></span>${cals.join(', ')}${who ? ' · ' + who : ''}</div>
    </div>
    ${ev.meet_url && !isPast(ev) && html`<a class="btn xs ev-join" href=${ev.meet_url} target="_blank" rel="noopener"
      onClick=${(e) => e.stopPropagation()}><${Icon} n="video" />${tr('Beitreten')}</a>`}
  </div>`;
}

// Einladungen wie in Google Kalender: unbeantwortet nur umrandet, abgelehnt durchgestrichen (events.antwort)
const einladungCls = (e) => (e.antwort === 'needsAction' ? ' offen' : e.antwort === 'declined' ? ' abgelehnt' : '');

function EventDays({ list }) {
  const days = new Map();
  list.forEach((e) => {
    const d = eventDay(e);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(e);
  });
  return html`${[...days.entries()].map(([d, evs]) => html`<div class="ev-day" key=${d}>
    <h3 class=${d === todayStr() ? 'today' : ''}>${dayLabel(d)}</h3>
    ${evs.sort((a, b) => (b.all_day - a.all_day) || ts(a.start_at) - ts(b.start_at)).map((e) => html`<${EventRow} key=${e.id} ev=${e} />`)}
  </div>`)}`;
}

// Wochenansicht wie in Google Kalender: Zeitraster, Termine als Blöcke, Linie für jetzt
const WK_HOUR = 48; // Pixel pro Stunde
const WK_DOW = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MONTHS_SHORT = [tr('Jan.'), tr('Feb.'), tr('März'), tr('Apr.'), tr('Mai'), tr('Juni'), tr('Juli'), tr('Aug.'), tr('Sept.'), tr('Okt.'), tr('Nov.'), tr('Dez.')];
const dateOf = (day) => new Date(day + 'T12:00:00');
const mondayOf = (day) => addDays(day, -((dateOf(day).getDay() + 6) % 7));
function isoWeek(day) {
  const d = dateOf(day);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); // Donnerstag dieser Woche
  const jan4 = new Date(d.getFullYear(), 0, 4, 12);
  return 1 + Math.round(((d - jan4) / 864e5 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
}
function rangeTitle(first, last) {
  const a = dateOf(first);
  const b = dateOf(last);
  const month = (d) => d.toLocaleDateString(locale(), { month: 'long' });
  if (a.getMonth() === b.getMonth()) return `${month(a)} ${a.getFullYear()}`;
  const short = (d) => MONTHS_SHORT[d.getMonth()];
  return a.getFullYear() === b.getFullYear() ? `${short(a)} – ${short(b)} ${b.getFullYear()}`
    : `${short(a)} ${a.getFullYear()} – ${short(b)} ${b.getFullYear()}`;
}
// Dunkle oder helle Schrift je nach Kalenderfarbe
function inkFor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#1b2521';
  const n = parseInt(m[1], 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.55 ? '#1b2521' : '#ffffff';
}
// Termine eines Tages anordnen: was sich überschneidet, steht nebeneinander
function layoutDay(evs, day) {
  const start = Date.parse(day + 'T00:00:00');
  const end = Date.parse(addDays(day, 1) + 'T00:00:00');
  const items = evs.map((e) => {
    const s = Math.max(ts(e.start_at), start);
    const en = Math.min(ts(e.end_at) || s + 30 * 6e4, end);
    return { e, s, en: Math.max(en, s + 20 * 6e4) }; // sehr kurze Termine mindestens 20 Minuten hoch
  }).sort((a, b) => a.s - b.s || b.en - a.en);
  const out = [];
  let cluster = [];
  let cols = [];
  let clusterEnd = 0;
  const flush = () => { cluster.forEach((it) => { it.n = cols.length; }); out.push(...cluster); cluster = []; cols = []; };
  items.forEach((it) => {
    if (cluster.length && it.s >= clusterEnd) flush();
    let c = cols.findIndex((free) => free <= it.s);
    if (c < 0) { c = cols.length; cols.push(it.en); } else cols[c] = it.en;
    it.col = c;
    cluster.push(it);
    clusterEnd = cluster.length === 1 ? it.en : Math.max(clusterEnd, it.en);
  });
  flush();
  return out.map((it) => ({ ...it, top: ((it.s - start) / 36e5) * WK_HOUR, height: ((it.en - it.s) / 36e5) * WK_HOUR }));
}
// Ganztägige Termine: Google liefert das Ende als Folgetag (exklusiv)
const allDayCovers = (e, day) => {
  const from = e.start_at.slice(0, 10);
  const to = e.end_at ? e.end_at.slice(0, 10) : addDays(from, 1);
  return day >= from && day < to;
};

function WeekView({ list, start, span }) {
  const days = Array.from({ length: span }, (_, i) => addDays(start, i));
  const scroller = useRef(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60e3);
    return () => clearInterval(t);
  }, []);
  // Beim Öffnen auf 7 Uhr scrollen
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 7 * WK_HOUR; }, []);
  const today = todayStr();
  const timed = list.filter((e) => !e.all_day);
  const allDay = list.filter((e) => e.all_day);
  const open = (e) => go('#/termin/' + e.id);
  const nowMin = (now - Date.parse(today + 'T00:00:00')) / 6e4;
  // Klick in eine freie Stelle: neuer Termin zur angeklickten halben Stunde
  const newAt = (ev, d) => {
    if (ev.target !== ev.currentTarget) return;
    const min = Math.floor(((ev.clientY - ev.currentTarget.getBoundingClientRect().top) / WK_HOUR) * 2) * 30;
    go(`#/termin/neu?tag=${d}&zeit=${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`);
  };

  return html`<div class="wk" style=${`--days:${span};--hour:${WK_HOUR}px`}>
    <div class="wk-scroll" ref=${scroller}>
      <div class="wk-sticky">
        <div class="wk-row wk-head">
          <div class="wk-gutter"></div>
          ${days.map((d) => html`<div key=${d} class=${'wk-dayhead' + (d === today ? ' today' : '') + (d < today ? ' past' : '')}>
            <span class="wk-dow">${WK_DOW[dateOf(d).getDay()]}</span><span class="wk-date">${dateOf(d).getDate()}</span>
          </div>`)}
        </div>
        ${allDay.length > 0 && html`<div class="wk-row wk-allday">
          <div class="wk-gutter wk-adlabel">${tr('ganztägig')}</div>
          ${days.map((d) => html`<div key=${d} class="wk-adcell">
            ${allDay.filter((e) => allDayCovers(e, d)).map((e) => html`<button key=${e.id} class=${'wk-ad' + einladungCls(e)}
              style=${`--cc:${e.calendar_color || '#a9b4ae'};color:${inkFor(e.calendar_color)}`} title=${e.title}
              onClick=${() => open(e)}>${e.title}</button>`)}
          </div>`)}
        </div>`}
      </div>
      <div class="wk-row wk-body">
        <div class="wk-gutter wk-times">
          ${Array.from({ length: 23 }, (_, i) => html`<span key=${i} style=${`top:${(i + 1) * WK_HOUR}px`}>${String(i + 1).padStart(2, '0')}:00</span>`)}
        </div>
        ${days.map((d) => html`<div key=${d} class=${'wk-col' + (d === today ? ' today' : '')} onClick=${(ev) => newAt(ev, d)}>
          ${layoutDay(timed.filter((e) => ts(e.start_at) < Date.parse(addDays(d, 1) + 'T00:00:00')
            && (ts(e.end_at) || ts(e.start_at) + 1) > Date.parse(d + 'T00:00:00')), d).map((it) => html`<div key=${it.e.id}
              class=${'wk-ev' + (isPast(it.e) ? ' past' : '') + (it.height < 34 ? ' short' : '') + einladungCls(it.e)} role="link" tabindex="0"
              title=${`${timeRange(it.e)} ${it.e.title}`}
              style=${`top:${it.top}px;height:${it.height - 2}px;left:calc(${it.col} * 100% / ${it.n});width:calc(100% / ${it.n} - 3px);--cc:${it.e.calendar_color || '#a9b4ae'};color:${inkFor(it.e.calendar_color)}`}
              onClick=${() => open(it.e)} onKeyDown=${(ev) => { if (ev.key === 'Enter') open(it.e); }}>
            <span class="wk-ev-title">${it.e.title}</span>
            <span class="wk-ev-time">${it.height < 34 ? ', ' : ''}${timeRange(it.e)}</span>
          </div>`)}
          ${d === today && html`<div class="wk-now" style=${`top:${(nowMin / 60) * WK_HOUR}px`}></div>`}
        </div>`)}
      </div>
    </div>
  </div>`;
}

// Kleiner Monatskalender links (wie in Google Kalender), Klick springt zur Woche
function MiniMonth({ first, span, onPick }) {
  const [month, setMonth] = useState(() => first.slice(0, 7));
  useEffect(() => { setMonth(first.slice(0, 7)); }, [first]);
  const start = mondayOf(month + '-01');
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i)));
  const shift = (n) => {
    const d = dateOf(month + '-01');
    d.setMonth(d.getMonth() + n);
    setMonth(localDay(d).slice(0, 7));
  };
  const today = todayStr();
  const last = addDays(first, span - 1);
  return html`<div class="mini-month">
    <div class="mm-head">
      <strong>${dateOf(month + '-01').toLocaleDateString(locale(), { month: 'long', year: 'numeric' })}</strong>
      <span class="spacer"></span>
      <button class="icon-btn sm" aria-label=${tr('Voriger Monat')} onClick=${() => shift(-1)}><${Icon} n="back" /></button>
      <button class="icon-btn sm" aria-label=${tr('Nächster Monat')} onClick=${() => shift(1)}><${Icon} n="next" /></button>
    </div>
    <div class="mm-grid">
      <span class="mm-kw"></span>${(getLang() === 'en' ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['M', 'D', 'M', 'D', 'F', 'S', 'S']).map((x, i) => html`<span key=${i} class="mm-dow">${x}</span>`)}
      ${weeks.map((w) => html`<span key=${'k' + w[0]} class="mm-kw">${isoWeek(w[0])}</span>
        ${w.map((d) => html`<button key=${d} onClick=${() => onPick(d)}
          class=${['mm-day', d.slice(0, 7) !== month && 'other', d === today && 'today', d >= first && d <= last && 'sel'].filter(Boolean).join(' ')}>
          ${dateOf(d).getDate()}</button>`)}`)}
    </div>
  </div>`;
}

function CalendarPage() {
  const { idx, isMobile } = useApp();
  const [hidden, setHidden] = useState(() => {
    try { return new Set(JSON.parse(ls.get('crm-cal-hidden') || '[]')); } catch { return new Set(); }
  });
  const [view, setView] = useState(() => ls.get('crm-cal-view') || 'woche');
  const [anchor, setAnchor] = useState(null); // null = aktuelle Woche bzw. ab heute
  const [withPast, setWithPast] = useState(false);
  const calendars = useMemo(() => {
    const m = new Map();
    idx.events.forEach((e) => (idx.calendarsOf.get(e.id) || [e.calendar_name]).forEach((c) => {
      if (!m.has(c)) m.set(c, e.calendar_name === c ? e.calendar_color : m.get(c));
    }));
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'de'));
  }, [idx]);
  function toggle(name) {
    const s = new Set(hidden);
    if (s.has(name)) s.delete(name); else s.add(name);
    setHidden(s);
    ls.set('crm-cal-hidden', JSON.stringify([...s]));
  }
  const pickView = (v) => { setView(v); ls.set('crm-cal-view', v); };
  const shown = (e) => !(idx.calendarsOf.get(e.id) || [e.calendar_name]).every((c) => hidden.has(c));

  // Am Rechner die Woche ab Montag, am Handy drei Tage ab heute
  const span = isMobile ? 3 : 7;
  const first = anchor || (isMobile ? todayStr() : mondayOf(todayStr()));
  const last = addDays(first, span - 1);
  const pick = (day) => { setAnchor(isMobile ? day : mondayOf(day)); pickView('woche'); };
  const weekList = idx.events.filter((e) => shown(e) && eventDay(e) <= last
    && (e.all_day ? (e.end_at ? addDays(e.end_at.slice(0, 10), -1) : eventDay(e)) : localDay(e.end_at || e.start_at)) >= first);
  const from = withPast ? addDays(todayStr(), -30) : todayStr();
  const list = idx.events.filter((e) => shown(e) && eventDay(e) >= from);

  const calendarToggles = html`${calendars.map(([name, color]) => html`<button key=${name}
    class=${'chip toggle cal' + (hidden.has(name) ? '' : ' on')} style=${`--cc:${color || '#a9b4ae'}`}
    onClick=${() => toggle(name)}><span class="dot"></span>${name}</button>`)}`;

  if (idx.events.length === 0) {
    return html`<div class="page"><${PageHead} title=${tr('Kalender')} />
      <div class="empty-state"><h2>${tr('Noch keine Termine')}</h2><p class="muted">${tr('Sobald der Kalender-Abgleich eingerichtet ist, stehen hier alle Termine aus deinen Kalendern.')}</p></div></div>`;
  }
  return html`<div class="page cal-page">
    <div class="cal-toolbar">
      ${view === 'woche' ? html`
        <button class="btn sm" onClick=${() => setAnchor(null)}>${tr('Heute')}</button>
        <button class="icon-btn" aria-label=${tr('Zurück')} onClick=${() => setAnchor(addDays(first, -span))}><${Icon} n="back" /></button>
        <button class="icon-btn" aria-label=${tr('Weiter')} onClick=${() => setAnchor(addDays(first, span))}><${Icon} n="next" /></button>
        <h1 class="cal-title">${rangeTitle(first, last)}</h1>
        ${!isMobile && html`<span class="badge">${tr('KW')} ${isoWeek(first)}</span>`}`
    : html`<h1 class="cal-title">${tr('Termine')}</h1><span class="count">${list.length}</span>
        <button class="btn ghost sm" onClick=${() => setWithPast(!withPast)}>${withPast ? tr('Ab heute') : tr('Letzte 30 Tage')}</button>`}
      <span class="spacer"></span>
      <a class="btn primary sm" href="#/termin/neu"><${Icon} n="plus" />${tr('Termin')}</a>
      <div class="seg small">
        <button class=${'seg-btn' + (view === 'woche' ? ' on' : '')} onClick=${() => pickView('woche')}>${isMobile ? tr('3 Tage') : tr('Woche')}</button>
        <button class=${'seg-btn' + (view === 'liste' ? ' on' : '')} onClick=${() => pickView('liste')}>${tr('Liste')}</button>
      </div>
    </div>
    <div class="cal-layout">
      <aside class="cal-side">
        <${MiniMonth} first=${first} span=${view === 'woche' ? span : 0} onPick=${pick} />
        <h3 class="cal-side-title">${tr('Kalender')}</h3>
        <div class="cal-side-list">${calendarToggles}</div>
      </aside>
      <div class="cal-main">
        ${calendars.length > 0 && html`<div class="label-filter cal-chips">${calendarToggles}</div>`}
        ${view === 'woche' ? html`<${WeekView} list=${weekList} start=${first} span=${span} />`
    : html`<div class="tile ev-list"><${EventDays} list=${list} />${list.length === 0 && html`<p class="muted small">${tr('Keine Termine im gewählten Zeitraum.')}</p>`}</div>`}
      </div>
    </div>
  </div>`;
}

// Neuer Termin mit Einladungen. Hat das Postfach das Termin-Recht, legt das CRM den Termin direkt an und Google
// verschickt die Einladungen. Sonst füllt es Google Kalender im gewählten Konto vor, Speichern dort verschickt sie.
const pad2= (n) => String(n).padStart(2, '0');
function nextHalfHour() {
  const d = new Date(Date.now() + 30 * 6e4);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
  return d;
}
function gcalTemplateUrl({ title, start, end, guests, details, location, meet, account }) {
  const f = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const p = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${f(start)}/${f(end)}` });
  if (guests.length) p.set('add', guests.join(','));
  if (details) p.set('details', details);
  if (location) p.set('location', location);
  if (meet) p.set('vcon', 'meet');
  if (account) p.set('authuser', account);
  return 'https://calendar.google.com/calendar/render?' + p;
}

// Termin löschen (v86 mit Rückfrage statt confirm). Bei kommenden Terminen bekommen die Gäste eine Absage von Google,
// bei vergangenen nicht (google-abgleich /termin-absagen). true heißt: gelöscht.
async function terminLoeschen(ev, eventId, actions) {
  const eigen = ev.calendar_id.toLowerCase();
  const n = (ev.attendees || []).filter((a) => a.toLowerCase() !== eigen).length;
  const vorbei = isPast(ev);
  const v = await actions.ask({
    title: vorbei ? tr('Termin löschen?') : tr('Termin absagen?'),
    text: vorbei ? tr('„{title}“ verschwindet aus dem Kalender. Der Termin ist vorbei, die Gäste bekommen keine Nachricht.', { title: ev.title })
      : n ? tr('„{title}“ wird gelöscht. {0} eine Absage von Google.', { title: ev.title, 0: n === 1 ? tr('Der Gast bekommt') : tr('{n} Gäste bekommen', { n }) })
        : tr('„{title}“ wird aus dem Kalender gelöscht.', { title: ev.title }),
    buttons: [{ label: tr('Abbrechen'), value: 'cancel', kind: 'ghost' }, { label: vorbei ? tr('Löschen') : tr('Absagen'), value: 'ja', kind: 'danger' }],
  });
  if (v !== 'ja') return false;
  await db.terminAbsagen({ von: ev.calendar_id, event_id: eventId });
  await actions.load();
  actions.notify(vorbei ? tr('Termin gelöscht.') : tr('Termin abgesagt.'));
  return true;
}

// Mit ev (v86, Vorbild beQ CRM V75): denselben Termin ändern statt einen neuen anzulegen. Das geht bei eigenen Terminen im
// Kalender mit Termin-Recht. Google schickt den Gästen die Änderung, bei vergangenen Terminen nicht.
const ganzerTag = (iso) => String(iso || '').slice(0, 10);
function NewEventSheet({ query, ev = null }) {
  const { idx, persons, events, actions, einstellungen } = useApp();
  const konten = useGoogleKonten();
  const [busy, setBusy] = useState(false);
  const edit = !!ev;
  const close = () => back(edit ? `#/termin/${ev.id}` : '#/kalender');
  // Beim Ändern: event_id und Beschreibung stehen nur in der ganzen Zeile
  const [full, setFull] = useState(null);
  useEffect(() => { if (ev) db.get('events', ev.id).then(setFull).catch(() => setFull({})); }, [ev?.id]);
  // Konten: die eigenen Kalender, die das CRM kennt (Kalender-ID = Mailadresse des Kontos). Kalender von Kollegen
  // derselben Domain und ausgeblendete Kalender kommen nicht in die Auswahl.
  const accounts = useMemo(() => {
    const m = new Map();
    const eigene = new Set(konten.map((k) => k.address));
    const domains = new Set(konten.map((k) => k.address.split('@')[1]));
    const aus = new Set(einstellungen.kalender_aus || []);
    events.forEach((e) => {
      if (!e.calendar_id.includes('@') || e.calendar_id.endsWith('calendar.google.com') || aus.has(e.calendar_id)) return;
      if (eigene.has(e.calendar_id) || !domains.has(e.calendar_id.split('@')[1])) m.set(e.calendar_id, e.calendar_name);
    });
    konten.forEach((k) => { if (!m.has(k.address)) m.set(k.address, k.address.split('@')[1]); });
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'de'));
  }, [events, konten, einstellungen.kalender_aus]);
  const startDefault = (() => {
    if (ev) {
      const s = new Date(ev.start_at);
      return ev.all_day ? { day: ganzerTag(ev.start_at), time: '09:00' } : { day: localDay(s), time: `${pad2(s.getHours())}:${pad2(s.getMinutes())}` };
    }
    const d = nextHalfHour();
    const day = query.get('tag') || localDay(d);
    const time = query.get('zeit') || `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return { day, time };
  })();
  const [title, setTitle] = useState(ev?.title || '');
  const [day, setDay] = useState(startDefault.day);
  const [from, setFrom] = useState(startDefault.time);
  const [minutes, setMinutes] = useState(() => (ev && !ev.all_day && ev.end_at ? Math.max(5, Math.round((ts(ev.end_at) - ts(ev.start_at)) / 6e4)) : 30));
  // Ganztägig: Google nennt als Ende den ersten Tag danach
  const tage = ev?.all_day && ev.end_at ? Math.max(1, Math.round((ts(ev.end_at) - ts(ev.start_at)) / 864e5)) : 1;
  const [guests, setGuests] = useState(() => {
    if (ev) {
      const eigen = String(ev.calendar_id || '').toLowerCase();
      return (ev.attendees || []).filter((m) => m && m.toLowerCase() !== eigen)
        .map((m) => ({ email: m.toLowerCase(), name: persons.find((p) => (p.emails || []).some((x) => x.toLowerCase() === m.toLowerCase()))?.name || '' }));
    }
    const p = query.get('gast') && idx.person.get(Number(query.get('gast')));
    return p && p.emails[0] ? [{ email: p.emails[0], name: p.name }] : [];
  });
  const [extra, setExtra] = useState('');
  const ortVorher = ev?.location && ev.location !== ev.meet_url ? ev.location : '';
  const [location, setLocation] = useState(ortVorher);
  const [details, setDetails] = useState('');
  const [detailsGeaendert, setDetailsGeaendert] = useState(false);
  // Beschreibung aus Google: Formatierung als Text zeigen. Geschickt wird sie nur, wenn sie geändert wurde.
  useEffect(() => {
    if (!full?.description || detailsGeaendert) return;
    const d = full.description;
    setDetails(/<[a-z]/i.test(d) ? new DOMParser().parseFromString(d.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n'), 'text/html').body.textContent.trim() : d);
  }, [full?.description]);
  const [meet, setMeet] = useState(!edit);
  const hatMeet = !!ev?.meet_url;
  const [account, setAccount] = useState(() => {
    if (ev) return ev.calendar_id;
    const saved = ls.get('crm-invite-account');
    return accounts.some(([id]) => id === saved) ? saved : accounts[0]?.[0] || '';
  });
  // Die Konten kommen erst nach dem Laden dazu: dann das zuletzt genutzte oder erste mit Termin-Recht vorwählen,
  // solange die Person nicht selbst gewählt hat
  const selbstGewaehlt = useRef(edit);
  useEffect(() => {
    if (selbstGewaehlt.current) return;
    const saved = ls.get('crm-invite-account');
    setAccount(accounts.some(([id]) => id === saved) ? saved : konten.find((k) => k.darf_termine)?.address || accounts[0]?.[0] || '');
  }, [accounts, konten]);
  const direkt = konten.some((k) => k.address === account && k.darf_termine);

  const start = new Date(`${day}T${from || '09:00'}`);
  const end = new Date(start.getTime() + minutes * 6e4);
  const until = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
  const setUntil = (t) => {
    const e = new Date(`${day}T${t}`);
    if (e > start) setMinutes(Math.round((e - start) / 6e4));
  };
  const withMail = useMemo(() => persons.filter((p) => (p.emails || []).length), [persons]);
  const addGuest = (email, name = '') => {
    const m = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m) || guests.some((g) => g.email === m)) return;
    setGuests([...guests, { email: m, name }]);
  };
  const addExtra = () => { extra.split(/[\s,;]+/).forEach((m) => addGuest(m)); setExtra(''); };
  const valid = title.trim() && (ev?.all_day ? /^\d{4}-\d{2}-\d{2}$/.test(day) : !Number.isNaN(start.getTime()) && minutes > 0)
    && (!edit || !!full?.event_id);
  const vorbei = edit && (ev.all_day ? addDays(day, tage) <= todayStr() : end.getTime() < Date.now());

  async function submit() {
    if (!valid || busy) return;
    if (edit) {
      setBusy(true);
      try {
        const res = await db.terminAendern({
          von: ev.calendar_id, event_id: full.event_id, titel: title.trim(),
          ...(ev.all_day ? { ganztags: true, start: day, ende: addDays(day, tage) }
            : { start: start.toISOString(), ende: end.toISOString(), zeitzone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
          gaeste: guests.map((g) => g.email), meet: !hatMeet && meet,
          ...(location.trim() !== ortVorher ? { ort: location.trim() } : {}),
          ...(detailsGeaendert ? { beschreibung: details.trim() } : {}),
        });
        await actions.load();
        actions.notify(res?.benachrichtigt ? tr('Termin geändert, Google gibt den Gästen Bescheid.') : tr('Termin geändert.'));
        close();
      } catch (e) { actions.fail(e); setBusy(false); }
      return;
    }
    ls.set('crm-invite-account', account);
    if (!direkt) {
      window.open(gcalTemplateUrl({
        title: title.trim(), start, end, guests: guests.map((g) => g.email),
        details: details.trim(), location: location.trim(), meet, account,
      }), '_blank', 'noopener');
      close();
      return;
    }
    setBusy(true);
    try {
      await db.termin({
        von: account, titel: title.trim(), start: start.toISOString(), ende: end.toISOString(),
        zeitzone: Intl.DateTimeFormat().resolvedOptions().timeZone, gaeste: guests.map((g) => g.email),
        ort: location.trim(), beschreibung: details.trim(), meet,
      });
      await actions.load();
      actions.notify(guests.length ? tr('Termin angelegt, die Einladungen sind raus.') : tr('Termin angelegt.'));
      close();
    } catch (e) { actions.fail(e); setBusy(false); }
  }

  async function loeschen() {
    if (busy || !full?.event_id) return;
    setBusy(true);
    try {
      if (await terminLoeschen(ev, full.event_id, actions)) back('#/kalender');
      else setBusy(false);
    } catch (e) { actions.fail(e); setBusy(false); }
  }

  return html`<${Sheet} title=${edit ? tr('Termin bearbeiten') : tr('Neuer Termin')} onClose=${close}>
    <form class="form" onSubmit=${(e) => e.preventDefault()}>
      <label class="field"><span>${tr('Titel')}</span>
        <input value=${title} onInput=${(e) => setTitle(e.target.value)} placeholder=${tr('z. B. Erstgespräch Musterfirma')} required /></label>
      ${ev?.all_day ? html`<div class="field-row">
        <label class="field grow"><span>${tr('Datum')}</span><input type="date" value=${day} onInput=${(e) => setDay(e.target.value)} required /></label>
        <p class="muted small ganztags">${tage === 1 ? tr('Ganztägig') : tr('Ganztägig, {n} Tage', { n: tage })}</p>
      </div>` : html`<div class="field-row">
        <label class="field grow"><span>${tr('Datum')}</span><input type="date" value=${day} onInput=${(e) => setDay(e.target.value)} required /></label>
        <label class="field"><span>${tr('Von')}</span><input type="time" step="900" value=${from} onInput=${(e) => setFrom(e.target.value)} required /></label>
        <label class="field"><span>${tr('Bis')}</span><input type="time" step="900" value=${until} onInput=${(e) => setUntil(e.target.value)} /></label>
      </div>`}
      <div class="field"><span>${tr('Gäste')}</span>
        ${guests.length > 0 && html`<div class="participants">${guests.map((g) => html`<span class="chip person" key=${g.email}>
          ${g.name || g.email}<button type="button" class="chip-x" aria-label=${`${g.email} entfernen`}
            onClick=${() => setGuests(guests.filter((x) => x.email !== g.email))}>×</button></span>`)}</div>`}
        <${Combobox} items=${withMail} value=${null} label=${(p) => p.name} sub=${(p) => p.emails[0]}
          placeholder=${tr('Kontakt suchen')} onChange=${(id) => { const p = idx.person.get(id); if (p) addGuest(p.emails[0], p.name); }} />
        <input type="email" value=${extra} placeholder=${tr('oder Mailadresse eintippen und Enter')} onInput=${(e) => setExtra(e.target.value)}
          onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addExtra(); } }} onBlur=${addExtra} />
      </div>
      <label class="field"><span>${tr('Ort (optional)')}</span><input value=${location} onInput=${(e) => setLocation(e.target.value)} /></label>
      <label class="field"><span>${tr('Beschreibung (optional)')}</span>
        <textarea rows="3" value=${details} onInput=${(e) => { setDetails(e.target.value); setDetailsGeaendert(true); }}></textarea></label>
      ${!hatMeet && html`<label class="check-line"><input type="checkbox" checked=${meet} onChange=${(e) => setMeet(e.target.checked)} /> ${tr('Google Meet hinzufügen')}</label>`}
      ${edit ? html`
      <p class="muted small">${tr('Kalender: {name}', { name: ev.calendar_name && ev.calendar_name !== ev.calendar_id ? `${ev.calendar_name} (${ev.calendar_id})` : ev.calendar_id })}</p>
      <button type="button" class="btn primary full" disabled=${!valid || busy} onClick=${submit}><${Icon} n="calendar" />${busy ? tr('Speichert …') : tr('Änderungen speichern')}</button>
      <p class="muted small">${vorbei ? tr('Der Termin ist vorbei. Die Gäste bekommen keine Nachricht.')
    : guests.length ? tr('Google schickt den Gästen die Änderung per Mail.') : tr('Die Änderung kommt direkt in den Kalender.')}${full?.details?.serie ? ' ' + tr('Gilt nur für diesen Termin der Serie.') : ''}</p>
      <div class="form-actions"><span class="spacer"></span>
        <button type="button" class="btn ghost danger" disabled=${busy || !full?.event_id} onClick=${loeschen}>${vorbei ? tr('Termin löschen') : tr('Termin absagen')}</button></div>
      ` : html`
      <label class="field"><span>${tr('Einladen aus Kalender')}</span>
        <select value=${account} onChange=${(e) => { selbstGewaehlt.current = true; setAccount(e.target.value); }}>
          ${accounts.map(([id, name]) => html`<option key=${id} value=${id}>${name} (${id})</option>`)}
          <option value="">${tr('Konto, das im Browser angemeldet ist')}</option>
        </select></label>
      <button type="button" class="btn primary full" disabled=${!valid || busy} onClick=${submit}><${Icon} n="calendar" />${busy ? tr('Legt an …')
    : !direkt ? tr('In Google Kalender öffnen') : guests.length ? tr('Anlegen und einladen') : tr('Termin anlegen')}</button>
      ${direkt ? html`<p class="muted small">${tr('Der Termin kommt direkt in diesen Kalender. Gäste bekommen die Einladung von Google per Mail.')}</p>`
    : html`<p class="muted small">${tr('Google Kalender öffnet sich mit allem ausgefüllt. Dort auf „Speichern“ klicken, dann verschickt Google die Einladungen. Fehlt der Meet-Link, dort „Google Meet-Videokonferenz hinzufügen“ wählen. Im CRM erscheint der Termin nach dem nächsten Abgleich, meist nach wenigen Minuten.')}</p>`}
      `}
    </form>
  <//>`;
}

function TodayEvents() {
  const { idx } = useApp();
  const today = todayStr();
  const tomorrow = addDays(today, 1);
  const list = idx.events.filter((e) => eventDay(e) === today || eventDay(e) === tomorrow);
  return html`<${Tile} id="termine" title=${html`${tr('Termine heute und morgen')} <span class="count">${list.length}</span>`}>
    ${list.length > 0 ? html`<${EventDays} list=${list} />` : html`<p class="muted small">${idx.events.length ? tr('Heute und morgen keine Termine.') : tr('Noch keine Kalender verbunden.')}</p>`}
    <a class="btn link sm" href="#/kalender">${tr('Zum Kalender')}</a>
  <//>`;
}

// Termin-Ansicht wie in Google Kalender: Zeilen mit Symbol links, Gäste mit ihrer Antwort. Antworten, Telefon-Einwahl,
// Erinnerungen und Anhänge stehen in events.details (25_termin_details.sql) und kommen erst beim Öffnen.
const webLink = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
const ANTWORTEN = { accepted: 'ja', declined: 'nein', tentative: 'vielleicht', needsAction: 'offen' };
const ANTWORT_RANG = { accepted: 0, tentative: 1, needsAction: 2, declined: 3 };
// eins und viele sind ganze Wendungen, {n} steht für die Zahl (v80, für Englisch)
const mehrzahl = (n, eins, viele) => (n === 1 ? eins : viele).replace('{n}', n);
function vorherText(m) {
  if (m === 0) return tr('Beim Start');
  if (m % 10080 === 0) return `${mehrzahl(m / 10080, tr('1 Woche'), tr('{n} Wochen'))} vorher`;
  if (m % 1440 === 0) return `${mehrzahl(m / 1440, tr('1 Tag'), tr('{n} Tage'))} vorher`;
  if (m % 60 === 0) return `${mehrzahl(m / 60, tr('1 Stunde'), tr('{n} Stunden'))} vorher`;
  return `${mehrzahl(m, tr('1 Minute'), tr('{n} Minuten'))} vorher`;
}
function konferenzName(url, name) {
  if (/meet\.google\./i.test(url)) return tr('Google Meet');
  if (/zoom\.us/i.test(url)) return tr('Zoom');
  if (/teams\.microsoft\./i.test(url)) return tr('Microsoft Teams');
  return name || tr('Videokonferenz');
}
// „Freitag, 6. November · 11:40 bis 12:10“. Bei ganztägigen Terminen nennt Google als Ende den ersten Tag danach
function eventWhen(ev) {
  const tag = (d) => d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  if (ev.all_day) {
    const von = new Date(`${ev.start_at.slice(0, 10)}T12:00`);
    const bis = ev.end_at ? new Date(`${ev.end_at.slice(0, 10)}T12:00`) : null;
    if (bis) bis.setDate(bis.getDate() - 1);
    return bis && bis > von ? tr('{0} bis {1}', { 0: tag(von), 1: tag(bis) }) : tag(von);
  }
  const von = new Date(ev.start_at);
  if (!ev.end_at) return `${tag(von)} · ${hm(ev.start_at)}`;
  const bis = new Date(ev.end_at);
  return localDay(von) === localDay(bis) ? tr('{0} · {1} bis {2}', { 0: tag(von), 1: hm(ev.start_at), 2: hm(ev.end_at) })
    : tr('{0}, {1} bis {2}, {3}', { 0: tag(von), 1: hm(ev.start_at), 2: tag(bis), 3: hm(ev.end_at) });
}
function GevRow({ icon, side, children }) {
  return html`<div class="gev-row"><span class="gev-ico"><${Icon} n=${icon} /></span>
    <div class="gev-main">${children}</div>${side && html`<div class="gev-side">${side}</div>`}</div>`;
}

function EventSheet({ event: ev }) {
  const { idx, persons, meetings, actions, me } = useApp();
  const konten = useGoogleKonten();
  const [full, setFull] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (ev) db.get('events', ev.id).then(setFull).catch(() => setFull({}));
  }, [ev?.id]);
  const close = () => back('#/kalender');
  if (!ev) return html`<${Sheet} title=${tr('Termin')} onClose=${close}><p class="muted">${tr('Diesen Termin gibt es nicht mehr.')}</p><//>`;

  const byMail = new Map();
  persons.forEach((p) => (p.emails || []).forEach((m) => byMail.set(m.toLowerCase(), p)));
  const linked = new Set(idx.guestsOf.get(ev.id) || []);
  const meeting = meetings.find((m) => Math.abs(ts(m.held_at) - ts(ev.start_at)) <= 20 * 60e3);
  const cals = idx.calendarsOf.get(ev.id) || [ev.calendar_name];
  // Reiner Text: Adressen werden wie in Google anklickbar
  const desc = full?.description ? sanitize(/<[a-z]/i.test(full.description) ? full.description
    : escapeHtml(full.description).replace(/https?:\/\/(?:(?!&gt;|&lt;|&quot;)[^\s<])+/g, (u) => {
      const link = u.replace(/[.,:!?)]+$/, '');
      return `<a href="${link}">${link}</a>${u.slice(link.length)}`;
    }).replace(/\n/g, '<br>')) : '';

  async function addContact(addr, shown) {
    const name = shown || addr.split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
    try {
      const p = await actions.save('persons', { name, emails: [addr], labels: ['Aus Kalender'] });
      await actions.save('event_persons', { event_id: ev.id, person_id: p.id });
    } catch { /* fail */ }
  }

  // Ändern und Löschen (v86): eigene Termine aus einem Kalender mit Termin-Recht, auch vergangene. Fremde Termine
  // öffnen weiter im Google Kalender.
  const kannAendern = full?.event_id && konten.some((k) => k.address === ev.calendar_id && k.darf_termine)
    && (!ev.organizer || ev.organizer.toLowerCase() === ev.calendar_id.toLowerCase());
  async function absagen() {
    if (busy) return;
    setBusy(true);
    try {
      if (await terminLoeschen(ev, full.event_id, actions)) close();
      else setBusy(false);
    } catch (e) { actions.fail(e); setBusy(false); }
  }

  // Einladung beantworten (38_kalender_einladungen_abos.sql): nur im eigenen Kalender mit Termin-Recht und bei kommenden
  // Terminen, zu denen jemand anderes eingeladen hat. Google schickt die Antwort an den Organisator.
  const meineAntwort = full?.antwort ?? ev.antwort;
  const kannAntworten = full?.event_id && meineAntwort && !isPast(ev) && konten.some((k) => k.address === ev.calendar_id && k.darf_termine);
  async function einladungBeantworten(a) {
    if (a === meineAntwort || busy) return;
    setBusy(true);
    try {
      await db.terminAntwort({ von: ev.calendar_id, event_id: full.event_id, antwort: a });
      const neu = await db.get('events', ev.id).catch(() => null);
      if (neu) setFull(neu);
      await actions.load();
      actions.notify(tr('{0}, Google gibt dem Organisator Bescheid.', { 0: { accepted: tr('Zugesagt'), tentative: tr('Mit Vielleicht geantwortet'), declined: tr('Abgesagt') }[a] }));
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }

  const d = full?.details || {};
  const copy = (text, msg) => navigator.clipboard.writeText(text).then(() => actions.notify(msg)).catch(() => actions.notify(text));
  const meet = webLink(ev.meet_url);
  const tel = d.telefon;
  const telNr = tel ? String(tel.uri || tel.nummer || '').replace(/^tel:/, '').replace(/[^\d+]/g, '') : '';
  const pin = tel?.pin ? String(tel.pin) : '';
  const ort = ev.location && ev.location !== ev.meet_url ? ev.location : '';

  // Gäste wie in Google: Organisator zuerst, dann nach Antwort. Bis die Details da sind, reicht die Liste der Adressen
  const eigene = new Set([me, ...konten.map((k) => k.address)].map((a) => String(a || '').toLowerCase()));
  const guests = [...(d.gaeste || (ev.attendees || []).map((email) => ({ email })))].sort((a, b) => (b.organisator ? 1 : 0) - (a.organisator ? 1 : 0)
    || (ANTWORT_RANG[a.status] ?? 2) - (ANTWORT_RANG[b.status] ?? 2));
  const antworten = Object.keys(ANTWORTEN).map((s) => [guests.filter((g) => g.status === s).length, ANTWORTEN[s]]).filter(([n]) => n > 0)
    .map(([n, wort]) => `${n} ${wort}`).join(', ');
  const fremde = guests.map((g) => g.email).filter((a) => !eigene.has(a));
  const mailHref = konten.some((k) => k.darf_senden)
    ? `#/mail/neu?an=${encodeURIComponent(fremde.join(', '))}&betreff=${encodeURIComponent(ev.title)}`
    : `mailto:${fremde.join(',')}?subject=${encodeURIComponent(ev.title)}`;

  return html`<${Sheet} title=${tr('Termin')} onClose=${close} action=${html`
      ${kannAendern && html`<a class="icon-btn" href=${`#/termin/${ev.id}/bearbeiten`} title=${tr('Termin bearbeiten')} aria-label=${tr('Termin bearbeiten')}><${Icon} n="edit" /></a>`}
      ${ev.html_link && (kannAendern
    ? html`<a class="icon-btn" href=${ev.html_link} target="_blank" rel="noopener" title=${tr('Im Google Kalender öffnen')} aria-label=${tr('Im Google Kalender öffnen')}><${Icon} n="link" /></a>`
    : html`<a class="icon-btn" href=${ev.html_link} target="_blank" rel="noopener" title=${tr('Im Google Kalender bearbeiten')} aria-label=${tr('Im Google Kalender bearbeiten')}><${Icon} n="edit" /></a>`)}
      ${kannAendern && html`<button type="button" class="icon-btn" disabled=${busy} onClick=${absagen} title=${isPast(ev) ? tr('Termin löschen') : tr('Termin absagen')} aria-label=${isPast(ev) ? tr('Termin löschen') : tr('Termin absagen')}><${Icon} n="trash" /></button>`}`}>
    <div class="gev">
      <div class="gev-row gev-head">
        <span class="gev-ico"><span class="gev-swatch" style=${`--cc:${ev.calendar_color || '#a9b4ae'}`}></span></span>
        <div class="gev-main">
          <h2 class="gev-title">${ev.title}</h2>
          <p class="gev-when">${eventWhen(ev)}</p>
          ${d.serie && html`<p class="gev-sub">${tr('Wiederkehrender Termin')}</p>`}
        </div>
      </div>
      ${kannAntworten && html`<div class="gev-rsvp">
        <span class="gev-strong">${tr('Teilnehmen?')}</span>
        <div class="seg" role="group" aria-label=${tr('Antwort auf die Einladung')}>${[['accepted', 'Ja'], ['tentative', tr('Vielleicht')], ['declined', tr('Nein')]].map(([k, l]) => html`<button
          type="button" key=${k} class=${'seg-btn rsvp-' + k + (meineAntwort === k ? ' on' : '')} aria-pressed=${meineAntwort === k}
          disabled=${busy} onClick=${() => einladungBeantworten(k)}>${l}</button>`)}</div>
        ${meineAntwort === 'needsAction' && html`<span class="muted small">${tr('Noch nicht beantwortet')}</span>`}
        ${d.serie && html`<span class="muted small">${tr('Gilt nur für diesen Termin der Serie.')}</span>`}
      </div>`}

      ${meet && html`<${GevRow} icon="video" side=${html`<button type="button" class="icon-btn sm" title=${tr('Link kopieren')} aria-label=${tr('Link kopieren')}
          onClick=${() => copy(meet, tr('Link kopiert.'))}><${Icon} n="copy" /></button>`}>
        <a class="gev-link" href=${meet} target="_blank" rel="noopener">${tr('Mit {0} teilnehmen', { 0: konferenzName(meet, d.konferenz) })}</a>
        <div class="gev-sub">${meet.replace(/^https?:\/\//i, '').replace(/\?.*$/, '')}</div>
      <//>`}
      ${telNr && html`<${GevRow} icon="phone">
        <a class="gev-link" href=${`tel:${telNr}${pin ? `,,${pin.replace(/\D/g, '')}%23` : ''}`}>${tr('Per Telefon teilnehmen')}</a>
        <div class="gev-sub">${tel.region ? `(${tel.region}) ` : ''}${tel.nummer}${pin ? ` PIN: ${pin.replace(/(\d{3})(?=\d)/g, '$1 ')}#` : ''}</div>
      <//>`}
      ${webLink(d.telefon_mehr) && html`<${GevRow} icon="link"><a class="gev-link" href=${d.telefon_mehr} target="_blank" rel="noopener">${tr('Weitere Telefonnummern')}</a><//>`}
      ${ort && html`<${GevRow} icon="pin">
        <a class="gev-link plain" href=${webLink(ort) || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ort)}`} target="_blank" rel="noopener">${ort}</a>
      <//>`}

      ${guests.length > 0 && html`<${GevRow} icon="users" side=${fremde.length > 0 && html`
          <button type="button" class="icon-btn sm" title=${tr('Adressen kopieren')} aria-label=${tr('Adressen kopieren')} onClick=${() => copy(fremde.join(', '), tr('Adressen kopiert.'))}><${Icon} n="copy" /></button>
          <a class="icon-btn sm" href=${mailHref} title=${tr('Mail an alle Gäste')} aria-label=${tr('Mail an alle Gäste')}><${Icon} n="mail" /></a>`}>
        <div class="gev-strong">${mehrzahl(guests.length, tr('1 Gast'), tr('{n} Gäste'))}</div>
        ${antworten && html`<div class="gev-sub">${antworten}</div>`}
        <ul class="gev-guests">
          ${guests.map((g) => {
    const p = byMail.get(g.email) || [...linked].map((id) => idx.person.get(id)).find((x) => x && (x.emails || []).includes(g.email));
    const name = p?.name || g.name || g.email;
    const zusatz = [g.organisator && tr('Organisator'), g.optional && tr('Optional')].filter(Boolean).join(', ');
    return html`<li key=${g.email} title=${g.email}>
      <span class="gev-avatar"><${Avatar} name=${name} />
        ${g.status === 'accepted' && html`<span class="gev-badge yes" title=${tr('Zugesagt')}><${Icon} n="check" /></span>`}
        ${g.status === 'declined' && html`<span class="gev-badge no" title=${tr('Abgesagt')}><${Icon} n="close" /></span>`}
        ${g.status === 'tentative' && html`<span class="gev-badge maybe" title=${tr('Vielleicht')}>?</span>`}
      </span>
      <div class="gev-guest">
        ${p ? html`<a href=${`#/kontakt/${p.id}`}>${name}</a>` : html`<span>${name}</span>`}
        ${zusatz && html`<div class="gev-sub">${zusatz}</div>`}
      </div>
      ${!p && !eigene.has(g.email) && html`<button type="button" class="chip-add" onClick=${() => addContact(g.email, g.name)}>${tr('+ Kontakt')}</button>`}
    </li>`;
  })}
        </ul>
      <//>`}

      ${full === null ? html`<${GevRow} icon="lines"><span class="gev-sub">${tr('Lädt …')}</span><//>`
    : desc && html`<${GevRow} icon="lines"><div class="note-body gev-desc" dangerouslySetInnerHTML=${{ __html: desc }} onClick=${(e) => {
      // Links aus der Beschreibung im neuen Fenster, sonst verlässt man das CRM
      const a = e.target.closest('a[href]');
      if (a) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); }
    }}></div><//>`}
      ${(d.anhaenge || []).length > 0 && html`<${GevRow} icon="clip">
        ${d.anhaenge.map((a) => (webLink(a.url) ? html`<div key=${a.url}><a class="gev-link plain" href=${a.url} target="_blank" rel="noopener">${a.titel}</a></div>` : null))}
      <//>`}
      ${(d.erinnerungen || []).length > 0 && html`<${GevRow} icon="bell">${d.erinnerungen.map(vorherText).join(', ')}<//>`}
      <${GevRow} icon="calendar">${cals.join(', ')}<//>
      ${meeting && html`<${GevRow} icon="mic"><a class="gev-link plain" href=${`#/meeting/${meeting.id}`}>${tr('Meeting-Zusammenfassung')}</a><//>`}
    </div>
  <//>`;
}

function EventsPanel({ personIds }) {
  const { idx } = useApp();
  const ids = new Set();
  personIds.forEach((pid) => (idx.eventsOf.get(pid) || []).forEach((id) => ids.add(id)));
  const list = [...ids].map((id) => idx.event.get(id)).filter(Boolean);
  if (list.length === 0) return null;
  const next = list.filter((e) => !isPast(e)).sort((a, b) => ts(a.start_at) - ts(b.start_at)).slice(0, 3);
  const last = list.filter(isPast).sort((a, b) => ts(b.start_at) - ts(a.start_at)).slice(0, 3);
  const item = (e) => html`<a key=${e.id} class="mini-card" href=${`#/termin/${e.id}`} style=${`--pc:${e.calendar_color || '#a9b4ae'};--pc2:${e.calendar_color || '#a9b4ae'}`}>
    <span class="mini-title">${e.title}</span>
    <span class="mini-meta"><span class="dot"></span>${shortDate(e.start_at)} · ${timeRange(e)}</span></a>`;
  return html`<section class="panel">
    <h3>${tr('Termine')} <span class="count">${list.length}</span></h3>
    ${next.length > 0 && html`<p class="panel-sub">${tr('Nächste')}</p>${next.map(item)}`}
    ${last.length > 0 && html`<p class="panel-sub">${tr('Letzte')}</p>${last.map(item)}`}
  </section>`;
}

// ---------------------------------------------------------------------------
// Meetings
// ---------------------------------------------------------------------------
function meetingNames(m, idx) {
  const linked = (idx.peopleOf.get(m.id) || []).map((l) => idx.person.get(l.person_id)?.name).filter(Boolean);
  return [...linked, ...(m.extra_names || [])];
}

function MeetingsList({ projectId }) {
  const { meetings, projects, idx } = useApp();
  const [q, setQ] = useStored('crm-q-meetings', '');
  const [limit, setLimit] = useState(80);
  const project = projectId ? idx.project.get(Number(projectId)) : null;
  const counts = useMemo(() => {
    const c = new Map();
    meetings.forEach((m) => c.set(m.project_id, (c.get(m.project_id) || 0) + 1));
    return c;
  }, [meetings]);
  // Ab drei Zeichen wird auch in den Zusammenfassungen gesucht (in der Datenbank).
  const [hits, setHits] = useState(null);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 3) { setHits(null); return undefined; }
    let alive = true;
    const timer = setTimeout(() => {
      db.searchText('meetings', 'summary', t)
        .then((rows) => { if (alive) setHits(new Set(rows.map((r) => r.id))); })
        .catch(() => { if (alive) setHits(null); });
    }, 350);
    return () => { alive = false; clearTimeout(timer); };
  }, [q]);
  const list = useMemo(() => meetings
    .filter((m) => (!project || m.project_id === project.id)
      && (matches(q, m.title, meetingNames(m, idx)) || hits?.has(m.id)))
    .sort(byHeldDesc), [meetings, project, q, idx, hits]);

  const rows = [];
  let month = '';
  list.slice(0, limit).forEach((m) => {
    const label = monthLabel(m.held_at);
    if (label !== month) {
      rows.push(html`<div class="month-head" key=${'h' + label}>${label}</div>`);
      month = label;
    }
    rows.push(html`<${MeetingRow} key=${m.id} meeting=${m} showProject=${!project} />`);
  });

  return html`<div class="page">
    <${PageHead} title=${tr('Meetings')} count=${list.length} />
    <div class="project-tabs filter">
      <a href="#/meetings" class=${'ptab all' + (!project ? ' on' : '')}>${tr('Alle')}<span class="ptab-n">${meetings.length}</span></a>
      ${projects.map((p) => html`<a key=${p.id} href=${`#/meetings/${p.id}`} class=${'ptab' + (project?.id === p.id ? ' on' : '')}
        style=${pcs(p)}><span class="dot"></span>${p.name}<span class="ptab-n">${counts.get(p.id) || 0}</span></a>`)}
    </div>
    <div class="toolbar"><${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Titel, Teilnehmer oder Inhalt')} /></div>
    <div class="list">
      ${rows}
      ${list.length > limit && html`<button class="btn ghost full" onClick=${() => setLimit(limit + 100)}>${tr('Weitere anzeigen')}</button>`}
      ${list.length === 0 && html`<p class="muted pad">${tr('Keine Meetings gefunden.')}</p>`}
    </div>
  </div>`;
}

function MeetingRow({ meeting: m, showProject }) {
  const { idx } = useApp();
  const d = new Date(m.held_at);
  const pr = idx.project.get(m.project_id);
  const names = meetingNames(m, idx);
  const who = names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : '');
  const sub = [m.duration_min ? tr('{duration_min} Min.', { duration_min: m.duration_min }) : '', who].filter(Boolean).join(' · ');
  return html`<a class="row meeting-row" href=${`#/meeting/${m.id}`}>
    <div class="mdate"><b>${d.getDate()}</b><span>${d.toLocaleDateString(locale(), { month: 'short' }).replace('.', '')}</span></div>
    <div class="row-main"><div class="row-title">${m.title}</div>${sub && html`<div class="row-sub">${sub}</div>`}</div>
    ${showProject && pr && html`<span class="pchip" style=${pcs(pr)}><span class="dot"></span>${pr.name}</span>`}
  </a>`;
}

// Action Items aus der Zusammenfassung: Überschrift „Action Items“, darunter
// je Person eine h3 und eine Liste. Zeitmarken wie „(31:30)“ fallen weg.
// Eigene Action Items erkennt die App am Namen: ein Wort der Überschrift muss
// in der Login-Adresse stecken, etwa „Muster“ in „a.muster@…“.
function ownerMatcher(email) {
  const parts = (email || '').split('@')[0].toLowerCase().split(/[._-]+/).filter((p) => p.length >= 3);
  return (owner) => owner.toLowerCase().split(/\s+/).some((w) => parts.includes(w));
}
function parseActionItems(summary, isMe) {
  const doc = new DOMParser().parseFromString(sanitize(summary), 'text/html');
  const head = [...doc.querySelectorAll('h2')].find((h) => /action items/i.test(h.textContent));
  const items = [];
  let owner = '';
  for (let el = head?.nextElementSibling; el && el.tagName !== 'H2'; el = el.nextElementSibling) {
    if (el.tagName === 'H3') {
      owner = el.textContent.trim();
      continue;
    }
    const lis = el.tagName === 'LI' ? [el] : [...el.querySelectorAll('li')];
    lis.forEach((li) => {
      if (li.parentElement.closest('li')) return;
      const text = (li.querySelector('p') || li).textContent
        .replace(/\s*\(\d{1,2}:\d{2}(?::\d{2})?\)\s*$/, '').replace(/\s+/g, ' ').trim();
      if (text) items.push({ owner, text, mine: isMe(owner) });
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Komplettes Transkript am Meeting (v85, Vorbild beQ CRM). Kommt aus Fireflies (tools/fireflies_abgleich.py)
// oder wird von Hand eingefügt, etwa aus Teams oder Gemini. Eine Zeile je Redebeitrag: „Name (12:34): Gesagtes“
// (46_transkripte.sql). Andere Zeilen zeigt die App als Absatz ohne Sprecher.
const TR_ZEILE = /^(.+?) \((\d{1,2}:\d{2}(?::\d{2})?)\): ?(.*)$/;
const PLATZHALTER_SPRECHER = /^(speaker|sprecher) ?\d+$/i;
function trZeilen(text) {
  return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
    const m = l.match(TR_ZEILE);
    return m ? { i, wer: m[1], zeit: m[2], text: m[3] } : { i, wer: '', zeit: '', text: l };
  });
}
function markiere(text, woerter) {
  if (!woerter.length) return text;
  const re = new RegExp(`(${woerter.map(escapeRe).join('|')})`, 'gi');
  return text.split(re).map((teil, k) => (k % 2 ? html`<mark key=${k}>${teil}</mark>` : teil));
}

function MeetingTranskript({ m, namen }) {
  const { actions } = useApp();
  const [row, setRow] = useState(undefined); // undefined: lädt, null: keins
  const [auf, setAuf] = useState(false);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const [umb, setUmb] = useState(null);
  const [busy, setBusy] = useState(false);
  const [springe, setSpringe] = useState(null);
  const listRef = useRef(null);
  const umbRef = useRef(null);
  useEffect(() => { if (umb) umbRef.current?.focus(); }, [umb?.alt]);
  useEffect(() => {
    setRow(undefined); setAuf(false); setQ(''); setEdit(null); setUmb(null);
    db.list('meeting_transkripte', { id: m.id }).then((r) => setRow(r[0] || null)).catch((e) => { setRow(null); actions.fail(e); });
  }, [m.id]);
  const zeilen = useMemo(() => (row ? trZeilen(row.text) : []), [row?.text]);
  const sprecher = useMemo(() => [...new Set(zeilen.map((z) => z.wer).filter(Boolean))], [zeilen]);
  const farbe = (wer) => PALETTE[sprecher.indexOf(wer) % PALETTE.length];
  const woerter = q.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const treffer = woerter.length ? zeilen.filter((z) => woerter.every((w) => `${z.wer} ${z.text}`.toLowerCase().includes(w))) : zeilen;
  // Treffer antippen: Suche leeren und die Stelle im ganzen Transkript zeigen
  useEffect(() => {
    if (springe === null) return;
    const el = listRef.current?.querySelector(`[data-zeile="${springe}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('tr-flash');
      setTimeout(() => el.classList.remove('tr-flash'), 1600);
    }
    setSpringe(null);
  }, [springe]);

  async function speichern(text, quelle) {
    setBusy(true);
    try {
      setRow(await db.upsert('meeting_transkripte', { id: m.id, text, quelle }, 'id'));
      return true;
    } catch (e) { actions.fail(e); return false; } finally { setBusy(false); }
  }
  async function bearbeitet(e) {
    e.preventDefault();
    const text = edit.trim();
    if (!text) return;
    if (await speichern(text, row?.quelle || 'manuell')) {
      setEdit(null); setAuf(true);
      actions.notify(row ? tr('Transkript gespeichert.') : tr('Transkript eingefügt.'));
    }
  }
  // „Speaker 1“ heißt in allen Zeilen anders
  async function umbenennen(e) {
    e.preventDefault();
    const alt = umb.alt;
    const neu = umb.neu.replace(/[()\n]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!neu || neu === alt) { setUmb(null); return; }
    const text = row.text.split('\n').map((l) => {
      const z = l.trim().match(TR_ZEILE);
      return z && z[1] === alt ? `${neu} (${z[2]}): ${z[3]}` : l;
    }).join('\n');
    if (await speichern(text, row.quelle)) {
      setUmb(null);
      actions.notify(tr('„{alt}“ heißt jetzt „{neu}“.', { alt, neu }));
    }
  }
  async function entfernen() {
    const v = await actions.ask({
      title: tr('Transkript entfernen?'),
      text: tr('Das Transkript wird aus dem CRM gelöscht. Das Meeting und die Zusammenfassung bleiben.'),
      buttons: [{ label: tr('Abbrechen'), value: 'cancel', kind: 'ghost' }, { label: tr('Entfernen'), value: 'weg', kind: 'danger' }],
    });
    if (v !== 'weg') return;
    try { await db.remove('meeting_transkripte', m.id); setRow(null); setAuf(false); } catch (e) { actions.fail(e); }
  }
  const kopieren = () => navigator.clipboard.writeText(row.text)
    .then(() => actions.notify(tr('Transkript kopiert.'))).catch(() => actions.notify(tr('Kopieren ging nicht.')));

  if (row === undefined) return null;
  const quelle = row ? (row.quelle === 'fireflies' ? tr('aus Fireflies') : tr('von Hand eingefügt')) : '';
  const datalistId = `tr-namen-${m.id}`;

  return html`<section class="notes transkript">
    <h3>${tr('Transkript')}
      ${row && edit === null && html`<button type="button" class="btn sm tr-toggle" aria-expanded=${auf} onClick=${() => setAuf(!auf)}>
        ${auf ? tr('Ausblenden') : tr('Anzeigen')}</button>`}</h3>
    ${row && edit === null && html`<p class="meta">${zeilen.length === 1 ? tr('1 Redebeitrag') : tr('{n} Redebeiträge', { n: zeilen.length.toLocaleString(locale()) })}${sprecher.length ? ` · ${sprecher.length === 1 ? tr('1 Sprecher') : tr('{n} Sprecher', { n: sprecher.length })}` : ''} · ${quelle}</p>`}
    ${!row && edit === null && html`<p class="muted small">${tr('Zu diesem Meeting gibt es kein Transkript.')}
      <button type="button" class="btn link sm" onClick=${() => setEdit('')}>${tr('Transkript einfügen')}</button></p>`}
    ${edit !== null && html`<form class="tr-edit" onSubmit=${bearbeitet}>
      <textarea rows="12" value=${edit} onInput=${(e) => setEdit(e.target.value)} aria-label=${tr('Transkript')}
        placeholder=${tr('Transkript hier einfügen')}></textarea>
      <p class="muted small">${tr('Am besten eine Zeile je Redebeitrag als „Name (12:34): Gesagtes“. Andere Formate gehen auch, dann ohne Sprecher.')}</p>
      <div class="form-actions"><span class="spacer"></span>
        <button type="button" class="btn ghost" onClick=${() => setEdit(null)}>${tr('Abbrechen')}</button>
        <button type="submit" class="btn primary" disabled=${busy || !edit.trim()}>${tr('Speichern')}</button></div>
    </form>`}
    ${row && auf && edit === null && html`
      <div class="tr-tools">
        <input type="search" class="tr-suche" value=${q} onInput=${(e) => setQ(e.target.value)}
          placeholder=${tr('Im Transkript suchen')} aria-label=${tr('Im Transkript suchen')} />
        ${woerter.length > 0 && html`<span class="muted small tr-zahl">${treffer.length === 1 ? tr('1 Treffer') : tr('{n} Treffer', { n: treffer.length })}</span>`}
        <span class="spacer"></span>
        <button type="button" class="btn ghost sm" onClick=${kopieren}>${tr('Kopieren')}</button>
        <button type="button" class="btn ghost sm" onClick=${() => setEdit(row.text)}>${tr('Bearbeiten')}</button>
        <button type="button" class="btn ghost sm danger" onClick=${entfernen}>${tr('Entfernen')}</button>
      </div>
      ${sprecher.length > 0 && html`<div class="tr-sprecher">
        ${sprecher.map((s) => (umb?.alt === s
    ? html`<form class="tr-umb" key=${s} onSubmit=${umbenennen}>
            <input ref=${umbRef} list=${datalistId} value=${umb.neu} onInput=${(e) => setUmb({ ...umb, neu: e.target.value })}
              onKeyDown=${(e) => { if (e.key === 'Escape') { e.stopPropagation(); setUmb(null); } }}
              placeholder=${tr('Name')} aria-label=${tr('Neuer Name für {name}', { name: s })} />
            <button type="submit" class="btn sm primary" disabled=${busy}>${tr('Übernehmen')}</button>
            <button type="button" class="btn ghost sm" onClick=${() => setUmb(null)}>${tr('Abbrechen')}</button>
          </form>`
    : html`<button type="button" class="chip tr-chip" key=${s} style=${`--sc:${farbe(s)}`} title=${tr('Umbenennen')}
            onClick=${() => setUmb({ alt: s, neu: PLATZHALTER_SPRECHER.test(s) ? '' : s })}>${s}<${Icon} n="edit" /></button>`))}
        <datalist id=${datalistId}>${namen.map((n) => html`<option key=${n} value=${n} />`)}</datalist>
      </div>
      ${sprecher.some((s) => PLATZHALTER_SPRECHER.test(s)) && !umb && html`<p class="muted small">${tr('Fireflies kennt nicht jeden Namen. Tippe auf „Speaker 1“ und trage ein, wer das war.')}</p>`}`}
      <div class="tr-list" ref=${listRef}>
        ${treffer.map((z) => html`<div key=${z.i} data-zeile=${z.i} style=${z.wer ? `--sc:${farbe(z.wer)}` : ''}
            class=${'tr-zeile' + (z.wer ? '' : ' ohne') + (woerter.length ? ' klickbar' : '')}
            onClick=${woerter.length ? () => { setQ(''); setSpringe(z.i); } : undefined}>
          ${z.wer && html`<div class="tr-kopf"><span class="tr-wer">${z.wer}</span><span class="tr-zeit">${z.zeit}</span></div>`}
          <p>${markiere(z.text, woerter)}</p>
        </div>`)}
        ${woerter.length > 0 && treffer.length === 0 && html`<p class="muted small">${tr('Nichts gefunden.')}</p>`}
      </div>
      ${woerter.length > 0 && treffer.length > 0 && html`<p class="muted small">${tr('Eine Stelle antippen zeigt sie im ganzen Transkript.')}</p>`}`}
  </section>`;
}

function MeetingSheet({ meeting: m }) {
  const { idx, projects, persons, cards, stages, actions, session, users, me } = useApp();
  const [full, setFull] = useState(null);
  const [items, setItems] = useState([]);
  const [title, setTitle] = useState(m?.title || '');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!m) return;
    db.get('meetings', m.id).then((row) => {
      setFull(row);
      setItems(parseActionItems(row.summary, ownerMatcher(session?.user?.email)));
    }).catch(actions.fail);
  }, [m?.id]);
  const close = () => back(m?.project_id ? `#/meetings/${m.project_id}` : '#/meetings');

  if (!m) return html`<${Sheet} title=${tr('Meeting')} onClose=${close}><p class="muted">${tr('Dieses Meeting gibt es nicht mehr.')}</p><//>`;

  const links = idx.peopleOf.get(m.id) || [];
  const linkedIds = new Set(links.map((l) => l.person_id));
  const linked = links.map((l) => ({ l, p: idx.person.get(l.person_id) })).filter((x) => x.p);
  const extra = m.extra_names || [];
  const summary = full ? sanitize(full.summary) : null;
  const long = summary && summary.length > 1500;
  const firefliesUrl = m.fireflies_id && !m.fireflies_id.startsWith('pipedrive-')
    ? `https://app.fireflies.ai/view/${m.fireflies_id}` : null;

  async function saveTitle() {
    const t = title.trim();
    if (t && t !== m.title) await actions.patch('meetings', m.id, { title: t });
    else setTitle(m.title);
  }
  async function addPerson(personId) {
    if (!personId || linkedIds.has(personId)) return;
    try { await actions.save('meeting_persons', { meeting_id: m.id, person_id: personId }); } catch { /* fail */ }
  }
  const removeName = (name) => actions.patch('meetings', m.id, { extra_names: extra.filter((n) => n !== name) });
  // Teilnehmer ohne Kontakt: als Kontakt anlegen (oder vorhandenen gleichen Namens nehmen) und verknüpfen
  async function nameToContact(name) {
    try {
      const p = persons.find((x) => norm(x.name) === norm(name)) || await actions.save('persons', { name });
      await addPerson(p.id);
      await removeName(name);
    } catch { /* fail */ }
  }
  async function del() {
    if (!confirm(tr('Meeting löschen?'))) return;
    try { await actions.remove('meetings', m.id); close(); } catch { /* fail */ }
  }

  // Action Items aufs Board: eigene nach „To-Dos“, die der anderen nach
  // „Feedback von Anderen“ (darauf wartest du).
  const onBoard = new Map(cards.filter((c) => c.meeting_id === m.id).map((c) => [norm(c.title), c]));
  const mine = items.filter((it) => it.mine);
  const others = items.filter((it) => !it.mine);
  function stageFor(pid, wanted) {
    const cols = stages.filter((s) => s.project_id === pid).sort(bySort);
    return cols.find((s) => stageKind(s) === wanted) || cols.find((s) => stageKind(s) === 'todo') || cols[0];
  }
  // Einzeln: erst die Dublettenprüfung (v83). „Alle aufs Board“ fragt nicht je Punkt, überspringt aber
  // Punkte, die es mit gleichem Titel schon als Deal gibt.
  async function toBoard(it, einzeln = true) {
    const pid = projects.find((p) => p.id === m.project_id)?.id || projects.find((p) => norm(p.name) === 'allgemein')?.id || projects[0]?.id;
    const ownerFirst = norm(it.owner).split(' ')[0];
    const person = it.mine
      ? (linked.length === 1 ? linked[0].p : null)
      : linked.map((x) => x.p).find((p) => ownerFirst && norm(p.name).split(' ').includes(ownerFirst)) || null;
    if (einzeln && (await actions.dealPruefen({ title: it.text, person_id: person?.id ?? null })) !== 'create') return;
    if (!einzeln && cards.some((c) => titleMatch(c.title, it.text) === 3)) return;
    try {
      await actions.save('cards', {
        title: it.text, project_id: pid, stage_id: stageFor(pid, it.mine ? 'todo' : 'waiting').id,
        person_id: person?.id ?? null, org_id: person?.org_id ?? null, meeting_id: m.id,
      });
    } catch { /* fail */ }
  }
  async function allToBoard() {
    for (const it of mine.filter((x) => !onBoard.has(norm(x.text)))) await toBoard(it, false);
  }
  const itemRow = (it, i) => {
    const card = onBoard.get(norm(it.text));
    return html`<div class="action-item" key=${i}>
      <div class="ai-text">${!it.mine && it.owner && html`<span class="ai-owner">${it.owner}: </span>`}${it.text}</div>
      ${card
    ? html`<a class="btn ghost xs on-board" href=${`#/karte/${card.id}`}><${Icon} n="check" />${tr('Auf dem Board')}</a>`
    : html`<button type="button" class="btn xs" onClick=${() => toBoard(it)}>${tr('+ Board')}</button>`}
    </div>`;
  };
  const openMine = mine.filter((x) => !onBoard.has(norm(x.text))).length;

  return html`<${Sheet} title=${tr('Meeting')} onClose=${close}>
    <div class="form">
      <label class="field"><span>${tr('Titel')}</span>
        <input class="title-input" value=${title} onInput=${(e) => setTitle(e.target.value)} onBlur=${saveTitle}
          onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); }} /></label>
      <p class="meta">${fullDate(m.held_at)} ${tr('Uhr')}${m.duration_min ? tr(' · {duration_min} Minuten', { duration_min: m.duration_min }) : ''}</p>
      <label class="field"><span>${tr('Pipeline')}</span>
        <select value=${m.project_id ?? ''} onChange=${(e) => actions.patch('meetings', m.id, { project_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">${tr('Keine Pipeline')}</option>
          ${[...projects, ...(m.project_id && !projects.some((p) => p.id === m.project_id) && idx.project.get(m.project_id)
    ? [idx.project.get(m.project_id)] : [])]
            .map((p) => html`<option key=${p.id} value=${p.id}>${p.name}${p.archiviert ? tr(' (archiviert)') : ''}</option>`)}
        </select></label>
      <div class="field"><span>${tr('Teilnehmer')}</span>
        <div class="participants">
          ${linked.map(({ l, p }) => html`<span class="chip person" key=${'l' + l.id}>
            <a href=${`#/kontakt/${p.id}`}>${p.name}</a>
            <button type="button" class="chip-x" aria-label=${p.name + ' entfernen'} onClick=${() => actions.drop('meeting_persons', l.id).catch(() => {})}>×</button>
          </span>`)}
          ${extra.map((n) => html`<span class="chip dashed" key=${'n' + n} title=${tr('Noch kein Kontakt im CRM')}>${n}
            <button type="button" class="chip-add" onClick=${() => nameToContact(n)}>${tr('+ Kontakt')}</button>
            <button type="button" class="chip-x" aria-label=${n + ' entfernen'} onClick=${() => removeName(n)}>×</button>
          </span>`)}
          ${linked.length === 0 && extra.length === 0 && html`<span class="muted small">${tr('Noch keine Teilnehmer zugeordnet.')}</span>`}
        </div>
        <${Combobox} items=${persons.filter((p) => !linkedIds.has(p.id))} value=${null} onChange=${addPerson}
          label=${(p) => p.name} sub=${(p) => idx.org.get(p.org_id)?.name} placeholder=${tr('Kontakt hinzufügen')}
          onCreate=${async (name) => (await actions.save('persons', { name })).id} />
      </div>
    </div>
    ${items.length > 0 && html`<section class="notes action-items">
      <h3>${tr('To-dos aus dem Meeting')}
        ${openMine > 1 && html`<button type="button" class="btn sm ai-all" onClick=${allToBoard}>${tr('Alle {n} aufs Board', { n: openMine })}</button>`}</h3>
      ${mine.map(itemRow)}
      ${mine.length === 0 && html`<p class="muted small">${tr('Für dich wurden keine To-dos erkannt.')}</p>`}
      ${others.length > 0 && html`<details class="ai-others"><summary>${tr('To-dos der anderen (')}${others.length})</summary>
        <p class="muted small">${tr('Landen auf dem Board unter „Feedback von Anderen“.')}</p>
        ${others.map(itemRow)}</details>`}
    </section>`}
    <section class="notes">
      <h3>${tr('Zusammenfassung')}</h3>
      ${summary === null ? html`<p class="muted small">${tr('Lädt …')}</p>` : html`
        <div class=${'note-body' + (long && !open ? ' clamped tall' : '')} dangerouslySetInnerHTML=${{ __html: summary }}></div>
        ${long && html`<button class="btn link sm" onClick=${() => setOpen(!open)}>${open ? tr('Weniger anzeigen') : tr('Ganze Zusammenfassung anzeigen')}</button>`}`}
      ${firefliesUrl && html`<p class="meta fireflies-link"><a href=${firefliesUrl} target="_blank" rel="noopener">${tr('Aufnahme in Fireflies öffnen')}</a> ${tr('(ältere Aufnahmen hat Fireflies teils schon gelöscht)')}</p>`}
    </section>
    <${MeetingTranskript} m=${m}
      namen=${[...new Set([...linked.map((x) => x.p.name), ...extra, users.find((u) => u.email?.toLowerCase() === me)?.name].filter(Boolean))]} />
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn ghost danger" onClick=${del}>${tr('Meeting löschen')}</button></div>
  <//>`;
}

function MeetingsPanel({ ids }) {
  const { idx } = useApp();
  const [all, setAll] = useState(false);
  const list = [...new Set(ids)].map((id) => idx.meeting.get(id)).filter(Boolean).sort(byHeldDesc);
  if (list.length === 0) return null;
  return html`<section class="panel">
    <h3>${tr('Meetings')} <span class="count">${list.length}</span></h3>
    ${(all ? list : list.slice(0, 5)).map((m) => {
    const pr = idx.project.get(m.project_id);
    return html`<a key=${m.id} class="mini-card" href=${`#/meeting/${m.id}`} style=${pcs(pr)}>
        <span class="mini-title">${m.title}</span>
        <span class="mini-meta"><span class="dot"></span>${shortDate(m.held_at)}${pr ? ` · ${pr.name}` : ''}</span>
      </a>`;
  })}
    ${list.length > 5 && html`<button class="btn link sm" onClick=${() => setAll(!all)}>${all ? tr('Weniger anzeigen') : tr('Alle {n} anzeigen', { n: list.length })}</button>`}
  </section>`;
}

// ---------------------------------------------------------------------------
// E-Mails (kommen über tools/mail_abgleich.py aus den Postfächern)
// ---------------------------------------------------------------------------
const EMAIL_COLUMNS = 'id,thread_id,mailbox,gmail_id,direction,from_email,from_name,to_emails,cc_emails,subject,snippet,sent_at,attachments,created_at,ungelesen,im_crm_gelesen,in_inbox';

// Datum wie in Gmail: heute die Uhrzeit, in diesem Jahr Tag und Monat, sonst das ganze Datum
function mailDate(iso) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
  return d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit' });
}
// Ab hier beginnt meist der zitierte Verlauf einer Antwort
const QUOTE_START = /^(Am .{4,160}schrieb.{0,120}:|On .{4,160}wrote:|-{2,}\s*(Original Message|Ursprüngliche Nachricht)|Von: .+|From: .+|>.*)\s*$/m;

// Mail-Verfolgung (39_mail_spur.sql): eigene verfolgte Mails, einmal geladen und geteilt. Nach einer Minute holt die
// nächste Anzeige frische Zahlen. Zugeordnet wird über Postfach und Gmail-ID.
let mailSpuren = null;
let spurenLaden = null;
let spurenZeit = 0;
const spurHoerer = new Set();
function ladeSpuren(neu = false) {
  if (!spurenLaden || neu || Date.now() - spurenZeit > 60e3) {
    spurenZeit = Date.now();
    spurenLaden = db.rpc('meine_mail_spuren', { p_tage: 180 }).then((l) => {
      mailSpuren = new Map((l || []).filter((x) => x.gmail_id).map((x) => [`${x.mailbox}|${x.gmail_id}`, x]));
      spurHoerer.forEach((f) => f(mailSpuren));
      return mailSpuren;
    }).catch(() => { spurenLaden = null; return new Map(); });
  }
  return spurenLaden;
}
function useMailSpur(m) {
  const [map, setMap] = useState(mailSpuren);
  const out = m.direction === 'out';
  useEffect(() => {
    if (!out) return undefined;
    spurHoerer.add(setMap);
    ladeSpuren();
    return () => { spurHoerer.delete(setMap); };
  }, [out]);
  return out && m.gmail_id ? map?.get(`${m.mailbox}|${m.gmail_id}`) || null : null;
}
const spurKurz = (s) => (s.klicks ? `${s.klicks === 1 ? tr('1 Klick') : tr('{klicks} Klicks', { klicks: s.klicks })}` : s.geoeffnet ? tr('geöffnet') : tr('noch nicht geöffnet'));

// Mails der Kontakte laden (v89 aus EmailsPanel gelöst), für die Zeitleiste im Deal. personIds null lädt nichts.
function useMails(personIds) {
  const { actions, idx } = useApp();
  const [mails, setMails] = useState(null);
  const [people, setPeople] = useState(new Map());
  const key = personIds ? personIds.join(',') : null;
  useEffect(() => {
    if (key === null) return undefined;
    let alive = true;
    setMails(null);
    (async () => {
      const links = personIds.length ? await db.listIn('email_persons', 'person_id', personIds, 'email_id,person_id') : [];
      const ids = [...new Set(links.map((l) => l.email_id))];
      const rows = ids.length ? await db.listIn('emails', 'id', ids, EMAIL_COLUMNS) : [];
      // Kontakt je Mail für die Knöpfe (Aufgabe, Termin, Kontakt)
      const byMail = new Map();
      links.forEach((l) => {
        const p = idx.person.get(l.person_id);
        if (p) byMail.set(l.email_id, [...(byMail.get(l.email_id) || []), p]);
      });
      if (alive) { setPeople(byMail); setMails(rows.sort((a, b) => ts(b.sent_at) - ts(a.sent_at))); }
    })().catch((e) => { actions.fail(e); if (alive) setMails([]); });
    return () => { alive = false; };
  }, [key]);
  return { mails, people };
}

// daten: Mails aus useMails von außen (Deal-Fenster)
function EmailsPanel({ personIds, daten }) {
  const eigene = useMails(daten ? null : personIds);
  const { mails, people } = daten || eigene;
  const [limit, setLimit] = useState(10);
  if (mails && mails.length === 0) return null;
  return html`<section class="notes mails">
    <h3>${tr('E-Mails')} ${mails && html`<span class="count">${mails.length}</span>`}</h3>
    ${mails === null ? html`<p class="muted small">${tr('Lädt …')}</p>` : mails.slice(0, limit).map((m) => html`<${EmailItem} key=${m.id} mail=${m} people=${people.get(m.id)} />`)}
    ${mails && mails.length > limit && html`<button class="btn link sm" onClick=${() => setLimit(limit + 20)}>${tr('Ältere anzeigen')}</button>`}
  </section>`;
}

// Postfach: Mails aus allen angebundenen Postfächern, neueste zuerst. Standard ist der Posteingang,
// also was in Gmail weder archiviert noch in einen Ordner verschoben ist (setzt der Mail-Abgleich).
// Geladen wird seitenweise direkt aus der Datenbank, die Suche läuft dort über Betreff, Absender und Text.
// Wie Mails überall im CRM gehört das Postfach nur seinem Besitzer.
const MAIL_PAGE = 50;
// „Ohne Antwort“ (27_nachfass.sql): meine Mail ist die letzte im Verlauf, älter als 3 Tage, keiner der Empfänger
// hat seitdem geschrieben, in keinem Postfach. Wie der Follow-up-Status im Posteingang von Pipedrive.
const NACHFASS_TAGE = 3;
const MAIL_VIEWS = [['inbox', tr('Posteingang')], ['ungelesen', tr('Ungelesen')], ['out', tr('Gesendet')], ['offen', tr('Ohne Antwort')], ['', tr('Alle')]];
const mailMatches = (m, t) => !t || ['subject', 'from_name', 'from_email', 'snippet'].some((f) => String(m[f] || '').toLowerCase().includes(t))
  || (m.to_emails || []).some((a) => a.toLowerCase().includes(t));

function MailboxPage() {
  const { actions, idx, users, me, postfach_neu: neu, isGuest, isLeser } = useApp();
  const [box, setBox] = useStored('crm-postfach-box', '');
  const [view, setView] = useStored('crm-postfach-ansicht', 'inbox');
  const [q, setQ] = useStored('crm-postfach-q', '');
  const [text, setText] = useState(q);
  const [all, setAll] = useState([]);
  const [mails, setMails] = useState(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [people, setPeople] = useState(new Map());
  const [offen, setOffen] = useState(null);
  const [aus, setAus] = useState(new Set());
  // Fett ist, was in Gmail und im CRM noch ungelesen ist (50_mail_ungelesen.sql, v95). seenBefore: voriges Öffnen des Postfachs.
  const [seenBefore, setSeenBefore] = useState(undefined);
  const [reloadKey, setReloadKey] = useState(0);
  // Darstellung (v98): Liste wie bisher oder zwei Spalten mit Lesebereich rechts, nur auf breiten Bildschirmen
  const [layout, setLayout] = useStored('crm-postfach-layout', 'liste');
  const breit = useMedia('(min-width: 900px)');
  const spalten = layout === 'spalten' && breit;
  const [sel, setSel] = useState(null);
  const selIdx = useRef(-1);
  // Auswahl mehrerer Mails wie in Gmail (v100): Kästchen vorne, Umschalt-Klick wählt einen Bereich
  const [auswahl, setAuswahl] = useState(() => new Set());
  const letzteWahl = useRef(null);
  const [sammelBusy, setSammelBusy] = useState(false);
  const [abgleich, setAbgleich] = useState(false);
  const konten = useGoogleKonten();

  // Postfach gilt als gesehen, die Zahl in der Navigation geht auf null. Kommen bei offenem Postfach
  // neue Mails dazu (Zahl wird alle 5 Minuten geholt), lädt die Liste neu und die Zahl geht wieder auf null.
  useEffect(() => {
    db.rpc('postfach_gesehen').then((v) => setSeenBefore(v ? ts(v) : null)).catch(() => setSeenBefore(null));
    actions.setPostfachNeu(0);
  }, []);
  useEffect(() => {
    const neuLaden = () => setReloadKey((k) => k + 1);
    window.addEventListener('crm-absender-weg', neuLaden);
    return () => window.removeEventListener('crm-absender-weg', neuLaden);
  }, []);
  useEffect(() => {
    // Erst nach dem ersten Merken, sonst überholt dieser Aufruf den obigen und nichts wäre hervorgehoben
    if (!neu || seenBefore === undefined) return;
    db.rpc('postfach_gesehen').catch(() => {});
    actions.setPostfachNeu(0);
    setReloadKey((k) => k + 1);
  }, [neu]);

  // Für die Zähler je Postfach nur die kleinen Spalten aller Mails
  useEffect(() => { db.list('emails', {}, 'id,mailbox,direction,in_inbox,ungelesen,im_crm_gelesen').then(setAll).catch(actions.fail); }, [reloadKey]);
  // Geöffnet, archiviert, gelöscht (v98): Zahlen und Liste ziehen gleich nach. Archivierte fallen aus Posteingang und
  // Ungelesen heraus, „Rückgängig“ lädt neu.
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const geaendert = (e) => {
      const { id, fields } = e.detail;
      const mit = (l) => l && l.map((m) => (m.id === id ? { ...m, ...fields } : m));
      setAll(mit);
      setMails((l) => (fields.in_inbox === false && ['inbox', 'ungelesen'].includes(viewRef.current) ? l && l.filter((m) => m.id !== id) : mit(l)));
    };
    const entfernt = (e) => {
      const ohne = (l) => l && l.filter((m) => m.id !== e.detail);
      setAll(ohne);
      setMails(ohne);
      setOffen(ohne);
    };
    const da = () => setReloadKey((k) => k + 1);
    window.addEventListener('crm-mail-geaendert', geaendert);
    window.addEventListener('crm-mail-weg', entfernt);
    window.addEventListener('crm-mail-da', da);
    return () => {
      window.removeEventListener('crm-mail-geaendert', geaendert);
      window.removeEventListener('crm-mail-weg', entfernt);
      window.removeEventListener('crm-mail-da', da);
    };
  }, []);
  // Ohne Antwort: kommt als Ganzes, gefiltert wird hier
  useEffect(() => {
    if (view !== 'offen') return;
    setOffen(null);
    db.rpc('mails_ohne_antwort', { p_tage: NACHFASS_TAGE }).then((rows) => setOffen(rows || [])).catch((e) => { actions.fail(e); setOffen([]); });
  }, [view, reloadKey]);
  const offenSichtbar = useMemo(() => (offen || []).filter((m) => !aus.has(m.id)), [offen, aus]);
  const boxes = useMemo(() => {
    const n = new Map();
    (view === 'offen' ? offenSichtbar : all.filter((m) => matchesView(m, view))).forEach((m) => n.set(m.mailbox, (n.get(m.mailbox) || 0) + 1));
    return [...n.entries()].sort((a, b) => b[1] - a[1]);
  }, [all, view, offenSichtbar]);
  // Die Zahlen an den Postfächern und oben zählen nur Ungelesenes (v97), wie in Gmail. Bei „Ohne Antwort“ zählen sie
  // die wartenden Mails. Die Reihenfolge der Postfächer richtet sich weiter nach der Menge, damit sie nicht springt.
  const ungelesen = useMemo(() => {
    const n = new Map();
    all.forEach((m) => { if (matchesView(m, 'ungelesen')) n.set(m.mailbox, (n.get(m.mailbox) || 0) + 1); });
    return n;
  }, [all]);
  const chips = view === 'offen' ? boxes : boxes.map(([b]) => [b, ungelesen.get(b) || 0]);
  // Suche erst nach einer kurzen Tipp-Pause abschicken
  useEffect(() => {
    const t = setTimeout(() => setText(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  // Verknüpfte Kontakte je Mail, ohne den eigenen Kontakt
  const myName = norm(users.find((u) => u.email?.toLowerCase() === me)?.name);
  async function linksOf(rows) {
    const links = rows.length ? await db.listIn('email_persons', 'email_id', rows.map((m) => m.id), 'email_id,person_id') : [];
    const out = new Map();
    links.forEach((l) => {
      const p = idx.person.get(l.person_id);
      if (!p || (myName && norm(p.name) === myName)) return;
      if (!out.has(l.email_id)) out.set(l.email_id, []);
      out.get(l.email_id).push(p);
    });
    return out;
  }

  async function load(before) {
    const rows = await db.mails({ mailbox: box, view, text, before, limit: MAIL_PAGE, columns: EMAIL_COLUMNS });
    const links = await linksOf(rows);
    setPeople((p) => new Map([...(before ? p : []), ...links]));
    setMore(rows.length === MAIL_PAGE);
    return rows;
  }
  useEffect(() => {
    if (view === 'offen') return undefined;
    let alive = true;
    // Beim Nachladen wegen neuer Mails bleibt die Liste stehen, bis die neue da ist
    if (!reloadKey) setMails(null);
    load(null).then((rows) => { if (alive) setMails(rows); }).catch((e) => { actions.fail(e); if (alive) setMails([]); });
    return () => { alive = false; };
  }, [box, view, text, reloadKey]);
  // Kontakte zu den Mails ohne Antwort
  useEffect(() => {
    if (view !== 'offen' || !offen) return;
    linksOf(offen).then(setPeople).catch(() => {});
  }, [view, offen]);

  async function older() {
    setBusy(true);
    try {
      const rows = await load(mails[mails.length - 1].sent_at);
      setMails((l) => [...l, ...rows]);
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }

  // „Braucht keine Antwort“: Verlauf ausblenden, bis ich darin wieder schreibe. Mit Rückgängig.
  async function keineAntwort(m) {
    setAus((s) => new Set([...s, m.id]));
    try {
      const row = await db.upsert('nachfass_aus', { owner: me, mailbox: m.mailbox, thread_key: m.thread_key, at: new Date().toISOString() },
        'owner,mailbox,thread_key');
      actions.notify(tr('„{0}“ ausgeblendet.', { 0: m.subject || tr('ohne Betreff') }), async () => {
        setAus((s) => new Set([...s].filter((x) => x !== m.id)));
        try { await db.remove('nachfass_aus', row.id); } catch (e) { actions.fail(e); }
      });
    } catch (e) {
      setAus((s) => new Set([...s].filter((x) => x !== m.id)));
      actions.fail(e);
    }
  }

  const t = text.toLowerCase();
  const list = view === 'offen' ? (offen === null ? null : offenSichtbar.filter((m) => (!box || m.mailbox === box) && mailMatches(m, t))) : mails;
  // Lesebereich: andere Ansicht oder Suche leert ihn. Fällt die gewählte Mail heraus (gelöscht, archiviert), rückt die nächste nach.
  useEffect(() => { setSel(null); selIdx.current = -1; }, [view, box, text, layout]);
  useEffect(() => {
    if (!list || sel == null || selIdx.current < 0) return;
    const i = list.findIndex((m) => m.id === sel);
    if (i >= 0) { selIdx.current = i; return; }
    const next = list[Math.min(selIdx.current, list.length - 1)];
    setSel(next ? next.id : null);
  }, [list, sel]);
  const waehlen = (id) => { selIdx.current = (list || []).findIndex((m) => m.id === id); setSel(id); };
  // Pfeiltasten in der linken Spalte
  function pfeile(e) {
    if (!list?.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    const i = list.findIndex((m) => m.id === sel);
    const n = list[Math.max(0, Math.min(list.length - 1, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))];
    waehlen(n.id);
    e.currentTarget.querySelector(`[data-mail="${n.id}"]`)?.focus();
  }
  const selMail = spalten && list ? list.find((m) => m.id === sel) : null;
  const offenFuer = (m) => (view === 'offen' ? { onAus: () => keineAntwort(m) } : null);

  // Auswahl: andere Ansicht leert sie, verschwundene Mails fallen heraus
  useEffect(() => { setAuswahl(new Set()); letzteWahl.current = null; }, [view, box, text, layout]);
  useEffect(() => {
    if (!list) return;
    setAuswahl((s) => {
      if (!s.size) return s;
      const da = new Set(list.map((m) => m.id));
      const n = new Set([...s].filter((id) => da.has(id)));
      return n.size === s.size ? s : n;
    });
  }, [list]);
  const waehlbar = !spalten && !isGuest && !isLeser && list?.length > 0;
  function umschalten(m, e) {
    const an = !auswahl.has(m.id);
    const n = new Set(auswahl);
    const a = e.shiftKey && letzteWahl.current != null ? list.findIndex((x) => x.id === letzteWahl.current) : -1;
    const b = list.findIndex((x) => x.id === m.id);
    if (a >= 0 && b >= 0) {
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) { if (an) n.add(list[i].id); else n.delete(list[i].id); }
    } else if (an) n.add(m.id); else n.delete(m.id);
    letzteWahl.current = m.id;
    setAuswahl(n);
  }
  const gewaehlt = (list || []).filter((m) => auswahl.has(m.id));
  const alleAn = waehlbar && gewaehlt.length === list.length;
  const teilweise = gewaehlt.length > 0 && !alleAn;
  const sArchiv = gewaehlt.filter((m) => (m.in_inbox ?? m.direction !== 'out') && darfAendern(konten, m.mailbox));
  const sUngelesen = gewaehlt.filter(istUngelesen);
  const sGelesen = gewaehlt.filter((m) => m.direction === 'in' && !istUngelesen(m) && darfAendern(konten, m.mailbox));
  async function sammel(f, ms) {
    setSammelBusy(true);
    try { await f(ms, actions); setAuswahl(new Set()); } catch (e) { actions.fail(e); } finally { setSammelBusy(false); }
  }
  async function jetztAbgleichen() {
    setAbgleich(true);
    try { await db.googleSync(); setReloadKey((k) => k + 1); } catch (e) { actions.fail(e); } finally { setAbgleich(false); }
  }
  // Zähler wie in Gmail: „1–50 von 58“, bei der Suche nur die Treffer
  const gesamt = view === 'offen' ? list?.length : all.filter((m) => (!box || m.mailbox === box) && matchesView(m, view)).length;
  const zaehler = !list?.length ? '' : text ? (more ? tr('{0}+ Treffer', { 0: list.length }) : tr('{0} Treffer', { 0: list.length }))
    : tr('1–{0} von {1}', { 0: list.length, 1: Math.max(gesamt, list.length) });
  const total = chips.reduce((s, [, n]) => s + n, 0);
  const kopfZahl = box ? chips.find(([b]) => b === box)?.[1] ?? (view === 'offen' ? 0 : ungelesen.get(box) || 0) : total;
  const empty = text || box ? tr('Keine passenden Mails.')
    : view === 'offen' ? tr('Keine offenen Mails. Alles, was du vor mehr als {NACHFASS_TAGE} Tagen geschrieben hast, hat eine Antwort bekommen oder ist ausgeblendet.', { NACHFASS_TAGE })
      : view === 'inbox' ? tr('Der Posteingang ist leer.') : view === 'ungelesen' ? tr('Alles gelesen.') : tr('Noch keine Mails. Sie kommen über den Abgleich aus den angebundenen Postfächern.');
  return html`<div class="page postfach-seite">
    <${PageHead} title=${tr('Postfach')} count=${!text && kopfZahl ? kopfZahl : null}
      action=${html`<a class="btn primary" href="#/mail/neu"><${Icon} n="mail" />${tr('Neue Mail')}</a>`} />
    <div class="toolbar wrap">
      <${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Betreff, Absender, Text')} />
      <div class="seg small" role="group" aria-label=${tr('Ansicht')}>
        ${MAIL_VIEWS.map(([k, l]) => html`<button key=${k}
          class=${'seg-btn' + (view === k ? ' on' : '')} onClick=${() => setView(k)}>${l}</button>`)}
      </div>
      ${breit && html`<div class="seg small mail-darstellung" role="group" aria-label=${tr('Darstellung')}>
        <button type="button" class=${'seg-btn' + (!spalten ? ' on' : '')} aria-pressed=${!spalten} onClick=${() => setLayout('liste')}
          title=${tr('Als Liste')} aria-label=${tr('Als Liste')}><${Icon} n="lines" /></button>
        <button type="button" class=${'seg-btn' + (spalten ? ' on' : '')} aria-pressed=${spalten} onClick=${() => setLayout('spalten')}
          title=${tr('Mit Lesebereich rechts')} aria-label=${tr('Mit Lesebereich rechts')}><${Icon} n="spalten" /></button>
      </div>`}
    </div>
    ${boxes.length > 1 && html`<${LabelFilter} labels=${chips} value=${box} onChange=${setBox} />`}
    ${view === 'inbox' && html`<p class="muted small">${tr('Was in Gmail noch im Posteingang liegt. Fett sind Mails, die du weder in Gmail noch hier gelesen hast, und nur sie zählen die Zahlen an den Postfächern. Archivierte und in Ordner verschobene Mails stehen unter „Alle“.')}</p>`}
    ${view === 'ungelesen' && html`<p class="muted small">${tr('Was in Gmail im Posteingang noch ungelesen ist und du hier noch nicht geöffnet hast. Der Abgleich holt den Stand alle 5 Minuten. Öffnest du hier eine Mail, gilt sie als gelesen, in Gmail aber nur, wenn das Postfach in den Einstellungen zum Löschen und Archivieren freigegeben ist.')}</p>`}
    ${view === 'offen' && html`<p class="muted small">${tr('Deine Mails der letzten 60 Tage, die älter als')} ${NACHFASS_TAGE} ${tr('Tage sind und auf die keiner der Empfänger geantwortet hat, egal in welches Postfach. „Braucht keine Antwort“ blendet eine Mail aus, bis du im selben Verlauf wieder schreibst.')}</p>`}
    ${list !== null && list.length > 0 && html`<div class=${'mail-leiste' + (gewaehlt.length ? ' aktiv' : '')}>
      ${waehlbar && html`<label class="mail-check" title=${alleAn ? tr('Auswahl aufheben') : tr('Alle auswählen')}>
        <input type="checkbox" checked=${alleAn} ref=${(el) => { if (el) el.indeterminate = teilweise; }}
          onChange=${() => setAuswahl(alleAn || teilweise ? new Set() : new Set(list.map((m) => m.id)))}
          aria-label=${alleAn || teilweise ? tr('Auswahl aufheben') : tr('Alle auswählen')} /></label>`}
      ${gewaehlt.length > 0 ? html`
        <span class="ml-zahl">${tr('{0} ausgewählt', { 0: gewaehlt.length })}</span>
        ${sArchiv.length > 0 && html`<button type="button" class="btn sm ghost" disabled=${sammelBusy} onClick=${() => sammel(mailSammel.archivieren, sArchiv)}
          title=${sArchiv.length < gewaehlt.length ? tr('Nur {0} davon lassen sich archivieren', { 0: sArchiv.length }) : null}><${Icon} n="archiv" />${tr('Archivieren')}</button>`}
        <button type="button" class="btn sm ghost" disabled=${sammelBusy} onClick=${() => sammel(mailSammel.loeschen, gewaehlt)}><${Icon} n="trash" />${tr('Löschen')}</button>
        ${sUngelesen.length > 0 && html`<button type="button" class="btn sm ghost" disabled=${sammelBusy} onClick=${() => sammel(mailSammel.gelesen, sUngelesen)}><${Icon} n="mail-offen" />${tr('Als gelesen markieren')}</button>`}
        ${sGelesen.length > 0 && html`<button type="button" class="btn sm ghost" disabled=${sammelBusy} onClick=${() => sammel(mailSammel.ungelesen, sGelesen)}><${Icon} n="mail" />${tr('Als ungelesen markieren')}</button>`}
        ${sammelBusy && html`<span class="muted small">${tr('Wird erledigt …')}</span>`}`
    : konten.length > 0 && html`<button type="button" class="icon-btn" disabled=${abgleich} onClick=${jetztAbgleichen}
          title=${tr('Jetzt mit Gmail abgleichen')} aria-label=${tr('Jetzt mit Gmail abgleichen')}><${Icon} n="refresh" /></button>
        ${abgleich && html`<span class="muted small">${tr('Gleicht ab …')}</span>`}`}
      <span class="ml-zaehler">${zaehler}</span>
    </div>`}
    ${list === null ? html`<p class="muted pad">${tr('Lädt …')}</p>`
    : list.length === 0 ? html`<p class="muted pad">${empty}</p>`
    : spalten ? html`<div class="mail-split">
        <div class="mail-spalte" onKeyDown=${pfeile}>
          ${list.map((m) => html`<${MailKarte} key=${m.id} mail=${m} people=${people.get(m.id)} aktiv=${m.id === sel} onSelect=${waehlen}
            showBox=${!box && boxes.length > 1} offen=${offenFuer(m)} />`)}
          ${view !== 'offen' && more && html`<button class="btn ghost full" disabled=${busy} onClick=${older}>${busy ? tr('Lädt …') : tr('Ältere laden')}</button>`}
        </div>
        <div class="mail-lese">${selMail ? html`<${MailLese} key=${selMail.id} mail=${selMail} people=${people.get(selMail.id)} offen=${offenFuer(selMail)} />`
    : html`<div class="mail-lese-leer"><${Icon} n="mail" /><p>${tr('Wähl links eine Mail aus.')}</p></div>`}</div>
      </div>`
    : html`<section class="notes mails postfach">
        ${list.map((m) => html`<${EmailItem} key=${m.id} mail=${m} people=${people.get(m.id)} showBox=${!box && boxes.length > 1}
          offen=${offenFuer(m)} auswahl=${waehlbar ? { an: auswahl.has(m.id), umschalten: (e) => umschalten(m, e) } : null} />`)}
      </section>`}
    ${!spalten && view !== 'offen' && more && mails?.length > 0 && html`<button class="btn ghost full" disabled=${busy} onClick=${older}>${busy ? tr('Lädt …') : tr('Ältere laden')}</button>`}
  </div>`;
}

// Links in Mailtexten anklickbar (v79, wie im beQ-CRM). Erkannt werden ausgeschriebene Links (https://…, www.…) und die
// Schreibweise „Text <https://…>“ aus Gmail und anderen Mailprogrammen, dort fallen die spitzen Klammern in der Anzeige weg.
// Sehr lange Links (Newsletter, Nachverfolgung) stehen gekürzt da, der Link selbst bleibt ganz. Nur http und https.
const LINK_RE = /<(https?:\/\/[^\s<>"]+)>|(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+)/g;
const kurzLink = (u) => (u.length <= 70 ? u : `${u.slice(0, 69)}…`);
function LinkText({ text }) {
  const s = String(text || '');
  const teile = [];
  let bis = 0;
  for (const m of s.matchAll(LINK_RE)) {
    if (m.index > bis) teile.push(s.slice(bis, m.index));
    if (m[1]) {
      teile.push(html`<a key=${m.index} href=${m[1]} target="_blank" rel="noopener noreferrer" title=${m[1]}>${kurzLink(m[1])}</a>`);
    } else {
      // Satzzeichen am Ende gehören nicht zum Link
      const rest = m[2].match(/[.,!?;:)\]]+$/);
      const url = rest ? m[2].slice(0, -rest[0].length) : m[2];
      const href = /^https?:/i.test(url) ? url : `https://${url}`;
      teile.push(html`<a key=${m.index} href=${href} target="_blank" rel="noopener noreferrer" title=${href}>${kurzLink(url)}</a>`);
      if (rest) teile.push(rest[0]);
    }
    bis = m.index + m[0].length;
  }
  if (bis < s.length) teile.push(s.slice(bis));
  return teile;
}

// offen: in der Ansicht „Ohne Antwort“, mit onAus fürs Ausblenden.
// Ungelesen (fett) ist eine eingehende Mail, die in Gmail ungelesen ist und hier noch nicht geöffnet wurde (v95).
// Freemail-Domains (FREEMAIL weiter unten) lassen sich nicht als Ganzes ausschließen, dort schreiben ganz verschiedene Leute
const ausschlussPasst = (eintrag, adresse) => {
  const a = String(adresse || '').toLowerCase();
  return a === eintrag || '@' + (a.split('@')[1] || '') === eintrag;
};

// Mail-Zustand für Liste, aufgeklappte Mail und Lesebereich (v98). Wer eine Mail ändert, meldet das über zwei
// Ereignisse: crm-mail-geaendert ({ id, fields }) und crm-mail-weg (id). So bleiben alle Stellen gleich, auch wenn
// dieselbe Mail links in der Liste und rechts im Lesebereich steht.
const mailGeaendert = (id, fields) => window.dispatchEvent(new CustomEvent('crm-mail-geaendert', { detail: { id, fields } }));
// Gmail ändern (google-abgleich /mail-aendern). Ohne das Recht gmail.modify kommt gmail: false zurück.
const mailGmail = (id, aktion) => db.mailAendern(id, aktion).catch(() => ({ gmail: false }));
const darfAendern = (konten, mailbox) => konten.some((k) => k.address === mailbox && k.darf_aendern);

function useMail(original) {
  const [over, setOver] = useState(null);
  const [weg, setWeg] = useState(false);
  useEffect(() => {
    setOver(null);
    setWeg(false);
    const geaendert = (e) => { if (e.detail.id === original.id) setOver((o) => ({ ...o, ...e.detail.fields })); };
    const entfernt = (e) => { if (e.detail === original.id) setWeg(true); };
    const absender = (e) => { if (original.direction !== 'out' && ausschlussPasst(e.detail, original.from_email)) setWeg(true); };
    window.addEventListener('crm-mail-geaendert', geaendert);
    window.addEventListener('crm-mail-weg', entfernt);
    window.addEventListener('crm-absender-weg', absender);
    return () => {
      window.removeEventListener('crm-mail-geaendert', geaendert);
      window.removeEventListener('crm-mail-weg', entfernt);
      window.removeEventListener('crm-absender-weg', absender);
    };
  }, [original.id]);
  const mail = over ? { ...original, ...over } : original;
  return { mail, weg, ungelesen: mail.direction === 'in' && !!mail.ungelesen && !mail.im_crm_gelesen };
}

const mailAktionen = {
  // Beim Öffnen: im CRM gelesen, mit dem Recht auch in Gmail
  gelesen(m) {
    const fields = { im_crm_gelesen: new Date().toISOString() };
    mailGeaendert(m.id, fields);
    db.update('emails', m.id, fields).catch(() => {});
    mailGmail(m.id, 'gelesen');
  },
  // Nur mit dem Recht angeboten, sonst setzt der nächste Abgleich die Mail wieder auf gelesen
  async ungelesen(m, actions) {
    const fields = { im_crm_gelesen: null, ungelesen: true };
    mailGeaendert(m.id, fields);
    try {
      await db.update('emails', m.id, fields);
      await mailGmail(m.id, 'ungelesen');
    } catch (e) { actions.fail(e); }
  },
  async archivieren(m, actions) {
    const r = await mailGmail(m.id, 'archiv');
    if (!r.gmail) { actions.fail(new Error(tr('Gmail hat die Mail nicht archiviert. Gib das Postfach in den Einstellungen neu frei.'))); return; }
    mailGeaendert(m.id, { in_inbox: false });
    db.update('emails', m.id, { in_inbox: false }).catch(() => {});
    actions.notify(tr('Archiviert.'), async () => {
      try {
        await mailGmail(m.id, 'posteingang');
        await db.update('emails', m.id, { in_inbox: true });
        mailGeaendert(m.id, { in_inbox: true });
        window.dispatchEvent(new CustomEvent('crm-mail-da', { detail: m.id }));
      } catch (e) { actions.fail(e); }
    }, tr('Rückgängig'));
  },
  // Löschen: in Gmail in den Papierkorb (mit dem Recht), im CRM weg. mail_geloescht hält die Mail aus dem Abgleich heraus.
  async loeschen(m, actions) {
    try {
      const x = await mailLoeschenEins(m);
      actions.notify(x.gmail ? tr('Gelöscht. In Gmail liegt die Mail im Papierkorb.') : tr('Aus dem CRM gelöscht. In Gmail liegt die Mail weiter, bis du das Postfach in den Einstellungen zum Löschen freigibst.'), async () => {
        try {
          await mailZurueckholen(x);
          window.dispatchEvent(new CustomEvent('crm-mail-da', { detail: x.voll.id }));
        } catch (e) { actions.fail(e); }
      }, tr('Rückgängig'));
    } catch (e) { actions.fail(e); }
  },
};

// Eine Mail löschen, ohne Meldung. Gibt zurück, was „Rückgängig“ zum Wiederherstellen braucht.
async function mailLoeschenEins(m) {
  const voll = await db.get('emails', m.id);
  const links = await db.listIn('email_persons', 'email_id', [m.id], 'person_id');
  const r = await mailGmail(m.id, 'papierkorb');
  const grab = await db.insert('mail_geloescht', { mailbox: voll.mailbox, gmail_id: voll.gmail_id || null, message_id: voll.message_id || null })
    .catch(() => null);
  await db.remove('emails', m.id);
  window.dispatchEvent(new CustomEvent('crm-mail-weg', { detail: m.id }));
  return { voll, links, grab, gmail: !!r.gmail };
}
async function mailZurueckholen(x) {
  const { snippet, ...zeile } = x.voll;
  await db.insert('emails', zeile);
  for (const l of x.links) await db.insert('email_persons', { email_id: x.voll.id, person_id: l.person_id });
  if (x.grab) await db.remove('mail_geloescht', x.grab.id);
  if (x.gmail) await mailGmail(x.voll.id, 'zurueck');
}

// Mehrere Mails mit derselben Aktion, vier gleichzeitig. Fehler einzelner Mails halten die übrigen nicht auf.
async function jeMail(liste, f, parallel = 4) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, liste.length) }, async () => {
    while (i < liste.length) {
      const m = liste[i++];
      try { out.push({ m, r: await f(m) }); } catch (e) { out.push({ m, fehler: e }); }
    }
  }));
  return out;
}
const istUngelesen = (m) => m.direction === 'in' && !!m.ungelesen && !m.im_crm_gelesen;

// Sammelaktionen für die Auswahl im Postfach (v100), je eine Meldung für alle
const mailSammel = {
  async loeschen(ms, actions) {
    const erg = await jeMail(ms, mailLoeschenEins);
    const ok = erg.filter((e) => e.r).map((e) => e.r);
    const fehler = erg.length - ok.length;
    if (fehler) actions.fail(new Error(tr('{0} Mails ließen sich nicht löschen.', { 0: fehler })));
    if (!ok.length) return;
    const gmail = ok.filter((x) => x.gmail).length;
    const text = gmail === ok.length ? tr('{0} Mails gelöscht. In Gmail liegen sie im Papierkorb.', { 0: ok.length })
      : gmail === 0 ? tr('{0} Mails aus dem CRM gelöscht. In Gmail liegen sie weiter, bis du die Postfächer in den Einstellungen zum Löschen freigibst.', { 0: ok.length })
        : tr('{0} Mails gelöscht. Aus Postfächern ohne Freigabe liegen sie in Gmail weiter.', { 0: ok.length });
    actions.notify(ok.length === 1 ? (gmail ? tr('Gelöscht. In Gmail liegt die Mail im Papierkorb.') : tr('Aus dem CRM gelöscht. In Gmail liegt die Mail weiter, bis du das Postfach in den Einstellungen zum Löschen freigibst.')) : text, async () => {
      const zurueck = await jeMail(ok, mailZurueckholen);
      if (zurueck.some((z) => z.fehler)) actions.fail(new Error(tr('Nicht alle Mails ließen sich zurückholen.')));
      window.dispatchEvent(new CustomEvent('crm-mail-da', { detail: null }));
    }, tr('Rückgängig'));
  },
  async archivieren(ms, actions) {
    const erg = await jeMail(ms, async (m) => {
      const r = await mailGmail(m.id, 'archiv');
      if (!r.gmail) throw new Error('gmail');
      await db.update('emails', m.id, { in_inbox: false });
      mailGeaendert(m.id, { in_inbox: false });
      return m;
    });
    const ok = erg.filter((e) => e.r).map((e) => e.r);
    if (ok.length < erg.length) actions.fail(new Error(tr('Bei {0} Mails hat Gmail das Archivieren abgelehnt. Gib die Postfächer in den Einstellungen neu frei.', { 0: erg.length - ok.length })));
    if (!ok.length) return;
    actions.notify(ok.length === 1 ? tr('Archiviert.') : tr('{0} Mails archiviert.', { 0: ok.length }), async () => {
      await jeMail(ok, async (m) => {
        await mailGmail(m.id, 'posteingang');
        await db.update('emails', m.id, { in_inbox: true });
      });
      window.dispatchEvent(new CustomEvent('crm-mail-da', { detail: null }));
    }, tr('Rückgängig'));
  },
  async gelesen(ms) {
    await jeMail(ms.filter(istUngelesen), async (m) => mailAktionen.gelesen(m));
  },
  async ungelesen(ms, actions) {
    await jeMail(ms.filter((m) => m.direction === 'in' && !istUngelesen(m)), (m) => mailAktionen.ungelesen(m, actions));
  },
};

// Anhang aus Gmail holen (google-abgleich, /anhang-link). PDF, Bilder und Text zeigt der Browser im neuen Fenster,
// das Fenster muss sofort aufgehen, sonst blockt es das iPhone nach dem Warten auf den Link. Der Rest wird geladen.
async function anhangOeffnen(m, name, i, actions) {
  const files = m.attachments || [];
  const zeigen = /\.(pdf|png|jpe?g|gif|webp|txt)$/i.test(name);
  const w = zeigen ? window.open('', '_blank') : null;
  try {
    const nr = files.slice(0, i).filter((x) => x === name).length;
    const { url } = await db.mailAnhang(m.id, name, nr);
    if (w) { w.location.href = url; } else if (zeigen) { location.href = url; } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      document.body.append(a);
      a.click();
      a.remove();
    }
  } catch (e) { if (w) w.close(); actions.fail(e); }
}

// Anhänge als kleine Felder unter der Zeile, wie in Gmail (v100). Höchstens drei, der Rest als „+2“.
function AnhangChips({ m }) {
  const { actions } = useApp();
  const [busy, setBusy] = useState(null);
  const files = m.attachments || [];
  if (!files.length) return null;
  const zeigen = files.slice(0, 3);
  async function auf(e, f, i) {
    e.stopPropagation();
    setBusy(i);
    try { await anhangOeffnen(m, f, i, actions); } finally { setBusy(null); }
  }
  return html`<span class="mail-chips">
    ${zeigen.map((f, i) => html`<button type="button" key=${f + i} class="mail-chip" disabled=${busy === i} title=${tr('{f} öffnen', { f })}
      onClick=${(e) => auf(e, f, i)}><${Icon} n="file" /><span>${busy === i ? tr('Öffnet …') : f}</span></button>`)}
    ${files.length > 3 && html`<span class="mail-chip mehr" title=${files.slice(3).join(', ')}>+${files.length - 3}</span>`}
  </span>`;
}

// Kurzangaben einer Mail für Zeile und Karte
function mailKurz(m, people = []) {
  const out = m.direction === 'out';
  const to = m.to_emails || [];
  // Wie in Gmail: links wer schreibt bzw. „An: …“, daneben Betreff und Textanfang, rechts das Datum
  const who = out ? `An: ${people[0]?.name || to[0] || ''}${to.length > 1 ? ` +${to.length - 1}` : ''}` : (m.from_name || m.from_email);
  // Links in der Schreibweise „Text <https://…>“ stören in der Vorschau, dort fallen sie weg (v79)
  const snippet = String(m.snippet ?? String(m.body || '').slice(0, 400)).replace(/\s*<https?:\/\/[^\s<>]*>?/g, '').replace(/\s+/g, ' ').slice(0, 180);
  return { out, to, who, snippet };
}

// auswahl (nur im Postfach, v100): { an, umschalten(e) } für das Kästchen vorne, statt des Richtungspfeils
function EmailItem({ mail, people = [], showBox = false, offen = null, auswahl = null }) {
  const { actions, isGuest, isLeser } = useApp();
  const { mail: m, weg, ungelesen } = useMail(mail);
  const konten = useGoogleKonten();
  const spur = useMailSpur(m);
  const kannSenden = useKannSenden();
  const [open, setOpen] = useState(false);
  const wartet = offen ? Math.max(1, Math.floor((Date.now() - ts(m.sent_at)) / 864e5)) : 0;
  const ausBtn = (e) => { e.stopPropagation(); offen.onAus(); };
  function toggle() {
    if (!open && ungelesen) mailAktionen.gelesen(m);
    setOpen(!open);
  }
  const { out, who, snippet } = mailKurz(m, people);
  const gmailUrl = m.gmail_id ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(m.mailbox)}#all/${m.gmail_id}` : null;
  const replyHref = `#/mail/neu?antwort=${m.id}`;
  const person = people[0];
  const taskHref = person ? `#/karte/neu?kontakt=${person.id}&titel=${encodeURIComponent(m.subject || '')}` : null;
  const files = m.attachments || [];
  const mitglied = !isGuest && !isLeser;
  const recht = darfAendern(konten, m.mailbox);
  const archivBar = mitglied && (m.in_inbox ?? !out) && recht;
  // Gelesen geht immer (im CRM, mit Recht auch in Gmail), ungelesen nur mit Recht, sonst setzt der Abgleich es zurück
  const leseKnopf = mitglied && !out && (ungelesen || recht);
  const stopp = (f) => (e) => { e.stopPropagation(); f(); };
  if (weg) return null;
  return html`<article class=${'mail' + (open ? ' open' : '') + (ungelesen ? ' neu' : '') + (auswahl?.an ? ' gewaehlt' : '')}>
    <div class="mail-row" role="button" tabindex="0" aria-expanded=${open} onClick=${toggle}
      onKeyDown=${(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); } }}>
      ${auswahl ? html`<label class="mail-check" onClick=${(e) => e.stopPropagation()}>
          <input type="checkbox" checked=${auswahl.an} onClick=${(e) => { e.stopPropagation(); auswahl.umschalten(e); }}
            aria-label=${tr('{0} auswählen', { 0: m.subject || tr('(ohne Betreff)') })} /></label>`
    : html`<span class=${'mail-dir ' + (out ? 'out' : 'in')} title=${out ? tr('Gesendet') : ungelesen ? tr('Ungelesen') : tr('Empfangen')}>${out ? '↗' : '↘'}</span>`}
      <span class="mail-from">${who}</span>
      <span class="mail-line">
        ${offen && html`<span class="mail-wait" title=${tr('So lange wartest du schon auf eine Antwort')}>${tr('seit')} ${wartet === 1 ? tr('1 Tag') : tr('{wartet} Tagen', { wartet })}</span>`}
        ${showBox && html`<span class="mail-box">${m.mailbox.split('@')[1] || m.mailbox}</span>`}
        ${spur && html`<span class=${'mail-spur' + (spur.klicks ? ' klick' : spur.geoeffnet ? ' offen' : '')}
          title=${tr('Verfolgt: Öffnen und Klicks')}>${spurKurz(spur)}</span>`}
        <span class="mail-subject">${m.subject || tr('(ohne Betreff)')}</span>
        ${snippet && html`<span class="mail-snippet"> – ${snippet}</span>`}
      </span>
      ${!open && files.length > 0 && html`<${AnhangChips} m=${m} />`}
      <span class="mail-end">
        <span class="mail-date" title=${fullDate(m.sent_at)}>${mailDate(m.sent_at)}</span>
        <span class="mail-actions" onClick=${(e) => e.stopPropagation()}>
          ${archivBar && html`<button type="button" class="icon-btn sm" onClick=${stopp(() => mailAktionen.archivieren(m, actions))} title=${tr('Archivieren')} aria-label=${tr('Archivieren')}><${Icon} n="archiv" /></button>`}
          ${mitglied && html`<button type="button" class="icon-btn sm" onClick=${stopp(() => mailAktionen.loeschen(m, actions))} title=${tr('Löschen')} aria-label=${tr('Löschen')}><${Icon} n="trash" /></button>`}
          ${leseKnopf && html`<button type="button" class="icon-btn sm" onClick=${stopp(() => (ungelesen ? mailAktionen.gelesen(m) : mailAktionen.ungelesen(m, actions)))}
            title=${ungelesen ? tr('Als gelesen markieren') : tr('Als ungelesen markieren')} aria-label=${ungelesen ? tr('Als gelesen markieren') : tr('Als ungelesen markieren')}><${Icon} n=${ungelesen ? 'mail-offen' : 'mail'} /></button>`}
          ${(archivBar || mitglied || leseKnopf) && html`<span class="mail-actions-trenner" aria-hidden="true"></span>`}
          ${kannSenden ? html`<a class="icon-btn sm" href=${replyHref} title=${tr('Antworten')} aria-label=${tr('Antworten')}><${Icon} n="reply" /></a>`
    : gmailUrl && html`<a class="icon-btn sm" href=${gmailUrl} target="_blank" rel="noopener" title=${tr('In Gmail öffnen und antworten')} aria-label=${tr('In Gmail antworten')}><${Icon} n="reply" /></a>`}
          ${taskHref && html`<a class="icon-btn sm" href=${taskHref} title=${tr('Deal mit {name} anlegen', { name: person.name })} aria-label=${tr('Deal anlegen')}><${Icon} n="board" /></a>`}
          ${person && html`<a class="icon-btn sm" href=${`#/termin/neu?gast=${person.id}`} title=${tr('Termin mit {name}', { name: person.name })} aria-label=${tr('Termin einladen')}><${Icon} n="calendar" /></a>`}
          ${person && html`<a class="icon-btn sm" href=${`#/kontakt/${person.id}`} title=${tr('Kontakt {name} öffnen', { name: person.name })} aria-label=${tr('Kontakt öffnen')}><${Icon} n="person" /></a>`}
          ${offen && html`<button type="button" class="icon-btn sm" onClick=${ausBtn} title=${tr('Braucht keine Antwort, ausblenden')} aria-label=${tr('Braucht keine Antwort')}><${Icon} n="check" /></button>`}
          <${ClaudeButton} prompt=${claudeAsk.mail(m)} cls="icon-btn sm" label="" />
        </span>
      </span>
    </div>
    ${open && html`<div class="mail-body"><${MailInhalt} m=${m} people=${people} offen=${offen} /></div>`}
  </article>`;
}

// Inhalt einer geöffneten Mail: in der Liste aufgeklappt oder rechts im Lesebereich (kopf: Betreff groß darüber)
function MailInhalt({ m, people = [], offen = null, kopf = false }) {
  const { actions, isGuest, isLeser } = useApp();
  const konten = useGoogleKonten();
  const spur = useMailSpur(m);
  const kannSenden = useKannSenden();
  const [body, setBody] = useState(null);
  const [showQuote, setShowQuote] = useState(false);
  const [fileBusy, setFileBusy] = useState(null);
  useEffect(() => {
    let alive = true;
    setBody(null);
    setShowQuote(false);
    db.get('emails', m.id).then((r) => { if (alive) setBody(r?.body || ''); }).catch((e) => { if (alive) { setBody(''); actions.fail(e); } });
    return () => { alive = false; };
  }, [m.id]);
  const out = m.direction === 'out';
  const to = m.to_emails || [];
  const cut = body ? body.search(QUOTE_START) : -1;
  const main = body && cut > 0 ? body.slice(0, cut).trimEnd() : body;
  const quote = body && cut > 0 ? body.slice(cut) : '';
  const gmailUrl = m.gmail_id ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(m.mailbox)}#all/${m.gmail_id}` : null;
  const replyHref = `#/mail/neu?antwort=${m.id}`;
  // „Allen antworten“ nur, wenn außer dem Gegenüber noch jemand dabei ist
  const weitere = [...to, ...(m.cc_emails || [])].filter((a) => a.toLowerCase() !== m.mailbox.toLowerCase()).length;
  const person = people[0];
  const taskHref = person ? `#/karte/neu?kontakt=${person.id}&titel=${encodeURIComponent(m.subject || '')}` : null;
  const files = m.attachments || [];
  const mitglied = !isGuest && !isLeser;
  const aendern = mitglied && darfAendern(konten, m.mailbox);
  const kannAusschliessen = !out && mitglied && /@[^@\s]+\.[^@\s]+$/.test(m.from_email || '');
  async function ausschliessen() {
    const adresse = m.from_email.toLowerCase();
    const domain = adresse.split('@')[1];
    const eigene = domain === String(m.mailbox).toLowerCase().split('@')[1];
    const buttons = [{ label: tr('Abbrechen'), value: 'cancel', kind: 'ghost' }];
    if (!FREEMAIL.has(domain) && !eigene) buttons.push({ label: tr('Alle von @{0}', { 0: domain }), value: '@' + domain, kind: 'ghost' });
    buttons.push({ label: tr('Nur {0}', { 0: adresse }), value: adresse, kind: 'danger' });
    const v = await actions.ask({
      title: tr('Absender nicht mehr ins CRM holen?'),
      text: tr('Neue Mails kommen dann nicht mehr ins CRM. Die bisherigen Mails von dort verschwinden aus dem CRM, in Gmail bleiben sie. Einen Kontakt, den der Abgleich nur dafür angelegt hat, entfernt das CRM mit. Rückgängig machen kannst du das in den Einstellungen unter „Ausgeschlossene Absender“.'),
      buttons,
    });
    if (!v || v === 'cancel') return;
    try { await actions.absenderAusschliessen(v); } catch { /* Meldung kommt über fail */ }
  }
  async function openFile(name, i) {
    setFileBusy(i);
    try { await anhangOeffnen(m, name, i, actions); } finally { setFileBusy(null); }
  }
  const von = m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email;
  return html`
    ${kopf ? html`<div class="mail-lese-kopf">
        <h2>${m.subject || tr('(ohne Betreff)')}</h2>
        <p class="meta"><strong>${out ? tr('An {0}', { 0: to.join(', ') }) : von}</strong></p>
        <p class="meta">${fullDate(m.sent_at)} ${tr('· Postfach')} ${m.mailbox}${!out && to.length ? html` · ${tr('an {0}', { 0: to.join(', ') })}` : ''}</p>
      </div>`
    : html`<p class="meta">${out ? `An ${to.join(', ')}` : tr('Von {0}', { 0: von })} · ${fullDate(m.sent_at)} ${tr('· Postfach')} ${m.mailbox}</p>`}
    ${body === null ? html`<p class="muted small">${tr('Lädt …')}</p>` : html`
      <div class="mail-text">${main ? html`<${LinkText} text=${main} />` : tr('(kein Text)')}</div>
      ${quote && html`<button class="btn link sm" onClick=${() => setShowQuote(!showQuote)}>${showQuote ? tr('Verlauf ausblenden') : tr('Zitierten Verlauf anzeigen')}</button>`}
      ${quote && showQuote && html`<div class="mail-text quote"><${LinkText} text=${quote} /></div>`}`}
    ${spur && html`<div class="spur-info">
      <strong>${tr('Verfolgung')}</strong>
      <span>${spur.geoeffnet ? tr('Geöffnet {0}, zuerst {1}{2}', { 0: spur.geoeffnet === 1 ? tr('einmal') : tr('{0}-mal', { 0: spur.geoeffnet }), 1: fullDate(spur.zuerst_geoeffnet), 2: spur.geoeffnet > 1 ? tr(', zuletzt {0}', { 0: fullDate(spur.zuletzt_geoeffnet) }) : '' }) : tr('Noch nicht geöffnet')}</span>
      ${(spur.klick_liste || []).length > 0 ? html`<ul class="spur-klicks">${spur.klick_liste.slice(0, 10).map((k, i) => html`<li key=${i}>
        <span class="muted">${fullDate(k.at)}</span> <span class="ell">${String(k.link || '').replace(/^https?:\/\//, '')}</span></li>`)}</ul>`
    : html`<span>${tr('Noch kein Klick auf einen Link')}</span>`}
      <span class="muted small">${tr('„Geöffnet“ ist ungenau, weil manche Mailprogramme Bilder vorab laden und andere gar nicht. Klicks sind verlässlicher.')}</span>
    </div>`}
    ${files.length > 0 && html`<div class="mail-attach">
      ${files.map((f, i) => html`<button type="button" key=${f + i} class="mail-file" disabled=${fileBusy === i} title=${tr('{f} öffnen', { f })} onClick=${() => openFile(f, i)}>
        <${Icon} n="file" /><span>${fileBusy === i ? tr('Öffnet …') : f}</span></button>`)}
    </div>`}
    <div class="mail-buttons">
      ${kannSenden && html`<a class="btn sm" href=${replyHref}><${Icon} n="reply" />${offen ? tr('Nachhaken') : tr('Antworten')}</a>`}
      ${offen && html`<button type="button" class="btn sm" onClick=${() => offen.onAus()}><${Icon} n="check" />${tr('Braucht keine Antwort')}</button>`}
      ${kannSenden && weitere > (out ? 1 : 0) && html`<a class="btn sm" href=${replyHref + '&alle=1'}><${Icon} n="reply" />${tr('Allen antworten')}</a>`}
      ${gmailUrl && html`<a class="btn sm" href=${gmailUrl} target="_blank" rel="noopener"><${Icon} n=${kannSenden ? 'link' : 'reply'} />${kannSenden ? tr('In Gmail öffnen') : tr('In Gmail antworten')}</a>`}
      ${taskHref && html`<a class="btn sm" href=${taskHref}><${Icon} n="board" />${tr('Deal anlegen')}</a>`}
      ${person && html`<a class="btn sm" href=${`#/termin/neu?gast=${person.id}`}><${Icon} n="calendar" />${tr('Termin einladen')}</a>`}
      <${ClaudeButton} prompt=${claudeAsk.mail(m)} />
      ${people.map((p) => html`<a key=${p.id} class="btn sm ghost" href=${`#/kontakt/${p.id}`}><${Icon} n="person" />${p.name}</a>`)}
    </div>
    ${mitglied && html`<div class="mail-buttons mail-verwalten">
      ${aendern && (m.in_inbox ?? !out) && html`<button type="button" class="btn sm ghost" onClick=${() => mailAktionen.archivieren(m, actions)}><${Icon} n="archiv" />${tr('Archivieren')}</button>`}
      ${aendern && !out && html`<button type="button" class="btn sm ghost" onClick=${() => mailAktionen.ungelesen(m, actions)}><${Icon} n="mail" />${tr('Als ungelesen markieren')}</button>`}
      <button type="button" class="btn sm ghost" onClick=${() => mailAktionen.loeschen(m, actions)}><${Icon} n="trash" />${tr('Löschen')}</button>
      ${kannAusschliessen && html`<button type="button" class="btn sm ghost mail-ausschluss" onClick=${ausschliessen}
        title=${tr('Mails von {0} nicht mehr ins CRM holen', { 0: m.from_email })}><${Icon} n="close" />${tr('Absender ausschließen')}</button>`}
    </div>`}
  `;
}

// Zweispaltige Ansicht (v98): links die Karte einer Mail, rechts der Lesebereich
function MailKarte({ mail, people = [], aktiv, onSelect, showBox = false, offen = null }) {
  const { mail: m, weg, ungelesen } = useMail(mail);
  if (weg) return null;
  const { who, snippet } = mailKurz(m, people);
  const files = m.attachments || [];
  const wartet = offen ? Math.max(1, Math.floor((Date.now() - ts(m.sent_at)) / 864e5)) : 0;
  return html`<button type="button" class=${'mail-karte' + (aktiv ? ' aktiv' : '') + (ungelesen ? ' neu' : '')}
    aria-current=${aktiv ? 'true' : null} data-mail=${m.id} onClick=${() => onSelect(m.id)}>
    <span class="mk-kopf"><span class="mk-von">${who}</span>
      ${files.length > 0 && html`<span class="mk-clip" title=${files.join(', ')}><${Icon} n="clip" /></span>`}
      <span class="mk-zeit" title=${fullDate(m.sent_at)}>${mailDate(m.sent_at)}</span></span>
    <span class="mk-betreff">
      ${offen && html`<span class="mail-wait">${tr('seit')} ${wartet === 1 ? tr('1 Tag') : tr('{wartet} Tagen', { wartet })}</span>`}
      ${showBox && html`<span class="mail-box">${m.mailbox.split('@')[1] || m.mailbox}</span>`}
      ${m.subject || tr('(ohne Betreff)')}</span>
    ${snippet && html`<span class="mk-text">${snippet}</span>`}
  </button>`;
}

function MailLese({ mail, people = [], offen = null }) {
  const { mail: m, weg, ungelesen } = useMail(mail);
  useEffect(() => { if (ungelesen) mailAktionen.gelesen(m); }, [m.id]);
  if (weg) return null;
  return html`<article class="mail-lese-inhalt"><${MailInhalt} m=${m} people=${people} offen=${offen} kopf /></article>`;
}

// ---------------------------------------------------------------------------
// Mail schreiben: neue Mail oder Antwort. Geschickt wird über das Postfach der Person (Edge Function
// google-abgleich, /senden), nur aus Postfächern mit Senderecht und nur, wenn sie selbst auf „Senden“ klickt.
// ---------------------------------------------------------------------------
const MAX_ANHANG = 20 * 1024 * 1024;
const adressTeile = (s) => (String(s || '').match(/("[^"]*"|[^,;])+/g) || []).map((t) => t.trim()).filter(Boolean);
const falscheAdresse = (s) => adressTeile(s).find((t) => !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;.]+$/.test((t.match(/<([^<>]+)>\s*$/)?.[1] || t).trim()));
const alsBase64 = (file) => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] || '');
  r.onerror = () => no(new Error(tr('{name} ließ sich nicht lesen.', { name: file.name })));
  r.readAsDataURL(file);
});

function RecipientInput({ label, value, onChange, autoFocus }) {
  const { persons } = useApp();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, []);
  const token = value.split(/[,;]/).pop().trim();
  const hits = useMemo(() => {
    if (token.length < 2) return [];
    const out = [];
    for (const p of persons) {
      for (const e of p.emails || []) if (matches(token, p.name, e)) out.push({ name: p.name, email: e });
      if (out.length >= 6) break;
    }
    return out.slice(0, 6);
  }, [token, persons]);
  const pick = (h) => {
    const rest = value.split(/[,;]/).slice(0, -1).map((s) => s.trim()).filter(Boolean);
    onChange(`${[...rest, h.email].join(', ')}, `);
    setOpen(false);
    setActive(0);
  };
  function onKey(e) {
    if (!open || !hits.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((x) => Math.min(x + 1, hits.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((x) => Math.max(x - 1, 0)); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(hits[active] || hits[0]); }
    else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
  }
  return html`<div class="field"><span>${label}</span><div class="combo">
    <input ref=${inputRef} type="text" value=${value} autocomplete="off" aria-label=${label} placeholder=${tr('Name oder Mailadresse, mehrere mit Komma')}
      onInput=${(e) => { onChange(e.target.value); setOpen(true); setActive(0); }}
      onBlur=${() => setTimeout(() => setOpen(false), 150)} onKeyDown=${onKey} />
    ${open && hits.length > 0 && html`<ul class="combo-list" role="listbox">
      ${hits.map((h, i) => html`<li key=${h.email} class=${i === active ? 'on' : ''} onMouseDown=${(e) => { e.preventDefault(); pick(h); }}>
        <span>${h.name}</span><span class="muted"> · ${h.email}</span></li>`)}
    </ul>`}
  </div></div>`;
}

// Terminlink (z. B. Calendly) aus den Einstellungen der Person, je Postfach ein eigener möglich.
// Der Knopf im Mailfenster fügt Satz und Link an der Stelle des Cursors ein.
const TERMIN_SATZ = 'Hier können Sie direkt einen Termin mit mir buchen:';
const terminLinkFuer = (werte, von) => String(werte?.terminlinks?.[von] || werte?.terminlink || '').trim();
const terminSatzVon = (werte) => String(werte?.terminsatz ?? TERMIN_SATZ).trim();
const alsLink = (s) => { const v = String(s || '').trim(); return !v ? '' : /^https?:\/\//i.test(v) ? v : `https://${v}`; };
const istLink = (s) => /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(s);

function MailSheet({ query }) {
  const { actions, me, einstellungen, mail_vorlagen: vorlagen = [], persons, idx, users } = useApp();
  // Vorlagen (v84): Auswahl unter dem Text, „Als Vorlage speichern“ mit Namen
  const [vorlagenAuf, setVorlagenAuf] = useState(false);
  const [vorlageName, setVorlageName] = useState(null);
  const karteId = Number(query.get('karte')) || null;
  const [linkFrage, setLinkFrage] = useState(false);
  const [neuerLink, setNeuerLink] = useState('');
  const linkRef = useRef(null);
  // autofocus greift bei nachträglich eingeblendeten Feldern nicht, deshalb von Hand
  useEffect(() => { if (linkFrage) linkRef.current?.focus(); }, [linkFrage]);
  const replyId = Number(query.get('antwort')) || null;
  const replyAll = query.get('alle') === '1';
  const [boxes, setBoxes] = useState(null);
  const [orig, setOrig] = useState(null);
  const [von, setVon] = useState('');
  const [an, setAn] = useState(query.get('an') || '');
  const [cc, setCc] = useState('');
  const [bcc, setBcc] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [betreff, setBetreff] = useState(query.get('betreff') || '');
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]);
  const [mitSignatur, setMitSignatur] = useState(true);
  // Mail-Verfolgung (39_mail_spur.sql): je Mail einzeln, jedes Mal aus
  const [verfolgen, setVerfolgen] = useState(false);
  const [mitVerlauf, setMitVerlauf] = useState(true);
  const [ladefehler, setLadefehler] = useState('');
  const [busy, setBusy] = useState(false);
  const textRef = useRef(null);
  // Sobald das Fenster steht: bei einer Antwort oder bekanntem Empfänger gleich in den Text
  useEffect(() => { if (boxes?.length && (replyId || an)) textRef.current?.focus(); }, [boxes === null]);
  const close = () => back('#/postfach');
  const dirty = !!text.trim() || files.length > 0 || (!replyId && (an.trim() !== (query.get('an') || '') || !!betreff.trim()));
  const tryClose = () => { if (!busy && (!dirty || confirm(tr('Mail verwerfen?')))) close(); };

  useEffect(() => {
    let alive = true;
    (async () => {
      const [list, mail, konten] = await Promise.all([db.mailAbsender(), replyId ? db.get('emails', replyId) : null, ladeKonten()]);
      if (!alive) return;
      const saved = ls.get('crm-mail-von');
      setVon(mail && list.some((b) => b.address === mail.mailbox) ? mail.mailbox
        : list.some((b) => b.address === saved) ? saved : list[0]?.address || '');
      setBoxes(list);
      if (!mail) return;
      setOrig(mail);
      // Antwort geht an das Gegenüber. Eigene Adressen bleiben draußen, auch bei „Allen antworten“
      const eigene = new Set([me, ...konten.map((k) => k.address), ...list.map((b) => b.address)].map((a) => String(a).toLowerCase()));
      const fremd = (l) => [...new Set(l || [])].filter((a) => !eigene.has(String(a).toLowerCase()));
      const out = mail.direction === 'out';
      const zu = out ? fremd(mail.to_emails) : [mail.from_email, ...(replyAll ? fremd(mail.to_emails) : [])];
      const kopie = replyAll ? fremd(mail.cc_emails).filter((a) => !zu.includes(a)) : [];
      setAn(zu.join(', '));
      setCc(kopie.join(', '));
      setShowCc(kopie.length > 0);
      const s = mail.subject || '';
      setBetreff(/^\s*(re|aw|antw):/i.test(s) ? s : `Re: ${s}`);
    })().catch((e) => { if (alive) setLadefehler(e.message || tr('Das Fenster ließ sich nicht laden.')); });
    return () => { alive = false; };
  }, []);

  function addFiles(list) {
    const neu = [...list];
    if ([...files, ...neu].reduce((s, f) => s + f.size, 0) > MAX_ANHANG) {
      actions.fail(new Error(tr('Anhänge zusammen höchstens 20 MB.')));
      return;
    }
    setFiles([...files, ...neu]);
  }

  // Terminlink an der Cursorstelle einfügen, danach steht der Cursor hinter dem Link
  function terminEinfuegen(link) {
    const el = textRef.current;
    const a = el ? el.selectionStart ?? text.length : text.length;
    const b = el ? el.selectionEnd ?? a : a;
    const vor = text.slice(0, a);
    const satz = terminSatzVon(einstellungen);
    const teil = (vor && !/\s$/.test(vor) ? ' ' : '') + (satz ? `${satz} ` : '') + link;
    setText(vor + teil + text.slice(b));
    const pos = vor.length + teil.length;
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(pos, pos); });
  }
  const terminLink = terminLinkFuer(einstellungen, von);
  function terminKnopf() {
    if (terminLink) terminEinfuegen(terminLink);
    else setLinkFrage(true);
  }
  // Noch kein Link hinterlegt: einmal hier eintragen, gespeichert wird er für alle Geräte
  async function terminLinkSpeichern() {
    const link = alsLink(neuerLink);
    if (!istLink(link)) { actions.fail(new Error(tr('Das sieht nicht wie ein Link aus, etwa https://calendly.com/dein-name/30min'))); return; }
    try {
      await actions.saveEinstellungen({ terminlink: link });
      setLinkFrage(false);
      terminEinfuegen(link);
    } catch { /* Meldung kommt über fail */ }
  }

  // Werte für die Platzhalter: erster Empfänger, wenn er Kontakt im CRM ist, der Deal, aus dem die Mail kommt, und ich
  function vorlagenWerte() {
    const erste = adressTeile(an)[0] || '';
    const adr = (erste.match(/<([^<>]+)>\s*$/)?.[1] || erste).trim().toLowerCase();
    const p = adr && persons.find((x) => (x.emails || []).some((e) => e.toLowerCase() === adr));
    const teile = String(p?.name || '').split(/\s+/).filter((t) => t && !KK_TITEL.test(t));
    const card = karteId ? idx.card.get(karteId) : null;
    return {
      vorname: teile[0] || '', nachname: teile.length > 1 ? teile.at(-1) : '', name: teile.join(' '),
      firma: firmaKurz(idx.org.get(p?.org_id)?.name), deal: card?.title || '',
      ich: users.find((u) => u.email === me)?.name?.split(/\s+/)[0] || '',
    };
  }
  async function vorlageEinsetzen(v) {
    setVorlagenAuf(false);
    if (text.trim()) {
      const ok = await actions.ask({
        title: tr('Text ersetzen?'), text: tr('Im Mailtext steht schon etwas. Die Vorlage „{name}“ ersetzt ihn.', { name: v.name }),
        buttons: [{ label: tr('Abbrechen'), value: 'cancel', kind: 'ghost' }, { label: tr('Ersetzen'), value: 'ok', kind: 'primary' }],
      });
      if (ok !== 'ok') return;
    }
    const werte = vorlagenWerte();
    setText(fuelleVorlage(v.text, werte));
    if (v.betreff && !betreff.trim()) setBetreff(fuelleVorlage(v.betreff, werte));
    const leer = [...new Set([...`${v.betreff || ''}\n${v.text}`.matchAll(KK_PLATZHALTER)]
      .filter((m) => !m[2] && m[1].toLowerCase() in werte && !werte[m[1].toLowerCase()]).map((m) => `{{${m[1]}}}`))];
    if (leer.length) actions.notify(tr('Ohne Wert geblieben: {0}. Bitte den Text prüfen.', { 0: leer.join(', ') }));
    requestAnimationFrame(() => textRef.current?.focus());
  }
  async function alsVorlageSpeichern() {
    const name = (vorlageName || '').trim();
    if (!name || !text.trim()) return;
    try {
      await actions.save('mail_vorlagen', { name, betreff: betreff.replace(/^\s*(re|aw|antw):\s*/i, '').trim() || null, text: text.trim() });
      actions.notify(tr('Vorlage „{name}“ gespeichert.', { name }));
      setVorlageName(null);
      setVorlagenAuf(false);
    } catch { /* Meldung kommt über fail */ }
  }

  const zitatKopf = orig ? tr('Am {0} schrieb {1}:', { 0: fullDate(orig.sent_at), 1: orig.from_name ? `${orig.from_name} <${orig.from_email}>` : orig.from_email }) : '';
  const aktiv = boxes?.find((b) => b.address === von);
  const leer = !adressTeile(an).length && !adressTeile(cc).length && !adressTeile(bcc).length;
  const kannLos = !busy && von && !leer && (text.trim() || files.length > 0);

  async function send() {
    if (!kannLos) return;
    const falsch = falscheAdresse(an) || falscheAdresse(cc) || falscheAdresse(bcc);
    if (falsch) { actions.fail(new Error(tr('Diese Adresse stimmt nicht: {falsch}', { falsch }))); return; }
    if (!betreff.trim() && !confirm(tr('Ohne Betreff senden?'))) return;
    setBusy(true);
    try {
      const selbesPostfach = orig && orig.mailbox === von;
      await db.mailSend({
        von, an, cc, bcc, betreff, text, signatur: mitSignatur, verfolgen,
        anhaenge: await Promise.all(files.map(async (f) => ({ name: f.name, typ: f.type, daten: await alsBase64(f) }))),
        antwort_auf: selbesPostfach ? orig.gmail_id : null,
        bezug: orig && !selbesPostfach ? orig.message_id : null,
        zitat: orig && mitVerlauf ? orig.body || '' : '', zitat_kopf: orig && mitVerlauf ? zitatKopf : '',
      });
      ls.set('crm-mail-von', von);
      if (verfolgen) ladeSpuren(true);
      actions.notify(verfolgen ? tr('Mail gesendet, Öffnen und Klicks werden verfolgt. Sie steht gleich im Postfach.') : tr('Mail gesendet. Sie steht gleich im Postfach.'));
      close();
    } catch (e) { actions.fail(e); setBusy(false); }
  }

  return html`<${Sheet} title=${replyId ? (replyAll ? tr('Allen antworten') : tr('Antworten')) : tr('Neue Mail')} onClose=${tryClose}
      action=${boxes?.length > 0 && html`<button type="button" class="btn primary sm" disabled=${!kannLos} onClick=${send}><${Icon} n="mail" />${busy ? tr('Sendet …') : tr('Senden')}</button>`}>
    ${ladefehler ? html`<p>${ladefehler}</p>`
    : boxes === null ? html`<p class="muted">${tr('Lädt …')}</p>`
    : boxes.length === 0 ? html`<p>${tr('Noch darf kein Postfach senden. Schalte es in den Einstellungen bei einem Postfach mit „Senden und Termine freischalten“ frei.')}</p>
      <a class="btn" href="#/einstellungen"><${Icon} n="settings" />${tr('Zu den Einstellungen')}</a>`
    : html`<form class="form" onSubmit=${(e) => e.preventDefault()}>
      <label class="field"><span>${tr('Von')}</span>
        <select value=${von} onChange=${(e) => setVon(e.target.value)}>
          ${boxes.map((b) => html`<option key=${b.address} value=${b.address}>${b.name ? `${b.name} <${b.address}>` : b.address}</option>`)}
        </select></label>
      ${orig && orig.mailbox !== von && html`<p class="muted small">${tr('Die Mail liegt in')} ${orig.mailbox}${tr('. Aus')} ${von} ${tr('antwortest du außerhalb des dortigen Verlaufs.')}</p>`}
      <${RecipientInput} label="An" value=${an} onChange=${setAn} autoFocus=${!replyId && !an} />
      ${showCc ? html`<${RecipientInput} label="Cc" value=${cc} onChange=${setCc} /><${RecipientInput} label=${tr('Bcc')} value=${bcc} onChange=${setBcc} />`
    : html`<button type="button" class="btn link sm mail-write" onClick=${() => setShowCc(true)}>${tr('Cc und Bcc hinzufügen')}</button>`}
      <label class="field"><span>${tr('Betreff')}</span><input value=${betreff} onInput=${(e) => setBetreff(e.target.value)} maxlength="500" /></label>
      <label class="field"><span>${tr('Text')}</span><textarea ref=${textRef} rows="10" value=${text} onInput=${(e) => setText(e.target.value)}></textarea></label>
      <div class="mail-files">
        ${files.map((f, i) => html`<span class="chip person" key=${f.name + i}><${Icon} n="clip" />${f.name} · ${fileSize(f.size)}
          <button type="button" class="chip-x" aria-label=${`${f.name} entfernen`} onClick=${() => setFiles(files.filter((_, j) => j !== i))}>×</button></span>`)}
        <label class="btn sm"><${Icon} n="clip" />${tr('Datei anhängen')}
          <input type="file" multiple hidden onChange=${(e) => { addFiles(e.target.files); e.target.value = ''; }} /></label>
        <button type="button" class="btn sm" onClick=${terminKnopf}
          title=${terminLink ? tr('Fügt deinen Terminlink ein: {terminLink}', { terminLink }) : tr('Terminlink einmal hinterlegen, danach fügt der Knopf ihn ein')}>
          <${Icon} n="calendar" />${tr('Terminlink')}</button>
        <button type="button" class=${'btn sm' + (vorlagenAuf ? ' on' : '')} aria-expanded=${vorlagenAuf} onClick=${() => setVorlagenAuf(!vorlagenAuf)}>
          <${Icon} n="file" />${tr('Vorlage')}</button>
      </div>
      ${vorlagenAuf && html`<div class="vorlagen-pick">
        ${vorlagen.length ? vorlagen.map((v) => html`<button type="button" key=${v.id} class="vorlage-zeile" onClick=${() => vorlageEinsetzen(v)}>
          <b>${v.name}</b><span class="muted small">${v.betreff || String(v.text).split('\n')[0]}</span></button>`)
    : html`<p class="muted small">${tr('Noch keine Vorlagen. Schreib einen Text und speichere ihn hier als Vorlage, oder leg Vorlagen in den Einstellungen an.')}</p>`}
        ${vorlageName === null ? html`<div class="form-actions">
          <button type="button" class="btn sm" disabled=${!text.trim()} onClick=${() => setVorlageName('')}
            title=${text.trim() ? '' : tr('Erst einen Text schreiben')}>${tr('Text als Vorlage speichern')}</button>
          <a class="btn link sm" href="#/einstellungen" onClick=${() => setVorlagenAuf(false)}>${tr('Vorlagen verwalten')}</a></div>`
    : html`<div class="vorlage-neu">
          <input value=${vorlageName} placeholder=${tr('Name der Vorlage, etwa „Erstkontakt“')} aria-label=${tr('Name der Vorlage')}
            onInput=${(e) => setVorlageName(e.target.value)}
            onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); alsVorlageSpeichern(); } if (e.key === 'Escape') { e.stopPropagation(); setVorlageName(null); } }} />
          <button type="button" class="btn primary sm" disabled=${!vorlageName.trim()} onClick=${alsVorlageSpeichern}>${tr('Speichern')}</button>
          <button type="button" class="btn link sm" onClick=${() => setVorlageName(null)}>${tr('Abbrechen')}</button>
          <p class="muted small">${tr('Namen und Firma im Text am besten vorher durch Platzhalter ersetzen, etwa {{vorname}} oder {{firma}}.')}</p></div>`}
      </div>`}
      ${linkFrage && html`<div class="termin-frage">
        <label class="field"><span>${tr('Dein Terminlink')}</span>
          <input ref=${linkRef} type="url" inputmode="url" autocomplete="url" placeholder="https://calendly.com/dein-name/30min" value=${neuerLink}
            onInput=${(e) => setNeuerLink(e.target.value)}
            onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); terminLinkSpeichern(); } if (e.key === 'Escape') { e.stopPropagation(); setLinkFrage(false); } }} /></label>
        <p class="muted small">${tr('Einmal eintragen, dann fügt der Knopf ihn mit dem Satz „{satz}“ ein.', { satz: terminSatzVon(einstellungen) || tr('ohne Satz') })}
          ${tr('Satz, Link und eigene Links je Postfach änderst du in den Einstellungen unter „Terminlink“. Gilt auf allen Geräten.')}</p>
        <div class="form-actions">
          <button type="button" class="btn primary sm" disabled=${!neuerLink.trim()} onClick=${terminLinkSpeichern}>${tr('Speichern und einfügen')}</button>
          <button type="button" class="btn link sm" onClick=${() => setLinkFrage(false)}>${tr('Abbrechen')}</button>
        </div>
      </div>`}
      ${aktiv?.signatur ? html`<label class="check-line"><input type="checkbox" checked=${mitSignatur} onChange=${(e) => setMitSignatur(e.target.checked)} /> ${tr('Signatur anhängen')}</label>
        ${mitSignatur && html`<div class="mail-text quote mail-preview">${aktiv.signatur}</div>`}`
    : html`<p class="muted small">${tr('Für dieses Postfach ist in Gmail keine Signatur hinterlegt.')}</p>`}
      <label class="check-line"><input type="checkbox" checked=${verfolgen} onChange=${(e) => setVerfolgen(e.target.checked)} /> ${tr('Öffnen und Klicks verfolgen')}</label>
      ${verfolgen && html`<p class="muted small">${tr('Die Mail bekommt ein unsichtbares Bild, und Links in deinem Text und in der Signatur laufen über das CRM. Du siehst dann bei der Mail, ob und wann sie geöffnet und welcher Link geklickt wurde. Gespeichert werden nur Zeitpunkt und Link.')}</p>`}
      ${orig?.body && html`<label class="check-line"><input type="checkbox" checked=${mitVerlauf} onChange=${(e) => setMitVerlauf(e.target.checked)} /> ${tr('Verlauf anhängen')}</label>
        ${mitVerlauf && html`<div class="mail-text quote mail-preview">${zitatKopf}${'\n'}${orig.body}</div>`}`}
    </form>`}
  <//>`;
}

// ---------------------------------------------------------------------------
// Kampagnen: Kaltakquise Stufe 1 (v78, supabase/40_kampagnen.sql)
// ---------------------------------------------------------------------------
// Halbautomatisch: Das CRM bereitet erste Mail und Folge-Mails vor, gesendet wird jede Mail einzeln über /senden,
// ohne Verfolgung. Antworten, Abwesenheitsnotizen, Rückläufer und die Sperrliste setzt die Datenbank selbst um.
const KK_STATUS = {
  wartet: [tr('Wartet'), ''], laeuft: [tr('Läuft'), 'laeuft'], fertig: [tr('Alle Mails gesendet'), 'grau'],
  beantwortet: [tr('Antwort'), 'antwort'], abwesend: [tr('Abwesend'), 'abwesend'], firma: [tr('Firma hat geantwortet'), 'antwort'],
  ruecklaeufer: [tr('Rückläufer'), 'fehler'], gesperrt: [tr('Sperrliste'), 'fehler'], gestoppt: [tr('Gestoppt'), 'grau'],
};
const KK_OFFEN = ['wartet', 'laeuft'];
const KAMPAGNE_STATUS = { entwurf: tr('Entwurf'), aktiv: tr('Aktiv'), pausiert: tr('Pausiert'), beendet: tr('Beendet') };
const KAMPAGNE_REIHE = { aktiv: 0, entwurf: 1, pausiert: 2, beendet: 3 };
// Neutrale Vorlage, das Repository ist öffentlich. Die echten Angaben trägt jede Person in ihrer Kampagne ein.
const SIGNATUR_VORLAGE = `[Your name]
[Company]

[Company Ltd.], registered in [country], company no. [number]. Registered office: [address]. Directors: [names].
We found your business contact details on [source] and are writing because our work may be relevant to your role. You can read how we handle your data at [website]/privacy.
If you would rather not hear from us again, simply reply "no thanks" and we will remove you from our list.`;
const KK_TITEL = /^(dr|prof|mr|mrs|ms|miss|herr|frau|ing|dipl)\.?$/i;
const KK_ROLLE = /^(info|kontakt|contact|office|hello|hallo|hi|mail|team|service|support|sales|vertrieb|enquiries|enquiry|reservations?|bookings?|reception|frontdesk|admin|accounts|events|marketing|hr|jobs|careers|post|zentrale|empfang|general|manager|gm)$/i;
const KK_RECHTSFORM = /\s*,?\s+(ltd\.?|limited|dac|clg|plc|llp|uc|unlimited company|gmbh( & co\.? ?kg)?|ug( \(haftungsbeschränkt\))?|ag|kg|ohg|gbr|e\. ?v\.|inc\.?|llc|b\.v\.|s\.a\.)$/i;
const KK_ABMELDUNG = /(no,? thanks|not interested|unsubscribe|remove (me|us)|take (me|us) off|do not (contact|email)|don't (contact|email)|stop (emailing|contacting)|kein interesse|nicht interessiert|abmelden|austragen|bitte keine)/i;
const KK_PLATZHALTER = /\{\{\s*(\w+)\s*(?:\|([^}]*))?\}\}/g;
const KK_ECKIG = /\[[A-Za-zÄÖÜäöüß .]{3,30}\]/;

const firmaKurz = (name) => String(name || '').replace(KK_RECHTSFORM, '').trim();

// Werte für die Platzhalter. Bei Sammeladressen wie info@ gibt es keinen Vornamen.
function kkWerte(kk, idx) {
  const p = idx.person.get(kk.person_id);
  const o = idx.org.get(kk.org_id ?? p?.org_id);
  const local = String(kk.email || '').split('@')[0].replace(/[._-]+/g, '');
  const rolle = KK_ROLLE.test(local) || /\(/.test(p?.name || '');
  const teile = rolle ? [] : String(p?.name || '').split(/\s+/).filter((t) => t && !KK_TITEL.test(t));
  return {
    vorname: teile[0] || '', nachname: teile.length > 1 ? teile.at(-1) : '', name: teile.join(' '),
    firma: firmaKurz(o?.name), satz: String(kk.satz || '').trim(),
  };
}

// {{vorname}}, {{firma}}, {{satz}} … und {{vorname|there}} mit Ersatz. Eine Zeile, die nur aus leeren Platzhaltern
// besteht, fällt weg. Unbekannte Platzhalter bleiben stehen, damit man sie in der Vorschau sieht.
function fuelleVorlage(vorlage, werte) {
  const zeilen = String(vorlage || '').split('\n').map((z) => {
    const r = z.replace(KK_PLATZHALTER, (m, k, ersatz) => {
      const key = k.toLowerCase();
      if (!(key in werte)) return m;
      return String(werte[key] || ersatz || '').trim();
    }).replace(/ +([,.!?;:])/g, '$1').replace(/ {2,}/g, ' ');
    return /^\s*(\{\{[^}]*\}\}\s*)+$/.test(z) && !r.trim() ? null : r;
  }).filter((z) => z !== null);
  return zeilen.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Mail für den nächsten Schritt eines Kontakts. Folge-Mails gehen als Antwort im selben Verlauf.
function kampagneMail(k, schritte, kk, idx) {
  const werte = kkWerte(kk, idx);
  const s1 = schritte.find((s) => s.nr === 1);
  const s = schritte.find((x) => x.nr === kk.schritt + 1);
  if (!s || !s1) return null;
  const b1 = fuelleVorlage(s1.betreff, werte);
  const betreff = s.nr === 1 ? b1 : /^\s*(re|aw):/i.test(b1) ? b1 : `Re: ${b1}`;
  const text = [fuelleVorlage(s.text, werte), String(k.signatur || '').trim()].filter(Boolean).join('\n\n');
  const hinweise = [];
  const ohneErsatz = (feld) => [...`${s1.betreff}\n${s.text}`.matchAll(KK_PLATZHALTER)].some((m) => m[1].toLowerCase() === feld && !m[2]);
  if (!werte.vorname && ohneErsatz('vorname')) hinweise.push(tr('Kein Vorname bekannt. Mit {{vorname|there}} steht dann „there“ da.'));
  if (!werte.firma && ohneErsatz('firma')) hinweise.push(tr('Keine Firma am Kontakt.'));
  if (!werte.satz && /\{\{\s*satz/i.test(s.text)) hinweise.push(tr('Noch kein persönlicher Satz für diese Firma.'));
  if (/\{\{[^}]*\}\}/.test(`${betreff}\n${text}`)) hinweise.push(tr('Ein Platzhalter ist unbekannt und steht noch im Text.'));
  if (KK_ECKIG.test(text)) hinweise.push(tr('Im Text oder in der Signatur steht noch eine Angabe in eckigen Klammern.'));
  return { schritt: s, betreff, text, werte, hinweise };
}

// Je Kampagne: Schritte, Kontakte und was heute dran ist. Folge-Mails gehen vor neuen ersten Mails,
// zusammen höchstens die Tagesgrenze der Kampagne.
function kampagnenStand(d) {
  const heute = todayStr();
  const gruppe = (list) => {
    const m = new Map();
    (list || []).forEach((x) => { if (!m.has(x.kampagne_id)) m.set(x.kampagne_id, []); m.get(x.kampagne_id).push(x); });
    return m;
  };
  const schritteOf = gruppe(d.kampagne_schritte);
  const kontakteOf = gruppe(d.kampagne_kontakte);
  const out = new Map();
  for (const k of d.kampagnen || []) {
    const schritte = [...(schritteOf.get(k.id) || [])].sort((a, b) => a.nr - b.nr);
    const kontakte = kontakteOf.get(k.id) || [];
    const heuteGesendet = kontakte.filter((kk) => kk.gesendet_am && localDay(kk.gesendet_am) === heute).length;
    const folge = kontakte.filter((kk) => kk.status === 'laeuft' && kk.naechster_am && kk.naechster_am <= heute)
      .sort((a, b) => a.naechster_am.localeCompare(b.naechster_am) || a.id - b.id);
    const neu = kontakte.filter((kk) => kk.status === 'wartet').sort((a, b) => a.id - b.id);
    const s1 = schritte.find((s) => s.nr === 1);
    const fehlt = [!k.absender && tr('Absender fehlt'), !(s1?.betreff || '').trim() && tr('Betreff der ersten Mail fehlt'),
      !(s1?.text || '').trim() && tr('Text der ersten Mail fehlt')].filter(Boolean);
    const frei = Math.max(0, (k.tageslimit || 20) - heuteGesendet);
    // Bei automatischen Kampagnen sendet der Zeitplan, dann ist für die Person nichts „dran“
    const dran = k.status === 'aktiv' && !k.automatisch && !fehlt.length ? [...folge, ...neu].slice(0, frei) : [];
    out.set(k.id, { schritte, kontakte, heuteGesendet, folge, neu, fehlt, frei, dran });
  }
  return out;
}

// „2 Folge-Mails und 5 erste Mails.“
function dranText(st) {
  const f = st.dran.filter((kk) => kk.status === 'laeuft').length;
  const n = st.dran.length - f;
  return [f && `${f === 1 ? tr('1 Folge-Mail') : tr('{f} Folge-Mails', { f })}`, n && `${n === 1 ? tr('1 erste Mail') : tr('{n} erste Mails', { n })}`].filter(Boolean).join(tr(' und ')) + '.';
}
const kkName = (kk, idx) => idx.person.get(kk.person_id)?.name || kk.email;
const kkAngeschrieben = (l) => l.filter((kk) => kk.schritt > 0);
// Antworten zählen nur unter den Angeschriebenen. Hat für info@ die Chefin geantwortet, zählt das bei ihr, nicht doppelt.
const kkAntworten = (l) => l.filter((kk) => kk.schritt > 0 && ['beantwortet', 'firma'].includes(kk.status));

// ---------------------------------------------------------------------------
// Automatischer Versand (v82, supabase/43_kampagnen_automatik.sql)
// ---------------------------------------------------------------------------
// Gesendet wird in google-abgleich (/kampagnen), aufgerufen von pg_cron. Dieselben Werte und Regeln stehen dort,
// damit „Als Nächstes“ hier zeigt, was der Zeitplan tun wird.
const KK_AUTO = { von: 9 * 60, bis: 12 * 60, abstandMin: 8, rampeTage: 7, rampeGrenze: 6, postfachMax: 25, rueckAb: 20, rueckQuote: 0.05 };
const KK_LAND = { irland: tr('Irland'), deutschland: tr('Deutschland'), anderes: tr('anderes Land') };

function dublin(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { tag: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
const feiertagCache = new Map();
function irischeFeiertage(jahr) {
  if (feiertagCache.has(jahr)) return feiertagCache.get(jahr);
  const out = new Set();
  const iso = (d) => d.toISOString().slice(0, 10);
  const tag = (m, t) => new Date(Date.UTC(jahr, m - 1, t));
  const plus = (d, n) => new Date(d.getTime() + n * 864e5);
  const ersterMontag = (m) => { let d = tag(m, 1); while (d.getUTCDay() !== 1) d = plus(d, 1); return d; };
  const letzterMontag = (m) => { let d = tag(m + 1, 0); while (d.getUTCDay() !== 1) d = plus(d, -1); return d; };
  for (const f of [tag(1, 1), tag(3, 17), tag(12, 25), tag(12, 26)]) {
    let d = f;
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || out.has(iso(d))) d = plus(d, 1);
    out.add(iso(d));
  }
  out.add(iso(tag(2, 1).getUTCDay() === 5 ? tag(2, 1) : ersterMontag(2)));
  const a = jahr % 19, b = Math.floor(jahr / 100), c = jahr % 100, dd = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - dd - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const monat = Math.floor((h + l - 7 * m + 114) / 31), t = ((h + l - 7 * m + 114) % 31) + 1;
  out.add(iso(plus(tag(monat, t), 1)));
  [5, 6, 8].forEach((mo) => out.add(iso(ersterMontag(mo))));
  out.add(iso(letzterMontag(10)));
  feiertagCache.set(jahr, out);
  return out;
}
const isoPlus = (tag, n) => new Date(Date.parse(`${tag}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const istWerktag = (tag) => { const w = new Date(`${tag}T12:00:00Z`).getUTCDay(); return w >= 1 && w <= 5 && !irischeFeiertage(Number(tag.slice(0, 4))).has(tag); };
const naechsterWerktag = (tag) => { let d = isoPlus(tag, 1); while (!istWerktag(d)) d = isoPlus(d, 1); return d; };
// Wie werktage_plus() in 40_kampagnen.sql: nur Samstag und Sonntag zählen nicht
function werktagePlusTag(tag, n) {
  let d = tag;
  for (let i = 0; i < n;) { d = isoPlus(d, 1); const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w >= 1 && w <= 5) i += 1; }
  return d;
}
const tageZwischen = (von, bis) => Math.round((Date.parse(`${bis}T12:00:00Z`) - Date.parse(`${von}T12:00:00Z`)) / 864e5);
const uhrDublin = (min) => `${String(Math.floor(min / 60))}:${String(min % 60).padStart(2, '0')}`;
function kkInDeutschland(kk, idx) {
  const adr = String(idx.org.get(kk.org_id)?.address || '');
  return /\.de$/i.test(String(kk.email || '').split('@')[1] || '') || /deutschland|germany/i.test(adr) || /\b\d{5}\s+\p{Lu}/u.test(adr);
}
// Was der Zeitplan an einem Kontakt anhalten würde (wie kampagneMail() in google-abgleich)
function kkProblem(k, schritte, kk, idx) {
  const m = kampagneMail(k, schritte, kk, idx);
  if (!m) return tr('Für diesen Schritt gibt es keine Mail.');
  const s1 = schritte.find((s) => s.nr === 1);
  const ohneErsatz = (feld) => [...`${s1.betreff}\n${m.schritt.text}`.matchAll(KK_PLATZHALTER)].some((x) => x[1].toLowerCase() === feld && !x[2]);
  if (!m.werte.vorname && ohneErsatz('vorname')) return tr('Kein Vorname bekannt und kein Ersatz wie {{vorname|there}}.');
  if (!m.werte.firma && ohneErsatz('firma')) return tr('Keine Firma am Kontakt.');
  return '';
}

// Plan des Zeitplans für ein Postfach: welche Mails an welchem Werktag rausgehen. k ist die Kampagne, die man ansieht.
// Mit dabei sind alle automatisch laufenden Kampagnen desselben Postfachs, weil sie sich die Grenze des Postfachs teilen.
// Läuft k noch nicht automatisch, rechnet der Plan so, als würde sie jetzt gestartet.
function kampagnenPlan(d, idx, k, { tage = 5, demo = false } = {}) {
  const jetzt = dublin();
  const alle = (d.kampagnen || []).filter((x) => x.id === k.id
    || (x.automatisch && x.status === 'aktiv' && x.absender && x.absender === k.absender && x.owner === k.owner));
  const schritteOf = new Map(alle.map((x) => [x.id, (d.kampagne_schritte || []).filter((s) => s.kampagne_id === x.id).sort((a, b) => a.nr - b.nr)]));
  const ids = new Set(alle.map((x) => x.id));
  const sim = (d.kampagne_kontakte || []).filter((kk) => ids.has(kk.kampagne_id)).map((kk) => ({ ...kk }));
  const log = (d.kampagne_versand || []).filter((v) => v.mailbox && v.mailbox === k.absender);
  const ersteLog = log.reduce((m, v) => (!m || v.at < m ? v.at : m), null);
  let tag = jetzt.tag;
  if (!demo && (!istWerktag(tag) || jetzt.minute >= KK_AUTO.bis)) tag = naechsterWerktag(tag);
  const rampeAb = ersteLog ? dublin(new Date(ersteLog)).tag : tag;
  const heuteLog = log.filter((v) => dublin(new Date(v.at)).tag === jetzt.tag);
  const deutschland = sim.filter((kk) => KK_OFFEN.includes(kk.status) && alle.find((x) => x.id === kk.kampagne_id).land !== 'deutschland'
    && kkInDeutschland(kk, idx));
  const gesperrtDE = new Set(deutschland.map((kk) => kk.id));
  const offen = new Set(alle.filter((x) => !(x.land === 'deutschland' && !x.deutschland_ok)).map((x) => x.id));
  const tageListe = [];
  let letzterTag = null;
  for (let n = 0; n < 260; n++) {
    const grenzePostfach = tageZwischen(rampeAb, tag) < KK_AUTO.rampeTage ? KK_AUTO.rampeGrenze : KK_AUTO.postfachMax;
    const istHeute = tag === jetzt.tag;
    const gesendet = new Map(alle.map((x) => [x.id, istHeute ? heuteLog.filter((v) => v.kampagne_id === x.id).length : 0]));
    let summe = istHeute ? heuteLog.length : 0;
    const kandidaten = new Map(alle.map((x) => [x.id, offen.has(x.id) ? [
      ...sim.filter((kk) => kk.kampagne_id === x.id && kk.status === 'laeuft' && kk.naechster_am && kk.naechster_am <= tag && !kk.versand_ab && !gesperrtDE.has(kk.id))
        .sort((a, b) => a.naechster_am.localeCompare(b.naechster_am) || a.id - b.id),
      ...sim.filter((kk) => kk.kampagne_id === x.id && kk.status === 'wartet' && !kk.versand_ab && !gesperrtDE.has(kk.id)).sort((a, b) => a.id - b.id),
    ] : []]));
    const eintraege = [];
    while (summe < grenzePostfach) {
      const wahl = alle.filter((x) => gesendet.get(x.id) < x.tageslimit && kandidaten.get(x.id).length)
        .sort((a, b) => gesendet.get(a.id) / a.tageslimit - gesendet.get(b.id) / b.tageslimit || a.id - b.id)[0];
      if (!wahl) break;
      const kk = kandidaten.get(wahl.id).shift();
      const schritte = schritteOf.get(wahl.id);
      const problem = kkProblem(wahl, schritte, kk, idx);
      if (problem) {
        eintraege.push({ kk: { ...kk }, k: wahl, problem });
        kk.status = 'gestoppt';
        continue;
      }
      eintraege.push({ kk: { ...kk }, k: wahl, schritt: kk.schritt + 1 });
      const naechster = schritte.find((s) => s.nr > kk.schritt + 1);
      kk.schritt += 1;
      kk.status = naechster ? 'laeuft' : 'fertig';
      kk.naechster_am = naechster ? werktagePlusTag(tag, Math.max(1, naechster.abstand_tage)) : null;
      gesendet.set(wahl.id, gesendet.get(wahl.id) + 1);
      summe += 1;
    }
    const eigene = eintraege.filter((e) => e.k.id === k.id && !e.problem);
    if (eigene.length) letzterTag = tag;
    if (n < tage) tageListe.push({ tag, eintraege, grenzePostfach, heute: istHeute });
    const nochWas = sim.some((kk) => kk.kampagne_id === k.id && KK_OFFEN.includes(kk.status) && !gesperrtDE.has(kk.id) && !kk.versand_ab);
    if (n >= tage - 1 && (!nochWas || !offen.has(k.id))) break;
    tag = naechsterWerktag(tag);
  }
  return { tage: tageListe, letzterTag, deutschland: deutschland.filter((kk) => kk.kampagne_id === k.id), heuteLog: heuteLog.filter((v) => v.kampagne_id === k.id),
    postfachHeute: heuteLog.length, letzteMail: log.reduce((m, v) => (!m || v.at > m ? v.at : m), null) };
}

function KampagnenPage() {
  const { kampagnen, kStand: stand, actions, me } = useApp();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  async function anlegen(e) {
    e.preventDefault();
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true);
    try {
      const k = await actions.save('kampagnen', { owner: me, name: n, signatur: SIGNATUR_VORLAGE });
      await actions.save('kampagne_schritte', { owner: me, kampagne_id: k.id, nr: 1, abstand_tage: 0, betreff: '', text: '' });
      setName('');
      go(`#/kampagne/${k.id}`);
    } catch { /* Meldung kommt über fail */ } finally { setBusy(false); }
  }
  const liste = [...kampagnen].sort((a, b) => (KAMPAGNE_REIHE[a.status] ?? 9) - (KAMPAGNE_REIHE[b.status] ?? 9) || byUpdatedDesc(a, b));
  const dranGesamt = [...stand.values()].reduce((n, s) => n + s.dran.length, 0);
  return html`<div class="page kampagnen-page">
    <${PageHead} title=${tr('Kampagnen')} count=${kampagnen.length} />
    <p class="muted small seite-text">${tr('Eine Kampagne ist eine erste Mail mit Folge-Mails an eine Liste von Kontakten. Das CRM bereitet jede Mail vor, du schickst sie mit einem Klick ab. Antwortet jemand, kommt eine Abwesenheitsnotiz oder eine Mail zurück, hält die Kampagne für diese Person von selbst an.')}</p>
    <form class="toolbar wrap" onSubmit=${anlegen}>
      <input class="kampagne-neu" value=${name} maxlength="120" placeholder=${tr('Name der neuen Kampagne')} aria-label=${tr('Name der neuen Kampagne')}
        onInput=${(e) => setName(e.target.value)} />
      <button class="btn primary" disabled=${!name.trim() || busy}><${Icon} n="plus" />${tr('Neue Kampagne')}</button>
    </form>
    ${dranGesamt > 0 && html`<p class="kampagne-dran-hinweis"><${Icon} n="send" />${tr('Heute sind')} ${dranGesamt === 1 ? tr('1 Mail') : tr('{dranGesamt} Mails', { dranGesamt })} ${tr('dran.')}</p>`}
    <div class="list">
      ${liste.map((k) => {
        const s = stand.get(k.id);
        const angeschrieben = kkAngeschrieben(s.kontakte).length;
        const antworten = kkAntworten(s.kontakte).length;
        const sub = [k.absender || tr('noch ohne Absender'), `${s.kontakte.length === 1 ? tr('1 Kontakt') : tr('{n} Kontakte', { n: s.kontakte.length })}`,
          tr('{angeschrieben} angeschrieben', { angeschrieben }), `${antworten === 1 ? tr('1 Antwort') : tr('{antworten} Antworten', { antworten })}`].join(' · ');
        return html`<a key=${k.id} class="row" href=${`#/kampagne/${k.id}`}>
          <div class="row-main"><div class="row-title">${k.name}</div><div class="row-sub">${sub}</div></div>
          ${s.dran.length > 0 && html`<span class="badge kk-laeuft">${s.dran.length} ${tr('heute')}</span>`}
          ${k.automatisch && k.status === 'aktiv' && html`<span class="badge kk-laeuft">${tr('sendet automatisch')}</span>`}
          <span class=${'badge kampagne-' + k.status}>${KAMPAGNE_STATUS[k.status]}</span>
        </a>`;
      })}
      ${liste.length === 0 && html`<p class="muted pad">${tr('Noch keine Kampagne. Gib oben einen Namen ein, zum Beispiel „Hotels Region Nord“.')}</p>`}
    </div>
    <${SperrlisteTile} />
  </div>`;
}

function SperrlisteTile() {
  const { sperrliste, actions } = useApp();
  const [eintrag, setEintrag] = useState('');
  const [q, setQ] = useState('');
  const [alle, setAlle] = useState(false);
  const GRUND = { abmeldung: tr('Abmeldung'), ruecklaeufer: tr('Rückläufer'), manuell: tr('Von Hand') };
  async function add(e) {
    e.preventDefault();
    const v = eintrag.trim().toLowerCase();
    if (!/^(@[^@\s]+\.[^@\s]+|[^@\s]+@[^@\s]+\.[^@\s]+)$/.test(v)) {
      actions.fail(new Error(tr('Bitte eine Mailadresse oder eine Domain mit @ davor eintragen, etwa @firma.com.')));
      return;
    }
    try { await actions.sperren(v, 'manuell'); setEintrag(''); } catch { /* Meldung kommt über fail */ }
  }
  const liste = [...sperrliste].filter((s) => matches(q, s.eintrag, s.notiz || '')).sort((a, b) => ts(b.created_at) - ts(a.created_at));
  return html`<section class="tile sperrliste">
    <h2>${tr('Sperrliste')} <span class="count">${sperrliste.length}</span></h2>
    <p class="muted small">${tr('Diese Adressen und Domains bekommen keine Kampagnen-Mail mehr. Abmeldungen und Rückläufer landen hier von selbst, eine ganze Firma sperrst du mit @ und der Domain.')}</p>
    <form class="toolbar wrap" onSubmit=${add}>
      <input value=${eintrag} placeholder=${tr('name@firma.com oder @firma.com')} aria-label=${tr('Adresse oder Domain sperren')} onInput=${(e) => setEintrag(e.target.value)} />
      <button class="btn" disabled=${!eintrag.trim()}>${tr('Sperren')}</button>
      ${sperrliste.length > 8 && html`<${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('In der Sperrliste suchen')} />`}
    </form>
    ${liste.slice(0, alle ? undefined : 8).map((s) => html`<div key=${s.id} class="sperr-zeile">
      <span class="sperr-eintrag">${s.eintrag}</span>
      <span class="muted small">${GRUND[s.grund] || s.grund} · ${shortDate(s.created_at)}</span>
      <button type="button" class="chip-x" title=${tr('Von der Sperrliste nehmen')} aria-label=${tr('{eintrag} von der Sperrliste nehmen', { eintrag: s.eintrag })}
        onClick=${() => { if (confirm(tr('{eintrag} wieder freigeben? Kontakte, die deswegen gesperrt sind, bleiben gesperrt.', { eintrag: s.eintrag }))) actions.drop('sperrliste', s.id).catch(() => {}); }}>×</button>
    </div>`)}
    ${liste.length > 8 && !alle && html`<button type="button" class="btn link sm" onClick=${() => setAlle(true)}>${tr('Alle {n} anzeigen', { n: liste.length })}</button>`}
  </section>`;
}

let absenderCache = null;
function useAbsender() {
  const [list, setList] = useState(absenderCache);
  useEffect(() => {
    let alive = true;
    if (!absenderCache) db.mailAbsender().then((l) => { absenderCache = l; if (alive) setList(l); }).catch(() => { if (alive) setList([]); });
    return () => { alive = false; };
  }, []);
  return list;
}

function KampagnePage({ id }) {
  const { kampagnen, kampagne_schritte, kampagne_kontakte, kampagne_versand, kStand: stand, actions, idx } = useApp();
  const k = kampagnen.find((x) => x.id === Number(id));
  const [mailOffen, setMailOffen] = useState(false);
  const [hinzu, setHinzu] = useState(false);
  const [startOffen, setStartOffen] = useState(false);
  // Uhr für „Versand heute“ und den Plan: jede Minute neu rechnen
  const [, setTakt] = useState(0);
  useEffect(() => { const t = setInterval(() => setTakt((n) => n + 1), 60e3); return () => clearInterval(t); }, []);
  // Antworten und Rückläufer setzt die Datenbank, deshalb beim Öffnen den frischen Stand holen
  useEffect(() => { if (k) actions.kampagneNeuLaden(k.id).catch(() => {}); }, [k?.id]);
  // Läuft die Kampagne automatisch, alle zwei Minuten nachsehen, was der Zeitplan gesendet hat
  useEffect(() => {
    if (!k?.automatisch || k.status !== 'aktiv') return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') actions.kampagneNeuLaden(k.id).catch(() => {}); }, 120e3);
    return () => clearInterval(t);
  }, [k?.id, k?.automatisch, k?.status]);
  const plan = useMemo(() => (k ? kampagnenPlan({ kampagnen, kampagne_schritte, kampagne_kontakte, kampagne_versand }, idx, k, { demo: DEMO }) : null),
    [k, kampagnen, kampagne_schritte, kampagne_kontakte, kampagne_versand, idx, Math.floor(Date.now() / 60e3)]);
  if (!k) return html`<${NotFound} what=${tr('Kampagne')} href="#/kampagnen" />`;
  const st = stand.get(k.id);
  const angeschrieben = kkAngeschrieben(st.kontakte).length;
  const antworten = kkAntworten(st.kontakte).length;
  const quote = angeschrieben ? Math.round((100 * antworten) / angeschrieben) : null;
  const probleme = st.kontakte.filter((kk) => ['ruecklaeufer', 'gesperrt'].includes(kk.status)).length;
  const gesendetGesamt = st.kontakte.reduce((n, kk) => n + kk.schritt, 0);

  async function status(neu) {
    if (neu === 'aktiv' && st.fehlt.length) { actions.fail(new Error(tr('Noch nicht startklar: {0}.', { 0: st.fehlt.join(', ') }))); return; }
    if (neu === 'aktiv' && KK_ECKIG.test(k.signatur || '')
      && !confirm(tr('In der Signatur stehen noch Angaben in eckigen Klammern, etwa [number]. Trotzdem starten?'))) return;
    try { await actions.save('kampagnen', { id: k.id, status: neu }); } catch { /* Meldung kommt über fail */ }
  }
  // Auf Handversand zurück: der Zeitplan sendet nichts mehr, „Mails abarbeiten“ ist wieder da
  async function vonHand() {
    if (!confirm(tr('Der Zeitplan sendet für „{name}“ dann nichts mehr. Du schickst die Mails wieder selbst über „Mails abarbeiten“. Umstellen?', { name: k.name }))) return;
    try { await actions.save('kampagnen', { id: k.id, automatisch: false }); } catch { /* Meldung kommt über fail */ }
  }
  const auto = !!k.automatisch;
  const autoLaeuft = auto && k.status === 'aktiv';
  async function loeschen() {
    if (!confirm(tr('Kampagne „{name}“ mit allen Mails und Kontakten der Kampagne löschen? Kontakte im CRM bleiben.', { name: k.name }))) return;
    try { await actions.remove('kampagnen', k.id); go('#/kampagnen', true); } catch { /* Meldung kommt über fail */ }
  }

  return html`<div class="page detail kampagne-page">
    <a class="back" href="#/kampagnen"><${Icon} n="back" />${tr('Kampagnen')}</a>
    <div class="kampagne-kopf">
      <h1>${k.name}</h1>
      <span class=${'badge kampagne-' + k.status}>${KAMPAGNE_STATUS[k.status]}</span>
      ${auto && k.status !== 'beendet' && html`<span class=${'badge ' + (autoLaeuft ? 'kk-laeuft' : 'kk-grau')}>${autoLaeuft ? tr('sendet automatisch') : tr('automatisch')}</span>`}
      <div class="kampagne-knoepfe">
        ${k.status !== 'beendet' && !autoLaeuft && html`<button class="btn primary sm" onClick=${() => setStartOffen(true)}>
          <${Icon} n="send" />${auto && k.status === 'pausiert' ? tr('Fortsetzen') : tr('Jetzt starten')}</button>`}
        ${!auto && k.status !== 'aktiv' && k.status !== 'beendet' && html`<button class="btn sm ghost" onClick=${() => status('aktiv')}>
          ${k.status === 'pausiert' ? tr('Von Hand fortsetzen') : tr('Von Hand senden')}</button>`}
        ${k.status === 'aktiv' && html`<button class="btn sm" onClick=${() => status('pausiert')}>${tr('Pausieren')}</button>`}
        ${auto && k.status === 'pausiert' && html`<button class="btn sm ghost" onClick=${vonHand}>${tr('Von Hand senden')}</button>`}
        ${k.status !== 'beendet' && k.status !== 'entwurf' && html`<button class="btn sm ghost" onClick=${() => status('beendet')}>${tr('Beenden')}</button>`}
        ${k.status === 'beendet' && html`<button class="btn sm" onClick=${() => status('pausiert')}>${tr('Wieder öffnen')}</button>`}
        ${gesendetGesamt === 0 && html`<button class="btn sm ghost danger" onClick=${loeschen}><${Icon} n="trash" />${tr('Löschen')}</button>`}
      </div>
    </div>
    <div class="sales-kpis">
      <div class="kpi"><span class="kpi-label">${tr('Kontakte')}</span><b class="kpi-num">${st.kontakte.length}</b>
        <span class="kpi-sub">${st.neu.length} ${tr('warten auf die erste Mail')}</span></div>
      <div class="kpi"><span class="kpi-label">${tr('Angeschrieben')}</span><b class="kpi-num">${angeschrieben}</b>
        <span class="kpi-sub">${gesendetGesamt === 1 ? tr('1 Mail') : tr('{gesendetGesamt} Mails', { gesendetGesamt })} ${tr('gesendet')}</span></div>
      <div class="kpi"><span class="kpi-label"><span class="kpi-dot gewonnen"></span>${tr('Antworten')}</span><b class="kpi-num">${antworten}</b>
        <span class="kpi-sub">${quote === null ? tr('noch niemand angeschrieben') : tr('{quote}% der Angeschriebenen', { quote })}</span></div>
      <div class="kpi"><span class="kpi-label"><span class="kpi-dot verloren"></span>${tr('Rückläufer und gesperrt')}</span><b class="kpi-num">${probleme}</b>
        <span class="kpi-sub">${angeschrieben ? tr('{0}% Rückläufer, gut sind unter 2%', { 0: Math.round((100 * st.kontakte.filter((kk) => kk.status === 'ruecklaeufer').length) / angeschrieben) }) : tr('Adressen vorher prüfen')}</span></div>
    </div>
    <div class="kampagne-grid">
      <div>
        ${auto ? html`<${VersandHeute} k=${k} plan=${plan} />` : html`<section class="tile kampagne-heute">
          <h2>${tr('Heute dran')} <span class="count">${st.dran.length}</span></h2>
          ${k.status !== 'aktiv' ? html`<p class="muted small">${k.status === 'entwurf' ? tr('Die Kampagne läuft noch nicht. Mit „Jetzt starten“ sendet das CRM die Mails selbst, mit „Von Hand senden“ schickst du jede einzeln ab.')
              : k.status === 'pausiert' ? tr('Die Kampagne ist pausiert.') : tr('Die Kampagne ist beendet.')}</p>`
          : st.fehlt.length ? html`<p class="warnung">${tr('Noch nicht startklar:')} ${st.fehlt.join(', ')}.</p>`
          : st.dran.length ? html`<p class="muted small">${dranText(st)} ${tr('Heute schon gesendet:')} ${st.heuteGesendet} ${tr('von')} ${k.tageslimit}.</p>
              <button class="btn primary" onClick=${() => setMailOffen(true)}><${Icon} n="send" />${tr('Mails abarbeiten')}</button>`
          : html`<p class="muted small">${st.frei === 0 ? tr('Die Tagesgrenze von {tageslimit} Mails ist für heute erreicht.', { tageslimit: k.tageslimit })
              : st.neu.length || st.kontakte.some((kk) => kk.status === 'laeuft') ? tr('Für heute ist alles erledigt.')
              : tr('Noch keine Kontakte, die auf eine Mail warten.')}</p>`}
        </section>`}
        ${k.status !== 'beendet' && st.kontakte.length > 0 && html`<${AlsNaechstes} k=${k} plan=${plan} />`}
        <${KampagneKontakte} k=${k} st=${st} onHinzu=${() => setHinzu(true)} />
      </div>
      <div>
        <${KampagneSchritte} k=${k} st=${st} />
        <${KampagneEinstellungen} k=${k} />
      </div>
    </div>
    ${mailOffen && html`<${KampagneMailSheet} k=${k} st=${st} onClose=${() => { setMailOffen(false); actions.kampagneNeuLaden(k.id).catch(() => {}); }} />`}
    ${hinzu && html`<${KontakteHinzuSheet} k=${k} st=${st} stand=${stand} onClose=${() => setHinzu(false)} />`}
    ${startOffen && html`<${StartSheet} k=${k} st=${st} plan=${plan} onClose=${() => setStartOffen(false)} />`}
  </div>`;
}

// Ein Takt des Zeitplans in der Demo (online macht das google-abgleich/kampagnen)
let demoTaktLaeuft = false;
async function demoVersandTakt({ data, idx, actions }) {
  if (!DEMO || !data || !idx || demoTaktLaeuft) return 0;
  demoTaktLaeuft = true;
  let n = 0;
  try {
    const gruppen = new Map();
    for (const k of data.kampagnen || []) {
      if (!k.automatisch || k.status !== 'aktiv' || !k.absender) continue;
      const key = `${k.owner}|${k.absender}`;
      if (!gruppen.has(key)) gruppen.set(key, k);
    }
    for (const k of gruppen.values()) {
      const plan = kampagnenPlan(data, idx, k, { tage: 1, demo: true });
      const tag = plan.tage[0];
      const e = tag?.heute && tag.eintraege[0];
      if (!e) continue;
      if (e.problem) {
        await actions.kkAendern(e.kk, { status: 'gestoppt', naechster_am: null });
        await actions.save('kampagnen', { id: e.k.id, letzter_fehler: `${e.kk.email} angehalten: ${e.problem}`, letzter_fehler_am: new Date().toISOString() });
        continue;
      }
      const schritte = (data.kampagne_schritte || []).filter((s) => s.kampagne_id === e.k.id);
      const mail = kampagneMail(e.k, schritte, e.kk, idx);
      const res = await db.mailSend({ von: e.k.absender, an: e.kk.email, betreff: mail.betreff, text: mail.text, signatur: false, verfolgen: false,
        antwort_auf: e.kk.schritt > 0 ? e.kk.letzte_gmail_id || null : null });
      await db.rpc('kampagne_gesendet', { p_kontakt: e.kk.id, p_gmail_id: res?.gmail_id || null, p_thread_id: res?.thread_id || null, p_auto: true });
      await actions.kampagneNeuLaden(e.k.id);
      n += 1;
    }
  } finally { demoTaktLaeuft = false; }
  return n;
}

// Kachel „Versand heute“ bei automatischen Kampagnen
function VersandHeute({ k, plan }) {
  const jetzt = dublin();
  const heute = plan.tage.find((t) => t.heute);
  const gesendet = plan.heuteLog.length;
  const geplant = heute ? heute.eintraege.filter((e) => e.k.id === k.id && !e.problem).length : 0;
  const ziel = Math.min(k.tageslimit, gesendet + geplant);
  const werktag = istWerktag(jetzt.tag);
  const fenster = tr('Gesendet wird werktags zwischen {von} und {bis} Uhr irischer Zeit, nicht an irischen Feiertagen.', { von: uhrDublin(KK_AUTO.von), bis: uhrDublin(KK_AUTO.bis) });
  let lage;
  if (k.status === 'pausiert') lage = tr('Die Kampagne ist pausiert. Mit „Fortsetzen“ oben sendet der Zeitplan weiter.');
  else if (k.status !== 'aktiv') lage = tr('Die Kampagne ist beendet.');
  else if (DEMO) lage = tr('In der Demo geht alle 20 Sekunden eine Mail raus, ohne Zeitfenster und ohne Mindestabstand. Verschickt wird dabei nichts.');
  else if (!werktag) lage = tr('Heute ist in Irland kein Werktag. Weiter geht es am {0}.', { 0: tagText(naechsterWerktag(jetzt.tag)) });
  else if (jetzt.minute < KK_AUTO.von) lage = tr('Der Versand beginnt heute um {0} Uhr irischer Zeit.', { 0: uhrDublin(KK_AUTO.von) });
  else if (jetzt.minute >= KK_AUTO.bis) lage = tr('Für heute ist der Versand vorbei.');
  else if (gesendet >= ziel) lage = ziel ? tr('Für heute ist alles raus.') : tr('Heute ist nichts mehr dran.');
  else lage = tr('Der Zeitplan sendet gerade, mit unregelmäßigen Abständen von mindestens {0} Minuten.', { 0: KK_AUTO.abstandMin });
  return html`<section class="tile kampagne-heute versand-heute">
    <h2>${tr('Versand heute')}</h2>
    <div class="versand-zahl"><b>${gesendet}</b> ${tr('von')} ${k.tageslimit} <span class="muted">${tr('Mails gesendet')}</span></div>
    <div class="versand-balken" role="img" aria-label=${tr('{0} von {1} gesendet', { 0: gesendet, 1: k.tageslimit })}>
      <span style=${`width:${Math.min(100, Math.round((100 * gesendet) / Math.max(1, k.tageslimit)))}%`}></span></div>
    <p class="small">${lage}</p>
    ${k.pausiert_grund && k.status === 'pausiert' && html`<p class="warnung">${tr('Angehalten:')} ${k.pausiert_grund}</p>`}
    ${k.letzter_fehler && html`<p class="warnung">${tr('Zuletzt:')} ${k.letzter_fehler}${k.letzter_fehler_am ? ` (${fullDate(k.letzter_fehler_am)})` : ''}</p>`}
    <p class="muted small">${fenster}
      ${plan.letzteMail && ` ${tr('Letzte Mail aus {box}: {0}.', { box: k.absender, 0: fullDate(plan.letzteMail) })}`}
      ${plan.tage[0] && plan.tage[0].grenzePostfach < KK_AUTO.postfachMax && ` ${tr('Das Postfach fährt noch hoch, in der ersten Woche gehen höchstens {0} Mails am Tag raus, über alle Kampagnen zusammen.', { 0: KK_AUTO.rampeGrenze })}`}</p>
    ${k.gestartet_am && html`<p class="muted small">${tr('Gestartet von {wer} am {wann}.', { wer: k.gestartet_von, wann: fullDate(k.gestartet_am) })}</p>`}
  </section>`;
}

function tagText(tag) {
  const heute = dublin().tag;
  if (tag === heute) return tr('heute');
  if (tag === isoPlus(heute, 1)) return tr('morgen');
  return new Date(`${tag}T12:00:00`).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
}
const schrittText = (nr) => (nr === 1 ? tr('Erste Mail') : tr('Folge-Mail {0}', { 0: nr - 1 }));

// Kachel „Als Nächstes“: die nächsten Werktage mit Empfänger, Firma und Schritt
function AlsNaechstes({ k, plan }) {
  const { idx } = useApp();
  const [offen, setOffen] = useState(() => new Set([0]));
  const auto = k.automatisch && k.status === 'aktiv';
  const umschalten = (i) => setOffen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  return html`<section class="tile als-naechstes">
    <h2>${auto ? tr('Als Nächstes') : k.automatisch && k.status === 'pausiert' ? tr('Als Nächstes, wenn du fortsetzt') : tr('Als Nächstes, wenn du jetzt startest')}</h2>
    ${!k.absender ? html`<p class="muted small">${tr('Erst mit Absender lässt sich der Plan berechnen.')}</p>` : html`
      ${plan.tage.map((t, i) => {
        const eigene = t.eintraege.filter((e) => e.k.id === k.id);
        const andere = t.eintraege.filter((e) => e.k.id !== k.id && !e.problem).length;
        const mails = eigene.filter((e) => !e.problem).length;
        const angehalten = eigene.length - mails;
        const kopf = tagText(t.tag);
        return html`<div key=${t.tag} class="plan-tag">
          <button type="button" class="plan-kopf" aria-expanded=${offen.has(i)} onClick=${() => umschalten(i)}>
            <b>${kopf.charAt(0).toUpperCase() + kopf.slice(1)}</b>
            <span class="muted small">${mails === 1 ? tr('1 Mail') : tr('{n} Mails', { n: mails })}${t.heute && plan.heuteLog.length ? ` ${tr('und {0} schon gesendet', { 0: plan.heuteLog.length })}` : ''}${angehalten ? ` · ${tr('{0} wird angehalten', { 0: angehalten })}` : ''}${andere ? ` · ${tr('{0} aus anderen Kampagnen desselben Postfachs', { 0: andere })}` : ''}</span>
          </button>
          ${offen.has(i) && html`<div class="plan-liste">
            ${eigene.map((e) => {
              const p = idx.person.get(e.kk.person_id);
              const org = idx.org.get(e.kk.org_id ?? p?.org_id);
              return html`<div key=${e.kk.id} class=${'plan-zeile' + (e.problem ? ' problem' : '')}>
                <span class="plan-wer">${p ? html`<a href=${`#/kontakt/${p.id}`}>${p.name}</a>` : e.kk.email}
                  <span class="muted small">${[org?.name, p ? e.kk.email : ''].filter(Boolean).join(' · ')}</span></span>
                <span class=${'badge ' + (e.problem ? 'kk-fehler' : e.schritt === 1 ? 'kk-wartet' : 'kk-laeuft')}>${e.problem ? tr('wird angehalten') : schrittText(e.schritt)}</span>
                ${e.problem && html`<span class="warnung plan-grund">${e.problem}</span>`}
              </div>`;
            })}
            ${eigene.length === 0 && html`<p class="muted small">${tr('An diesem Tag geht aus dieser Kampagne nichts raus.')}</p>`}
          </div>`}
        </div>`;
      })}
      ${plan.letzterTag && html`<p class="muted small">${tr('Bei gleichbleibenden Grenzen geht die letzte Mail dieser Kampagne voraussichtlich am {0} raus. Antworten verkürzen das.', { 0: tagText(plan.letzterTag) })}</p>`}
      ${plan.deutschland.length > 0 && html`<p class="warnung">${plan.deutschland.length === 1 ? tr('1 Kontakt bekommt keine automatische Mail, weil er vermutlich in Deutschland sitzt (.de-Adresse oder deutsche Anschrift).')
        : tr('{n} Kontakte bekommen keine automatische Mail, weil sie vermutlich in Deutschland sitzen (.de-Adresse oder deutsche Anschrift).', { n: plan.deutschland.length })}</p>`}
      <p class="muted small">${tr('Folge-Mails gehen vor neuen ersten Mails. Neue kommen in der Reihenfolge, in der sie in die Kampagne kamen. Antwortet jemand, fällt er aus dem Plan.')}</p>`}
  </section>`;
}

// „Jetzt starten“ und „Fortsetzen“: zeigt vorher, was passiert. Die Datenbank prüft alles noch einmal
// (kampagne_jetzt_starten in 43_kampagnen_automatik.sql) und lässt das nur mit zweitem Faktor in der App zu.
function StartSheet({ k, st, plan, onClose }) {
  const { actions, idx } = useApp();
  const [land, setLand] = useState(k.land || '');
  const [busy, setBusy] = useState(false);
  const erster = plan.tage.find((t) => t.eintraege.some((e) => e.k.id === k.id && !e.problem));
  const s1 = st.schritte.find((s) => s.nr === 1);
  const eckig = KK_ECKIG.test(k.signatur || '') || st.schritte.some((s) => KK_ECKIG.test(`${s.betreff}\n${s.text}`));
  const sperrDE = land === 'deutschland' && !k.deutschland_ok;
  const fehlt = [...st.fehlt, !land && tr('Land der Empfänger fehlt'), eckig && tr('Angaben in eckigen Klammern')].filter(Boolean);
  const offen = st.kontakte.filter((kk) => KK_OFFEN.includes(kk.status)).length;
  const fortsetzen = k.automatisch && k.status === 'pausiert';
  async function starten() {
    if (busy || fehlt.length || sperrDE) return;
    setBusy(true);
    try {
      if (land !== (k.land || '')) await actions.save('kampagnen', { id: k.id, land });
      const neu = await db.rpc('kampagne_jetzt_starten', { p_kampagne: k.id });
      actions.kampagneSetzen(Array.isArray(neu) ? neu[0] : neu);
      actions.notify(tr('„{name}“ sendet jetzt automatisch.', { name: k.name }));
      onClose();
    } catch (e) { actions.fail(e); setBusy(false); }
  }
  return html`<${Sheet} title=${fortsetzen ? tr('Automatischen Versand fortsetzen') : tr('Jetzt starten')} onClose=${onClose}
      action=${html`<button type="button" class="btn primary sm" disabled=${busy || fehlt.length > 0 || sperrDE} onClick=${starten}>
        <${Icon} n="send" />${busy ? tr('Startet …') : fortsetzen ? tr('Fortsetzen') : tr('Jetzt starten')}</button>`}>
    <p>${tr('Ab dann schickt das CRM die Mails dieser Kampagne selbst. Du musst nichts mehr anklicken. Mit „Pausieren“ hältst du es jederzeit an.')}</p>
    <label class="field"><span>${tr('Empfänger sitzen in')}</span>
      <select value=${land} onChange=${(e) => setLand(e.target.value)}>
        <option value="">${tr('Bitte wählen')}</option>
        ${Object.entries(KK_LAND).map(([v, l]) => html`<option key=${v} value=${v}>${l}</option>`)}
      </select></label>
    ${sperrDE && html`<p class="warnung">${tr('Werbemails an Firmen in Deutschland brauchen nach § 7 UWG eine vorherige Einwilligung. Der automatische Versand bleibt für diese Kampagne gesperrt.')}</p>`}
    <dl class="start-fakten">
      <dt>${tr('Absender')}</dt><dd>${k.absender || tr('fehlt')}</dd>
      <dt>${tr('Mails am Tag')}</dt><dd>${tr('höchstens {0}', { 0: k.tageslimit })}${plan.tage[0]?.grenzePostfach < KK_AUTO.postfachMax ? `, ${tr('in der ersten Woche höchstens {0} je Postfach', { 0: KK_AUTO.rampeGrenze })}` : ''}</dd>
      <dt>${tr('Zeitfenster')}</dt><dd>${tr('werktags {von} bis {bis} Uhr irischer Zeit', { von: uhrDublin(KK_AUTO.von), bis: uhrDublin(KK_AUTO.bis) })}</dd>
      <dt>${tr('Kontakte offen')}</dt><dd>${offen}</dd>
      <dt>${tr('Schritte')}</dt><dd>${st.schritte.map((s) => (s.nr === 1 ? tr('erste Mail') : tr('nach {0} Werktagen', { 0: s.abstand_tage }))).join(', ')}</dd>
      <dt>${tr('Nächste Mail')}</dt><dd>${erster ? tagText(erster.tag) : tr('noch nicht absehbar')}</dd>
    </dl>
    ${fehlt.length > 0 && html`<p class="warnung">${tr('Noch nicht startklar:')} ${fehlt.join(', ')}.</p>`}
    ${plan.deutschland.length > 0 && land !== 'deutschland' && html`<p class="warnung">${tr('{n} Kontakte mit .de-Adresse oder deutscher Anschrift werden übersprungen.', { n: plan.deutschland.length })}</p>`}
    ${erster && html`<p class="small"><b>${tr('Die nächsten Empfänger')}</b></p>
      <ul class="start-liste">${erster.eintraege.filter((e) => e.k.id === k.id).slice(0, 8).map((e) => html`<li key=${e.kk.id}>
        ${idx.person.get(e.kk.person_id)?.name || e.kk.email}, ${e.problem ? html`<span class="warnung">${tr('wird angehalten')}: ${e.problem}</span>` : schrittText(e.schritt)}</li>`)}</ul>`}
    ${s1 && html`<p class="muted small">${tr('Ohne Zählpixel und ohne umgeleitete Links. Folge-Mails gehen im selben Verlauf. Antwort, Abwesenheitsnotiz, Rückläufer und Sperrliste stoppen den Kontakt. Bei mehr als {0}% Rückläufern oder drei Sendefehlern hintereinander pausiert die Kampagne selbst.', { 0: Math.round(KK_AUTO.rueckQuote * 100) })}</p>`}
  <//>`;
}

function KampagneEinstellungen({ k }) {
  const { actions } = useApp();
  const absender = useAbsender();
  const [name, setName] = useState(k.name);
  const [limit, setLimit] = useState(String(k.tageslimit));
  const [signatur, setSignatur] = useState(k.signatur || '');
  const speichern = (feld, wert) => {
    if (String(k[feld] ?? '') === String(wert)) return;
    actions.save('kampagnen', { id: k.id, [feld]: wert }).catch(() => {});
  };
  const boxen = absender || [];
  return html`<section class="tile">
    <h2>${tr('Einstellungen')}</h2>
    <div class="form">
      <label class="field"><span>${tr('Name')}</span><input value=${name} maxlength="120" onInput=${(e) => setName(e.target.value)}
        onBlur=${() => name.trim() && speichern('name', name.trim())} /></label>
      <label class="field"><span>${tr('Senden von')}</span>
        <select value=${k.absender || ''} onChange=${(e) => speichern('absender', e.target.value || null)}>
          <option value="">${tr('Bitte wählen')}</option>
          ${k.absender && !boxen.some((b) => b.address === k.absender) && html`<option value=${k.absender}>${k.absender}</option>`}
          ${boxen.map((b) => html`<option key=${b.address} value=${b.address}>${b.address}</option>`)}
        </select></label>
      ${absender && !boxen.length && html`<p class="muted small">${tr('Noch darf kein Postfach senden. Das schaltest du in den Einstellungen bei einem Postfach frei.')}</p>`}
      <label class="field"><span>${tr('Empfänger sitzen in')}</span>
        <select value=${k.land || ''} disabled=${k.automatisch && k.status === 'aktiv'} onChange=${(e) => speichern('land', e.target.value || null)}>
          <option value="">${tr('Bitte wählen')}</option>
          ${Object.entries(KK_LAND).map(([v, l]) => html`<option key=${v} value=${v}>${l}</option>`)}
        </select></label>
      ${k.land === 'deutschland' && html`<p class="warnung">${tr('Werbemails an Firmen in Deutschland brauchen nach § 7 UWG eine vorherige Einwilligung. Automatisch sendet diese Kampagne deshalb nicht.')}</p>`}
      <p class="muted small">${tr('Für Kaltakquise am besten ein eigenes Postfach auf einer eigenen Domain, nicht das Hauptpostfach.')}</p>
      <label class="field"><span>${tr('Höchstens Mails am Tag')}</span><input type="number" min="1" max="100" value=${limit}
        onInput=${(e) => setLimit(e.target.value)}
        onBlur=${() => { const n = Math.min(100, Math.max(1, Math.round(Number(limit) || 20))); setLimit(String(n)); speichern('tageslimit', n); }} /></label>
      <p class="muted small">${tr('Ein neues Postfach fängt mit 5 bis 10 am Tag an und steigt über drei bis vier Wochen auf 20 bis 25.')}</p>
      <label class="field"><span>${tr('Signatur und Pflichtangaben')}</span>
        <textarea rows="9" value=${signatur} onInput=${(e) => setSignatur(e.target.value)} onBlur=${() => speichern('signatur', signatur)}></textarea></label>
      <p class="muted small">${tr('Steht unter jeder Mail der Kampagne, die Gmail-Signatur bleibt bei Kampagnen weg. Dazu gehören Firmenname, Registernummer, Sitz, woher die Adresse stammt, ein Link zur Datenschutzerklärung und wie man sich abmeldet.')}
        ${KK_ECKIG.test(signatur) && html` <span class="warnung">${tr('Es stehen noch Angaben in eckigen Klammern darin.')}</span>`}</p>
    </div>
  </section>`;
}

function KampagneSchritte({ k, st }) {
  const { actions, me, idx } = useApp();
  const schritte = st.schritte;
  const letzter = schritte.at(-1);
  const erreicht = (nr) => st.kontakte.some((kk) => kk.schritt >= nr);
  async function neu() {
    const nr = (letzter?.nr || 0) + 1;
    try {
      await actions.save('kampagne_schritte', { owner: me, kampagne_id: k.id, nr, abstand_tage: nr === 2 ? 4 : 7, betreff: '', text: '' });
    } catch { /* Meldung kommt über fail */ }
  }
  const muster = st.kontakte.find((kk) => kk.status === 'wartet') || st.kontakte[0];
  return html`<section class="tile">
    <h2>${tr('Mails')} <span class="count">${schritte.length}</span></h2>
    <p class="muted small">${tr('Platzhalter: {{vorname}}, {{nachname}}, {{firma}} und {{satz}} für den persönlichen Satz je Kontakt. Mit {{vorname|there}} steht „there“ da, wenn kein Vorname bekannt ist. Folge-Mails gehen als Antwort im selben Verlauf, ihr Betreff ist der der ersten Mail.')}</p>
    ${schritte.map((s) => html`<${SchrittEditor} key=${s.id} s=${s} gesperrt=${erreicht(s.nr)} />`)}
    <div class="form-actions">
      ${schritte.length < 10 && html`<button type="button" class="btn sm" onClick=${neu}><${Icon} n="plus" />${tr('Folge-Mail')}</button>`}
      ${letzter && letzter.nr > 1 && !erreicht(letzter.nr) && html`<button type="button" class="btn sm ghost"
        onClick=${() => actions.drop('kampagne_schritte', letzter.id).catch(() => {})}>${tr('Letzte Folge-Mail entfernen')}</button>`}
    </div>
    ${muster && html`<${KampagneVorschau} k=${k} st=${st} kk=${muster} name=${kkName(muster, idx)} />`}
  </section>`;
}

function SchrittEditor({ s, gesperrt }) {
  const { actions } = useApp();
  const [betreff, setBetreff] = useState(s.betreff);
  const [text, setText] = useState(s.text);
  const [abstand, setAbstand] = useState(String(s.abstand_tage));
  const speichern = (feld, wert) => {
    if (String(s[feld]) === String(wert)) return;
    actions.save('kampagne_schritte', { id: s.id, [feld]: wert }).catch(() => {});
  };
  return html`<div class="schritt">
    <div class="schritt-kopf">
      <b>${s.nr === 1 ? tr('Erste Mail') : tr('Folge-Mail {0}', { 0: s.nr - 1 })}</b>
      ${s.nr > 1 && html`<label class="schritt-abstand">${tr('nach')} <input type="number" min="1" max="60" value=${abstand}
        onInput=${(e) => setAbstand(e.target.value)}
        onBlur=${() => { const n = Math.min(60, Math.max(1, Math.round(Number(abstand) || 3))); setAbstand(String(n)); speichern('abstand_tage', n); }} />
        ${tr('Werktagen ohne Antwort')}</label>`}
      ${gesperrt && html`<span class="muted small">${tr('schon an Kontakte gesendet')}</span>`}
    </div>
    ${s.nr === 1 && html`<label class="field"><span>${tr('Betreff')}</span><input value=${betreff} maxlength="300"
      onInput=${(e) => setBetreff(e.target.value)} onBlur=${() => speichern('betreff', betreff)} /></label>`}
    <label class="field"><span>${tr('Text')}</span><textarea rows=${s.nr === 1 ? 9 : 5} value=${text}
      placeholder=${s.nr === 1 ? tr('Hi {{vorname|there}},\n\n{{satz}}\n\n…') : tr('Kurze Nachfrage zur Mail von letzter Woche …')}
      onInput=${(e) => setText(e.target.value)} onBlur=${() => speichern('text', text)}></textarea></label>
  </div>`;
}

function KampagneVorschau({ k, st, kk, name }) {
  const { idx } = useApp();
  const [nr, setNr] = useState(1);
  const s = st.schritte.find((x) => x.nr === nr) ? nr : 1;
  const m = kampagneMail(k, st.schritte, { ...kk, schritt: s - 1 }, idx);
  if (!m) return null;
  return html`<details class="kampagne-vorschau">
    <summary>${tr('Vorschau für')} ${name}</summary>
    ${st.schritte.length > 1 && html`<div class="seg small">${st.schritte.map((x) => html`<button type="button" key=${x.id}
      class=${'seg-btn' + (x.nr === s ? ' on' : '')} onClick=${() => setNr(x.nr)}>${x.nr === 1 ? tr('Erste') : tr('Folge {0}', { 0: x.nr - 1 })}</button>`)}</div>`}
    <p class="small"><b>${m.betreff || tr('(ohne Betreff)')}</b></p>
    <div class="mail-text quote"><${LinkText} text=${m.text} /></div>
    ${m.hinweise.map((h) => html`<p class="warnung" key=${h}>${h}</p>`)}
  </details>`;
}

const KK_FILTER = [
  ['dran', tr('Heute dran'), (kk, st) => st.dran.includes(kk)],
  ['offen', tr('Offen'), (kk) => ['wartet', 'laeuft', 'abwesend'].includes(kk.status)],
  ['antwort', tr('Antworten'), (kk) => ['beantwortet', 'firma'].includes(kk.status)],
  ['ende', tr('Beendet'), (kk) => ['fertig', 'gestoppt', 'ruecklaeufer', 'gesperrt'].includes(kk.status)],
  ['alle', tr('Alle'), () => true],
];

function KampagneKontakte({ k, st, onHinzu }) {
  const { idx } = useApp();
  const [filter, setFilter] = useStored('crm-kampagne-filter', 'offen');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(60);
  const [antworten, setAntworten] = useState(new Map());
  // Antworten mit Vorschau holen (nur die, die man sieht)
  const ids = st.kontakte.map((kk) => kk.antwort_email_id).filter(Boolean);
  useEffect(() => {
    const fehlen = ids.filter((x) => !antworten.has(x));
    if (!fehlen.length) return;
    db.listIn('emails', 'id', fehlen, 'id,from_email,from_name,subject,snippet,body,sent_at')
      .then((rows) => setAntworten((m) => new Map([...m, ...rows.map((r) => [r.id, r])]))).catch(() => {});
  }, [ids.join(',')]);
  const pruef = KK_FILTER.find((f) => f[0] === filter) || KK_FILTER[1];
  const zahl = (f) => st.kontakte.filter((kk) => f[2](kk, st)).length;
  const liste = st.kontakte.filter((kk) => pruef[2](kk, st)
    && matches(q, kk.email, kkName(kk, idx), idx.org.get(kk.org_id)?.name || ''))
    .sort((a, b) => ts(b.antwort_am || b.gesendet_am || b.created_at) - ts(a.antwort_am || a.gesendet_am || a.created_at));
  return html`<section class="tile">
    <h2>${tr('Kontakte')} <span class="count">${st.kontakte.length}</span>
      <button type="button" class="btn sm kopf-knopf" onClick=${onHinzu}><${Icon} n="plus" />${tr('Hinzufügen')}</button></h2>
    <div class="seg small wrap kk-filter">${KK_FILTER.map((f) => html`<button type="button" key=${f[0]}
      class=${'seg-btn' + (f[0] === pruef[0] ? ' on' : '')} onClick=${() => setFilter(f[0])}>${f[1]} ${zahl(f)}</button>`)}</div>
    ${st.kontakte.length > 10 && html`<${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Name, Firma oder Adresse')} />`}
    <div class="kk-liste">
      ${liste.slice(0, limit).map((kk) => html`<${KkZeile} key=${kk.id} kk=${kk} k=${k} st=${st} antwort=${antworten.get(kk.antwort_email_id)} />`)}
      ${liste.length > limit && html`<button type="button" class="btn ghost full" onClick=${() => setLimit(limit + 100)}>${tr('Weitere anzeigen')}</button>`}
      ${liste.length === 0 && html`<p class="muted small">${st.kontakte.length ? tr('Hier gerade niemand.') : tr('Noch keine Kontakte in dieser Kampagne.')}</p>`}
    </div>
  </section>`;
}

function KkZeile({ kk, k, st, antwort }) {
  const { idx, actions } = useApp();
  const [satz, setSatz] = useState(kk.satz || '');
  const p = idx.person.get(kk.person_id);
  const org = idx.org.get(kk.org_id);
  const [label, cls] = KK_STATUS[kk.status] || [kk.status, ''];
  const gesamt = st.schritte.length;
  const meta = [org?.name, kk.email,
    kk.schritt > 0 && tr('{schritt} von {gesamt} gesendet', { schritt: kk.schritt, gesamt }),
    kk.status === 'laeuft' && kk.naechster_am && tr('nächste {0}', { 0: dueInfo(kk.naechster_am)?.label || kk.naechster_am })].filter(Boolean).join(' · ');
  // Reservierung des Zeitplans, die nicht wieder frei wurde (43_kampagnen_automatik.sql): bleibt stehen, bis jemand nachsieht
  const haengt = kk.versand_ab && Date.now() - ts(kk.versand_ab) > 10 * 60e3;
  const setze = (fields, text) => actions.kkAendern(kk, fields, text);
  const snippet = antwort ? String(antwort.snippet || antwort.body || '').replace(/\s+/g, ' ').slice(0, 220) : '';
  const klingtNachAbmeldung = antwort && KK_ABMELDUNG.test(`${antwort.subject || ''} ${antwort.snippet || antwort.body || ''}`);
  const gesperrt = idx.sperrOf?.(kk.email);
  return html`<div class="kk-zeile">
    <div class="kk-haupt">
      <div class="row-title">${p ? html`<a href=${`#/kontakt/${p.id}`}>${p.name}</a>` : kk.email}</div>
      <div class="kk-meta">${meta}</div>
    </div>
    <div class="kk-aktionen">
      <span class=${'badge kk-' + (cls || 'wartet')}>${label}</span>
      ${kk.status === 'abwesend' && html`<button class="btn xs" onClick=${() => setze({ status: 'laeuft', naechster_am: todayStr() }, tr('läuft wieder'))}>${tr('Weiter senden')}</button>`}
      ${KK_OFFEN.includes(kk.status) || kk.status === 'abwesend' ? html`<button class="btn xs ghost" onClick=${() => setze({ status: 'gestoppt', naechster_am: null }, 'angehalten')}>${tr('Stoppen')}</button>`
      : kk.status === 'gestoppt' && html`<button class="btn xs ghost" onClick=${() => setze(kk.schritt === 0 ? { status: 'wartet' } : { status: 'laeuft', naechster_am: todayStr() }, tr('läuft wieder'))}>${tr('Fortsetzen')}</button>`}
      ${haengt && html`<button class="btn xs" title=${tr('Der Zeitplan hat diesen Kontakt um {0} reserviert und nicht wieder freigegeben. Erst im Postfach nachsehen, ob die Mail raus ist.', { 0: fullDate(kk.versand_ab) })}
        onClick=${() => { if (confirm(tr('Vorher im Postfach nachsehen, ob die Mail an {email} schon raus ist. Freigeben?', { email: kk.email }))) setze({ versand_ab: null }, tr('wieder frei')); }}>${tr('Freigeben')}</button>`}
      ${kk.status === 'wartet' && html`<button class="chip-x" title=${tr('Aus der Kampagne nehmen')} aria-label=${tr('{email} aus der Kampagne nehmen', { email: kk.email })}
        onClick=${() => actions.drop('kampagne_kontakte', kk.id).catch(() => {})}>×</button>`}
    </div>
    ${kk.status === 'wartet' && html`<input class="kk-satz" value=${satz} maxlength="500" placeholder=${tr('Persönlicher Satz für {{satz}}, etwa ein Ablauf, der dort heute von Hand läuft')}
      aria-label=${tr('Persönlicher Satz')} onInput=${(e) => setSatz(e.target.value)}
      onBlur=${() => { if (satz.trim() !== (kk.satz || '')) setze({ satz: satz.trim() }); }} />`}
    ${antwort && html`<div class="kk-antwort">
      <div class="muted small">${antwort.from_name || antwort.from_email} · ${fullDate(antwort.sent_at)}</div>
      <div>${snippet}</div>
      <div class="kk-antwort-knoepfe">
        <a class="btn xs" href=${`#/mail/neu?antwort=${antwort.id}`}><${Icon} n="reply" />${tr('Antworten')}</a>
        ${p && ['beantwortet', 'firma'].includes(kk.status) && html`<a class="btn xs ghost" href=${`#/karte/neu?kontakt=${p.id}`}><${Icon} n="plus" />${tr('Deal anlegen')}</a>`}
        ${!gesperrt && ['beantwortet', 'firma'].includes(kk.status) && html`<button class=${'btn xs' + (klingtNachAbmeldung ? '' : ' ghost')}
          onClick=${() => actions.sperren(kk.email, 'abmeldung').catch(() => {})}>${klingtNachAbmeldung ? tr('Klingt nach Abmeldung, sperren') : tr('Auf die Sperrliste')}</button>`}
      </div>
    </div>`}
  </div>`;
}

function KontakteHinzuSheet({ k, st, stand, onClose }) {
  const { persons, idx, actions, me, kampagnen } = useApp();
  const [q, setQ] = useState('');
  const [label, setLabel] = useState('');
  const [wahl, setWahl] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const labels = useMemo(() => countLabels(persons), [persons]);
  const inDieser = new Set(st.kontakte.map((kk) => kk.email));
  // Wer schon in einer anderen offenen Kampagne steckt, bekommt nicht zwei Serien gleichzeitig
  const woanders = new Map();
  for (const x of kampagnen) {
    if (x.id === k.id || x.status === 'beendet') continue;
    for (const kk of stand.get(x.id)?.kontakte || []) if (['wartet', 'laeuft', 'abwesend'].includes(kk.status)) woanders.set(kk.email, x.name);
  }
  const kandidaten = useMemo(() => persons.filter((p) => (p.emails || []).length
    && (!label || p.labels.includes(label))
    && matches(q, p.name, idx.org.get(p.org_id)?.name || '', p.emails)).sort(byName), [persons, q, label, idx]);
  const zustand = (p) => {
    const mail = p.emails[0].toLowerCase();
    if (inDieser.has(mail)) return tr('schon in dieser Kampagne');
    if (idx.sperrOf(mail)) return tr('auf der Sperrliste');
    if (woanders.has(mail)) return tr('läuft schon in „{0}“', { 0: woanders.get(mail) });
    return '';
  };
  const waehlbar = kandidaten.filter((p) => !zustand(p));
  const umschalten = (pid) => setWahl((w) => { const n = new Set(w); if (n.has(pid)) n.delete(pid); else n.add(pid); return n; });
  async function hinzufuegen() {
    const rows = persons.filter((p) => wahl.has(p.id) && !zustand(p))
      .map((p) => ({ owner: me, kampagne_id: k.id, person_id: p.id, org_id: p.org_id || null, email: p.emails[0].toLowerCase() }));
    if (!rows.length) return;
    setBusy(true);
    try {
      await actions.kkNeu(rows);
      actions.notify(tr('{0} in „{name}“ aufgenommen.', { 0: rows.length === 1 ? tr('1 Kontakt') : tr('{n} Kontakte', { n: rows.length }), name: k.name }));
      onClose();
    } catch { setBusy(false); }
  }
  return html`<${Sheet} title=${tr('Kontakte hinzufügen')} onClose=${onClose}
      action=${html`<button type="button" class="btn primary sm" disabled=${!wahl.size || busy} onClick=${hinzufuegen}>
        ${busy ? tr('Speichert …') : wahl.size ? tr('{size} hinzufügen', { size: wahl.size }) : tr('Hinzufügen')}</button>`}>
    <p class="muted small">${tr('Es zählt die erste Mailadresse am Kontakt. Sammeladressen wie info@ gehen auch, dann ohne Vorname.')}</p>
    <div class="toolbar wrap">
      <${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Name, Firma oder Adresse')} />
    </div>
    ${labels.length > 0 && html`<${LabelFilter} labels=${labels} value=${label} onChange=${setLabel} suggestN=${0} />`}
    <div class="form-actions">
      <button type="button" class="btn sm" disabled=${!waehlbar.length}
        onClick=${() => setWahl(new Set([...wahl, ...waehlbar.map((p) => p.id)]))}>${tr('Alle {n} auswählen', { n: waehlbar.length })}</button>
      ${wahl.size > 0 && html`<button type="button" class="btn sm ghost" onClick=${() => setWahl(new Set())}>${tr('Auswahl leeren')}</button>`}
    </div>
    <div class="kk-auswahl">
      ${kandidaten.slice(0, 300).map((p) => {
        const z = zustand(p);
        return html`<label key=${p.id} class=${'check-line kk-kandidat' + (z ? ' aus' : '')}>
          <input type="checkbox" disabled=${!!z} checked=${wahl.has(p.id)} onChange=${() => umschalten(p.id)} />
          <span class="kk-kandidat-text"><b>${p.name}</b><span class="muted small">${[idx.org.get(p.org_id)?.name, p.emails[0]].filter(Boolean).join(' · ')}</span>
            ${z && html`<span class="muted small">${z}</span>`}</span>
        </label>`;
      })}
      ${kandidaten.length > 300 && html`<p class="muted small">${tr('Die ersten 300 von')} ${kandidaten.length}${tr('. Grenze die Liste mit Suche oder Label ein.')}</p>`}
      ${kandidaten.length === 0 && html`<p class="muted small">${tr('Keine Kontakte mit Mailadresse gefunden.')}</p>`}
    </div>
  <//>`;
}

// Mails der Reihe nach: Text prüfen, bei Bedarf ändern, senden, nächste. Vor dem Senden wird der Stand frisch geholt,
// damit niemand eine Folge-Mail bekommt, der gerade geantwortet hat.
function KampagneMailSheet({ k, st, onClose }) {
  const { idx, actions, kampagne_kontakte } = useApp();
  const [reihe] = useState(() => st.dran.map((kk) => kk.id));
  const [pos, setPos] = useState(0);
  const [gesendet, setGesendet] = useState(0);
  const [busy, setBusy] = useState(false);
  const kk = kampagne_kontakte.find((x) => x.id === reihe[pos]);
  const mail = kk && kampagneMail(k, st.schritte, kk, idx);
  const [betreff, setBetreff] = useState('');
  const [text, setText] = useState('');
  useEffect(() => { setBetreff(mail?.betreff || ''); setText(mail?.text || ''); }, [reihe[pos]]);
  const weiter = () => setPos((x) => x + 1);
  const fertig = pos >= reihe.length;
  const name = kk ? kkName(kk, idx) : '';

  async function senden() {
    if (!kk || !mail || busy) return;
    if (!text.trim()) { actions.fail(new Error(tr('Der Text ist leer.'))); return; }
    if (KK_ECKIG.test(text) && !confirm(tr('Im Text stehen noch Angaben in eckigen Klammern. Trotzdem senden?'))) return;
    setBusy(true);
    try {
      const frisch = await db.get('kampagne_kontakte', kk.id);
      if (!KK_OFFEN.includes(frisch.status) || frisch.schritt !== kk.schritt || frisch.versand_ab) {
        actions.kkSetzen(frisch);
        actions.notify(tr('{name}: {1}. Diese Mail ging nicht raus.', { name, 1: KK_STATUS[frisch.status]?.[0] || frisch.status }));
        weiter();
        return;
      }
      const res = await db.mailSend({
        von: k.absender, an: kk.email, betreff, text, signatur: false, verfolgen: false,
        antwort_auf: kk.schritt > 0 ? kk.letzte_gmail_id || null : null,
      });
      const neu = await db.rpc('kampagne_gesendet', { p_kontakt: kk.id, p_gmail_id: res?.gmail_id || null, p_thread_id: res?.thread_id || null });
      if (neu) actions.kkSetzen(Array.isArray(neu) ? neu[0] : neu);
      setGesendet((n) => n + 1);
      weiter();
    } catch (e) { actions.fail(e); } finally { setBusy(false); }
  }

  return html`<${Sheet} title=${fertig ? tr('Fertig für heute') : tr('Mail {0} von {n}', { 0: pos + 1, n: reihe.length })} onClose=${onClose}
      action=${!fertig && html`<button type="button" class="btn primary sm" disabled=${busy || !mail} onClick=${senden}>
        <${Icon} n="send" />${busy ? tr('Sendet …') : tr('Senden')}</button>`}>
    ${fertig ? html`<p>${gesendet === 1 ? tr('1 Mail') : tr('{gesendet} Mails', { gesendet })} ${tr('gesendet. Sie stehen gleich im Postfach und bei den Kontakten.')}</p>
        <button class="btn" onClick=${onClose}>${tr('Schließen')}</button>`
    : !kk || !mail ? html`<p class="muted">${tr('Diese Mail lässt sich nicht vorbereiten.')}</p><button class="btn" onClick=${weiter}>${tr('Weiter')}</button>`
    : html`<form class="form" onSubmit=${(e) => e.preventDefault()}>
      <p class="muted small">${tr('{0} von {absender} an ', { 0: mail.schritt.nr === 1 ? tr('Erste Mail') : tr('Folge-Mail {0}, als Antwort im selben Verlauf,', { 0: mail.schritt.nr - 1 }), absender: k.absender })}<b>${name}</b>${name !== kk.email ? ` <${kk.email}>` : ''}${idx.org.get(kk.org_id) ? `, ${idx.org.get(kk.org_id).name}` : ''}</p>
      ${mail.hinweise.map((h) => html`<p class="warnung" key=${h}>${h}</p>`)}
      <label class="field"><span>${tr('Betreff')}</span><input value=${betreff} maxlength="500" onInput=${(e) => setBetreff(e.target.value)} /></label>
      <label class="field"><span>${tr('Text')}</span><textarea rows="14" value=${text} onInput=${(e) => setText(e.target.value)}></textarea></label>
      <p class="muted small">${tr('Ohne Öffnen- und Klick-Verfolgung und ohne Gmail-Signatur. Änderungen hier gelten nur für diese eine Mail.')}</p>
      <div class="form-actions">
        <button type="button" class="btn sm ghost" disabled=${busy} onClick=${weiter}>${tr('Überspringen')}</button>
      </div>
    </form>`}
  <//>`;
}

// ---------------------------------------------------------------------------
// Kontakte
// ---------------------------------------------------------------------------
function PersonsList() {
  const { persons, idx, isMobile, isLeser } = useApp();
  const [q, setQ] = useStored('crm-q-kontakte', '');
  const [stored, setLabel] = useStored('crm-l-kontakte', '');
  const [sort, setSort] = useStored('crm-s-kontakte', 'neu');
  const [limit, setLimit] = useState(100);
  const labels = useMemo(() => countLabels(persons), [persons]);
  const suggestN = useMemo(() => persons.filter((p) => suggestionsFor(p, idx).length).length, [persons, idx]);
  const label = stored === SUGGEST && !suggestN ? '' : stored;
  const list = useMemo(() => persons
    .filter((p) => (!label || (label === SUGGEST ? suggestionsFor(p, idx).length > 0 : p.labels.includes(label)))
      && matches(q, p.name, idx.org.get(p.org_id)?.name || '', p.emails, p.phones))
    .sort(sort === 'az' ? byName : byUpdatedDesc), [persons, q, label, sort, idx]);

  return html`<div class="page">
    <${PageHead} title=${tr('Kontakte')} count=${list.length}
      action=${!isLeser && html`<a class="btn" href="#/kontakte/visitenkarte"><${Icon} n="camera" />${tr('Visitenkarte')}</a>
        ${!isMobile && html`<a class="btn primary" href="#/kontakte/neu"><${Icon} n="plus" />${tr('Kontakt')}</a>`}`} />
    <div class="toolbar">
      <${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Name, Firma, E-Mail, Telefon')} />
      <${SortToggle} value=${sort} onChange=${setSort} />
    </div>
    ${labels.length > 0 && html`<${LabelFilter} labels=${labels} value=${label} onChange=${setLabel} suggestN=${suggestN} />`}
    <div class="list">
      ${list.slice(0, limit).map((p) => html`<${PersonRow} key=${p.id} person=${p} />`)}
      ${list.length > limit && html`<button class="btn ghost full" onClick=${() => setLimit(limit + 200)}>${tr('Weitere anzeigen')}</button>`}
      ${list.length === 0 && html`<p class="muted pad">${tr('Keine Kontakte gefunden.')}</p>`}
    </div>
    ${isMobile && !isLeser && html`<${Fab} href="#/kontakte/neu" label=${tr('Neuer Kontakt')} />`}
  </div>`;
}

function PersonRow({ person }) {
  const { idx } = useApp();
  const org = idx.org.get(person.org_id);
  const sub = [org?.name, person.phones[0] || person.emails[0]].filter(Boolean).join(' · ');
  const chips = [...person.labels.map((l) => [l, false]), ...suggestionsFor(person, idx).map((l) => [l, true])].slice(0, 2);
  // Telefon-Symbol rechts wählt direkt, die Zeile selbst öffnet den Kontakt
  return html`<div class="row-wrap"><a class="row" href=${`#/kontakt/${person.id}`}>
    <${Avatar} name=${person.name} />
    <div class="row-main"><div class="row-title">${person.name}</div>${sub && html`<div class="row-sub">${sub}</div>`}</div>
    ${chips.length > 0 && html`<div class="row-labels">${chips.map(([l, s]) => html`<span class=${'chip' + (s ? ' dashed' : '')}
      key=${l} title=${s ? tr('Vorschlag, noch nicht übernommen') : null}>${l}${s ? '?' : ''}</span>`)}</div>`}
  </a><${RowCall} phone=${person.phones[0]} name=${person.name} personId=${person.id} /></div>`;
}

function PersonPage({ person: p }) {
  const { idx, cards, actions, aktivitaeten, isLeser } = useApp();
  if (!p) return html`<${NotFound} what=${tr('Kontakt')} href="#/kontakte" />`;
  const org = idx.org.get(p.org_id);
  const pcards = cards.filter((c) => c.person_id === p.id);
  // Ankaufsprofil gibt es seit 08.11.2026 nicht mehr als Feld, die Angaben stehen als Notiz am Kontakt (31_ankaufsprofil_als_notiz.sql)
  // Ein Leser (48_leser.sql) sieht nur die Angaben und Kontaktknöpfe, ohne Bearbeiten, Labels, Notizen, Aktivitäten und Deals.
  const sug = isLeser ? [] : suggestionsFor(p, idx);
  // Übernehmen setzt nur dieses Label, ein leerer Vorschlag gilt als erledigt
  const takeLabel = (l) => actions.save('persons', { id: p.id, labels: [...p.labels, l], label_vorschlag: sug.filter((x) => x !== l) }).catch(() => {});
  const dropSuggestion = () => actions.save('persons', { id: p.id, label_vorschlag: [] }).catch(() => {});
  return html`<div class="page detail">
    <a class="back" href="#/kontakte"><${Icon} n="back" />${tr('Kontakte')}</a>
    <div class="detail-head">
      <${Avatar} name=${p.name} size="lg" />
      <div class="detail-title">
        <h1>${p.name}</h1>
        ${org && html`<a class="sub-link" href=${`#/firma/${org.id}`}>${org.name}</a>`}
        ${idx.ownsRow(p) && !isLeser ? html`<${InlineLabels} value=${p.labels}
          onChange=${(labels) => actions.save('persons', { id: p.id, labels }).catch(() => {})} />`
    : p.labels.length > 0 && html`<div class="chips">${p.labels.map((l) => html`<span class="chip" key=${l}>${l}</span>`)}</div>`}
        ${sug.length > 0 && html`<div class="chips suggest">
          <span class="suggest-hint">${tr('Vorschlag')}</span>
          ${sug.map((l) => html`<button key=${l} class="chip toggle dashed" title=${tr('Label übernehmen')} onClick=${() => takeLabel(l)}><${Icon} n="plus" />${l}</button>`)}
          <button class="chip-x" title=${tr('Vorschlag verwerfen')} aria-label=${tr('Vorschlag verwerfen')} onClick=${dropSuggestion}>×</button>
        </div>`}
      </div>
      <${ClaudeButton} prompt=${claudeAsk.person(p)} cls="btn" />
      ${!isLeser && html`<a class="btn" href=${`#/kontakt/${p.id}/bearbeiten`}>${tr('Bearbeiten')}</a>`}
    </div>
    <${ContactActions} phones=${p.phones} emails=${p.emails} personId=${p.id} />
    ${p.emails.length > 0 && !isLeser && html`<div class="contact-actions">
      <a class="btn" href=${`#/termin/neu?gast=${p.id}`}><${Icon} n="calendar" />${tr('Termin einladen')}</a>
    </div>`}
    ${isLeser ? html`<p class="meta">${tr('Angelegt')} ${fullDate(p.created_at)}</p>` : html`<div class="detail-grid">
      <div class="detail-side">
        <${AktivitaetenPanel} mitDeal neu=${{ person_id: p.id }}
          list=${aktivitaeten.filter((a) => a.person_id === p.id || (a.card_id && idx.card.get(a.card_id)?.person_id === p.id))} />
        <${CardsPanel} cards=${pcards} newHref=${`#/karte/neu?kontakt=${p.id}`} />
        <${EventsPanel} personIds=${[p.id]} />
        <${MeetingsPanel} ids=${idx.meetingsOf.get(p.id) || []} />
        <p class="meta">${tr('Angelegt')} ${fullDate(p.created_at)}</p>
      </div>
      <div class="detail-main">
        <${NotesPanel} filter=${{ person_id: p.id }} defaults=${{ person_id: p.id, org_id: p.org_id }} />
        <${EmailsPanel} personIds=${[p.id]} />
      </div>
    </div>`}
  </div>`;
}

const cleanList = (l) => l.map((x) => x.trim()).filter(Boolean);

// Löscht Notizen, die nur an diesem Kontakt oder dieser Firma hängen.
async function deleteLooseNotes(filter) {
  const notes = await db.list('notes', filter);
  for (const n of notes.filter((x) => !x.card_id && !(filter.person_id ? x.org_id : x.person_id))) {
    await db.remove('notes', n.id);
  }
}

// ---------------------------------------------------------------------------
// Visitenkarte: Foto auf dem Gerät lesen (Tesseract.js, lädt erst beim ersten Gebrauch, das Bild verlässt das
// Gerät nicht), Text auf die Felder verteilen, im Formular prüfen, dann Kontakt und bei Bedarf Firma anlegen.
// Statt eines Fotos geht auch eingefügter Text, z. B. am iPhone über „Text erkennen“ in der Kamera kopiert.
// ---------------------------------------------------------------------------
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
let tesseractLoad = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  tesseractLoad ||= new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = TESSERACT_URL;
    s.onload = () => ok(window.Tesseract);
    s.onerror = () => { tesseractLoad = null; bad(new Error(tr('Die Texterkennung ließ sich nicht laden. Ist das Gerät online?'))); };
    document.head.appendChild(s);
  });
  return tesseractLoad;
}

// Foto für die Erkennung: in voller Auflösung und unverändert, das liest Tesseract am besten.
// Tests mit Handyfotos: verkleinert auf 1800 Pixel mit mehr Kontrast 2 von 9 Zeilen richtig, in voller Auflösung 9 von 9.
// Über ein <img>, damit die Drehung aus dem Foto (EXIF) stimmt. Kleine Bilder werden hochgerechnet, große nur so weit
// verkleinert, wie das iPhone für ein Canvas erlaubt (gut 16 Mio. Pixel).
async function cardImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((ok, bad) => {
      img.onload = ok;
      img.onerror = () => bad(new Error(tr('Das Foto ließ sich nicht öffnen.')));
      img.src = url;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const scale = Math.min(Math.max(1, 2000 / Math.max(w, h)), Math.sqrt(16e6 / (w * h)));
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale);
    c.height = Math.round(h * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

const COMPANY_FORM_RE = /\b(GmbH|mbH|mbB|AG|SE|UG|KG|OHG|GbR|e\.\s?K\.|e\.\s?V\.|Ltd|Limited|Inc|LLC|B\.V\.|S\.A\.|Holding|Gruppe|Group|Kanzlei|Steuerberatung|Rechtsanw\w*|Consulting|Immobilien|Architekten|Hausverwaltung)\b| & /i;
const JOB_RE = /(geschäftsführ|inhaber|gründer|founder|\bceo\b|\bcfo\b|\bcto\b|\bcoo\b|director|direktor|leiter|leitung|head of|manager|berater|consultant|vertrieb|sales|partner|referent|assistent|assistant|projekt|account|makler|vorstand|prokurist|spezialist|specialist|engineer|ingenieur|architekt|officer|owner|president|team ?lead|marketing|einkauf|verkauf|associate|analyst|sachbearbeit|kundenbetreuer)/i;
const FREEMAIL = new Set(['gmail.com', 'googlemail.com', 'gmx.de', 'gmx.net', 'web.de', 't-online.de', 'outlook.com', 'outlook.de',
  'hotmail.com', 'hotmail.de', 'yahoo.com', 'yahoo.de', 'icloud.com', 'me.com', 'aol.com', 'posteo.de', 'freenet.de', 'mail.de',
  'proton.me', 'protonmail.com', 'live.com', 'live.de', 'msn.com', 'arcor.de', 'gmx.at', 'gmx.ch', 'mac.com', 'mailbox.org', 'eircom.net']);
const umlautPlain = (s) => norm(String(s).replace(/ä/gi, 'ae').replace(/ö/gi, 'oe').replace(/ü/gi, 'ue').replace(/ß/g, 'ss'));
const hostOf = (u) => String(u || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
// Anzahl der Tippfehler zwischen zwei Wörtern (Levenshtein)
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// Text einer Visitenkarte auf Felder verteilen. Bewusst einfache Regeln, das Formular danach ist zum Korrigieren da.
function parseCard(raw) {
  const lines = String(raw).split(/\n+/).map((l) => l.replace(/[|•·]/g, ' ').replace(/\s+/g, ' ').trim()).filter((l) => l.length > 1)
    // Die Erkennung verliert in Mail und Website gern Punkte oder setzt Leerzeichen („kraus-immobilien de“, „WWW. kraus“)
    .map((l) => (/@|www|https?:/i.test(l) ? l.replace(/\s*@\s*/g, '@').replace(/\bwww\.?\s+/gi, 'www.').replace(/(https?:\/\/)\s+/gi, '$1')
      .replace(/\.\s+/g, '.').replace(/(\w)[ ,](de|com|net|org|eu|at|ch|info|io|biz)\b/gi, '$1.$2').replace(/\bWWW\./, 'www.')
      // Leerzeichen mitten in der Domain war meist ein Bindestrich („kraus immobilien.de“ → „kraus-immobilien.de“)
      .replace(/(@|www\.)([\w-]+(?: [\w-]+)+\.[a-z]{2,})\b/gi, (m, a, d) => a + d.replace(/ /g, '-')) : l));
  const all = lines.join('\n');
  const emails = [...new Set((all.match(/[a-z0-9._%+-]+ ?@ ?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/gi) || []).map((m) => m.replace(/\s/g, '').toLowerCase()))];
  const email = emails[0] || '';
  const domain = email.split('@')[1] || '';
  const ownDomain = domain && !FREEMAIL.has(domain) ? domain : '';
  const webLine = lines.find((l) => /(www\.|https?:\/\/)/i.test(l) && !l.includes('@')) || '';
  let website = (webLine.match(/(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/[^\s]*)?/i) || [''])[0]
    .replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase();
  // Website nur leicht anders als die Domain der Mail: Lesefehler, die Mail-Domain gilt
  if (ownDomain && website && hostOf(website) !== ownDomain && editDistance(hostOf(website), ownDomain) <= 3) website = `www.${ownDomain}`;
  if (!website && ownDomain) website = `www.${ownDomain}`;
  // Telefon: mindestens 7 Ziffern, Fax nicht, Mobilnummern (01…, +49 1…) getrennt
  const phones = [];
  let mobile = '';
  for (const l of lines) {
    if (l.includes('@') || /\bfax\b|telefax/i.test(l)) continue;
    const m = l.match(/\+?\(?\d[\d ()/.-]{5,}\d/);
    if (!m) continue;
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 16) continue;
    const num = m[0].replace(/\s+/g, ' ').trim();
    const compact = num.replace(/[^\d+]/g, '');
    if (/mobil|mobile|handy|cell|\bm\s?[.:]/i.test(l) || /^(\+491|00491|01)[5-7]/.test(compact)) mobile ||= num;
    else if (!phones.includes(num)) phones.push(num);
  }
  // Adresse: Zeile mit Postleitzahl und Ort, die Straße steht meist darüber oder davor in derselben Zeile
  const plzAt = lines.findIndex((l) => /\b(D-)?\d{5} [A-ZÄÖÜ]/.test(l) && !l.includes('@'));
  let address = '';
  if (plzAt >= 0) {
    const prev = lines[plzAt - 1] || '';
    const street = /(str\.|straße|strasse|weg\b|platz|allee|gasse|ring\b|damm|ufer|markt|\d+ ?[a-z]?$)/i.test(prev)
      && !prev.includes('@') && !/\d{6,}/.test(prev.replace(/\s/g, '')) && !COMPANY_FORM_RE.test(prev) ? prev : '';
    address = [street, lines[plzAt]].filter(Boolean).join(', ').replace(/(\d ?[a-z]?)\s*[-–*,]?\s+(\d{5} )/, '$1, $2');
  }
  let company = lines.find((l) => COMPANY_FORM_RE.test(l) && !l.includes('@') && !/www\./i.test(l) && l !== address) || '';
  // Name: die Zeile, die am besten zum Teil vor dem @ passt (max.mustermann@ → „Max Mustermann“, s.kraus@ → „Stefan Kraus“)
  const local = email.split('@')[0].split(/[._-]+/).filter(Boolean);
  const nameLike = (l) => /^[A-ZÄÖÜ]/.test(l) && !/\d|@|www\.|https?:/i.test(l) && !COMPANY_FORM_RE.test(l) && !JOB_RE.test(l)
    && l.split(' ').length >= 2 && l.split(' ').length <= 5 && l.length <= 40;
  const fit = (l) => {
    const words = umlautPlain(l).replace(/^((dr|prof)\.? )+/, '').split(/[ -]+/);
    return local.reduce((n, p) => n + (p.length === 1 ? (words[0]?.[0] === umlautPlain(p) ? 1 : 0)
      : (umlautPlain(l).includes(umlautPlain(p)) ? 2 : 0)), 0);
  };
  let name = lines.filter(nameLike).sort((a, b) => fit(b) - fit(a))[0] || '';
  // NAMEN IN GROSSBUCHSTABEN in normale Schreibweise bringen
  if (name && name === name.toUpperCase()) name = name.toLowerCase().replace(/(^|[ -])(\p{L})/gu, (m, a, c) => a + c.toUpperCase());
  const position = lines.find((l) => JOB_RE.test(l) && l !== name && l !== company && !/@|\d{4}/.test(l)) || '';
  if (!company && ownDomain) company = ownDomain.split('.')[0].replace(/^./, (c) => c.toUpperCase());
  // Ohne Rechtsform und eigene Domain: die erste übrige Zeile ohne Ziffern ist meist die Firma
  if (!company) {
    company = lines.find((l) => l.toLowerCase() !== name.toLowerCase() && l !== position && !/\d|@|www\.|https?:/i.test(l) && l.length <= 50) || '';
  }
  return { name, company, position, email, phone: phones[0] || '', mobile, website, address, text: lines.join('\n') };
}

function CardScanSheet() {
  const { persons, organizations, actions } = useApp();
  const [step, setStep] = useState('foto');
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState(null);
  const [paste, setPaste] = useState('');
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const close = () => back('#/kontakte');
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function read(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPreview(URL.createObjectURL(file));
    setStep('liest');
    let worker = null;
    try {
      setStatus(tr('Bereitet das Foto vor …'));
      const canvas = await cardImage(file);
      setStatus(tr('Lädt die Texterkennung, beim ersten Mal etwa 10 MB …'));
      const T = await loadTesseract();
      worker = await T.createWorker(['deu', 'eng'], 1, {
        logger: (m) => { if (m.status === 'recognizing text') setStatus(tr('Liest die Karte … {0}%', { 0: Math.round(m.progress * 100) })); },
      });
      const { data } = await worker.recognize(canvas);
      setF({ ...parseCard(data.text), unsicher: data.confidence < 70 });
      setStep('pruefen');
    } catch (err) {
      actions.fail(err);
      setStep('foto');
    } finally { worker?.terminate(); }
  }
  function fromText() {
    if (!paste.trim()) return;
    setF(parseCard(paste));
    setStep('pruefen');
  }

  // Gibt es die Person oder die Firma schon?
  const email = (f?.email || '').trim().toLowerCase();
  const dupe = f && persons.find((p) => (email && (p.emails || []).some((x) => x.toLowerCase() === email))
    || (f.name.trim() && norm(p.name) === norm(f.name.trim())));
  const org = f && f.company.trim() && organizations.find((o) => norm(o.name) === norm(f.company.trim())
    || (f.website && o.website && hostOf(o.website) === hostOf(f.website)));

  async function save(merge) {
    if (!f.name.trim()) return;
    setBusy(true);
    try {
      let orgId = org?.id ?? null;
      if (!orgId && f.company.trim()) {
        orgId = (await actions.save('organizations', { name: f.company.trim(), website: f.website.trim() || null,
          address: f.address.trim() || null, labels: ['Aus Visitenkarte'] })).id;
      }
      const phones = [f.phone, f.mobile].map((x) => x.trim()).filter(Boolean);
      let p;
      if (merge && dupe) {
        p = await actions.save('persons', { id: dupe.id,
          emails: [...new Set([...(dupe.emails || []), ...(email ? [email] : [])])],
          phones: [...new Set([...(dupe.phones || []), ...phones])],
          org_id: dupe.org_id ?? orgId });
      } else {
        p = await actions.save('persons', { name: f.name.trim(), emails: email ? [email] : [], phones, org_id: orgId, labels: ['Aus Visitenkarte'] });
      }
      // Position und Adresse (wenn die Firma schon da war) als Notiz, damit nichts verloren geht
      const extra = [f.position.trim() && tr('Position: {0}', { 0: f.position.trim() }), org && f.address.trim() && tr('Adresse: {0}', { 0: f.address.trim() }),
        !f.company.trim() && f.website.trim() && tr('Website: {0}', { 0: f.website.trim() })].filter(Boolean);
      if (extra.length) {
        await db.insert('notes', { person_id: p.id, org_id: p.org_id ?? orgId,
          content: textToHtml(tr('Von der Visitenkarte ({0}):\n{1}', { 0: new Date().toLocaleDateString(locale()), 1: extra.join('\n') })), source: 'manual', private: false });
      }
      actions.notify(merge && dupe ? tr('{name} ergänzt.', { name: dupe.name }) : `${p.name} angelegt.`);
      go(`#/kontakt/${p.id}`, true);
    } catch { /* Meldung kommt über fail */ } finally { setBusy(false); }
  }

  const field = (k, label, type = 'text') => html`<label class="field"><span>${label}</span>
    <input type=${type} value=${f[k]} autocomplete="off" onInput=${(e) => set(k, e.target.value)} /></label>`;
  return html`<${Sheet} title=${tr('Visitenkarte')} onClose=${close}>
    ${step === 'foto' && html`<section class="form scan">
      <label class="scan-pick">
        <input type="file" accept="image/*" capture="environment" hidden onChange=${read} />
        <${Icon} n="camera" /><strong>${tr('Visitenkarte fotografieren')}</strong>
        <span class="muted small">${tr('Nah ran, bis die Karte das Foto fast ausfüllt, gerade von oben und ohne Spiegelung')}</span>
      </label>
      <label class="btn"><input type="file" accept="image/*" hidden onChange=${read} />${tr('Foto aus der Mediathek')}</label>
      <details class="more"><summary>${tr('Oder Text einfügen')}</summary>
        <p class="muted small">${tr('Am iPhone in der Kamera auf das Text-Symbol tippen, „Alles auswählen“, kopieren und hier einfügen.')}</p>
        <label class="field"><textarea rows="6" value=${paste} onInput=${(e) => setPaste(e.target.value)} placeholder=${tr('Text der Visitenkarte')}></textarea></label>
        <button type="button" class="btn" disabled=${!paste.trim()} onClick=${fromText}>${tr('Felder erkennen')}</button>
      </details>
      <p class="muted small">${tr('Die Erkennung läuft auf diesem Gerät, das Foto wird nirgends hochgeladen.')}</p>
    </section>`}
    ${step === 'liest' && html`<section class="form scan">
      ${preview && html`<img class="scan-preview" src=${preview} alt=${tr('Visitenkarte')} />`}
      <p class="muted">${status}</p>
    </section>`}
    ${step === 'pruefen' && f && html`<form class="form scan" onSubmit=${(e) => { e.preventDefault(); save(false); }}>
      ${preview && html`<img class="scan-preview" src=${preview} alt=${tr('Visitenkarte')} />`}
      ${f.unsicher ? html`<div class="notice">${tr('Die Erkennung war unsicher. Besser lesbar wird es, wenn die Karte das Foto fast ausfüllt, gerade und ohne Spiegelung. Am iPhone liest die Kamera selbst oft besser: Text-Symbol antippen, alles kopieren und unter „Neues Foto“ → „Oder Text einfügen“ einfügen.')}</div>`
    : html`<p class="muted small">${tr('Bitte kurz prüfen und korrigieren, die Erkennung macht Fehler.')}</p>`}
      ${field('name', tr('Name'))}
      ${field('company', tr('Firma'))}
      ${f.company.trim() && html`<p class="muted small scan-hint">${org ? html`${tr('Vorhandene Firma:')} <a href=${`#/firma/${org.id}`}>${org.name}</a>` : tr('Firma wird neu angelegt.')}</p>`}
      ${field('position', tr('Position'))}
      ${field('email', tr('E-Mail'), 'email')}
      <div class="field-row">${field('phone', tr('Telefon'), 'tel')}${field('mobile', tr('Mobil'), 'tel')}</div>
      ${field('website', tr('Website'))}
      ${field('address', tr('Adresse'))}
      ${dupe && html`<div class="notice">${tr('Es gibt schon')} <a href=${`#/kontakt/${dupe.id}`}>${dupe.name}</a>${(dupe.emails || []).length ? ` (${dupe.emails[0]})` : ''}${tr('. „Ergänzen“ fügt nur neue Mailadresse und Nummern hinzu.')}</div>`}
      <div class="form-actions">
        ${dupe && html`<button type="button" class="btn primary" disabled=${busy} onClick=${() => save(true)}>${dupe.name} ${tr('ergänzen')}</button>`}
        <button class=${'btn' + (dupe ? '' : ' primary')} disabled=${busy || !f.name.trim()}>${dupe ? tr('Trotzdem neu anlegen') : tr('Kontakt anlegen')}</button>
        <button type="button" class="btn ghost" onClick=${() => { setF(null); setStep('foto'); }}>${tr('Neues Foto')}</button>
      </div>
      <details class="more"><summary>${tr('Erkannter Text')}</summary><pre class="scan-text">${f.text}</pre></details>
    </form>`}
  <//>`;
}

function PersonForm({ person }) {
  const { organizations, persons, actions, idx } = useApp();
  const [f, setF] = useState(() => ({
    name: person?.name || '',
    org_id: person?.org_id ?? null,
    phones: person?.phones?.length ? [...person.phones] : [''],
    emails: person?.emails?.length ? [...person.emails] : [''],
    labels: [...(person?.labels || [])],
  }));
  const [busy, setBusy] = useState(false);
  const nameRef = useRef(null);
  useEffect(() => { if (!person) nameRef.current?.focus(); }, []);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const allLabels = useAllLabels();
  const close = () => back(person ? `#/kontakt/${person.id}` : '#/kontakte');

  async function submit(e) {
    e.preventDefault();
    if (!f.name.trim()) return;
    setBusy(true);
    const row = {
      name: f.name.trim(),
      org_id: f.org_id,
      phones: cleanList(f.phones),
      emails: cleanList(f.emails),
      labels: f.labels,
    };
    try {
      const saved = await actions.save('persons', person ? { id: person.id, ...row } : row);
      go(`#/kontakt/${saved.id}`, true);
    } catch { /* fail */ } finally { setBusy(false); }
  }
  async function del() {
    if (!confirm(tr('{name} löschen?\nDeals bleiben erhalten. Notizen, die nur an diesem Kontakt hängen, werden mit gelöscht.', { name: person.name }))) return;
    try {
      await deleteLooseNotes({ person_id: person.id });
      await actions.remove('persons', person.id);
      go('#/kontakte', true);
    } catch (e) { actions.fail(e); }
  }

  return html`<${Sheet} title=${person ? tr('Kontakt bearbeiten') : tr('Neuer Kontakt')} onClose=${close}>
    <form class="form" onSubmit=${submit}>
      <label class="field"><span>${tr('Name')}</span>
        <input ref=${nameRef} value=${f.name} required autocomplete="off" onInput=${(e) => set('name', e.target.value)} /></label>
      <div class="field"><span>${tr('Firma')}</span>
        <${Combobox} items=${organizations} value=${f.org_id} onChange=${(v) => set('org_id', v)} label=${(o) => o.name}
          placeholder=${tr('Firma suchen oder neu anlegen')} onCreate=${async (name) => (await actions.save('organizations', { name })).id} /></div>
      <${MultiField} label=${tr('Telefon')} type="tel" values=${f.phones} onChange=${(v) => set('phones', v)} />
      <${MultiField} label=${tr('E-Mail')} type="email" values=${f.emails} onChange=${(v) => set('emails', v)} />
      <div class="field"><span>${tr('Labels')}</span><${LabelPicker} all=${allLabels} value=${f.labels} onChange=${(v) => set('labels', v)} /></div>
      <div class="form-actions">
        <button class="btn primary" disabled=${busy || !f.name.trim()}>${person ? tr('Speichern') : tr('Anlegen')}</button>
        <button type="button" class="btn ghost" onClick=${close}>${tr('Abbrechen')}</button>
        ${person && idx.ownsRow(person) && html`<span class="spacer"></span><button type="button" class="btn ghost danger" onClick=${del}>${tr('Löschen')}</button>`}
      </div>
    </form>
  <//>`;
}

// ---------------------------------------------------------------------------
// Firmen
// ---------------------------------------------------------------------------
function OrgsList() {
  const { organizations, persons, isMobile } = useApp();
  const [q, setQ] = useStored('crm-q-firmen', '');
  const [label, setLabel] = useStored('crm-l-firmen', '');
  const [sort, setSort] = useStored('crm-s-firmen', 'neu');
  const [limit, setLimit] = useState(100);
  const people = useMemo(() => {
    const m = new Map();
    persons.forEach((p) => { if (p.org_id) m.set(p.org_id, (m.get(p.org_id) || 0) + 1); });
    return m;
  }, [persons]);
  const labels = useMemo(() => countLabels(organizations), [organizations]);
  const list = useMemo(() => organizations
    .filter((o) => (!label || o.labels.includes(label)) && matches(q, o.name, o.website || '', o.address || ''))
    .sort(sort === 'az' ? byName : byUpdatedDesc), [organizations, q, label, sort]);

  return html`<div class="page">
    <${PageHead} title=${tr('Firmen')} count=${list.length}
      action=${!isMobile && html`<a class="btn primary" href="#/firmen/neu"><${Icon} n="plus" />${tr('Firma')}</a>`} />
    <div class="toolbar">
      <${SearchBox} value=${q} onInput=${setQ} placeholder=${tr('Name, Website, Ort')} />
      <${SortToggle} value=${sort} onChange=${setSort} />
    </div>
    ${labels.length > 0 && html`<${LabelFilter} labels=${labels} value=${label} onChange=${setLabel} />`}
    <div class="list">
      ${list.slice(0, limit).map((o) => {
    const n = people.get(o.id) || 0;
    const sub = [n ? (n === 1 ? tr('1 Kontakt') : tr('{n} Kontakte', { n })) : '', o.address].filter(Boolean).join(' · ');
    return html`<a key=${o.id} class="row" href=${`#/firma/${o.id}`}>
          <${Avatar} name=${o.name} square />
          <div class="row-main"><div class="row-title">${o.name}</div>${sub && html`<div class="row-sub">${sub}</div>`}</div>
          ${o.labels.length > 0 && html`<div class="row-labels">${o.labels.slice(0, 2).map((l) => html`<span class="chip" key=${l}>${l}</span>`)}</div>`}
        </a>`;
  })}
      ${list.length > limit && html`<button class="btn ghost full" onClick=${() => setLimit(limit + 200)}>${tr('Weitere anzeigen')}</button>`}
      ${list.length === 0 && html`<p class="muted pad">${tr('Keine Firmen gefunden.')}</p>`}
    </div>
    ${isMobile && html`<${Fab} href="#/firmen/neu" label=${tr('Neue Firma')} />`}
  </div>`;
}

function OrgPage({ org: o }) {
  const { persons, cards, idx, actions, aktivitaeten } = useApp();
  if (!o) return html`<${NotFound} what=${tr('Firma')} href="#/firmen" />`;
  const people = persons.filter((p) => p.org_id === o.id).sort(byName);
  const ocards = cards.filter((c) => c.org_id === o.id);
  return html`<div class="page detail">
    <a class="back" href="#/firmen"><${Icon} n="back" />${tr('Firmen')}</a>
    <div class="detail-head">
      <${Avatar} name=${o.name} size="lg" square />
      <div class="detail-title">
        <h1>${o.name}</h1>
        ${o.address && html`<div class="sub-link">${o.address}</div>`}
        ${idx.ownsRow(o) ? html`<${InlineLabels} value=${o.labels}
          onChange=${(labels) => actions.save('organizations', { id: o.id, labels }).catch(() => {})} />`
    : o.labels.length > 0 && html`<div class="chips">${o.labels.map((l) => html`<span class="chip" key=${l}>${l}</span>`)}</div>`}
      </div>
      <${ClaudeButton} prompt=${claudeAsk.org(o)} cls="btn" />
      <a class="btn" href=${`#/firma/${o.id}/bearbeiten`}>${tr('Bearbeiten')}</a>
    </div>
    <div class="contact-actions">
      ${o.website && html`<a class="btn" href=${safeUrl(o.website)} target="_blank" rel="noopener"><${Icon} n="link" />${o.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>`}
      ${o.drive_url && html`<a class="btn" href=${safeUrl(o.drive_url)} target="_blank" rel="noopener"><${Icon} n="link" />${tr('Google Drive')}</a>`}
    </div>
    <div class="detail-grid">
      <div class="detail-side">
        <section class="panel">
          <h3>${tr('Kontakte')} <span class="count">${people.length}</span>
            <a class="icon-btn" href="#/kontakte/neu" title=${tr('Kontakt anlegen')} aria-label=${tr('Kontakt anlegen')}><${Icon} n="plus" /></a></h3>
          ${people.map((p) => html`<div key=${p.id} class="row-wrap compact"><a class="row compact" href=${`#/kontakt/${p.id}`}>
            <${Avatar} name=${p.name} /><div class="row-main"><div class="row-title">${p.name}</div>
            ${(p.phones[0] || p.emails[0]) && html`<div class="row-sub">${p.phones[0] || p.emails[0]}</div>`}</div></a>
            <${RowCall} phone=${p.phones[0]} name=${p.name} personId=${p.id} /></div>`)}
          ${people.length === 0 && html`<p class="muted small">${tr('Keine Kontakte.')}</p>`}
        </section>
        <${AktivitaetenPanel} mitDeal neu=${{ org_id: o.id }}
          list=${aktivitaeten.filter((a) => a.org_id === o.id || (a.card_id && idx.card.get(a.card_id)?.org_id === o.id)
            || (a.person_id && idx.person.get(a.person_id)?.org_id === o.id))} />
        <${CardsPanel} cards=${ocards} newHref=${`#/karte/neu?firma=${o.id}`} />
        <${EventsPanel} personIds=${people.map((p) => p.id)} />
        <${MeetingsPanel} ids=${people.flatMap((p) => idx.meetingsOf.get(p.id) || [])} />
      </div>
      <div class="detail-main">
        <${NotesPanel} filter=${{ org_id: o.id }} defaults=${{ org_id: o.id }} />
        <${EmailsPanel} personIds=${people.map((p) => p.id)} />
      </div>
    </div>
  </div>`;
}

function OrgForm({ org }) {
  const { organizations, actions, idx } = useApp();
  const [f, setF] = useState(() => ({
    name: org?.name || '',
    website: org?.website || '',
    address: org?.address || '',
    drive_url: org?.drive_url || '',
    labels: [...(org?.labels || [])],
  }));
  const [busy, setBusy] = useState(false);
  const nameRef = useRef(null);
  useEffect(() => { if (!org) nameRef.current?.focus(); }, []);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const allLabels = useAllLabels();
  const close = () => back(org ? `#/firma/${org.id}` : '#/firmen');

  async function submit(e) {
    e.preventDefault();
    if (!f.name.trim()) return;
    setBusy(true);
    const row = {
      name: f.name.trim(),
      website: f.website.trim() || null,
      address: f.address.trim() || null,
      drive_url: f.drive_url.trim() || null,
      labels: f.labels,
    };
    try {
      const saved = await actions.save('organizations', org ? { id: org.id, ...row } : row);
      go(`#/firma/${saved.id}`, true);
    } catch { /* fail */ } finally { setBusy(false); }
  }
  async function del() {
    if (!confirm(tr('{name} löschen?\nKontakte und Deals bleiben erhalten. Notizen, die nur an der Firma hängen, werden mit gelöscht.', { name: org.name }))) return;
    try {
      await deleteLooseNotes({ org_id: org.id });
      await actions.remove('organizations', org.id);
      go('#/firmen', true);
    } catch (e) { actions.fail(e); }
  }

  return html`<${Sheet} title=${org ? tr('Firma bearbeiten') : tr('Neue Firma')} onClose=${close}>
    <form class="form" onSubmit=${submit}>
      <label class="field"><span>${tr('Name')}</span>
        <input ref=${nameRef} value=${f.name} required autocomplete="off" onInput=${(e) => set('name', e.target.value)} /></label>
      <label class="field"><span>${tr('Website')}</span>
        <input type="url" value=${f.website} placeholder="https://" onInput=${(e) => set('website', e.target.value)} /></label>
      <label class="field"><span>${tr('Adresse')}</span>
        <input value=${f.address} onInput=${(e) => set('address', e.target.value)} /></label>
      <label class="field"><span>${tr('Google-Drive-Ordner')}</span>
        <input type="url" value=${f.drive_url} placeholder="https://drive.google.com/…" onInput=${(e) => set('drive_url', e.target.value)} /></label>
      <div class="field"><span>${tr('Labels')}</span><${LabelPicker} all=${allLabels} value=${f.labels} onChange=${(v) => set('labels', v)} /></div>
      <div class="form-actions">
        <button class="btn primary" disabled=${busy || !f.name.trim()}>${org ? tr('Speichern') : tr('Anlegen')}</button>
        <button type="button" class="btn ghost" onClick=${close}>${tr('Abbrechen')}</button>
        ${org && idx.ownsRow(org) && html`<span class="spacer"></span><button type="button" class="btn ghost danger" onClick=${del}>${tr('Löschen')}</button>`}
      </div>
    </form>
  <//>`;
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
applyTheme(ls.get('crm-theme') || '');
const root = document.getElementById('app');
root.textContent = '';
render(html`<${App} />`, root);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  // Mitteilung angetippt, während das CRM offen ist: dorthin wechseln
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.go) location.hash = e.data.go; });
  addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      // Der Browser fragt sonst nur beim Öffnen nach einer neuen Fassung, ein Fenster bleibt aber oft den ganzen Tag offen
      const check = () => reg.update().catch(() => {});
      setInterval(check, 30 * 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    }).catch(() => {});
  });
  // Kommt eine neue Fassung, einmal neu laden, damit nicht die alte App weiterläuft. Steht in einem Feld
  // gerade Text, erst beim nächsten Seitenwechsel oder Zurückkommen, damit nichts Getipptes verloren geht.
  const hadController = !!navigator.serviceWorker.controller;
  let pending = false;
  const typing = () => [...document.querySelectorAll('textarea, input:not([type=checkbox]):not([type=radio]):not([type=search])')]
    .some((e) => e.value && e.offsetParent !== null);
  // Die Freigabeseite für Claude nie neu laden: sie würde die schon erledigte Anfrage noch einmal abfragen
  const reloadIfIdle = () => {
    if (pending && !typing() && !location.hash.startsWith('#/claude-freigabe')) { pending = false; location.reload(); }
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || pending) return;
    pending = true;
    reloadIfIdle();
  });
  addEventListener('hashchange', () => setTimeout(reloadIfIdle, 300));
  document.addEventListener('visibilitychange', reloadIfIdle);
}
