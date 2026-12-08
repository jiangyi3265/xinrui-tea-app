import crypto from 'node:crypto';
import { clock, dayKey, dayStart, validHm, scheduleDefaults, selectGrabRules, windowOf, grabSessionKey, isEmergencyReopen, grabDayOpen } from './schedule.mjs';

const path = '/tea/content/grab-reopen';
const ok = (data, msg = '操作成功') => ({code:200, data, msg});
const fail = msg => ({code:400, data:{}, msg});
const rawRules = store => ({...scheduleDefaults,...store.state.content?.business});
const current = (store,day=dayKey(clock.now())) => store.state.offlineSessions?.[grabSessionKey(day,'reopen')];
const dateAt = day => Date.parse(day+'T12:00:00+08:00');
const validDate = day => typeof day==='string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(dateAt(day)) && dayKey(dateAt(day))===day;
const startsAt = s => Date.parse(s.day+'T'+s.grabStart+':00+08:00');
const hasTrades = (store,s) => (store.state.offlineTrades || []).some(t=>t.day===s.day && t.sessionId===s.sessionId);
const editable = (store,s) => !s || s.kind==='emergencyReopen' && (s.status==='cancelled' || clock.now()<startsAt(s)) && !hasTrades(store,s);
function revision(store,day) {
  return crypto.createHash('sha256').update(JSON.stringify([day,rawRules(store),store.state.offlineSessions?.[day],current(store,day)])).digest('hex');
}
function view(store,day,planning=false) {
  const session=current(store,day), rules=selectGrabRules(store.state,rawRules(store),'default',dateAt(day)), normal=windowOf(rules,'grab',dateAt(day));
  const active=isEmergencyReopen(session), now=clock.now();
  return {day,today:dayKey(now),maxDate:dayKey(now+365*86400000),serverNow:now,revision:revision(store,day),normalStart:rules.grabStart,normalEnd:rules.grabEnd,normalOpen:grabDayOpen(rules,dateAt(day)),
    canSchedule:day>=dayKey(now) && day<=dayKey(now+365*86400000) && (planning || now>normal.end) && editable(store,session),canCancel:active && editable(store,session),
    ...(planning ? {plans:Object.values(store.state.offlineSessions || {}).filter(s=>isEmergencyReopen(s) && s.day>=dayKey(now)).sort((a,b)=>a.day.localeCompare(b.day)).map(s=>({day:s.day,start:s.grabStart,end:s.grabEnd}))} : {}),
    session: session ? {sessionId:session.sessionId,start:session.grabStart,end:session.grabEnd,quotaMode:session.quotaMode,
      status:!active?'cancelled':now<startsAt(session)?'scheduled':now<=session.endAt?'open':'ended',reason:session.reason,createdBy:session.createdBy,updatedBy:session.updatedBy,grabLimit:session.grabLimit} : null};
}

function overlapsNormal(state,business,session) {
  const ts=dateAt(session.day), r=selectGrabRules(state,business,'default',ts);
  if(!grabDayOpen(r,ts))return false;
  const normal=windowOf(r,'grab',ts), start=startsAt(session), end=session.endAt;
  // Preserve the existing ten-minute member early-access allowance too.
  return start<=normal.end && end>=Math.max(dayStart(ts),normal.start-10*60000);
}
export function grabPlanConflict(state,business) {
  const conflict=Object.values(state.offlineSessions || {}).find(s=>isEmergencyReopen(s) && s.planned && s.day>=dayKey(clock.now()) && overlapsNormal(state,business,s));
  return conflict ? `${conflict.day} 已安排临时抢购 ${conflict.grabStart}–${conflict.grabEnd}，每日时段（含提前10分钟）不能与其重叠，请先调整临时安排` : '';
}

export function grabReopenAdmin(store,route,p,actor,method) {
  const planning=route==='/tea/content/grab-plan';
  if(route!==path && !planning)return;
  if(!actor || !Number.isSafeInteger(Number(actor.userId)) || Number(actor.userId)<=0)return {code:403,msg:'仅管理员可设置补开抢购'};
  const day=planning ? p.date || dayKey(clock.now()) : dayKey(clock.now());
  if(!validDate(day))return fail('请选择有效的北京时间日期');
  if(method==='GET')return ok(view(store,day,planning));
  if(method!=='PUT')return fail('请使用后台补开抢购设置入口');
  const existing=current(store,day), action=p.action || 'schedule';
  if(p.date!==day || day<dayKey(clock.now()) || day>dayKey(clock.now()+365*86400000))return fail(planning?'仅可安排今天至未来365天，请重新选择日期':'仅可设置北京时间今天的补开，请刷新页面');
  if(!['schedule','cancel'].includes(action))return fail('操作无效');
  if(!/^[A-Za-z0-9_-]{8,80}$/.test(p.request_id || ''))return fail('请求编号无效，请刷新页面');
  const payload=JSON.stringify([action,p.date,p.start,p.end,p.quotaMode,p.reason]);
  if(existing?.lastRequestId===p.request_id) return existing.lastRequestPayload===payload ? ok(view(store,day,planning),'该操作已保存，未重复补开') : fail('同一请求不能更改补开参数');
  if(p.revision!==revision(store,day))return fail('设置已变化，请刷新补开信息后重新确认');
  if(!editable(store,existing))return fail('补开已开始或已有订单，不能修改；每天最多补开一次');
  if(action==='cancel') {
    if(!isEmergencyReopen(existing))return fail('没有待开始的补开');
    Object.assign(existing,{status:'cancelled',updatedAt:new Date(clock.now()).toISOString(),updatedBy:actor.userName,lastRequestId:p.request_id,lastRequestPayload:payload});
    return ok(view(store,day,planning),'已取消临时安排，原场次记录保留');
  }
  const r=selectGrabRules(store.state,rawRules(store),'default',dateAt(day));
  if(!planning && clock.now()<=windowOf(r,'grab').end)return fail('每日原场次结束后才能安排补开');
  if(!validHm(p.start)||!validHm(p.end)||p.start>=p.end)return fail('请填写同一天有效的起止时间，开始须早于结束');
  const start=Date.parse(day+'T'+p.start+':00+08:00'),end=Date.parse(day+'T'+p.end+':00+08:00');
  if(start<=clock.now()+60000)return fail('请将开始时间设置在服务器当前时间至少1分钟之后');
  if(!['dailyRemaining','independent'].includes(p.quotaMode))return fail('请选择补开限抢规则');
  if(planning && p.quotaMode!=='dailyRemaining')return fail('临时抢购沿用当天剩余次数，不额外增加限抢额度');
  if(planning && overlapsNormal(store.state,rawRules(store),{day,grabStart:p.start,endAt:end}))return fail('临时时间不能与每日抢购及其提前10分钟时段重叠，请选择其他时间');
  if(typeof p.reason!=='string'||!p.reason.trim()||p.reason.length>200||/[<>\x00-\x1f]/.test(p.reason))return fail('请填写200字以内的补开原因');
  const rules=rawRules(store),mode=['perOrder','teamNet'].includes(rules.settlementMode)?rules.settlementMode:'perOrder';
  store.state.offlineSessions ||= {};
  // Pin an empty original session too, so editing tomorrow's normal schedule
  // cannot accidentally open the ordinary room again on the same day.
  if(day===dayKey(clock.now()) && clock.now()>windowOf(r,'grab').end)store.state.offlineSessions[day] ||= {day,sessionId:'default',name:'每日抢购',mode,routingVersion:mode==='perOrder'?3:2,
    grabStart:r.grabStart,grabEnd:r.grabEnd,endAt:windowOf(r,'grab').end,grabSaturday:r.grabSaturday,grabSunday:r.grabSunday,status:'frozen',createdAt:new Date(clock.now()).toISOString()};
  const session={day,sessionId:'reopen',name:planning?'临时抢购':'今日补开抢购',kind:'emergencyReopen',planned:planning || !!existing?.planned,mode,routingVersion:mode==='perOrder'?3:2,
    grabStart:p.start,grabEnd:p.end,endAt:end,grabSaturday:true,grabSunday:true,status:'collecting',quotaMode:p.quotaMode,
    fuelRate:rules.fuelRate,consignUpliftRate:rules.consignUpliftRate,grabLimit:rules.grabLimit,reason:p.reason.trim(),createdAt:existing?.createdAt || new Date(clock.now()).toISOString(),createdBy:existing?.createdBy || actor.userName,
    updatedAt:new Date(clock.now()).toISOString(),updatedBy:actor.userName,lastRequestId:p.request_id,lastRequestPayload:payload};
  store.state.offlineSessions[grabSessionKey(day,'reopen')]=session;
  return ok(view(store,day,planning),planning?'临时抢购时间已保存，到时自动开放':'今日补开时间已保存，到时自动开放');
}
