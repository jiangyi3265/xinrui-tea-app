const STATUS = { pending: '待转账', review: '待后台核实', rejected: '凭证被驳回', paid: '收款已确认', mixed:'部分已处理' };
const statusLabel = task => task.platformPayout && task.status==='pending' ? '等待平台付款' : STATUS[task.status] || task.status;
const PHASE = { collecting: '本场尚未结束', cancelling: '等待取消窗口结束', ready: '待生成结算', frozen: '结算审核中', settled: '本场结算已确认' };
const MODE = { perOrder: '平台个人净额付款', teamNet: '团队差额线下付款' };
const array = value => Array.isArray(value) ? value : [];
const eligible = task => !task?.manualOffline && task?.direction === 'pay' && ['pending', 'rejected'].includes(task.status) && !task.missingPayment;
const money = value => value === undefined || value === null || value === '' ? '—' : String(value);
const beijingTime = value => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '以场次设置为准' : date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
};

const draftKey = task => task.merged ? 'merge-'+task.transferIds.join('-') : String(task.transferId);
export function mergeableGroups(tasks) {
  const groups=new Map();
  for(const task of array(tasks).filter(eligible)) {
    const account=JSON.stringify(Object.fromEntries(Object.entries(task.payment || {}).sort(([a],[b])=>a.localeCompare(b))));
    const key=task.businessDate+':'+task.payerId+':'+task.payeeId+':'+account;
    if(!groups.has(key))groups.set(key,[]);groups.get(key).push(task);
  }
  return [...groups.values()].filter(rows=>rows.length>1);
}

export const settlementState = () => ({
  settlementDate: '', settlementSessionId:'', settlementDirection: 'pay', settlementGoodsSide: 'buyer',
  activeTransferId: '', activeTransferIds: [], settlementDrafts: {}, settlementTask: null,
});

export const settlementMethods = {
  async loadSettlement() {
    const version=this.loadVersion, date=this.settlementDate, sessionId=this.settlementSessionId;
    const result = await this.api('/settlement/session', {...(this.settlementDate ? {date:this.settlementDate}:{}),...(this.settlementSessionId?{session_id:this.settlementSessionId}:{})});
    if(version!==this.loadVersion || date!==this.settlementDate || sessionId!==this.settlementSessionId || this.view!=='settlement')return result;
    this.settlementDate = result.date;
    this.settlementSessionId = result.sessionId;
    if(result.personalNet && result.summary?.netDirection==='receive')this.settlementDirection='receive';
    if (this.activeTransferId) {
      const task = await this.api('/settlement/transfer', { transferId: this.activeTransferId, ...(this.activeTransferIds?.length?{transferIds:this.activeTransferIds}:{}) });
      if(version!==this.loadVersion || this.view!=='settlement')return result;
      this.settlementTask=task;
      if(!this.settlementTask.merged)result.tasks = array(result.tasks).map(task => draftKey(task) === String(this.activeTransferId) ? this.settlementTask : task);
    }
    return result;
  },
  changeSettlementDate(value) {
    if (!value || value === this.settlementDate) return;
    this.settlementDate = value;this.settlementSessionId='';this.activeTransferId = '';this.activeTransferIds=[];this.settlementTask = null;this.success = '';this.load();
  },
  changeSettlementSession(value) { if(this.busy || !value || value===this.settlementSessionId)return; this.settlementSessionId=value;this.activeTransferId='';this.activeTransferIds=[];this.settlementTask=null;this.success='';this.load(); },
  openSettlementGroup(tasks) { return this.openSettlement(tasks[0],tasks.map(x=>x.transferId)); },
  async openSettlement(task,transferIds) {
    if (this.busy) return;
    const date = this.settlementDate, sessionId=this.settlementSessionId;
    this.busy = true;this.error = '';this.success = '';
    try {
      const details = await this.api('/settlement/transfer', { transferId: task.transferId, ...(transferIds?.length?{transferIds}:{}) });
      if (this.view !== 'settlement' || this.settlementDate !== date || this.settlementSessionId !== sessionId) return;
      this.activeTransferId = String(details.transferId);this.activeTransferIds=details.merged?details.transferIds:[];this.settlementTask = details;
      if(!details.merged)this.data.tasks = array(this.data.tasks).map(item => String(item.transferId) === this.activeTransferId ? details : item);
      if (!this.settlementDrafts[draftKey(details)]) {
        this.$set(this.settlementDrafts, draftKey(details), { image: '', requestId: crypto.randomUUID(), channel: '' });
      }
      this.$nextTick(() => this.$refs.settlementTop?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    } catch(error) { if (this.view === 'settlement' && this.settlementDate === date && this.settlementSessionId===sessionId) this.error = error.message; }
    finally { this.busy = false; }
  },
  settlementBack() {
    if (!this.activeTransferId) return false;
    this.activeTransferId = '';this.activeTransferIds=[];this.settlementTask = null;this.error = '';this.success = '';return true;
  },
  settlementDraft(task) {
    return this.settlementDrafts[draftKey(task)] || { image: '', requestId: '', channel: '' };
  },
  selectSettlementChannel(task,channel) {
    const key=draftKey(task);
    if (!this.settlementDrafts[key]) this.$set(this.settlementDrafts,key,{image:'',requestId:crypto.randomUUID(),channel});
    else this.$set(this.settlementDrafts[key],'channel',channel);
  },
  async uploadSettlementVoucher(event,task) {
    const input=event.target,file=input.files[0];
    if (!file || this.busy) return;
    this.error='';this.success='';
    if (!eligible(task)) {this.error='当前收付款状态不允许提交凭证，请刷新查看。';input.value='';return;}
    if (!['image/png','image/jpeg'].includes(file.type) || file.size>1024*1024) {this.error='请选择不超过 1 MB 的 JPG 或 PNG 转账截图。';input.value='';return;}
    this.busy=true;
    try {
      const form=new FormData();form.append('file',file);
      const response=await fetch((window.__H5_API_BASE__ || '/app')+'/upload/image',{method:'POST',headers:{token:uni.getStorageSync('TOKEN') || ''},body:form});
      if (!response.ok) throw new Error('图片上传失败，请稍后重试。');
      const body=await response.json();
      if (body.code!==1 || !body.data?.file_path) throw new Error(body.msg || '图片上传失败，请重试。');
      const key=draftKey(task),prior=this.settlementDraft(task);
      this.$set(this.settlementDrafts,key,{...prior,image:body.data.file_path,requestId:crypto.randomUUID()});
      this.success='截图已上传，请核对收款人及'+(task.merged?'合并总金额':'本笔金额')+'后提交审核。';
    } catch(error) {this.error=error.message;}
    finally {this.busy=false;input.value='';}
  },
  async submitSettlementVoucher(task) {
    const draft=this.settlementDraft(task);
    if (this.busy) return;
    if (!eligible(task) || !draft.image) {this.error='请先上传本笔转账的凭证。';return;}
    await this.run(async()=>{
      await this.api('/settlement/voucher',{transferId:task.transferId,...(task.merged?{transferIds:task.transferIds}:{}),payment_voucher:draft.image,request_id:draft.requestId});
      this.$delete(this.settlementDrafts,draftKey(task));
    },'凭证已提交，等待后台核实到账。');
  },
};

function channels(payment={}) {
  const result=[];
  if (payment.bank && payment.bank_name && payment.bank_card) result.push(['bank','银行卡']);
  if (payment.wx_name && (payment.wx_account || payment.wx_image)) result.push(['wx','微信']);
  if (payment.zfb_name && (payment.zfb_account || payment.zfb_image)) result.push(['zfb','支付宝']);
  return result;
}

function renderPayment(h,task,button) {
  const payment=task.payment || {},available=channels(payment),draft=this.settlementDraft(task);
  const channel=available.some(([key])=>key===draft.channel)?draft.channel:available[0]?.[0];
  const row=(label,value,copy=false)=>h('div',{class:'wf-payment-row'},[h('span',label),h('div',[h('strong',value || '未提供'),copy&&value?button('复制',()=>this.copyText(String(value),label+'已复制'),true,{class:'wf-copy',attrs:{'aria-label':'复制'+label}}):null])]);
  if (!available.length || task.missingPayment) return h('div',{class:'wf-settlement-warning',attrs:{role:'status'}},[
    h('strong',task.manualOffline?'请在线下核对收款账户':'收款资料不完整'),h('p',task.manualOffline?'请联系管理员，按对账报表确认收款人和金额。无需上传付款凭证，由后台核实实际到账。':'请联系收款人或管理员补全资料，刷新后再按本页信息转账。')
  ]);
  return h('section',{class:'wf-payment'},[
    h('nav',{class:'wf-payment-tabs',attrs:{'aria-label':'选择收款方式'}},available.map(([key,label])=>button(label,()=>this.selectSettlementChannel(task,key),false,{class:{active:key===channel},attrs:{'aria-pressed':key===channel}}))),
    h('p',{class:'wf-help'},'请向以下收款账户转账，并核对收款人姓名。'),
    channel==='bank'?h('div',[row('收款银行',payment.bank),row('收款户名',payment.bank_name),row('银行卡号',payment.bank_card,true),payment.bank_branch?row('开户支行',payment.bank_branch):null]):h('div',[
      row(channel==='wx'?'微信姓名':'支付宝姓名',payment[channel+'_name']),row(channel==='wx'?'微信账号':'支付宝账号',payment[channel+'_account'],true),
      payment[channel+'_image']?h('figure',{class:'wf-payment-code'},[this.picture(h,payment[channel+'_image'],(channel==='wx'?'微信':'支付宝')+'收款二维码'),h('figcaption','长按二维码保存后，可在对应支付应用中识别。')]):null
    ])
  ]);
}

function renderTaskDetail(h,task,{button}) {
  const draft=this.settlementDraft(task),canUpload=eligible(task),receiving=task.direction==='receive';
  return h('div',{class:'wf-transfer-detail',ref:'settlementTop'},[
    h('section',{class:'wf-transfer-heading'},[
      h('span',{class:['wf-transfer-status','is-'+task.status]},statusLabel(task)),
      h('h2',task.merged?'合并应付金额':receiving?'本笔应收金额':'本笔应付金额'),h('strong',{class:'wf-transfer-amount'},'¥'+money(task.amount)),
      h('p',(receiving?'付款人：':'收款人：')+(receiving?task.payerName:task.payeeName)),
      h('small',task.merged?'合并 '+task.transferIds.length+' 笔付款单，编号：'+task.transferIds.join('、'):'结算编号：'+task.transferId)
    ]),
    task.voucherGroup?.count>1?h('p',{class:'wf-settlement-note'},'同一凭证关联 '+task.voucherGroup.count+' 笔付款单，合计 ¥'+task.voucherGroup.totalAmount+'。'):null,
    task.boundary==='cross_team'?h('p',{class:'wf-settlement-note'},'此笔为跨团队成交，按原收付款双方单独结算，不计入团队内抵扣。'):null,
    task.boundary==='platform'?h('p',{class:'wf-settlement-note'},task.platformPayout?'此笔由平台向您的收款账户付款。':task.personalNet?'此笔为本场个人净应付款，按平台提供的实际账户支付差额。':'此笔为平台供货款，按平台提供的实际账户付款。'):null,
    task.rejectReason?h('div',{class:'wf-settlement-warning',attrs:{role:'alert'}},[h('strong','驳回原因'),h('p',task.rejectReason)]):null,
    receiving?h('div',{class:'wf-settlement-note'},task.status==='paid'?'后台已核实本笔收款。':task.platformPayout?'等待平台付款，您无需上传付款凭证。':'线下交易后，由后台核实实际到账，会员无需提交付款截图。'):renderPayment.call(this,h,task,button),
    task.voucher?h('section',{class:'wf-voucher-record'},[h('h2','已提交的转账凭证'),h('a',{attrs:{href:task.voucher,target:'_blank',rel:'noopener','aria-label':'查看已提交的转账凭证'}},[this.picture(h,task.voucher,'已提交的转账凭证')])]):null,
    task.manualOffline?h('p',{class:'wf-settlement-note'},'无需上传付款凭证。请按报表完成线下交易，等待后台确认收付款。'):null,
    canUpload?h('section',{class:'wf-voucher-editor'},[
      h('h2',task.status==='rejected'?'重新上传转账凭证':'上传转账凭证'),
      draft.image?this.picture(h,draft.image,'待提交的转账截图','wf-voucher-preview'):null,
      h('label',{class:'wf-voucher-upload'},[h('span',draft.image?'更换截图':'＋ 选择转账截图'),h('input',{attrs:{type:'file',accept:'image/png,image/jpeg','aria-label':'上传本笔转账凭证',disabled:this.busy},on:{change:event=>this.uploadSettlementVoucher(event,task)}})]),
      h('p',{class:'wf-help'},'支持 JPG、PNG，大小不超过 1 MB。同一日期向同一收款账户合并转账的多笔订单，可共用一张凭证。'),
      button(this.busy?'处理中…':'确认已转账并提交审核',()=>this.submitSettlementVoucher(task),false,{class:'wf-submit',attrs:{disabled:this.busy || !draft.image}}),
      h('p',{class:'wf-help'},'提交截图后仍需后台核实到账；审核通过后，才会解锁本场商品寄售。')
    ]):null,
    task.status==='review'?h('p',{class:'wf-settlement-note'},'凭证正在审核，请勿重复转账。可刷新查看审核结果。'):null,
    button('刷新审核状态',()=>this.load(),true,{class:'wf-refresh'}),button('返回场次结算',()=>this.settlementBack(),true)
  ]);
}

export function renderSettlement(h,children,{button,submit}) {
  if (this.view!=='settlement') return;
  const data=this.data || {},tasks=array(data.tasks),orders=data.orders || {},summary=data.summary || {};
  if(this.activeTransferId) {
    const task=this.settlementTask || tasks.find(x=>String(x.transferId)===this.activeTransferId);
    if(task)children.push(renderTaskDetail.call(this,h,task,{button}));
    else children.push(this.empty(h,'未找到该笔收付款','请返回场次结算，选择您参与的记录。'));
    return;
  }
  const direction=this.settlementDirection,visibleTasks=tasks.filter(task=>task.direction===direction),goods=array(orders[this.settlementGoodsSide]);
  const phase=data.phase || '',zeroBatches=array(data.batches).filter(batch=>batch.zeroNet);
  children.push(h('div',{class:'wf-settlement-toolbar'},[
    h('label',[h('span','结算日期（北京时间）'),h('input',{attrs:{type:'date','aria-label':'结算日期',disabled:this.busy},domProps:{value:this.settlementDate},on:{change:event=>this.changeSettlementDate(event.target.value)}})]),
    ...(array(data.sessions).length>1?[h('label',[h('span','结算场次'),h('select',{attrs:{'aria-label':'结算场次',disabled:this.busy},domProps:{value:this.settlementSessionId},on:{change:event=>this.changeSettlementSession(event.target.value)}},array(data.sessions).map(s=>h('option',{key:s.sessionId,attrs:{value:s.sessionId}},s.name+' · '+s.start+'–'+s.end)))])]:[]),
    button('刷新',()=>this.load(),true,{attrs:{'aria-label':'刷新场次结算'}})
  ]),h('div',{class:'wf-settlement-mode'},[h('strong',data.legacyPlatformSettlement?'历史逐单线下付款':MODE[data.mode] || '场次结算'),h('span',PHASE[phase] || '状态待确认')]),h('p',{class:'wf-settlement-note'},data.scopeText || '仅以实际成交计算。同一顶级团长下全部层级参与团队内差额结算，燃料费和利润独立记账。'));
  children.push(h('section',{class:'wf-settlement-summary',attrs:{'aria-label':'本场权威结算金额'}},[
    h('dl',[h('div',[h('dt','本场买入'),h('dd','¥'+money(summary.grossBuy))]),h('div',[h('dt','本场卖出'),h('dd','¥'+money(summary.grossSell))]),h('div',[h('dt','已确认付款'),h('dd','¥'+money(summary.paid))]),h('div',[h('dt','已确认收款'),h('dd','¥'+money(summary.received))])]),
    h('div',{class:'wf-settlement-net'},[h('span',summary.netDirection==='receive'?'本场净应收':summary.netDirection==='zero'?'本场收支相抵':'本场净应付'),h('strong','¥'+money(summary.netAmount ?? summary.net))])
  ]));
  if(data.personalNet && summary.netDirection==='receive')children.push(h('p',{class:'wf-settlement-note'},'本场净应收，无需向平台上传付款凭证。请按报表与平台在线下核对收款账户，等待平台付款。'));
  if(data.legacyPlatformSettlement)children.push(h('p',{class:'wf-settlement-note'},'本场已开始收付，沿用原付款单；净额仅作汇总，仍按未完成的原单据收付款。'));
  if(phase==='collecting')children.push(h('div',{class:'wf-settlement-warning',attrs:{role:'status'}},[h('strong','本场尚未结束，暂不能生成结算'),h('p','场次结束时间：'+beijingTime(data.endAt)+'（北京时间）')]))
  else if(phase==='cancelling')children.push(h('div',{class:'wf-settlement-warning',attrs:{role:'status'}},[h('strong','等待本场订单的取消期限全部结束'),h('p','可生成结算时间：'+beijingTime(data.readyAt)+'之后（北京时间）。需要取消订单请到仓库展开订单详情。')]));
  else if(phase==='ready')children.push(h('section',{class:'wf-settlement-generate'},[h('p','本场抢购及取消窗口已结束，系统自动生成结算。可刷新查看或点击重新读取。'),button(this.busy?'正在生成…':'生成本场结算',()=>submit('/settlement/generate',{date:data.date,session_id:data.sessionId},'本场结算已生成，请逐笔核对并完成转账。'),false,{class:'wf-submit'})]));
  children.push(h('nav',{class:'wf-tabs wf-settlement-tabs',attrs:{'aria-label':'本场商品'}},[['seller','本场售出'],['buyer','本场买入']].map(([side,label])=>button(label,()=>{this.settlementGoodsSide=side;},false,{class:{active:side===this.settlementGoodsSide},attrs:{'aria-pressed':side===this.settlementGoodsSide}}))),
    goods.length?h('div',{class:'wf-settlement-goods',attrs:{'aria-label':'本场商品列表'}},goods.map(goods=>h('article',{class:'wf-settlement-goods-item',key:goods.tradeId || goods.orderId},[this.picture(h,goods.goodsImage,goods.goodsName),h('h2',goods.goodsName),h('strong','¥'+money(goods.amount)),h('small',goods.status==='settled'?'收款已确认':'待确认收款')]))):this.empty(h,this.settlementGoodsSide==='buyer'?'本场没有买入商品':'本场没有售出商品'));
  if(!['collecting','cancelling','ready'].includes(phase)) {
    children.push(h('nav',{class:'wf-tabs wf-settlement-tabs',attrs:{'aria-label':'收付款明细'}},[['pay','我应付'],['receive','我应收']].map(([id,label])=>button(label+'（'+tasks.filter(task=>task.direction===id).length+'笔）',()=>{this.settlementDirection=id;},false,{class:{active:id===direction},attrs:{'aria-pressed':id===direction}}))));
    if(direction==='pay')children.push(...mergeableGroups(tasks).map(group=>h('section',{class:'wf-settlement-generate'},[
      h('h2','向'+group[0].payeeName+'合并付款'),h('p',group.length+' 笔合计 ¥'+(group.reduce((sum,x)=>sum+Math.round(Number(x.amount)*100),0)/100).toFixed(2)+'，一次转账并提交一张凭证。'),
      button('合并付款（'+group.length+'笔）',()=>this.openSettlementGroup(group),false,{class:'wf-submit'})
    ])));
    children.push(...visibleTasks.map(task=>h('article',{class:'wf-transfer-card',key:task.transferId},[
      h('div',{class:'wf-transfer-card-head'},[h('h2',(direction==='pay'?'收款人：':'付款人：')+(direction==='pay'?task.payeeName:task.payerName)),h('span',{class:['wf-transfer-status','is-'+task.status]},statusLabel(task))]),
      h('dl',[h('div',[h('dt',direction==='pay'?'应付金额':'应收金额'),h('dd',{class:'wf-transfer-price'},'¥'+money(task.amount))]),h('div',[h('dt',task.manualOffline?'结算方式':task.platformPayout?'平台打款凭证':'转账凭证'),h('dd',task.manualOffline?'线下交易，后台确认':task.bulkPayout?'平台已登记':task.voucher?'已上传':task.platformPayout?'等待平台登记':'未上传')])]),
      task.boundary==='cross_team'?h('p',{class:'wf-help'},'跨团队成交，单独结算'):null,
      task.missingPayment&&!task.manualOffline?h('p',{class:'wf-settlement-warning'},'收款资料待补全'):null,
      task.rejectReason?h('p',{class:'wf-settlement-warning'},'驳回原因：'+task.rejectReason):null,
      button(task.direction==='pay'&&eligible(task)?(task.status==='rejected'?'重新上传凭证':'查看收款信息并上传凭证'):'查看收付款详情',()=>this.openSettlement(task),task.status==='paid')
    ])));
    if(!visibleTasks.length)children.push(this.empty(h,direction==='pay'?'本场无需向外转账':'本场暂无应收转账',direction==='pay'&&tasks.some(task=>task.direction==='receive')?'请切换“我应收”，查看付款人及后台确认状态。':''));
    if(zeroBatches.length)children.push(h('div',{class:'wf-settlement-note'},[h('strong',data.personalNet?'本场收支相抵，无需转账':'团队内净额为 0，无需团队内转账'),h('p',data.canConsign?'后台已确认零净额结算。':'零净额结算仍需后台确认，确认后才能寄售。')]))
    if(array(orders.buyer).length)children.push(h('section',{class:'wf-settlement-consign'},[
      h('p',data.canConsign?'本场相关收付款已全部通过后台确认，系统将在每日寄售时间内自动转寄售。':'本场相关收付款全部由后台确认后，系统按每日寄售时间自动转寄售。'),
      button('本场商品一键寄售',()=>submit('/warehouse/consignAll',{date:data.date,session_id:data.sessionId},'本场可寄售商品已提交寄售。'),false,{class:'wf-submit',attrs:{disabled:this.busy || !data.canConsign}})
    ]));
  }
}

