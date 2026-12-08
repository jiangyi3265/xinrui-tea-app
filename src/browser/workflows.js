import QRCode from 'qrcode';
import styles from './workflow-styles.js';
import { renderReferencePage } from './workflow-views.js';
import settlementStyles from './settlement-styles.js';
import { settlementState, settlementMethods, renderSettlement } from './settlement-workflow.js';
import { prepareReceivingImage } from './receiving-image.js';

const titles = { hub:'账户服务', withdraw:'提现', account:'设置收款码', identity:'身份资料', password:'账号安全', warehouse:'仓库', team:'我的粉丝', distribution:'分销中心', commission:'我的佣金', messages:'站内消息', share:'邀约二维码', circle:'分享素材', recharge:'充值申请', settlement:'场次结算' };
const style = document.createElement('style');
style.textContent = styles + settlementStyles;
document.head.appendChild(style);
const list = value => Array.isArray(value) ? value : value?.list?.data || value?.list || [];
const asset = name => (window.__H5_BASE__ || '/h5/') + 'static/' + name;

// Shared-mode components use the same authenticated backend as the admin app.
window.__teaWorkflowPage = function(kind) {
  return {
    data() { return {kind,view:kind,loading:true,loadFailed:false,busy:false,error:'',success:'',data:{},rows:[],profile:{},form:{},addresses:[],selected:null,quote:{},chooseVersion:0,choosing:false,productId:0,side:0,payTab:'bank',qr:'',poster:'',expanded:null,cancelNow:Date.now(),cancelClockOffset:0,cancelTimer:null,backViews:[],loadVersion:0,commissionPage:1,requestId:crypto.randomUUID(),...settlementState()}; },
    onLoad(options={}) {
      if (options.mode === 'share') { this.view='share'; this.productId=options.goods_id || 0; }
      if (options.mode === 'services') this.view='hub';
      if (kind === 'settlement') {this.settlementDate=options.date || '';this.settlementSessionId=String(options.session_id || options.fid || '').replace(/^grab:/,'').replace(/^grab$/,'default');this.activeTransferId=String(options.transfer_id || '');}
      this.load();
    },
    onShow() { if (this._hasShown) this.load(); this._hasShown=true; this.startCancelClock(); },
    onHide() { this.stopCancelClock(); },
    onUnload() { this.stopCancelClock(); this.loadVersion++; },
    methods: {
      ...settlementMethods,
      asset,
      startCancelClock() {
        this.stopCancelClock();
        this.cancelTimer=setInterval(()=>{this.cancelNow=Date.now()+(this.cancelClockOffset || 0);},1000);
      },
      stopCancelClock() { if(this.cancelTimer)clearInterval(this.cancelTimer);this.cancelTimer=null; },
      canCancelOrder(item) { return Boolean(item.canCancel && Number.isFinite(item.cancelUntil) && this.cancelNow<=item.cancelUntil); },
      cancellationHint(item) {
        if(!this.canCancelOrder(item))return '已超过取消时限，无法取消';
        const seconds=Math.max(0,Math.ceil((item.cancelUntil-this.cancelNow)/1000));
        return '还可取消 '+Math.floor(seconds/60)+'分'+String(seconds%60).padStart(2,'0')+'秒，取消退回燃料费 ¥'+Number(item.fuel_paid || 0).toFixed(2);
      },
      cancelOrder(item) {
        if(this.busy || !this.canCancelOrder(item))return;
        uni.showModal({title:'取消订单',content:'确认取消这笔抢单？燃料费 ¥'+Number(item.fuel_paid || 0).toFixed(2)+' 将退回燃料费余额。',success:result=>{
          if(!result.confirm)return;
          this.run(()=>this.api('/order/cancel_grab',{order_id:item.order_id}),'订单已取消，燃料费已退回。');
        }});
      },
      async api(route,p,method='POST') {
        const response=await fetch((window.__H5_API_BASE__ || '/app')+route,{method,headers:{token:uni.getStorageSync('TOKEN') || '','Content-Type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify(p || {})})});
        if (!response.ok) throw new Error('网络异常，请稍后重试（'+response.status+'）');
        const body=await response.json();
        if(body.code!==1) throw new Error(body.msg || '操作失败，请重试');
        return body.data;
      },
      async run(action,message='操作已保存',reload=true) {
        if(this.busy) return;
        this.busy=true;this.error='';this.success='';
        try { await action();this.success=message;this.form.pay_password='';this.requestId=crypto.randomUUID();if(reload) await this.load(); }
        catch(error) { this.error=error.message || '操作失败，请重试'; }
        finally { this.busy=false; }
      },
      async load() {
        const version=++this.loadVersion,view=this.view;
        this.loading=true;this.loadFailed=false;this.error='';
        try {
          if(!uni.getStorageSync('TOKEN')) {this.error='请先登录后查看。';return;}
          const next={};
          if(view==='withdraw') {next.data=await this.api('/member/withdrawalInfo');next.rows=list(next.data.records);}
          else if(view==='account') {next.profile=await this.api('/member/getMemberDetails');if(!this.form.loaded) next.form={...next.profile.pay_info,loaded:true};}
          else if(view==='identity') next.data=await this.api('/certification/status');
          else if(view==='warehouse') next.rows=list(await this.api('/warehouse/list',{side:this.side===0?'buyer':'seller'}));
          else if(view==='settlement') next.data=await this.loadSettlement();
          else if(view==='messages') next.rows=list(await this.api('/member/notifications'));
          else if(view==='team') {next.data=await this.api('/team/dashboard');next.rows=next.data.members || [];}
          else if(view==='distribution') next.data=await this.api('/team/distribution');
          else if(view==='commission') {next.data=await this.api('/member/getMyProfit',{page:this.commissionPage,limit:20});next.rows=list(next.data);}
          else if(view==='share') {
            next.data=await this.api('/member/share');
            next.data.registerUrl=location.href.split('#')[0]+'#/pages/login/register?member_id='+encodeURIComponent(next.data.member_id);
            next.qr=await QRCode.toDataURL(next.data.registerUrl,{width:320,margin:2});
            if(this.productId) {const product=await this.api('/shopgoods/getDetails',{goods_id:this.productId});next.data.product=product.detail;}
          }
          else if(view==='circle') next.rows=list(await this.api('/circle/getList'));
          else if(view==='recharge') {next.data=await this.api('/index/getStoreInfo');next.rows=list(await this.api('/recharge/lists'));}
          else if(view==='hub') {next.profile=await this.api('/member/getMemberDetails');next.rows=list(await this.api('/order/subscriptions'));}
          if(version===this.loadVersion) {
            const serverNow=next.rows?.find(item=>Number.isFinite(item.serverNow))?.serverNow;
            if(Number.isFinite(serverNow)) {this.cancelClockOffset=serverNow-Date.now();this.cancelNow=serverNow;}
            Object.assign(this,next);
          }
        } catch(e) {if(version===this.loadVersion) {this.error=e.message;this.loadFailed=true;}}
        finally {if(version===this.loadVersion) this.loading=false;}
      },
      switchView(view) {
        if(view===this.view)return;
        this.backViews.push(this.view);this.view=view;this.form={};this.selected=null;this.rows=[];this.data={};this.success='';this.load();
      },
      back() {
        if(this.view==='settlement' && this.settlementBack())return;
        const view=this.backViews.pop();
        if(view) {this.view=view;this.form={};this.selected=null;this.rows=[];this.data={};this.success='';this.load();return;}
        uni.navigateBack({delta:1,fail:()=>uni.switchTab({url:'/pages/personal/personal'})});
      },
      setSide(side) {if(this.side===side)return;this.side=side;this.expanded=null;this.selected=null;this.success='';if(this.view==='warehouse')this.load();},
      field(h,key,label,type='text',placeholder='') {
        return h('label',[h('span',label),h('input',{attrs:{type,'aria-label':label,placeholder,autocomplete:type==='password'?'new-password':'off',...(type==='number'?{min:'0',step:'0.01',inputmode:'decimal'}:{})},domProps:{value:this.form[key] || ''},on:{input:e=>this.$set(this.form,key,e.target.value)}})]);
      },
      button(h,label,action,secondary=false,extra={}) {return h('button',{...extra,class:[extra.class,{secondary}],attrs:{type:'button',disabled:this.busy,...extra.attrs},on:{click:action}},label);},
      picture(h,src,alt,className='') {return h('img',{class:className,attrs:{src:src || asset('images/noimg.png'),alt,loading:'lazy'},on:{error:e=>{if(!e.target.dataset.fallback){e.target.dataset.fallback='1';e.target.src=asset('images/noimg.png');}}}});},
      empty(h,title,description='') {return h('div',{class:'wf-empty'},[h('strong',title),description?h('p',description):null]);},
      footer(h) {
        const tabs=[['首页','/pages/index/index','home'],['抢购','/pages/loot/loot','capture'],['仓库','/pages/order/order','store'],['我的','/pages/personal/personal','mine']];
        return h('nav',{class:'wf-footer',attrs:{'aria-label':'商城导航'}},tabs.map(([label,url,icon])=>{
          const active=icon===(this.kind==='warehouse'?'store':this.kind==='settlement'?'capture':'mine');
          return this.button(h,[h('img',{attrs:{src:asset('images/tabbar/tab_'+icon+(active?'_on':'')+'.png'),alt:''}}),h('span',label)],()=>uni.switchTab({url}),false,{class:{active},attrs:{'aria-current':active?'page':undefined}});
        }));
      },
      async upload(event,key='pay_image') {
        let file=event.target.files[0];if(!file)return;
        const receivingCode=['wx_image','zfb_image'].includes(key);
        this.error='';this.success='';
        if(!receivingCode && !['image/png','image/jpeg','image/gif'].includes(file.type)){this.error='请选择 JPG、PNG 或 GIF 图片';event.target.value='';return;}
        if(!receivingCode && file.size>1024*1024){this.error='图片不能超过 1 MB';event.target.value='';return;}
        this.busy=true;
        try {if(receivingCode)file=await prepareReceivingImage(file);const data=new FormData();data.append('file',file);const response=await fetch((window.__H5_API_BASE__ || '/app')+'/upload/image',{method:'POST',headers:{token:uni.getStorageSync('TOKEN') || ''},body:data});const body=await response.json().catch(()=>null);if(!response.ok || body?.code!==1)throw new Error(body?.msg || '上传服务暂时繁忙，请稍后重试');this.$set(this.form,key,body.data.file_path);this.success=key==='pay_image'?'凭证已上传':'二维码已上传，请点击保存';}
        catch(e){this.error=e.message;}
        finally{this.busy=false;event.target.value='';}
      },
      async choose(item,action) {
        if(action==='pay' && (item.offlineTradeId || item.payment_method==='offline')) {this.error='本订单采用线下结算，请前往场次结算上传转账凭证。';return;}
        const version=++this.chooseVersion;
        const current=()=>version===this.chooseVersion && this.view==='warehouse' && this.selected===item && this.form.action===action;
        this.choosing=true;
        this.selected=item;this.form={action};this.error='';this.success='';this.quote={};
        try {
          if(action==='listing') {const quote=await this.api('/order/getServiceCharge',{order_id:item.order_id});if(!current())return;this.$set(this.form,'quoted_fee',quote.e_price);this.$set(this.form,'sale_price',quote.consignment_goods_price);this.quote=quote;}
          if(action==='delivery') {const addresses=list(await this.api('/address/list'));if(!current())return;this.addresses=addresses;}
          if(current())this.$nextTick(()=>{if(current())this.$refs.warehouseForm?.scrollIntoView({block:'start',behavior:'smooth'});});
        } catch(e) {if(current()){this.error=e.message;this.selected=null;}}
        finally {if(version===this.chooseVersion)this.choosing=false;}
      },
      submitWarehouse() {
        if(this.choosing){this.error='正在读取商品信息，请稍后提交';return;}
        if(!this.selected)return;
        if(this.form.action==='pay' && (this.selected.offlineTradeId || this.selected.payment_method==='offline')) {this.error='本订单采用线下结算，请前往场次结算上传转账凭证。';return;}
        const p={...this.form,order_id:this.selected.order_id},route={listing:'/warehouse/listing',delivery:'/warehouse/delivery',split:'/order/toSplitOrder',pay:'/warehouse/pay'}[p.action];
        this.run(async()=>{await this.api(route,p);this.selected=null;});
      },
      async copyText(value,message='已复制') {
        await this.run(async()=>{
          if(navigator.clipboard?.writeText) {await navigator.clipboard.writeText(value);return;}
          const input=document.createElement('textarea');input.value=value;input.style.cssText='position:fixed;left:-9999px';document.body.appendChild(input);input.select();const copied=document.execCommand('copy');input.remove();if(!copied)throw new Error('复制失败，请长按页面链接复制');
        },message,false);
      },
      async savePoster() {
        await this.run(async()=>{
          const background=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('海报图片加载失败，请重试'));img.src=asset('demo/poster.jpg');});
          const qr=document.createElement('canvas');await QRCode.toCanvas(qr,this.data.registerUrl,{width:300,margin:2});
          const canvas=document.createElement('canvas');canvas.width=900;canvas.height=1600;
          const c=canvas.getContext('2d');c.drawImage(background,0,0,900,1600);c.fillStyle='#fdfdfc';c.beginPath();c.roundRect(54,1210,792,300,30);c.fill();c.fillStyle='#262824';c.textAlign='left';c.font='bold 32px sans-serif';c.fillText('转发海报分享给好友',90,1322);c.font='25px sans-serif';c.fillText('扫码进入岚森商贸',90,1382);c.drawImage(qr,554,1225,262,262);c.textAlign='center';c.font='18px sans-serif';c.fillText('邀请码：'+this.data.invitation_code,685,1494);
          this.poster=canvas.toDataURL('image/png');const link=document.createElement('a');link.href=this.poster;link.download='岚森商贸-邀请海报.png';document.body.appendChild(link);link.click();link.remove();
        },'海报已生成。若浏览器未开始下载，可长按下方图片保存。',false);
      },
    },
    render(h) {
      const children=[],field=(k,l,t,p)=>this.field(h,k,l,t,p),button=(l,a,s,x)=>this.button(h,l,a,s,x),submit=(r,p,m)=>this.run(()=>this.api(r,p),m);
      const header=h('header',{class:'wf-header'},[this.view==='warehouse'?h('span'):button('‹',()=>this.back(),false,{class:'wf-back',attrs:{'aria-label':'返回'}}),h('h1',this.view==='settlement'&&this.activeTransferId?'收付款详情':titles[this.view] || titles.hub),h('span')]);
      if(this.error)children.push(h('p',{class:'status error',attrs:{role:'alert'}},this.error));
      if(this.success)children.push(h('p',{class:'status',attrs:{role:'status'}},this.success));
      if(!uni.getStorageSync('TOKEN')) children.push(this.empty(h,'登录后查看'+(titles[this.view] || ''),'使用您的会员账号登录。'),button('账号登录',()=>uni.navigateTo({url:'/pages/login/login'})));
      else if(this.loading) children.push(h('p',{class:'wf-loading',attrs:{role:'status'}},'正在读取…'));
      else if(this.loadFailed) children.push(button('重新加载',()=>this.load(),true));
      else {
        renderReferencePage.call(this,h,children,{field,button,submit});
        renderSettlement.call(this,h,children,{button,submit});
        if(this.view==='hub') children.push(h('p',(this.profile.nickName || '会员')+' · 余额 ¥'+(this.profile.amount || '0.00')),h('nav',{class:'wf-services',attrs:{'aria-label':'账户服务'}},['withdraw','recharge','identity','password','messages','circle','account','share'].map(k=>button(titles[k],()=>this.switchView(k),true))),h('h2','已预约场次'),...(this.rows.length?this.rows.map(x=>h('section',{class:'wf-record'},[h('p',x.title),h('small',x.startTime+' · '+x.status)])):[this.empty(h,'暂无预约','可在抢购页面预约场次。')]));
        if(this.view==='withdraw') children.push(h('p','可提现 ¥'+(this.data.available || '0.00')),h('p','最低 '+this.data.minimum+' 元，手续费 '+this.data.feeRate+'%。提交后冻结申请金额，审核后由财务人工打款。'),button('设置收款账户',()=>this.switchView('account'),true),field('amount','提现金额','number'),field('pay_password','交易密码','password'),button('提交提现',()=>submit('/member/withdraw',{...this.form,feeRate:this.data.feeRate,request_id:this.requestId},'提现申请已提交')),h('h2','提现记录'),...(this.rows.length?this.rows.map(x=>h('section',{class:'wf-record'},[h('p','¥'+x.amount+' · '+x.status_text),h('p','实际到账 ¥'+x.actual_amount+'，手续费 ¥'+x.fee),h('small',x.create_time),x.remark?h('p',x.remark):null])):[this.empty(h,'暂无提现记录')]));
        if(this.view==='identity') children.push(h('p','状态：'+(this.data.status || '未提交')),h('p','由管理员线下核对身份证件后审核。这里只填写姓名和证件末四位。'),this.data.remark?h('p',this.data.remark):null,field('certification_name','真实姓名'),field('id_last_four','证件末四位'),button('提交身份资料',()=>submit('/certification/addRealName',this.form,'资料已提交人工核验')));
        if(this.view==='password') children.push(h('h2','修改登录密码'),field('old_password','原登录密码','password'),field('password','新登录密码（6位数字）','password'),field('real_pwd','再次输入新登录密码','password'),button('修改登录密码',()=>this.run(async()=>{await this.api('/member/editPwd',this.form);uni.removeStorageSync('TOKEN');uni.reLaunch({url:'/pages/login/login'});})),h('h2','设置交易密码'),field('loginPassword','当前登录密码','password'),field('pay_password','新的六位交易密码','password'),button('保存交易密码',()=>submit('/member/changePayPassword',{password:this.form.loginPassword,pay_password:this.form.pay_password})));
        if(this.view==='messages') children.push(...this.rows.map(x=>h('section',{class:'wf-record'},[h('h2',x.title),h('p',x.content),h('small',x.create_time),!x.read?button('标为已读',()=>submit('/member/readNotification',{id:x.id})):h('small','已读')])));
        if(this.view==='circle') children.push(...this.rows.map(x=>h('section',{class:'wf-record'},[h('h2',x.title),h('p',x.content),...(x.images || []).map(src=>h('a',{attrs:{href:src,target:'_blank',rel:'noopener'}},[this.picture(h,src,x.title || '分享图片')])),button('复制文案',()=>this.run(async()=>{await navigator.clipboard.writeText(x.content || x.title || '');await this.api('/circle/download',{id:x.id});},'文案已复制',false))])));
        if(this.view==='recharge') children.push(h('p','转账后上传凭证，财务核对到账后入账。'),h('p',this.data.pay?.bank?'收款银行：'+this.data.pay.bank+'，户名：'+this.data.pay.bank_name+'，账号：'+this.data.pay.bank_card:'收款信息尚未配置，请联系商家。'),field('custom_price','充值金额','number'),h('label',[h('span','入账账户'),h('select',{attrs:{'aria-label':'入账账户'},on:{change:e=>this.$set(this.form,'asset',e.target.value)}},[h('option',{attrs:{value:'amount'}},'余额'),h('option',{attrs:{value:'score'}},'积分')])]),h('label',[h('span','转账凭证'),h('input',{attrs:{type:'file',accept:'image/png,image/jpeg','aria-label':'转账凭证',disabled:this.busy},on:{change:e=>this.upload(e)}})]),this.form.pay_image?this.picture(h,this.form.pay_image,'已上传的转账凭证'):null,button('提交充值申请',()=>submit('/recharge/toOrder',{...this.form,asset:this.form.asset || 'amount'},'充值申请已提交，等待核实到账')),h('h2','充值记录'),...this.rows.map(x=>h('section',{class:'wf-record'},[h('p','¥'+(x.pay_price || x.money || x.amount || '0.00')),h('p',x.status_text || x.pay_status?.text || '待审核'),h('small',x.create_time || '')])));
        if(['messages','circle'].includes(this.view)&&!this.rows.length&&!this.error)children.push(this.empty(h,this.view==='messages'?'暂无站内消息':'暂无分享素材'));
      }
      return h('div',{class:['tea-workflow','wf-'+this.view]},[header,h('main',{class:'wf-content'},children),this.footer(h)]);
    }
  };
};
