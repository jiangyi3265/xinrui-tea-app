import { ok } from './demo/data.mjs';
export const policyTypes = [
  { type: 'register', id: 12, title: '注册协议' }, { type: 'privacy', id: 7, title: '隐私政策' },
  { type: 'notice', id: 10, title: '用户须知' }, { type: 'c2c', id: 9, title: 'C2C个人支付风险' },
  { type: 'entrust', id: 11, title: '委托服务协议' },
];
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '<br>');
function valueOf(store, type) {
  const configured = store.state.content?.policies?.[type.type];
  if (configured) return { ...type, ...configured };
  const legacy = store.state.adminNotices?.find(n => String(n.noticeId ?? n.id) === String(type.id) && String(n.status ?? '0') === '0');
  return { ...type, content: legacy?.noticeContent ?? legacy?.content ?? '' };
}
export function policyRead(store, route, p) {
  if (route !== '/notice/getNoticeInfo') return;
  const type = policyTypes.find(t => String(t.id) === String(p.id ?? p.notice_id));
  if (!type) return;
  const value = valueOf(store, type);
  return ok({ id: type.id, title: type.title, content: value.content ? escape(value.content) : '此内容尚未配置，请联系管理员。' });
}
export function policyAdmin(store, route, p, actor, method) {
  if (route !== '/tea/content/policies') return;
  if (method === 'GET') return { code: 200, data: { rows: policyTypes.map(t => valueOf(store, t)) } };
  const type = policyTypes.find(t => t.type === p.type);
  if (method !== 'PUT' || !type || typeof p.content !== 'string' || p.content.length > 30000) return { code: 400, msg: '请选择协议并填写不超过30000字的正文', data: {} };
  store.state.content.policies ||= {};
  store.state.content.policies[type.type] = { content: p.content.trim(), updatedAt: new Date().toISOString(), updatedBy: actor.userName };
  return { code: 200, msg: '协议内容已保存', data: valueOf(store, type) };
}
