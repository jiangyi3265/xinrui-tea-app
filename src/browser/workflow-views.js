// The five reference layouts have distinct structures and use server-owned data.
export function renderReferencePage(h,children,{field,button,submit}) {
  const tabs=(items,active,action,extra='')=>h('nav',{class:['wf-tabs',extra],attrs:{'aria-label':this.view==='account'?'收款方式':'订单身份'}},items.map(([id,label])=>button(label,()=>action(id),false,{class:{active:active===id},attrs:{'aria-pressed':active===id}})));
  if(this.view==='account') {
    const labels={bank:'银行卡',wx:'微信',zfb:'支付宝'},tab=this.payTab,imageKey=tab+'_image';
    const payload=()=>tab==='bank'?{bank:this.form.bank,bank_name:this.form.bank_name,bank_card:this.form.bank_card,bank_branch:this.form.bank_branch,mobile:this.form.mobile,pay_password:this.form.pay_password}:{[tab+'_name']:this.form[tab+'_name'],[tab+'_account']:this.form[tab+'_account'],[tab+'_mobile']:this.form[tab+'_mobile'],[imageKey]:this.form[imageKey],pay_password:this.form.pay_password};
    children.push(tabs(Object.entries(labels),tab,k=>{this.payTab=k;this.form.pay_password='';this.error='';this.success='';},'wf-pay-tabs'));
    const fields=tab==='bank'?[field('bank','开户银行','text','请输入开户银行'),field('bank_name','开户姓名','text','请输入开户人姓名'),field('bank_card','银行卡号','text','请输入银行卡号'),field('bank_branch','开户支行','text','选填'),field('mobile','手机号','tel','选填')]:[field(tab+'_mobile','手机号','tel','选填'),field(tab+'_name',labels[tab]+'姓名','text','请输入收款人姓名'),field(tab+'_account',labels[tab]+'账号','text','请输入'+labels[tab]+'账号')];
    children.push(h('div',{class:'wf-pay-form'},fields));
    if(tab!=='bank') children.push(h('div',{class:'wf-upload'},[
      this.form[imageKey]?this.picture(h,this.form[imageKey],labels[tab]+'收款二维码'):null,
      h('label',[h('span',this.form[imageKey]?'更换收款二维码':'＋ 上传'+labels[tab]+'收款二维码'),h('input',{attrs:{type:'file',accept:'image/png,image/jpeg,image/gif,image/webp,.jpg,.jpeg,.png,.gif,.webp','aria-label':'上传'+labels[tab]+'收款二维码',disabled:this.busy},on:{change:e=>this.upload(e,imageKey)}})]),
      h('small','支持 JPG、PNG、GIF、WebP，原图最大 10 MB，上传时自动压缩。请保留完整、清晰的二维码。')
    ]));
    children.push(h('div',{class:'wf-pay-form'},[field('pay_password','交易密码','password','请输入交易密码')]),button('保存',()=>submit('/member/setPay',payload(),labels[tab]+'收款方式已保存'),false,{class:'wf-submit'}),h('p',{class:'wf-account-note'},'每种收款方式单独保存。请确认姓名、账号和二维码属于同一收款人。'));
  }
  if(this.view==='warehouse') {
    const hasOffline=this.rows.some(x=>x.offlineTradeId || x.payment_method==='offline');
    const openSession=item=>uni.navigateTo({url:'/pages/loot/sessionSettle'+(item?.grab_day?'?date='+encodeURIComponent(item.grab_day)+'&session_id='+encodeURIComponent(item.grab_session_id || 'default'):'')});
    children.push(tabs([[0,'买方'],[1,'卖方']],this.side,id=>this.setSide(id)));
    if(this.side===0) children.push(h('div',{class:'wf-warehouse-tools'},[h('small','显示今天抢到的商品及仍可取消的历史订单'),hasOffline?button('场次结算',()=>openSession(this.rows.find(x=>x.offlineTradeId || x.payment_method==='offline'))):this.rows.some(x=>x.pay_status==='结算完毕')?button('全部库存寄售',()=>submit('/warehouse/consignAll',{pay_password:this.form.pay_password},'已提交全部库存寄售')):null]),!hasOffline&&this.rows.some(x=>x.pay_status==='结算完毕')?h('p',{class:'wf-help'},'全部库存寄售会包含历史可寄售库存；只寄售当前商品请展开订单详情。'):null);
    if(this.selected) {
      const action=this.form.action;
      children.push(h('section',{class:'wf-form-panel',ref:'warehouseForm'},[
        h('h2',({listing:'寄售',delivery:'提货',split:'拆分',pay:'余额支付'})[action]+' · '+this.selected.goods_name),
        action==='listing'?h('p','默认寄售价上浮 '+(this.quote.uplift_rate ?? 3)+'%，本次服务费 ¥'+(this.form.quoted_fee ?? '读取中')+'。寄售商品由管理员维护上下架。'):null,
        action==='listing'?field('sale_price','整批寄卖总价','number'):null,
        action==='split'?field('quantity','拆分件数','number'):null,
        action==='delivery'?h('label',[h('span','收货地址'),h('select',{attrs:{'aria-label':'收货地址'},domProps:{value:this.form.address_id || ''},on:{change:e=>this.$set(this.form,'address_id',e.target.value)}},[h('option',{attrs:{value:''}},this.addresses.length?'请选择收货地址':'请先添加收货地址'),...this.addresses.map(a=>h('option',{attrs:{value:a.address_id}},a.name+' '+a.phone+' '+a.detail))])]):null,
        action==='delivery'&&!this.addresses.length?button('添加地址',()=>uni.navigateTo({url:'/pages/personal/AddressList'}),true):null,
        ['listing','pay'].includes(action)?field('pay_password',action==='listing'?'交易密码（修改价格时必填）':'交易密码','password'):null,
        button(this.choosing?'读取中…':'确认提交',()=>this.submitWarehouse(),false,{attrs:{disabled:this.busy || this.choosing}}),button('取消',()=>{this.selected=null;},true)
      ]));
    }
    children.push(h('div',{class:'wf-product-grid'},this.rows.map(x=>{
      const expanded=this.expanded===x.order_id,price=this.side===1?(x.pay_status==='已售出'?x.sold_price || x.sale_price:x.sale_price):x.pay_price;
      return h('article',{key:x.order_id,class:'wf-product'},[
        this.picture(h,x.image || x.goods_image,x.goods_name,'wf-product-image'),h('h2',x.goods_name),h('div',{class:'wf-product-meta'},[h('strong','¥'+(price || '0.00')),h('span',x.pay_status_text || x.pay_status)]),
        button(expanded?'收起详情 ▴':'订单详情 ▾',()=>{this.expanded=expanded?null:x.order_id;},false,{class:'wf-card-toggle',attrs:{'aria-expanded':expanded}}),
        expanded?h('div',{class:'wf-product-detail'},[
          h('p','订单 '+x.order_no),h('p','数量 '+(x.goods_num || 1)+' 件'),
          this.side===0&&x.pay_status==='待支付'&&Number.isFinite(x.cancelUntil)?h('div',[
            h('p',{class:'wf-help'},this.cancellationHint(x)),
            this.canCancelOrder(x)?button('取消订单',()=>this.cancelOrder(x),true):null
          ]):null,
          this.side===0&&x.pay_status==='结算完毕'?h('div',[button('寄售',()=>this.choose(x,'listing')),button('提货',()=>this.choose(x,'delivery'),true),Number(x.goods_num)>1?button('拆分',()=>this.choose(x,'split'),true):null]):null,
          this.side===0&&(x.offlineTradeId || x.payment_method==='offline')?button(x.settlement_state==='settled'?'查看场次结算':'线下付款与凭证',()=>openSession(x),true):null,
          this.side===0&&x.pay_status==='待支付'&&!x.offlineTradeId&&x.payment_method!=='offline'?button('余额支付',()=>this.choose(x,'pay')):null,
          x.delivery_order_id?button('查看提货订单',()=>uni.navigateTo({url:'/pages/order/shoporder?showTab=all'}),true):null
        ]):null
      ]);
    })));
    if(!this.rows.length) children.push(this.empty(h,this.side===0?'今天还没有抢购商品':'暂无寄售商品',this.side===0?'成功抢到的商品会显示在这里。':'当前寄售商品会显示在这里。'));
  }
  if(this.view==='team') {
    const summary=this.data.summary || {};
    children.push(h('div',{class:'wf-team-summary'},[h('div',[h('strong','¥'+(summary.totalPerformance || '0.00')),h('span','直属粉丝累计业绩')]),h('div',[h('strong',String(summary.memberCount || 0)),h('span','直属粉丝人数')])]),h('p',{class:'wf-help'},'仅显示直接邀请的会员。业绩按已收货的余额支付商城订单统计。'));
    children.push(...this.rows.map(x=>h('article',{class:'wf-team-member',key:x.memberId},[
      x.avatar?this.picture(h,x.avatar,x.nickName+'的头像','wf-avatar'):h('span',{class:'wf-avatar',attrs:{'aria-hidden':'true'}},(x.nickName || '会').slice(0,1)),
      h('div',[h('div',{class:'wf-member-top'},[h('div',[h('h2',x.nickName || '会员'),h('span',{class:'wf-relation'},x.relation==='direct'?'直属':'间接')]),h('span',{class:'wf-member-performance'},'业绩：'+x.performance)]),h('small',x.mobile || ''),h('div',{class:'wf-member-bottom'},[h('span','邀请人：'+(x.inviterName || '未绑定')),h('span',(x.joinedAt || '时间未记录')+(x.joinedAt?' 加入':''))])])
    ])));
    if(!this.rows.length) children.push(this.empty(h,'暂无团队成员','邀请好友注册后，可在这里查看成员和业绩。'),button('邀约二维码',()=>this.switchView('share'),true));
  }
  if(this.view==='distribution') {
    const summary=this.data.summary || {},orders=this.data.orders?.[this.side===0?'buyer':'seller'] || [];
    children.push(h('div',{class:'wf-distribution-summary'},[h('p','累计佣金'),h('strong',[h('small','¥'),summary.totalCommission || '0.00'])]),h('div',{class:'wf-shortcuts'},[
      button([h('span',{class:'wf-shortcut-icon',attrs:{'aria-hidden':'true'}},'¥'),h('span',[h('strong','我的佣金 ›'),h('small','查看佣金明细')])],()=>this.switchView('commission')),
      button([h('span',{class:'wf-shortcut-icon',attrs:{'aria-hidden':'true'}},'♙'),h('span',[h('strong','我的粉丝 ›'),h('small','查看 '+(summary.memberCount || 0)+' 位成员')])],()=>this.switchView('team'))
    ]),tabs([[0,'买方'],[1,'卖方']],this.side,id=>this.setSide(id),'wf-distribution-tabs'));
    children.push(...orders.map(x=>h('article',{class:'wf-order-card',key:x.orderId},[
      h('div',{class:'wf-order-heading'},[h('span',x.orderNo),h('small',x.status)]),h('div',{class:'wf-order-main'},[
        this.picture(h,x.goodsImage,x.goodsName),h('div',[h('h2',x.goodsName),h('div',{class:'wf-order-money'},[h('div',['价格',h('strong','¥'+x.price)]),h('div',['利润',h('strong','¥'+x.profit)])])])
      ]),h('div',{class:'wf-order-owner'},[h('span','归属人：'+(x.ownerName || '未记录')),h('span','购买人：'+(x.buyerName || '未成交'))]),h('div',{class:'wf-order-foot'},[h('span','下单时间：'+(x.createdAt || '未记录')),h('span',{class:'wf-order-kind'},this.side===0?'买单':'卖单')])
    ])));
    if(!orders.length) children.push(this.empty(h,this.side===0?'暂无买方订单':'暂无卖方订单','订单成交与利润以实际记录为准。'));
  }
  if(this.view==='commission') {
    children.push(h('p','累计佣金'),h('p',{class:'wf-commission-total'},'¥'+(this.data.total_profit || '0.00')),...this.rows.map(x=>h('article',{class:'wf-record',key:x.id},[h('h2',x.goods_name || '订单佣金'),h('p','¥'+(x.amount || x.profit || '0.00')+' · '+(x.status_text || '已结算')),h('small','订单 '+(x.order_no || x.order_id)),h('small',x.create_time)])));
    if(!this.rows.length) children.push(this.empty(h,'暂无佣金记录','订单产生的实际佣金到账后，会显示在这里。'));
    if(Number(this.data.total)>20)children.push(h('nav',{class:'wf-pagination',attrs:{'aria-label':'佣金分页'}},[button('上一页',()=>{this.commissionPage--;this.load();},true,{attrs:{disabled:this.busy || this.commissionPage<=1}}),h('small','第 '+this.commissionPage+' 页'),button('下一页',()=>{this.commissionPage++;this.load();},true,{attrs:{disabled:this.busy || this.commissionPage*20>=this.data.total}})]));
  }
  if(this.view==='share') {
    children.push(h('div',{class:'wf-share-poster'},[
      this.picture(h,this.asset('demo/poster.jpg'),'茶香分享海报','wf-share-background'),h('div',{class:'wf-share-code'},[h('div',[h('h2','转发海报分享给好友'),h('p',this.data.product?.goods_name || '扫码进入岚森商贸')]),h('div',[this.qr?h('img',{attrs:{src:this.qr,alt:'我的专属邀请注册二维码'}}):null,h('small','邀请码：'+(this.data.invitation_code || ''))])])
    ]),h('div',{class:'wf-share-actions'},[button([h('span',{attrs:{'aria-hidden':'true'}},'↓'),'保存海报'],()=>this.savePoster()),button([h('span',{attrs:{'aria-hidden':'true'}},'▢'),'复制链接'],()=>this.copyText(this.data.registerUrl,'邀请链接已复制'))]));
    if(this.poster)children.push(h('div',{class:'wf-form-panel'},[h('p','长按下方海报保存到相册'),h('img',{attrs:{src:this.poster,alt:'可保存的专属邀请海报'}})]));
  }
}
