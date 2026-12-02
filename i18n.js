// Sprache der Oberfläche (v80, 02.12.2026): Deutsch oder Englisch, Standard Deutsch. Vorbild ist das beQ CRM.
//
// Im Code bleibt der deutsche Text der Schlüssel: t('Speichern') gibt auf Deutsch „Speichern“ zurück, auf Englisch den
// Eintrag aus i18n-en.js. Fehlt ein Eintrag, steht der deutsche Text da, es geht also nie etwas kaputt.
// Platzhalter stehen in geschweiften Klammern: t('Noch {n} Deals', { n: 3 }). Einzahl und Mehrzahl sind zwei Schlüssel:
//   n === 1 ? t('1 Kontakt') : t('{n} Kontakte', { n })
//
// Woher die Sprache kommt:
//   1. nutzer_einstellungen.werte.sprache, je Person auf allen Geräten (app.js, SpracheSettings)
//   2. sonst localStorage „crm-sprache“, je Gerät, auch auf der Anmeldeseite
//   3. sonst Deutsch
// Die Sprache steht fest, bevor app.js läuft. Ein Wechsel lädt die Seite neu, damit auch feste Listen (Reiter, Status,
// Farbschemata) umschalten. Übersetzt wird nur, was die App selbst schreibt. Inhalte (Deals, Kontakte, Notizen, Mails,
// Labels, eigene Spalten und Pipelines) bleiben, wie sie eingegeben wurden. Ausnahme sind die Standardspalten (stageLabel).
//
// Begriffe auf Englisch: Deal = Deal, Pipeline = Pipeline, Spalte = Column, Übersicht = Overview, Wiedervorlage = Follow-up,
// Aktivität = Activity, To-do = To-do, Termin = Meeting (im Kalender: Event), Postfach = Inbox, Kontakte = Contacts,
// Firmen = Companies, Zuständig = Owner, Kampagne = Campaign, Sperrliste = Block list, Rückläufer = Bounce,
// Einstellungen = Settings, Archiv/archivieren = Archive.
import { EN } from './i18n-en.js';

const KEY = 'crm-sprache';
let lang = 'de';
try { lang = localStorage.getItem(KEY) === 'en' ? 'en' : 'de'; } catch { /* Deutsch */ }
document.documentElement.lang = lang;

export const getLang = () => lang;
// Locale für Datum, Zahlen und Beträge
export const locale = () => (lang === 'en' ? 'en-GB' : 'de-DE');

export function t(de, vars) {
  let s = lang === 'en' && Object.prototype.hasOwnProperty.call(EN, de) ? EN[de] : de;
  if (vars && typeof s === 'string') s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}

// Merkt die Sprache für dieses Gerät und lädt neu, wenn sie sich ändert
export function setLang(value) {
  const v = value === 'en' ? 'en' : 'de';
  try { localStorage.setItem(KEY, v); } catch { /* dann nur bis zum Neuladen */ }
  if (v !== lang) location.reload();
}

// Die Standardspalten (STAGE_NAMES in demo.js) auf Englisch, eigene Spaltennamen bleiben
const STAGES = { 'To-Dos': 'To-dos', 'Feedback von Anderen': 'Waiting on others', Zukünftig: 'Later', Ongoing: 'Ongoing', Erledigt: 'Done' };
export const stageLabel = (name) => (lang === 'en' && STAGES[name]) || name;
