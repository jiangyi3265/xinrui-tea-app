import fs from 'node:fs';
import path from 'node:path';
import { now, clone } from './demo/data.mjs';

const fields = { bank: ['bank','bank_name','bank_card','bank_branch'], wx: ['wx_name','wx_account','wx_image'], zfb: ['zfb_name','zfb_account','zfb_image'] };
const allFields = Object.values(fields).flat();
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[<>\x00-\x1f]/.test(value);
const fail = msg => ({ code: 400, msg, data: {} });
const ok = (data = {}, msg = '平台收款资料已保存') => ({ code: 200, msg, data });
// JPEG's end marker terminates the image, not necessarily the file. Some
// exported collection codes append metadata after it. Walk segment boundaries
// so an EOI inside an APP thumbnail cannot make a truncated image pass.
function completeJpeg(bytes) {
  if (bytes[0] !== 255 || bytes[1] !== 216) return false;
  let offset = 2, frame = false, scan = false;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 255) return false;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 217) return frame && scan;
    if (marker === 1) continue;
    if (!marker || marker === 216 || marker >= 208 && marker <= 215 || offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset), end = offset + length;
    if (length < 2 || end > bytes.length) return false;
    if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)) {
      if (length < 8 || !bytes.readUInt16BE(offset + 3) || !bytes.readUInt16BE(offset + 5) || !bytes[offset + 7] || length !== 8 + 3 * bytes[offset + 7]) return false;
      frame = true;
    }
    offset = end;
    if (marker === 218) {
      if (!frame || length < 6) return false;
      scan = true;
      while (offset < bytes.length) {
        if (bytes[offset] !== 255) { offset++; continue; }
        let next = offset + 1;
        while (bytes[next] === 255) next++;
        // Entropy data uses FF00 escaping and optional restart markers.
        if (bytes[next] === 0 || bytes[next] >= 208 && bytes[next] <= 215) offset = next + 1;
        else break;
      }
    }
  }
  return false;
}
function uploadedImage(value) {
  if (typeof value !== 'string' || !/^\/profile\/upload\/[A-Za-z0-9_/-]+\.(png|jpe?g)$/i.test(value)) return false;
  try {
    const root = fs.realpathSync(process.env.TEA_UPLOAD_DIR || './uploads');
    const file = fs.realpathSync(path.resolve(root, value.slice('/profile/'.length)));
    const relative = path.relative(root, file), stat = fs.statSync(file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !stat.isFile() || stat.size > 1024 * 1024 || stat.size < 16) return false;
    const bytes = fs.readFileSync(file);
    return bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || completeJpeg(bytes);
  } catch { return false; }
}
export function platformPaymentAdmin(store, route, params, actor, method) {
  if (route !== '/tea/content/platform-payment') return null;
  const payment = store.state.content?.store?.pay || {};
  const view = () => ({ payment: Object.fromEntries(allFields.filter(key => typeof payment[key] === 'string').map(key => [key, payment[key]])), updatedAt: store.state.platformPaymentUpdated?.at || '', updatedBy: store.state.platformPaymentUpdated?.by || '' });
  if (method === 'GET') return ok(view(), '查询成功');
  if (method !== 'PUT') return fail('请使用保存操作更新平台收款账户');
  const channel = params.channel, keys = typeof channel === 'string' && Object.hasOwn(fields, channel) ? fields[channel] : null;
  if (!keys || !params.value || typeof params.value !== 'object' || Array.isArray(params.value)) return fail('请选择银行卡、微信或支付宝收款方式');
  const value = Object.fromEntries(keys.map(key => [key, typeof params.value[key] === 'string' ? params.value[key].trim() : '']));
  if (channel === 'bank') {
    if (!text(value.bank, 60) || !text(value.bank_name, 40) || !/^\d{12,30}$/.test(value.bank_card) || value.bank_branch && !text(value.bank_branch, 120)) return fail('请填写开户银行、开户姓名和12至30位银行卡号');
  } else {
    if (!text(value[channel + '_name'], 40) || value[channel + '_account'] && !text(value[channel + '_account'], 120)) return fail('请填写收款人姓名及有效账号');
    if (!uploadedImage(value[channel + '_image'])) return fail('请通过上传按钮添加有效的 JPG 或 PNG 收款码，大小不超过1 MB');
  }
  const before = clone(payment), next = { ...payment, ...value };
  store.state.content ||= {}; store.state.content.store ||= {};
  store.state.content.store.pay = next;
  store.state.platformPaymentUpdated = { at: now(), by: actor.userName, channel };
  (store.state.platformPaymentHistory ||= []).push({ ...store.state.platformPaymentUpdated, operatorId: actor.userId, before: Object.fromEntries(keys.map(key => [key, before[key] || ''])), after: clone(value) });
  return ok({ payment: Object.fromEntries(allFields.filter(key => typeof next[key] === 'string').map(key => [key, next[key]])), updatedAt: store.state.platformPaymentUpdated.at, updatedBy: actor.userName }, '平台收款资料已保存，已含完整资料的付款单保留原账户');
}
