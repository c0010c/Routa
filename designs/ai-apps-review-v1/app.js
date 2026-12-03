const icons={overview:'<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',proxy:'<path d="M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4"/>',ai:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/>',routing:'<path d="M5 21V3m0 5h7a5 5 0 0 1 5 5v8M2 6l3-3 3 3m6 12 3 3 3-3"/>',subscriptions:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',nodes:'<rect x="3" y="3" width="18" height="7" rx="1"/><rect x="3" y="14" width="18" height="7" rx="1"/><path d="M7 6h1m-1 11h1"/>',settings:'<circle cx="12" cy="12" r="4"/><path d="m8 3-1 3-3 1v4l-1 1 1 1v4l3 1 1 3h8l1-3 3-1v-4l1-1-1-1V7l-3-1-1-3Z"/>'};
const svg=id=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[id]}</svg>`;
const catalog=await (await fetch('apps.json')).json();
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nodes=[{name:'日本 · 东京 01',group:'北辰网络',delay:86},{name:'日本 · 东京 02',group:'北辰网络',delay:103},{name:'新加坡 · 01',group:'北辰网络',delay:128},{name:'美国 · 西雅图 01',group:'远山备用',delay:182}];
let state,toastTimer;
const dialog=document.querySelector('#dialog');
function reset(){state={component:'normal',apps:catalog.map((a,i)=>({...a,installed:i<5,on:i<2,node:i<2?i:null,running:i===0})),manual:[{name:'工作浏览器',process:'chrome.exe',node:'日本 · 东京 02',on:true},{name:'开发工具',process:'git.exe · Code.exe',node:'新加坡 · 01',on:true}]};clearTimeout(toastTimer);dialog.close();document.querySelector('#toast').hidden=true;location.hash='ai-apps';render()}
function toast(text,info=false){clearTimeout(toastTimer);const t=document.querySelector('#toast');t.className=info?'info':'';t.innerHTML=`<span class="mark" aria-hidden="true">${info?'ⓘ':'✓'}</span><span>${escape(text)}</span><button aria-label="关闭结果提示">×</button>`;t.hidden=false;t.querySelector('button').onclick=()=>t.hidden=true;toastTimer=setTimeout(()=>t.hidden=true,6500)}
function route(page){location.hash=page;render()}
const componentStates={
  missing:{text:'需要安装分流组件，装好后规则才会生效。',action:'安装组件',tone:'info'},
  stopped:{text:'分流组件已停止，已启用的规则暂时无法生效。',action:'启动组件',tone:'warning'},
  error:{text:'无法连接分流组件，请重试。',action:'重试',tone:'error'},
  update:{text:'分流组件需要更新，更新后规则才能生效。',action:'更新组件',tone:'warning'}
};
function componentNotice(){const c=componentStates[state.component];return c?`<div class="component-notice ${c.tone}" role="alert"><span aria-hidden="true">ⓘ</span><span>${c.text}</span><button class="link" id="recover-component">${c.action}</button></div>`:''}
function tag(on){const problem=on&&state.component!=='normal';return `<span class="tag ${!on?'muted':problem?'unavailable':''}">${!on?'未启用':problem?'组件不可用':'已代理'}</span>`}
function componentFeedback(success){toast(state.component==='normal'?success:'设置已保存，分流组件恢复后生效',state.component!=='normal')}

function render(){document.querySelector('#scenario').value=state.component;const page=location.hash==='#process-routing'?'process-routing':'ai-apps';document.querySelector('#nav').innerHTML=[['overview','概览'],['proxy','代理'],['ai','AI 应用','ai-apps'],['routing','进程分流','process-routing'],['subscriptions','订阅'],['nodes','节点'],['settings','设置']].map(([icon,name,path])=>`<button ${!path?'disabled':''} class="${page===path?'selected ':''}${icon==='settings'?'settings':''}" ${path?`data-route="${path}"`:''}>${svg(icon)}${name}</button>`).join('');document.querySelectorAll('[data-route]').forEach(b=>b.onclick=()=>route(b.dataset.route));const m=document.querySelector('#main');
if(page==='ai-apps'){
m.innerHTML=`<header><h1>AI 应用</h1></header>${componentNotice()}<div class="grid">${state.apps.map((a,i)=>`<article class="card ${!a.installed?'uninstalled':''}" aria-label="${escape(a.name)}"><img src="${a.icon}" alt=""><span class="dot ${a.on&&a.installed&&state.component==='normal'?'live':a.on&&state.component==='error'?'fault':''}" title="${!a.installed?'未安装':!a.on?'未开启代理':state.component==='normal'?'代理已生效':'分流组件不可用'}"></span><h2>${escape(a.name)}</h2>${a.installed?`<button class="node" data-node="${i}">${a.node==null?'选择节点':nodes[a.node].name}</button><span class="delay">${a.node==null?'—':nodes[a.node].delay+' ms'}</span><div class="bottom"><button class="switch" role="switch" aria-label="${escape(a.name)} 代理开关" aria-checked="${a.on}" data-toggle="${i}" title="仅控制 ${escape(a.name)} 的代理"></button><button class="${a.running?'':'primary'}" data-launch="${i}">${a.running?'运行中':'启动'}</button></div>`:'<button class="link" data-download="'+i+'">未安装 · 下载</button>'}</article>`).join('')}</div>`;
document.querySelectorAll('[data-node]').forEach(b=>b.onclick=()=>pick(+b.dataset.node));
document.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=()=>toggle(+b.dataset.toggle));
document.querySelectorAll('[data-launch]').forEach(b=>b.onclick=()=>launch(+b.dataset.launch));
document.querySelectorAll('[data-download]').forEach(b=>b.onclick=()=>toast('预览中不下载或安装应用',true));
}else{
m.innerHTML=`<header class="routing-header"><div class="routing-title"><h1>进程分流</h1></div><button class="primary" disabled title="本原型仅演示单应用与单规则控制">新建规则</button></header>${componentNotice()}<input class="search routing-search" aria-label="搜索规则名称或进程" placeholder="搜索规则名称或进程"><section class="panel"><table class="table"><thead><tr><th>规则</th><th>节点</th><th>状态</th><th>启用</th></tr></thead><tbody id="manual-rows"></tbody></table></section><button class="link back" id="back">← 返回 AI 应用</button>`;
const renderManual=()=>{const q=document.querySelector('.routing-search').value.trim().toLowerCase();document.querySelector('#manual-rows').innerHTML=state.manual.map((r,i)=>({r,i})).filter(({r})=>(r.name+r.process).toLowerCase().includes(q)).map(({r,i})=>`<tr><td><strong>${r.name}</strong><div class="subtle">${r.process}</div></td><td>${r.node}</td><td>${tag(r.on)}</td><td><button class="switch" role="switch" aria-label="${r.name} 规则开关" aria-checked="${r.on}" data-manual="${i}"></button></td></tr>`).join('')||'<tr><td colspan="4" class="subtle">没有匹配的规则</td></tr>';document.querySelectorAll('[data-manual]').forEach(b=>b.onclick=()=>{const r=state.manual[+b.dataset.manual];r.on=!r.on;renderManual();componentFeedback(`${r.name}规则${r.on?'已启用':'已停用'}`)})};
document.querySelector('.routing-search').oninput=renderManual;renderManual();
document.querySelector('#back').onclick=()=>route('ai-apps');
}
document.querySelector('#recover-component')?.addEventListener('click',()=>{const c=componentStates[state.component];state.component='normal';render();toast(`${c.action}完成，已启用的规则恢复生效（模拟）`)});
}
function modal(title,content,confirm,onConfirm,options={}){dialog.innerHTML=`<div class="dialog-head"><h2 id="dialog-title">${escape(title)}</h2><button class="close" aria-label="关闭弹窗">×</button></div><div class="dialog-body">${content}</div><div class="dialog-foot"><button id="cancel">取消</button><button class="primary" id="confirm">${escape(confirm)}</button></div>`;dialog.querySelector('.close').onclick=()=>dialog.close();dialog.querySelector('#cancel').onclick=()=>dialog.close();dialog.querySelector('#confirm').onclick=()=>{dialog.close();onConfirm()};dialog.showModal();if(options.focusCancel)dialog.querySelector('#cancel').focus()}
function pick(i,intent='node'){
  const a=state.apps[i];let selected=a.node;
  modal(`选择节点 · ${a.name}`,'<input class="search" aria-label="搜索节点" placeholder="搜索节点或订阅"><div id="node-list"></div>','确认选择',()=>{
    if(selected==null)return;
    const save=()=>{
      a.node=selected;
      if(intent==='enable'||intent==='launch')a.on=true;
      if(intent==='launch')a.running=true;
      render();
      componentFeedback(intent==='launch'?`${a.name}已通过所选节点启动（模拟）`:intent==='enable'?`${a.name}代理已开启`:`${a.name}节点已设为${nodes[selected].name}`);
    };
    if(a.running&&((a.on&&selected!==a.node)||intent==='enable'))modal(intent==='enable'?`开启 ${a.name} 代理？`:'切换应用节点？',`<p>${escape(a.name)} 的现有连接可能重建。</p><p class="subtle">其他应用和手动规则不受影响。</p>`,intent==='enable'?'开启代理':'切换节点',save);else save();
  });
  const list=()=>{
    const q=dialog.querySelector('.search').value.trim().toLowerCase();
    dialog.querySelector('#node-list').innerHTML=nodes.map((n,k)=>({n,k})).filter(({n})=>(n.name+n.group).toLowerCase().includes(q)).map(({n,k})=>`<button class="node-option ${selected===k?'selected':''}" aria-pressed="${selected===k}" data-pick="${k}"><span class="radio"></span><span>${n.name}<br><small>${n.group}</small></span><small>${n.delay} ms</small></button>`).join('')||'<div class="empty">没有匹配的节点</div>';
    dialog.querySelector('#confirm').disabled=selected==null;
    dialog.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>{selected=+b.dataset.pick;list()});
  };
  dialog.querySelector('.search').oninput=list;list();
}
function toggle(i){
  const a=state.apps[i];
  const save=()=>{a.on=!a.on;render();componentFeedback(`${a.name}代理${a.on?'已开启':'已关闭'}`)};
  if(!a.on&&a.node==null){pick(i,'enable');return}
  if(a.running)modal(`${a.on?'关闭':'开启'} ${a.name} 代理？`,`<p>现有连接可能重建。</p><p class="subtle">仅影响 ${escape(a.name)}，其他应用和手动规则不受影响。</p>`,'确认',save);else save();
}
function launch(i){
  const a=state.apps[i];
  if(a.running){toast(`已切换到 ${a.name} 窗口（模拟）`);return}
  if(state.component!=='normal'){toast('分流组件不可用，请先处理页面提示再通过代理启动应用',true);return}
  if(a.node==null){pick(i,'launch');return}
  a.on=true;a.running=true;render();toast(`${a.name}已通过所选节点启动（模拟）`);
}
document.querySelector('#scenario').onchange=e=>{state.component=e.target.value;document.querySelector('#toast').hidden=true;render()};
document.querySelector('#reset').onclick=()=>{reset();toast('体验已重置')};window.addEventListener('hashchange',render);reset();
