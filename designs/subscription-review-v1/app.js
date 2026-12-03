/* Standalone review prototype. No Routa APIs, requests, or persistent storage. */
'use strict';
const $ = (q, root = document) => root.querySelector(q);
const $$ = (q, root = document) => [...root.querySelectorAll(q)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const modal = $('#modal');
let subs = [], filter = 'all', epoch = 0, currentDialog = null, toastTimer, deleted = null;
let updating = new Set();
const initial = () => [
  {id:'north', name:'北辰网络', domain:'sub.beichen.example', url:'https://sub.beichen.example/api/subscribe?token=demo-north-2026', count:54, used:126.4, total:300, expiry:'2026/11/30', days:18, state:'ok', lastSuccess:'今天 16:01', lastAttempt:'今天 16:01', next:'17:01', interval:'60', fallback:'默认代理', note:'', refs:['默认代理','ChatGPT'], history:[{ok:true,time:'今天 16:01',text:'更新成功 · 54 个节点',detail:'直连下载 · 配置已生效'},{ok:true,time:'今天 15:01',text:'更新成功 · 节点无变化',detail:'直连下载 · 沿用当前配置'}]},
  {id:'mountain', name:'远山备用', domain:'api.yuanshan.example', url:'https://api.yuanshan.example/sub/demo-mountain', count:16, used:41.8, total:100, expiry:'2026/12/12', days:30, state:'failed', lastSuccess:'昨天 22:10', lastAttempt:'今天 16:10', next:'17:10', interval:'60', fallback:'', note:'下载超时，已保留原有 16 个节点。', refs:[], history:[{ok:false,time:'今天 16:10',text:'下载失败 · 连接超时',detail:'未配置备用代理 · 原有 16 个节点保持不变'},{ok:true,time:'昨天 22:10',text:'更新成功 · 16 个节点',detail:'直连下载 · 配置已生效'}]},
  {id:'private', name:'自建中转', domain:'relay.home.example', url:'https://relay.home.example/clash/demo-private', count:8, used:null, total:null, expiry:null, days:null, state:'ok', lastSuccess:'今天 14:30', lastAttempt:'今天 14:30', next:null, interval:'off', fallback:'', note:'', refs:[], history:[{ok:true,time:'今天 14:30',text:'更新成功 · 8 个节点',detail:'直连下载 · 配置已生效'}]}
];
const getSub = id => subs.find(s => s.id === id);
const needsAttention = s => ['failed','applyfailed'].includes(s.state) || (s.days !== null && s.days <= 3) || (s.total && s.used / s.total >= .9);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function initialize(scene = 'mixed') {
  epoch++;
  clearTimeout(toastTimer);$('#toast').hidden=true;
  updating = new Set();
  subs = scene === 'first' ? [] : initial();
  if(scene === 'failure') subs = subs.filter(s => s.id !== 'private');
  if(scene === 'expiry') {
    subs[0].days = 2; subs[0].expiry = '2026/11/14'; subs[0].used = 284.7;
    subs[1].state = 'ok'; subs[1].note = ''; subs[1].days = 0; subs[1].expiry = '2026/11/12'; subs[1].used = 100;
  }
  filter = 'all'; $('#search').value = ''; closeDialog(true); hideMenu(); render();
}
function status(s) {
  return s.stage ? `<span class="status busy">${esc(s.stage)}</span>` :
    s.state === 'failed' ? `<button class="status status-link error" data-action="history" data-id="${s.id}" title="查看更新记录">更新失败 ›</button>` :
    s.state === 'applyfailed' ? `<button class="status status-link warn" data-action="apply" data-id="${s.id}" title="查看详情并重试">配置未生效 ›</button>` :
    '<span class="status">更新成功</span>';
}
function quota(s) {
  if(s.used === null || s.total === null) return `<div class="quota unknown"><div><span class="muted caption">流量与到期</span><p>订阅服务未提供</p></div><button class="info-button" title="仅展示订阅服务提供的套餐信息；不使用 Routa 本地流量估算套餐余量。" aria-label="流量与到期说明">ⓘ</button></div>`;
  const pct = Math.min(100, Math.round(s.used / s.total * 100));
  return `<div class="quota"><div class="quota-line"><span><strong>${Math.max(0,s.total-s.used).toFixed(1)} <span class="used">GB 剩余</span></strong></span><span>已用 ${s.used} / ${s.total} GB</span></div><div class="meter ${pct>=100?'danger':pct>=90?'warning':''}" role="meter" aria-label="套餐已用流量" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div><div class="quota-foot"><span>${esc(s.expiry)} 到期</span><span class="${s.days<=3?'warn-text':''}">${s.days === 0 ? '今日到期' : `剩余 ${s.days} 天`}</span></div></div>`;
}
function render() {
  const total = subs.reduce((n,s) => n+s.count,0), attention = subs.filter(needsAttention).length;
  $('#summary').textContent = subs.length ? `${subs.length} 个订阅 · ${total} 个节点${attention?` · ${attention} 个需要关注`:''}` : '添加订阅，持续获取最新节点';
  $('#all-count').textContent=subs.length; $('#attention-count').textContent=attention;
  $$('.filter').forEach(b => {b.classList.toggle('active',b.dataset.filter===filter);b.setAttribute('aria-pressed',String(b.dataset.filter===filter));});
  $('#update-all').disabled = subs.length === 0 || updating.size>0;
  $('#update-all').innerHTML = updating.size ? '<span aria-hidden="true">↻</span> 更新中…' : '<span aria-hidden="true">↻</span> 全部更新';
  const query=$('#search').value.trim().toLowerCase();
  const shown=subs.filter(s => (filter==='all'||needsAttention(s)) && `${s.name} ${s.domain}`.toLowerCase().includes(query));
  $('#cards').innerHTML = !subs.length ? `<div class="empty"><span class="empty-symbol" aria-hidden="true">◎</span><h2>从一个订阅开始</h2><p>粘贴订阅地址，先预览节点，再确认添加。</p><button class="button primary" data-action="add">＋ 添加订阅</button><button class="button link sample" data-action="sample-add">使用示例地址体验</button></div>` : !shown.length ? `<div class="empty"><span class="empty-symbol" aria-hidden="true">⌕</span><h2>${query?'没有匹配的订阅':'暂时没有需要关注的订阅'}</h2><button class="button link" data-action="clear-filter">查看全部订阅</button></div>` : shown.map(s => `<article class="card" aria-label="${esc(s.name)}"><div class="card-body"><div class="card-heading"><div class="provider-icon ${s.id==='private'?'neutral':''}" aria-hidden="true">${s.id==='private'?'⌘':'◎'}</div><div class="provider-title"><h2>${esc(s.name)}</h2><small>${esc(s.domain)}</small></div></div><div class="card-status">${status(s)}<span class="node-count">${s.count} 个节点</span></div>${quota(s)}<dl class="timeline"><dt>最近成功</dt><dd>${esc(s.lastSuccess)}</dd><dt>下次更新</dt><dd>${s.interval==='off'?'手动更新':`今天 ${esc(s.next||'17:30')}`}</dd></dl></div><footer class="card-actions"><button class="button secondary" data-action="update" data-id="${s.id}" ${s.stage?'disabled':''}>${s.stage?'更新中…':s.state==='failed'?'重试更新':'↻ 更新'}</button><button class="button link" data-action="nodes" data-id="${s.id}">查看节点</button><button class="icon-button more" aria-label="${esc(s.name)}的更多操作" aria-haspopup="menu" data-action="more" data-id="${s.id}" ${s.stage?'disabled':''}>⋯</button></footer></article>`).join('');
  $('#list-footer').textContent = subs.length ? '完整订阅地址仅在详情中显示。' : '';
}
function toast(message, action, label, severity='success') {
  clearTimeout(toastTimer); const el=$('#toast'); el.hidden=false; el.replaceChildren();
  (modal.open ? modal : document.body).append(el);
  el.className=`toast ${severity}`;
  const icon=document.createElement('span');icon.className='toast-icon';icon.textContent=severity==='error'?'!':'✓';icon.setAttribute('aria-hidden','true');el.append(icon);
  const text=document.createElement('span');text.textContent=message;el.append(text);
  if(action){const b=document.createElement('button');b.textContent=label||'查看';b.onclick=()=>{el.hidden=true;action();};el.append(b);}
  const close=document.createElement('button');close.className='toast-close';close.textContent='×';close.setAttribute('aria-label','关闭结果提示');close.onclick=()=>{clearTimeout(toastTimer);el.hidden=true;};el.append(close);
  if(severity!=='error')toastTimer=setTimeout(()=>{el.hidden=true;},6500);
}
function shell(title, subtitle, content, footer, tabs='') {
  $('#modal-shell').innerHTML=`<header class="modal-header"><div><h2 id="modal-title">${esc(title)}</h2>${subtitle?`<p>${esc(subtitle)}</p>`:''}</div><button class="icon-button" aria-label="关闭弹窗" data-action="close">×</button></header>${tabs}<div class="modal-content">${content}</div><footer class="modal-footer">${footer}</footer>`;
  if(!modal.open) modal.showModal();
}
function closeDialog(force=false) {
  if(!force && currentDialog?.busy) return;
  if(!force && currentDialog?.type==='changes' && currentDialog.pending){skipUpdate();return;}
  if(!force && currentDialog?.dirty && !$('#discard-prompt')) {
    const prompt=document.createElement('div');prompt.id='discard-prompt';prompt.className='discard-confirm';
    prompt.innerHTML='<span>放弃尚未保存的修改？</span><span><button class="button" data-action="keep-editing">继续编辑</button> <button class="button" data-action="discard">放弃修改</button></span>';
    $('.modal-content').append(prompt);prompt.scrollIntoView({block:'nearest'});return;
  }
  if(!force && currentDialog?.dirty) return;
  document.body.append($('#toast'));
  modal.close();currentDialog=null;
}
function hideMenu(){ $('#menu').hidden=true; }
function more(s,button){
  const box=button.getBoundingClientRect(),menu=$('#menu');
  menu.innerHTML=`<button role="menuitem" data-action="details" data-id="${s.id}">订阅详情</button><button role="menuitem" data-action="history" data-id="${s.id}">更新记录</button>${s.change?`<button role="menuitem" data-action="changes" data-id="${s.id}">节点变化</button>`:''}<button role="menuitem" data-action="edit" data-id="${s.id}">编辑订阅</button>${s.state==='failed'?`<button role="menuitem" data-action="fallback" data-id="${s.id}">设置备用代理</button>`:''}<hr><button role="menuitem" class="danger-text" data-action="delete" data-id="${s.id}">删除订阅</button>`;
  menu.setAttribute('role','menu');menu.hidden=false;
  menu.style.left=`${Math.max(8,Math.min(innerWidth-180,box.right-170))}px`;menu.style.top=`${Math.max(8,Math.min(innerHeight-menu.offsetHeight-8,box.bottom+4))}px`;
  $('button',menu).focus();
}
function details(s,tab='info') {
  currentDialog={type:'details',id:s.id};
  const tabs=`<div class="dialog-tabs" role="tablist" aria-label="订阅详情分类"><button role="tab" class="${tab==='info'?'active':''}" aria-selected="${tab==='info'}" data-action="details" data-id="${s.id}">基本信息</button><button role="tab" class="${tab==='history'?'active':''}" aria-selected="${tab==='history'}" data-action="history" data-id="${s.id}">更新记录</button></div>`;
  const content = tab==='info' ? `<div class="detail-row"><span>节点</span><span>${s.count} 个</span></div><div class="detail-row"><span>最近成功</span><span>${esc(s.lastSuccess)}</span></div><div class="detail-row"><span>最近尝试</span><span>${esc(s.lastAttempt)}</span></div><div class="detail-row"><span>更新频率</span><span>${s.interval==='off'?'手动更新':`每 ${s.interval} 分钟`}</span></div><div class="detail-row"><span>下载方式</span><span>优先直连${s.fallback?`，失败后通过「${esc(s.fallback)}」重试`:''}</span></div><div class="detail-row"><span>正在使用</span><span>${s.refs.length?esc(s.refs.join('、')):'暂无代理或应用引用'}</span></div><div class="detail-row full"><span>订阅地址</span><div><div class="address" id="full-address">${esc(safeAddress(s))}</div><div class="address-actions"><button class="button link" data-action="reveal" data-id="${s.id}">显示完整地址</button><button class="button link" data-action="copy" data-id="${s.id}">复制地址</button></div></div></div><p class="field-help">地址可能包含访问凭据，请勿随意分享。</p>` : `${s.history.map(h=>`<div class="history-entry"><div class="history-heading"><span class="status ${h.ok?'':'error'}">${h.ok?'成功':'失败'}</span><time class="muted">${esc(h.time)}</time></div><p>${esc(h.text)}</p><small>${esc(h.detail)}</small></div>`).join('')}`;
  shell(s.name,'订阅详情',content,`<button class="button" data-action="close">关闭</button><button class="button primary" data-action="edit" data-id="${s.id}">编辑订阅</button>`,tabs);
}
function safeAddress(s){return `https://${s.domain}/••••••••`;}
function edit(s,focusFallback=false){
  currentDialog={type:'edit',id:s.id,dirty:false};
  shell('编辑订阅',s.name,`<form id="edit-form"><label class="field"><span class="field-label">名称</span><input id="edit-name" aria-label="名称" value="${esc(s.name)}" required maxlength="60"></label><label class="field"><span class="field-label">订阅地址</span><div class="input-row"><input id="edit-url" aria-label="订阅地址" type="password" value="${esc(s.url)}" autocomplete="off"><button type="button" class="button" id="edit-reveal">显示</button></div><p class="field-help">更换地址后会先预览新节点，原节点在确认前保持不变。</p></label><details class="advanced" ${focusFallback?'open':''}><summary>更新设置</summary><div class="split-fields"><label class="field"><span class="field-label">自动更新</span><select id="edit-interval" aria-label="自动更新">${intervalOptions(s.interval)}</select></label><label class="field"><span class="field-label">备用代理</span><select id="edit-fallback" aria-label="备用代理">${fallbackOptions(s.fallback)}</select></label></div><p class="field-help">直连下载失败时，通过所选代理重试。不会改变应用的代理设置。</p></details><div id="edit-error" class="field-error" role="alert"></div></form>`,`<button class="button" data-action="close">取消</button><button class="button primary" data-action="save-edit">保存修改</button>`);
  $('#edit-form').addEventListener('input',()=>{currentDialog.dirty=true;});
  $('#edit-reveal').onclick=()=>{const i=$('#edit-url');i.type=i.type==='password'?'text':'password';$('#edit-reveal').textContent=i.type==='password'?'显示':'隐藏';};
  if(focusFallback) $('#edit-fallback').focus();
}
function intervalOptions(value){return [['60','每小时'],['360','每 6 小时'],['1440','每天'],['off','仅手动']].map(([v,t])=>`<option value="${v}" ${v===value?'selected':''}>${t}</option>`).join('');}
function fallbackOptions(value){return ['','默认代理','备用代理'].map(v=>`<option value="${v}" ${v===value?'selected':''}>${v||'不使用'}</option>`).join('');}
function validateUrl(value){try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!!u.hostname;}catch{return false;}}
function saveEdit(){
  const s=getSub(currentDialog.id),name=$('#edit-name').value.trim(),url=$('#edit-url').value.trim();
  if(!name){$('#edit-error').textContent='请填写名称。';return;}
  if(!validateUrl(url)){$('#edit-error').textContent='请输入有效的 HTTP 或 HTTPS 订阅地址。';return;}
  const values={name,url,domain:new URL(url).hostname,interval:$('#edit-interval').value,fallback:$('#edit-fallback').value};
  if(url!==s.url){startAdd({editing:s.id,...values});return;}
  Object.assign(s,values);s.next=s.interval==='off'?null:'17:30';closeDialog(true);render();toast('订阅设置已保存');
}
function startAdd(prefill={}){
  currentDialog={type:'add',dirty:false,values:{name:'',url:'',interval:'60',fallback:'',...prefill},step:1};
  addStep();
}
function stepper(current){return `<div class="steps"><span class="${current===1?'current':''}"><span class="step-num">1</span>订阅地址</span><span class="rule"></span><span class="${current===2?'current':''}"><span class="step-num">2</span>预览并确认</span></div>`;}
function addStep(){
  const d=currentDialog,v=d.values;
  shell(v.editing?'预览新订阅':'添加订阅','先检查内容，确认后再加入节点。',`<form id="add-form"><label class="field"><span class="field-label">订阅地址<button type="button" id="sample-url" class="sample-button">填入示例</button></span><input id="add-url" type="url" aria-label="订阅地址" placeholder="https://example.com/subscribe?…" value="${esc(v.url)}" autocomplete="off" spellcheck="false"><p id="url-error" class="field-error" role="alert"></p></label><label class="field"><span class="field-label">名称 <span class="optional">可选</span></span><input id="add-name" aria-label="名称" placeholder="留空时使用来源域名" value="${esc(v.name)}" maxlength="60"></label><details class="advanced"><summary>高级选项</summary><div class="split-fields"><label class="field"><span class="field-label">自动更新</span><select id="add-interval" aria-label="自动更新">${intervalOptions(v.interval)}</select></label><label class="field"><span class="field-label">备用代理</span><select id="add-fallback" aria-label="备用代理">${fallbackOptions(v.fallback)}</select></label></div><p class="field-help">先尝试直连下载，失败后通过备用代理重试。</p></details></form>`,`<button class="button" data-action="close">取消</button><button id="preview-next" class="button primary" data-action="preview">预览节点</button>`,stepper(1));
  $('#sample-url').setAttribute('aria-label','填入示例地址');
  $('#add-form').addEventListener('input',()=>{d.dirty=true;$('#url-error').textContent='';});
  $('#sample-url').onclick=()=>{$('#add-url').value='https://sub.xinghe.example/subscribe?token=demo-preview';$('#add-name').value='星河网络';d.dirty=true;$('#url-error').textContent='';$('#add-url').focus();};
  $('#add-url').focus();
}
async function previewAdd(){
  const d=currentDialog, v=d.values;
  Object.assign(v,{url:$('#add-url').value.trim(),name:$('#add-name').value.trim(),interval:$('#add-interval').value,fallback:$('#add-fallback').value});
  if(!validateUrl(v.url)){$('#url-error').textContent='请输入有效的 HTTP 或 HTTPS 订阅地址。';$('#add-url').focus();return;}
  if(subs.some(s=>s.url===v.url && s.id!==v.editing)){$('#url-error').textContent='这个地址已添加，请更新已有订阅。';return;}
  d.busy=true;const ticket=epoch;
  shell('检查订阅','原有节点和连接保持不变。','<div class="progress-view"><span class="spinner" aria-label="正在检查"></span><h3>正在读取订阅内容</h3><p>下载 → 解析节点 → 检查配置</p></div>','<span class="footer-note">正在检查，请稍候</span>',stepper(2));
  await delay(1100);if(ticket!==epoch||currentDialog!==d)return;
  d.busy=false;d.step=2;
  const host=new URL(v.url).hostname;
  if(host.includes('fail')||host.includes('timeout')){
    shell('暂时无法读取订阅',host,`<div class="info-box error-box">下载超时，尚未添加订阅。</div><p class="field-help">检查地址，或在高级选项中设置备用代理后重试。</p>`,`<button class="button" data-action="add-back">返回修改</button><button class="button primary" data-action="retry-preview">重试</button>`,stepper(2));return;
  }
  shell(v.editing?'确认更换订阅地址':'确认添加订阅',host,`<div class="preview-panel"><div class="preview-title"><h3>${esc(v.name||host)}</h3><span>✓ 检查通过</span></div><p><strong class="big">24</strong> 个节点可以导入</p><div class="preview-row"><span>格式</span><span>Clash / mihomo</span></div><div class="preview-row"><span>协议</span><span>Shadowsocks · VLESS · Trojan</span></div></div>${v.editing?'<div class="info-box warning-box">原有节点将被这 24 个节点替换。正在使用的代理或应用将在下一步确认替代节点。</div>':''}<h3>节点预览</h3><div class="mini-list"><div class="mini-node"><span>🇯🇵 日本 01</span><small>VLESS</small></div><div class="mini-node"><span>🇸🇬 新加坡 01</span><small>Shadowsocks</small></div><div class="mini-node"><span>🇺🇸 美国 01</span><small>Trojan</small></div></div><p class="field-help">另有 21 个节点；添加后可查看全部。</p>`,`<button class="button push-left" data-action="add-back">上一步</button><button class="button" data-action="close">取消</button><button class="button primary" data-action="confirm-add">${v.editing?'确认更换':'添加 24 个节点'}</button>`,stepper(2));
}
function confirmAdd(){
  const d=currentDialog,v=d.values;
  if(v.editing){
    const s=getSub(v.editing);
    if(s.refs.length){replacementDialog(s,v,24);return;}
    Object.assign(s,v,{domain:new URL(v.url).hostname,count:24,state:'ok',lastSuccess:'刚刚',lastAttempt:'刚刚',next:'17:30',change:'地址已更换 · 当前 24 个节点',history:[{ok:true,time:'刚刚',text:'更换地址并更新成功',detail:'24 个节点 · 配置已生效'},...s.history]});
  }else{
    subs.push({id:`new-${Date.now()}`,name:v.name||new URL(v.url).hostname,domain:new URL(v.url).hostname,url:v.url,count:24,used:null,total:null,expiry:null,days:null,state:'ok',lastSuccess:'刚刚',lastAttempt:'刚刚',next:'17:30',interval:v.interval,fallback:v.fallback,note:'',refs:[],history:[{ok:true,time:'刚刚',text:'首次导入成功 · 24 个节点',detail:'节点检查通过 · 配置已生效'}]});
  }
  closeDialog(true);render();toast(v.editing?'订阅地址已更换':'订阅已添加，24 个节点已导入');
}
async function updateSub(s){
  if(updating.has(s.id)) return;
  const ticket=epoch;updating.add(s.id);s.stage='正在下载';s.stageNote='原有节点继续使用，下载完成后检查配置。';render();
  await delay(1100);if(ticket!==epoch||!getSub(s.id))return;
  if(s.id==='mountain'&&!s.fallback){
    updating.delete(s.id);delete s.stage;s.state='failed';s.note=`下载超时，已保留原有 ${s.count} 个节点。`;s.lastAttempt='刚刚';s.history.unshift({ok:false,time:'刚刚',text:'下载失败 · 连接超时',detail:`未配置备用代理 · 原有 ${s.count} 个节点保持不变`});render();toast(`${s.name}下载超时，原有 ${s.count} 个节点保持不变`,()=>edit(s,true),'设置备用代理','error');return;
  }
  if(s.id==='mountain') {s.stage='备用代理重试';s.stageNote=`直连失败，正在通过「${s.fallback}」重新下载。`;render();await delay(1100);if(ticket!==epoch||!getSub(s.id))return;}
  s.stage='正在检查配置';s.stageNote='订阅已下载，正在检查节点与当前配置。';render();await delay(850);if(ticket!==epoch||!getSub(s.id))return;
  updating.delete(s.id);delete s.stage;
  if(s.id==='north' && !s.updated){
    s.pendingCount=s.count+1;
    render();
    if(!modal.open) showChanges(s,true);
    else{s.state='applyfailed';s.note='待确认正在使用的节点变化';render();toast(`${s.name}有正在使用的节点被移除，等待确认`,()=>showChanges(s,true),'查看变化','error');}
    return;
  }
  finishUpdate(s);
}
function finishUpdate(s){
  s.count=s.pendingCount||s.count;delete s.pendingCount;s.updated=true;s.state='ok';s.note='';s.lastSuccess='刚刚';s.lastAttempt='刚刚';s.next=s.interval==='off'?null:'17:30';
  s.change=s.id==='north'?'新增 2 个 · 移除 1 个，已生效':'节点无变化，配置已确认';
  s.history.unshift({ok:true,time:'刚刚',text:s.change,detail:s.fallback&&s.id==='mountain'?`通过「${s.fallback}」下载 · 原有连接保留`:'节点检查通过 · 配置已生效'});
  render();toast(`${s.name}更新成功 · ${s.change}`,()=>s.id==='north'?showChanges(s):details(s,'history'),s.id==='north'?'查看变化':'更新记录');
}
function showChanges(s,pending=false){
  currentDialog={type:'changes',id:s.id,pending};
  shell(pending?'更新前确认':'节点变化',s.name,`<div class="preview-panel"><div class="preview-title"><h3>${pending?'下载与节点检查已完成':'最近一次更新'}</h3><span>+2 / −1</span></div><p>${pending?'将从 54 个变为 55 个节点。':'新增 2 个、移除 1 个节点。'}</p></div><ul class="change-list"><li><span class="tag green">新增</span>🇯🇵 日本 05</li><li><span class="tag green">新增</span>🇸🇬 新加坡 03</li><li><span class="tag red">移除</span>🇯🇵 日本 03 ${pending&&s.refs.length?'<span class="tag">正在使用</span>':''}</li></ul>${pending&&s.refs.length?`<div class="info-box warning-box">「日本 03」正在被 ${esc(s.refs.join('、'))} 使用。请选择替代节点后应用，相关连接可能重建。</div><label class="field"><span class="field-label">替代节点</span><select id="change-replacement" aria-label="替代节点"><option value="">请选择一个节点</option><option value="日本 01">🇯🇵 日本 01</option><option value="新加坡 01">🇸🇬 新加坡 01</option><option value="美国 01">🇺🇸 美国 01</option></select></label><div id="change-error" class="field-error" role="alert"></div>`:pending?'<div class="info-box">没有代理或应用引用被移除的节点。</div>':'<div class="info-box success-box">相关引用已迁移到所选替代节点，配置已生效。</div>'}`,pending?`<button class="button" data-action="skip-update">保留原配置</button><button class="button primary" data-action="apply-changes">应用更新</button>`:'<button class="button primary" data-action="close">完成</button>');
}
async function applyChanges(){
  const d=currentDialog,s=getSub(d.id),select=$('#change-replacement');
  if(select&&!select.value){$('#change-error').textContent='请为正在使用的节点选择替代节点。';return;}
  d.busy=true;
  shell('正在应用更新',s.name,'<div class="progress-view"><span class="spinner" aria-label="正在应用"></span><h3>正在应用配置</h3><p>确认节点引用，并等待内核生效。</p></div>','<span class="footer-note">原配置保留至新配置应用成功</span>');
  const ticket=epoch;await delay(900);if(ticket!==epoch||currentDialog!==d)return;
  d.busy=false;
  if($('#scenario').value==='applyfail'&&!s.applyRetried){s.state='applyfailed';s.lastAttempt='刚刚';s.history.unshift({ok:false,time:'刚刚',text:'下载成功，配置应用失败',detail:'内核未能加载新配置 · 原配置仍在使用'});render();applyFailure(s);return;}
  closeDialog(true);finishUpdate(s);
}
function applyFailure(s){
  if(s.pendingCount && s.state!=='applyfailed'){showChanges(s,true);return;}
  currentDialog={type:'applyfailure',id:s.id};
  shell('下载完成，配置未生效',s.name,'<div class="info-box warning-box">新节点已下载，但内核没有成功应用。当前仍使用原配置，节点数量尚未更改。</div><div class="detail-row"><span>下载与解析</span><span class="status">已完成</span></div><div class="detail-row"><span>配置应用</span><span class="status error">内核加载失败</span></div><p class="field-help">可重试应用，无需再次下载订阅。</p>','<button class="button" data-action="skip-update">保留原配置</button><button class="button primary" data-action="retry-apply">重试应用</button>');
}
async function retryApply(){const s=getSub(currentDialog.id);s.applyRetried=true;currentDialog.type='changes';await applyChanges();}
function skipUpdate(){const s=getSub(currentDialog.id);delete s.pendingCount;s.state='ok';s.note='';closeDialog(true);render();toast('已保留原配置，本次下载的节点未应用');}
function replacementDialog(s,values,count){
  currentDialog={type:'replace',id:s.id,values,count,dirty:true};
  shell('确认替代节点',s.name,`<div class="info-box warning-box">更换订阅地址会替换原有节点。以下 ${s.refs.length} 处正在使用此订阅，请为它们指定新节点。</div>${s.refs.map((r,i)=>`<label class="route-row"><span>${esc(r)}</span><select aria-label="${esc(r)}的替代节点" class="replacement"><option value="">请选择新节点</option><option>🇯🇵 日本 01</option><option>🇸🇬 新加坡 01</option><option>🇺🇸 美国 01</option></select></label>`).join('')}<p class="field-help">确认后，受影响的现有连接可能重新建立。</p><div id="replace-error" class="field-error" role="alert"></div>`,`<button class="button" data-action="close">取消更换</button><button class="button primary" data-action="confirm-replace">确认替换并应用</button>`);
}
function confirmReplace(){const d=currentDialog,s=getSub(d.id);if($$('.replacement').some(e=>!e.value)){$('#replace-error').textContent='请为每个使用位置选择替代节点。';return;}Object.assign(s,d.values,{domain:new URL(d.values.url).hostname,count:d.count,state:'ok',lastSuccess:'刚刚',lastAttempt:'刚刚',change:'订阅地址及节点引用已更新'});s.history.unshift({ok:true,time:'刚刚',text:'订阅地址已更换',detail:`${d.count} 个节点 · 引用已迁移 · 配置已生效`});closeDialog(true);render();toast('新订阅及替代节点已应用');}
function nodeData(s){const base=[['🇯🇵 日本 01','VLESS',83],['🇸🇬 新加坡 01','Shadowsocks',116],['🇺🇸 美国 01','Trojan',208],['🇭🇰 香港 01','VLESS',42],['🇯🇵 日本 02','VLESS',96],['🇸🇬 新加坡 02','Shadowsocks',123],['🇺🇸 美国 02','Trojan',226],['🇭🇰 香港 02','VLESS',51]];return Array.from({length:s.count},(_,i)=>{const b=base[i%8];return {name:i<8?b[0]:`${b[0].replace(/\d+$/,String(Math.floor(i/8)*2+(i%2)+3).padStart(2,'0'))}`,protocol:b[1],delay:b[2]+Math.floor(i/8)*7};});}
function nodes(s){
  currentDialog={type:'nodes',id:s.id,picked:null,sort:false};
  shell(s.name,`${s.count} 个节点 · 此处仅预览，不会切换当前代理。`,`<div class="node-toolbar"><input id="node-search" type="search" aria-label="搜索节点" placeholder="搜索节点或协议"><button id="node-sort" class="button">按延迟排序</button><button id="node-test" class="button">测延迟</button></div><div id="nodes-grid" class="nodes-grid"></div>`,`<span id="node-count" class="footer-note"></span><button class="button primary" data-action="close">完成</button>`);
  renderNodes(s);$('#node-search').oninput=()=>renderNodes(s);$('#node-sort').onclick=()=>{currentDialog.sort=!currentDialog.sort;$('#node-sort').textContent=currentDialog.sort?'恢复默认排序':'按延迟排序';renderNodes(s);};
  $('#node-test').onclick=async()=>{const d=currentDialog;$('#node-test').disabled=true;$('#node-test').textContent='测量中…';await delay(900);if(currentDialog!==d)return;$('#node-test').disabled=false;$('#node-test').textContent='重新测延迟';renderNodes(s);toast('示例节点延迟已更新');};
}
function renderNodes(s){const q=$('#node-search').value.trim().toLowerCase();let list=nodeData(s).filter(n=>`${n.name} ${n.protocol}`.toLowerCase().includes(q));if(currentDialog.sort)list.sort((a,b)=>a.delay-b.delay);$('#nodes-grid').innerHTML=list.length?list.map(n=>`<div class="node-tile"><div class="node-line"><strong>${esc(n.name)}</strong><span>${n.delay} ms</span></div><span>${n.protocol}</span></div>`).join(''):'<p class="muted">没有匹配的节点</p>';$('#node-count').textContent=`${list.length} / ${s.count} 个节点`;}
function deleteDialog(s){
  currentDialog={type:'delete',id:s.id};
  const others=subs.filter(x=>x.id!==s.id);
  shell(`删除「${s.name}」？`,'先确认使用范围，再移除此订阅。',`<p class="field-help delete-title">将移除该订阅及其 ${s.count} 个节点，不会取消服务商处的套餐。</p>${s.refs.length?`<div class="info-box warning-box">以下 ${s.refs.length} 处仍在使用此订阅。请先指定替代节点，避免代理失效。</div>${s.refs.map((r,i)=>`<label class="route-row"><span>${esc(r)}</span><select class="delete-replacement" aria-label="${esc(r)}的替代节点"><option value="">请选择其他订阅的节点</option>${others.map(o=>`<option value="${o.id}">${esc(o.name)} / 日本 01</option>`).join('')}</select></label>`).join('')}${!others.length?'<div class="info-box">没有其他订阅可供替代，请先添加可用节点。</div>':''}<label class="check-row"><input id="delete-ack" type="checkbox">我已确认替代节点；相关连接可能断开重连。</label>`:'<div class="info-box">没有代理或应用引用此订阅，可以直接移除。</div>'}<div id="delete-error" class="field-error" role="alert"></div>`,`<button class="button" data-action="close">取消</button><button class="button danger" data-action="confirm-delete" ${s.refs.length&&!others.length?'disabled':''}>${s.refs.length?'替换引用并删除':'删除订阅'}</button>`);
}
function confirmDelete(){
  const s=getSub(currentDialog.id),replacements=$$('.delete-replacement');
  if(s.refs.length&&(replacements.some(e=>!e.value)||!$('#delete-ack').checked)){$('#delete-error').textContent='请指定全部替代节点，并确认连接影响。';return;}
  const snapshot=structuredClone(subs),index=subs.indexOf(s);
  s.refs.forEach((ref,i)=>{const target=getSub(replacements[i].value);if(!target.refs.includes(ref))target.refs.push(ref);});
  deleted={snapshot,index};subs.splice(index,1);closeDialog(true);render();toast(`已删除「${s.name}」`,()=>{subs=deleted.snapshot;render();toast('订阅及原有引用已恢复');},'撤销');
}
document.addEventListener('click',async event=>{
  const b=event.target.closest('[data-action]');
  if(!b){if(!event.target.closest('#menu'))hideMenu();return;}
  const action=b.dataset.action,s=getSub(b.dataset.id);
  if(action!=='more')hideMenu();
  switch(action){
    case 'add':startAdd();break;
    case 'sample-add':startAdd({name:'星河网络',url:'https://sub.xinghe.example/subscribe?token=demo-preview'});break;
    case 'clear-filter':filter='all';$('#search').value='';render();break;
    case 'update':await updateSub(s);break;
    case 'more':more(s,b);break;
    case 'details':details(s);break;
    case 'history':details(s,'history');break;
    case 'edit':edit(s);break;
    case 'fallback':edit(s,true);break;
    case 'save-edit':saveEdit();break;
    case 'close':closeDialog();break;
    case 'keep-editing':$('#discard-prompt')?.remove();break;
    case 'discard':closeDialog(true);break;
    case 'preview':await previewAdd();break;
    case 'add-back':currentDialog.busy=false;addStep();break;
    case 'retry-preview':addStep();await previewAdd();break;
    case 'confirm-add':confirmAdd();break;
    case 'nodes':nodes(s);break;
    case 'changes':s.id==='north'?showChanges(s):details(s,'history');break;
    case 'apply-changes':await applyChanges();break;
    case 'apply':s.state==='applyfailed'&&s.note==='待确认正在使用的节点变化'?showChanges(s,true):applyFailure(s);break;
    case 'retry-apply':await retryApply();break;
    case 'skip-update':skipUpdate();break;
    case 'confirm-replace':confirmReplace();break;
    case 'delete':deleteDialog(s);break;
    case 'confirm-delete':confirmDelete();break;
    case 'reveal':{const shown=b.textContent==='隐藏地址';$('#full-address').textContent=shown?safeAddress(s):s.url;b.textContent=shown?'显示完整地址':'隐藏地址';break;}
    case 'copy':try{await navigator.clipboard.writeText(s.url);toast('示例订阅地址已复制');}catch{toast('浏览器未允许复制，请显示地址后手动复制');}break;
  }
});
modal.addEventListener('cancel',event=>{event.preventDefault();closeDialog();});
modal.addEventListener('click',event=>{if(event.target===modal){const r=modal.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)closeDialog();}});
document.addEventListener('keydown',event=>{if(event.key==='Escape')hideMenu();});
document.addEventListener('submit',event=>{event.preventDefault();if(currentDialog?.type==='add')previewAdd();else if(currentDialog?.type==='edit')saveEdit();});
$('#add').onclick=()=>startAdd();
$('#search').oninput=render;
$$('.filter').forEach(b=>b.onclick=()=>{filter=b.dataset.filter;render();});
$('#scenario').insertAdjacentHTML('beforeend','<option value="applyfail">配置应用失败</option>');
$('#scenario').onchange=()=>initialize($('#scenario').value);
$('#reset').onclick=()=>{initialize($('#scenario').value);toast('演示已重置');};
$('#update-all').onclick=async()=>{const ticket=epoch,ids=subs.map(s=>s.id);for(const id of ids){if(ticket!==epoch)break;const s=getSub(id);if(s)await updateSub(s);}};
initialize();
