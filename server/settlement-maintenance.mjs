import { clock, phase, sessionIdOf } from './schedule.mjs';
import { generateOffline, settlementReadyAt } from './offline-settlement.mjs';
import { consignable, listItem, defaultSalePrice } from './grab.mjs';

export function generateClosedSettlements(store) {
  let generated = 0;
  for (const session of Object.values(store.state.offlineSessions || {})) {
    if (session.status === 'frozen' || session.status === 'cancelled' || clock.now() <= session.endAt) continue;
    session.reportReadyAt ||= new Date(clock.now()).toISOString();
    if (clock.now() <= settlementReadyAt(store,session)) continue;
    const result=generateOffline(store,session.day,null,sessionIdOf(session));
    if (result.code !== 1) throw new Error('场次自动结算生成失败：'+result.msg);
    generated++;
  }
  return generated;
}

// Only sessions without any submitted evidence or completed receipt may be replanned.
export function upgradeUnpaidSessions(store) {
  const changed=[];
  for (const session of Object.values(store.state.offlineSessions || {})) {
    if(session.mode!=='perOrder'||session.routingVersion>=3||session.netMigrationChecked)continue;
    const selected=x=>x.day===session.day&&sessionIdOf(x)===sessionIdOf(session);
    const transfers=(store.state.offlineTransfers||[]).filter(selected),batches=(store.state.offlineBatches||[]).filter(selected);
    const started=transfers.some(t=>t.status!=='pending'||t.voucher||t.submissions?.length||t.submittedAt||t.reviewedAt||t.bulkPayoutId)
      ||batches.some(b=>b.status==='settled')||(store.state.offlineTrades||[]).some(t=>selected(t)&&t.status==='settled');
    session.netMigrationChecked=started?'kept-original':'personal-net';
    if(started)continue;
    const wasFrozen=session.status==='frozen';
    const record={day:session.day,sessionId:sessionIdOf(session),at:new Date(clock.now()).toISOString(),previousRouting:session.routingVersion||1,transfers:transfers.map(t=>({id:t.id,payerId:t.payerId,payeeId:t.payeeId,amount:t.amount})),batchIds:batches.map(b=>b.id)};
    store.state.offlineTransfers=(store.state.offlineTransfers||[]).filter(t=>!selected(t));
    store.state.offlineBatches=(store.state.offlineBatches||[]).filter(t=>!selected(t));
    for(const t of store.state.offlineTrades||[])if(selected(t)&&t.status==='pending'){t.batchId=null;t.routingVersion=3}
    session.routingVersion=3;session.status='collecting';delete session.frozenAt;
    if(wasFrozen){const generated=generateOffline(store,session.day,null,sessionIdOf(session));if(generated.code!==1)throw new Error('Unpaid settlement migration failed')}
    (store.state.settlementRoutingMigrations||=[]).push(record);changed.push(session.day);
  }
  return changed;
}

export function automaticConsignment(store,rules) {
  if(phase(rules,'consign')!=='open')return {items:0,members:0};
  const ready=new Set();
  const batches=store.state.offlineBatches||[];
  for(const batch of batches){const key=batch.day+'@'+sessionIdOf(batch);if(batches.filter(b=>b.day===batch.day&&sessionIdOf(b)===sessionIdOf(batch)).every(b=>b.status==='settled'))ready.add(key)}
  let items=0;const members=new Set();
  for(const user of store.state.users){
    for(const w of user.warehouse.filter(consignable)){
      if(w.offlineTradeId&&!ready.has(w.grab_day+'@'+sessionIdOf(w)))continue;
      const error=listItem(store,user,w,defaultSalePrice(w,rules),rules,{userName:'系统自动寄售'});
      if(error)continue;
      w.listing_method='automatic';w.automaticallyListedAt=new Date(clock.now()).toISOString();items++;members.add(user.member_id);
      for (const child of user.warehouse.filter(item=>w.splitChildIds?.includes(item.order_id))) Object.assign(child,{listing_method:'automatic',automaticallyListedAt:w.automaticallyListedAt});
    }
  }
  return {items,members:members.size};
}
