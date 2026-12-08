// Daily grab / consignment windows and the money rules attached to them.
// Everything is evaluated in China Standard Time (UTC+8) regardless of the
// server timezone, because the operators configure clock times such as 09:30.
export const clock = { now: () => Date.now() };

export const scheduleDefaults = {
  grabStart: '09:30', grabEnd: '09:35',
  consignStart: '14:30', consignEnd: '17:30',
  grabLimit: 2, grabCancelMinutes: 5, fuelRate: 2, profitRate: 1, consignUpliftRate: 3,
  registerDailyLimit: 300, // self-registrations accepted per day; 0 closes self-registration
  settlementMode: 'perOrder',
  grabSaturday: false, grabSunday: false,
};
const DAY = 86400000, OFFSET = 8 * 3600000;
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const validHm = value => typeof value === 'string' && HM.test(value);
export const validGrabCancelMinutes = value => Number.isSafeInteger(value) && value >= 1 && value <= 1440;
const minutes = value => { const m = HM.exec(value); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export const dayStart = ts => Math.floor((ts + OFFSET) / DAY) * DAY - OFFSET;
export const dayKey = ts => new Date(ts + OFFSET).toISOString().slice(0, 10);
export const defaultGrabSessionId = 'default';
export const grabSessionKey = (day, id = defaultGrabSessionId) => id === defaultGrabSessionId ? day : day + '@' + id;
export const sessionIdOf = record => record?.sessionId || record?.grab_session_id || defaultGrabSessionId;
export const isGrabArea = value => String(value) === 'grab' || /^grab:[A-Za-z0-9_-]{1,48}$/.test(String(value));
export const grabAreaId = id => id === defaultGrabSessionId ? 'grab' : 'grab:' + id;
export const grabSelectionId = value => value === 'grab' ? defaultGrabSessionId : String(value || '').replace(/^grab:/, '');
// A one-off administrator-created reopening is distinct from archived multi-room
// records. Never enable arbitrary historical session IDs as purchase rooms.
export const isEmergencyReopen = session => session?.kind === 'emergencyReopen' && session.sessionId === 'reopen' && session.status !== 'cancelled';
export const purchaseSessionAllowed = rules => !rules.invalidGrabSession && (rules.grabSessionId === defaultGrabSessionId || rules.emergencyReopen === true);

export function configuredGrabSessions(rules) {
  return [{ id:defaultGrabSessionId, name:'每日抢购', start:rules.grabStart, end:rules.grabEnd }];
}
// Archived multi-session orders still need their original settlement boundaries.
// These snapshots are available for settlement only, never additional grab rooms.
export function grabSessionsFor(state, rules, day = dayKey(clock.now())) {
  const slots = new Map(configuredGrabSessions(rules).map(slot => [slot.id, {...slot}]));
  for (const [key, session] of Object.entries(state.offlineSessions || {})) {
    if ((session.day || key) !== day || session.status === 'cancelled') continue;
    const id = sessionIdOf(session);
    slots.set(id, { id, name:session.name || slots.get(id)?.name || '历史抢购场次', start:session.grabStart, end:session.grabEnd, snapshot:session });
  }
  return [...slots.values()].sort((a,b) => minutes(a.start) - minutes(b.start) || a.id.localeCompare(b.id));
}
export function selectGrabRules(state, rules, selection, ts = clock.now(), member) {
  const day = dayKey(ts), slots = grabSessionsFor(state, rules, day);
  const flatten = slot => ({...rules, grabStart:slot.start, grabEnd:slot.end, grabSessionId:slot.id, grabSessionName:slot.name, grabSessionKey:grabSessionKey(day,slot.id),
    ...(slot.snapshot ? { settlementMode:slot.snapshot.planned && !slot.snapshot.rulesLocked ? rules.settlementMode : slot.snapshot.mode, grabSaturday:slot.snapshot.grabSaturday ?? rules.grabSaturday, grabSunday:slot.snapshot.grabSunday ?? rules.grabSunday } : {}),
    ...(isEmergencyReopen(slot.snapshot) ? { emergencyReopen:true, quotaMode:slot.snapshot.quotaMode, fuelRate:slot.snapshot.planned && !slot.snapshot.rulesLocked ? rules.fuelRate : slot.snapshot.fuelRate, consignUpliftRate:slot.snapshot.planned && !slot.snapshot.rulesLocked ? rules.consignUpliftRate : slot.snapshot.consignUpliftRate ?? rules.consignUpliftRate, grabLimit:slot.snapshot.planned ? rules.grabLimit : slot.snapshot.grabLimit } : {}) });
  let slot;
  if (selection !== undefined && selection !== '') slot = slots.find(x => x.id === grabSelectionId(selection));
  else {
    const normal = slots.find(x => x.id === defaultGrabSessionId), extra = slots.find(x => isEmergencyReopen(x.snapshot));
    // A planned extra room must not hide the ordinary room earlier that day.
    // Pick the first unfinished purchasable window, then the last ended one.
    const available = [normal,extra].filter(Boolean).filter(x => grabDayOpen(flatten(x),ts)).sort((a,b)=>minutes(a.start)-minutes(b.start));
    slot = available.find(x=>ts<=dayStart(ts)+minutes(x.end)*60000) || available.at(-1) || normal;
  }
  return slot ? flatten(slot) : {...rules, invalidGrabSession:true};
}
// Only persisted, validated member settings can advance a grab. Historical
// accounts without this field retain the ordinary opening time.
export const advanceMinutesOf = member => Number.isSafeInteger(member?.advanceMinutes) && member.advanceMinutes >= 0 && member.advanceMinutes <= 10 ? member.advanceMinutes : 0;
export const grabLimitOf = (member, rules) => Number.isSafeInteger(member?.grabLimit) && member.grabLimit >= 0 && member.grabLimit <= 100 ? member.grabLimit : rules.grabLimit;
const timeOfDay = ts => new Date(ts + OFFSET).toISOString().slice(11, 16);

export function scheduleValid(v) {
  const slots = v.grabSessions;
  const validSlots = slots === undefined || Array.isArray(slots) && slots.length === 1 && slots[0]?.id === defaultGrabSessionId
    && slots.every(s => s && /^[A-Za-z0-9_-]{1,48}$/.test(s.id || '') && typeof s.name === 'string' && s.name.trim() && s.name.length <= 40 && !/[<>\x00-\x1f]/.test(s.name) && validHm(s.start) && validHm(s.end) && minutes(s.start) < minutes(s.end))
    && new Set(slots.map(s => s.id)).size === slots.length
    && [...slots].sort((a,b)=>minutes(a.start)-minutes(b.start)).every((s,i,a)=>i===0 || minutes(s.start)>minutes(a[i-1].end));
  return validSlots && validHm(v.grabStart) && validHm(v.grabEnd) && minutes(v.grabStart) < minutes(v.grabEnd)
    && validHm(v.consignStart) && validHm(v.consignEnd) && minutes(v.consignStart) < minutes(v.consignEnd)
    && Number.isSafeInteger(v.grabLimit) && v.grabLimit >= 1 && v.grabLimit <= 100
    && validGrabCancelMinutes(v.grabCancelMinutes === undefined ? scheduleDefaults.grabCancelMinutes : v.grabCancelMinutes)
    && Number.isSafeInteger(v.registerDailyLimit) && v.registerDailyLimit >= 0 && v.registerDailyLimit <= 100000
    && ['grabSaturday','grabSunday'].every(key => typeof v[key] === 'boolean')
    && profitRulesValid(v);
}

export function grabDayOpen(rules, ts = clock.now()) {
  const weekday = new Date(ts + OFFSET).getUTCDay();
  return weekday === 6 ? rules.grabSaturday === true : weekday === 0 ? rules.grabSunday === true : true;
}
export const grabClosedReason = (rules, ts = clock.now()) => grabDayOpen(rules, ts) ? '' : '今日周末休息，未开放抢购';

export function windowOf(rules, kind, ts = clock.now()) {
  const base = dayStart(ts);
  return { start: base + minutes(rules[kind + 'Start']) * 60000, end: base + minutes(rules[kind + 'End']) * 60000 };
}
// 'before' = today's window has not opened, 'open', 'after' = already closed today.
export function phase(rules, kind, ts = clock.now()) {
  if (kind === 'grab' && !grabDayOpen(rules, ts)) return 'closed';
  const w = windowOf(rules, kind, ts);
  return ts < w.start ? 'before' : ts <= w.end ? 'open' : 'after';
}

export function memberGrabWindow(rules, member, ts = clock.now()) {
  const ordinary = windowOf(rules, 'grab', ts);
  // Keep the early opening in the same Beijing calendar day as the session.
  // A 00:05 opening advanced ten minutes opens at 00:00, never yesterday.
  return { start: Math.max(dayStart(ts), ordinary.start - (rules.emergencyReopen ? 0 : advanceMinutesOf(member)) * 60000), end: ordinary.end };
}
export function memberGrabPhase(rules, member, ts = clock.now()) {
  if (!grabDayOpen(rules, ts)) return 'closed';
  const w = memberGrabWindow(rules, member, ts);
  return ts < w.start ? 'before' : ts <= w.end ? 'open' : 'after';
}

// Browsing opens independently of the per-member purchase permission.
export const grabPreviewMinutes = 30;
export function grabPreviewStart(rules, ts = clock.now()) {
  return Math.max(dayStart(ts), windowOf(rules, 'grab', ts).start - grabPreviewMinutes * 60000);
}
export function grabHallOpen(rules, ts = clock.now()) {
  return grabDayOpen(rules, ts) && ts >= grabPreviewStart(rules, ts) && ts <= windowOf(rules, 'grab', ts).end;
}

// Keep money in cents. Fuel rounds half up; historical profit still truncates.
export const cents = value => Math.round(Number(value) * 100);
export const floorCents = value => Math.floor(Number(value) * 100 + 1e-6) / 100;
export const fuelFee = (price, rules) => Math.floor(cents(price) * Number(rules.fuelRate) / 100 + 0.5 + 1e-8) / 100;
export const profitRulesValid = rules => [rules.fuelRate, rules.consignUpliftRate].every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100) && rules.fuelRate <= rules.consignUpliftRate;
// Independent profitRate values from older clients never override the formula.
export const derivedProfitRate = rules => Math.round((rules.consignUpliftRate - rules.fuelRate) * 1e8) / 1e8;
export const profitFee = (price, rules) => floorCents(Number(price) * derivedProfitRate(rules) / 100);
// Resale totals use whole yuan, half up. Fuel and profit still use cents.
export const upliftPrice = (price, rules) => Math.round(cents(price) * Math.round((100 + Number(rules.consignUpliftRate)) * 100) / 1000000);

// Time object in the shape the recovered H5 "loot" page already understands.
export function lootTime(rules, soldOut, ts = clock.now(), member) {
  const w = memberGrabWindow(rules, member, ts), p = memberGrabPhase(rules, member, ts);
  const closed = p === 'closed' || p === 'after' || (p === 'open' && soldOut);
  const sec = ms => Math.floor(ms / 1000);
  return {
    session_id:rules.grabSessionId || defaultGrabSessionId, session_name:rules.grabSessionName || '每日抢购',
    new_time: sec(ts), start_time: sec(w.start), start_buy_time: sec(w.start), end_time: sec(w.end),
    start_end_time: timeOfDay(w.start), start_end_time1: rules.grabEnd,
    status: closed ? 20 : 10, preview_minutes: grabPreviewMinutes,
    preview_start_time: sec(grabPreviewStart(rules, ts)), can_enter: !closed && grabHallOpen(rules, ts),
    is_grab_day: grabDayOpen(rules, ts), closed_reason: grabClosedReason(rules, ts),
    time: closed ? 0 : p === 'before' ? sec(w.start - ts) : sec(w.end - ts),
  };
}
