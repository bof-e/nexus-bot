const TIMEZONE = 'Africa/Porto-Novo';

/**
 * Retourne les composantes calendaires et horaires dans le fuseau Africa/Porto-Novo.
 */
function portoNovoDateParts(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (type) => Number(parts.find(p => p.type === type)?.value || 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

/** Date locale Porto-Novo au format YYYY-MM-DD. */
function portoNovoDateKey(date = new Date()) {
  const p = portoNovoDateParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Heure locale Porto-Novo (0..23). */
function portoNovoHour(date = new Date()) {
  return portoNovoDateParts(date).hour;
}

/** Clé hebdomadaire YYYY-Www dans le fuseau Porto-Novo. */
function portoNovoWeekKey(date = new Date()) {
  const p = portoNovoDateParts(date);
  const localMidnightUtc = new Date(Date.UTC(p.year, p.month - 1, p.day));
  const yearStart = new Date(Date.UTC(p.year, 0, 1));
  const week = Math.ceil(((localMidnightUtc - yearStart) / 86400_000 + yearStart.getUTCDay() + 1) / 7);
  return `${p.year}-W${String(week).padStart(2, '0')}`;
}

/** Date YYYY-MM-DD du lundi de la semaine courante à Porto-Novo. */
function portoNovoMondayKey(date = new Date()) {
  const p = portoNovoDateParts(date);
  const utcDay = new Date(Date.UTC(p.year, p.month - 1, p.day));
  const dow = utcDay.getUTCDay(); // 0 = dimanche .. 6 = samedi
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(utcDay.getTime() + diffToMonday * 86400_000);
  return monday.toISOString().slice(0, 10);
}

/** Bornes UTC correspondant au jour civil Porto-Novo (UTC+1 sans heure d'été). */
function portoNovoDayBounds(date = new Date()) {
  const p = portoNovoDateParts(date);
  const start = new Date(Date.UTC(p.year, p.month - 1, p.day) - 3600_000);
  const end = new Date(start.getTime() + 24 * 3600_000);
  return { start, end };
}

/**
 * Interprète une date ISO 8601 : si aucun fuseau (Z, +HH:MM, -HH:MM) n'est
 * précisé, la chaîne est interprétée en heure Africa/Porto-Novo (+01:00).
 */
function parseIsoPortoNovo(raw) {
  if (!raw || typeof raw !== 'string') return new Date(NaN);
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.test(s)) {
    const normalized = s.includes('T') || s.includes(' ') ? s.replace(' ', 'T') : `${s}T00:00:00`;
    return new Date(`${normalized}+01:00`);
  }
  return new Date(s);
}

module.exports = {
  TIMEZONE,
  portoNovoDateParts,
  portoNovoDateKey,
  portoNovoHour,
  portoNovoWeekKey,
  portoNovoMondayKey,
  portoNovoDayBounds,
  parseIsoPortoNovo,
};
