// cron.mjs - A five-field schedule, read: what a clock's module needs to know of one without
// asking its provider. Pure functions, no clock, no network.
//
// A schedule is five fields, in UTC: minute hour day-of-the-month month day-of-the-week. Each is
// `*`, a number, a range `a-b`, a list `a,b`, or one of those with a step `/n`. No names (MON,
// JAN), no `@daily`, no seconds: what every clock the harness ships reads the same way. When both
// days are restricted, a run is due when EITHER matches (the usual cron rule).

const FIELDS = Object.freeze([
  ["minute", 0, 59],
  ["hour", 0, 23],
  ["day of the month", 1, 31],
  ["month", 1, 12],
  ["day of the week", 0, 6],
]);

function parseField(text, [name, min, max]) {
  const allowed = new Set();
  for (const part of String(text).split(",")) {
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    const lo = m?.[1] !== undefined ? Number(m[1]) : min;
    const hi = m?.[2] !== undefined ? Number(m[2]) : m?.[1] !== undefined && m?.[3] === undefined ? lo : max;
    const step = m?.[3] !== undefined ? Number(m[3]) : 1;
    if (!m || lo < min || hi > max || lo > hi || step < 1) {
      return { problem: `the ${name} field ("${text}"): numbers from ${min} to ${max}, *, ranges a-b, lists and steps /n; no names` };
    }
    for (let v = lo; v <= hi; v += step) allowed.add(v);
  }
  return { allowed, any: allowed.size === max - min + 1 };
}

/** A schedule, parsed: {fields} when it can be read, {problem} (a sentence) when it cannot. */
export function parseSchedule(expr) {
  const parts = String(expr ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return { problem: "five fields: minute hour day-of-the-month month day-of-the-week" };
  const fields = [];
  for (let i = 0; i < 5; i += 1) {
    const f = parseField(parts[i], FIELDS[i]);
    if (f.problem) return { problem: f.problem };
    fields.push(f);
  }
  return { fields };
}

/** Whether a schedule runs on a UTC day. Both days restricted: either is enough; otherwise the
 *  restricted one decides. */
function dayIsDue(fields, date) {
  const [, , dayOfMonth, month, dayOfWeek] = fields;
  if (!month.allowed.has(date.getUTCMonth() + 1)) return false;
  const byDate = dayOfMonth.allowed.has(date.getUTCDate());
  const byWeek = dayOfWeek.allowed.has(date.getUTCDay());
  if (!dayOfMonth.any && !dayOfWeek.any) return byDate || byWeek;
  return byDate && byWeek;
}

/** Whether a parsed schedule is due at a UTC minute. */
export function isDue({ fields }, date) {
  return fields[0].allowed.has(date.getUTCMinutes()) && fields[1].allowed.has(date.getUTCHours()) && dayIsDue(fields, date);
}

/**
 * How close and how far apart two consecutive runs of a schedule are, in seconds, over a window
 * that starts on a 1 January (four years by default, so that a 29 February is met once).
 * @returns {{min: number|null, max: number|null, runs: number, problem?: string}}
 *          `min` and `max` are null when the schedule runs less than twice in the window
 */
export function scheduleGaps(expr, { from = Date.UTC(2028, 0, 1), days = 1461 } = {}) {
  const parsed = parseSchedule(expr);
  if (parsed.problem) return { min: null, max: null, runs: 0, problem: parsed.problem };
  const hours = [...parsed.fields[1].allowed].sort((a, b) => a - b);
  const minutes = [...parsed.fields[0].allowed].sort((a, b) => a - b);
  let last = null;
  let min = null;
  let max = null;
  let runs = 0;
  for (let d = 0; d < days; d += 1) {
    const day = from + d * 86_400_000;
    if (!dayIsDue(parsed.fields, new Date(day))) continue;
    for (const h of hours) {
      for (const m of minutes) {
        const at = day + h * 3_600_000 + m * 60_000;
        runs += 1;
        if (last !== null) {
          const gap = (at - last) / 1000;
          if (min === null || gap < min) min = gap;
          if (max === null || gap > max) max = gap;
        }
        last = at;
      }
    }
  }
  return { min, max, runs };
}
