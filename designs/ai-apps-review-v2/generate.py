"""Code-native review artwork; does not modify the application."""
from pathlib import Path
from html import escape
import base64
import json
from PIL import Image

ROOT = Path(__file__).parent
SOURCE = Path(r'C:/Users/Q/AppData/Local/Temp/codex-clipboard-b986d940-1d04-477f-93c7-f5fde8d6a624.png')
INK = '#172439'
MUTED = '#758092'
BLUE = '#0878d1'
GREEN = '#238357'
AMBER = '#a26a10'
RED = '#bf4545'

def tag(name, **attrs):
    return '<' + name + ' ' + ' '.join(f'{k.replace("_", "-")}="{escape(str(v), quote=True)}"' for k, v in attrs.items()) + '/>'

def rect(x,y,w,h,fill='#ffffff',stroke='none',r=0):
    return tag('rect',x=x,y=y,width=w,height=h,fill=fill,stroke=stroke,rx=r)

def text(x,y,s,size=14,color=INK,weight=400,anchor='start'):
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" font-weight="{weight}" text-anchor="{anchor}">{escape(s)}</text>'

def line(x,y,x2,y2,color='#e9edf2'):
    return tag('path',d=f'M{x} {y}H{x2}' if y == y2 else f'M{x} {y}L{x2} {y2}',stroke=color,fill='none')

def circle(x,y,r,c):
    return tag('circle',cx=x,cy=y,r=r,fill=c)

def info(x,y):
    return tag('circle',cx=x,cy=y,r=7,fill='none',stroke='#8590a0')+text(x,y+4,'i',11,'#8590a0',600,'middle')

def switch(x,y,on=True,paused=False):
    return rect(x,y,34,20,('#a9b1bd' if paused else BLUE) if on else '#c6ccd5',r=10)+circle(x+(24 if on else 10),y+10,7.5,'#ffffff')

def button(x,y,w,label,primary=False,disabled=False):
    bg='#f4f6f8' if disabled else BLUE if primary else '#ffffff'
    color='#929baa' if disabled else '#ffffff' if primary else INK
    return rect(x,y,w,36,bg,'none' if primary else '#dce2e9',6)+text(x+w/2,y+23,label,13,color,500,'middle')

def uri(path):
    return 'data:image/png;base64,'+base64.b64encode(path.read_bytes()).decode()

def icon(name,x,y,size=40):
    return tag('image',x=x,y=y,width=size,height=size,href=uri(ROOT/f'{name}.png'))

def svg(w,h,content):
    return f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{w}" height="{h}" viewBox="0 0 {w} {h}"><g font-family="Microsoft YaHei, Segoe UI, sans-serif">{content}</g></svg>'

def pill(x,y,label):
    w=54 if len(label)==3 else 66
    return rect(x,y,w,23,'#f1f4f7',r=5)+text(x+w/2,y+16,label,11,'#687588',400,'middle')

def card(x,y,name='ChatGPT',kind='live',w=266,node='us 美国02',delay='128 ms'):
    installed=kind!='uninstalled'
    running=kind not in ('off','uninstalled')
    enabled=kind not in ('off','uninstalled')
    states={
        'live':('代理已生效',GREEN,'打开应用'),
        'off':('应用代理未开启',MUTED,'启用代理并启动'),
        'paused':('已暂停 · 进程分流已关闭',MUTED,'恢复分流并打开'),
        'pending':('等待规则生效',MUTED,'打开应用'),
        'error':('代理规则异常',RED,'打开应用'),
        'held':('部分进程待移交',AMBER,'打开应用'),
        'uninstalled':('未安装',MUTED,'下载应用 ↗'),
    }
    status,color,action=states[kind]
    out=rect(x,y,w,326,'#ffffff','#e0e5ec',10)
    out+=icon(name.lower(),x+20,y+20)
    out+=text(x+72,y+38,name,16,INK,600)
    out+=text(x+72,y+58,'未安装' if not installed else '运行中' if running else '未运行',12,MUTED)
    if installed:
        out+=text(x+20,y+102,'代理节点',12,MUTED)
        out+=rect(x+20,y+114,w-40,42,'#fafbfd','#dce2e9',6)
        out+=text(x+32,y+140,node if kind!='off' else '选择节点',13,INK if kind!='off' else MUTED)
        out+=tag('path',d=f'M{x+w-44} {y+132}l4 4 4-4',stroke='#758092',fill='none',stroke_width=1.5)
        out+=text(x+20,y+183,'访问延迟',12,MUTED)+info(x+77,y+179)
        out+=text(x+w-42,y+183,delay if kind not in ('off','pending','error') else '—' if kind=='off' else '测量中…' if kind=='pending' else '未测试',12,GREEN if kind in ('live','held') else MUTED,500,'end')
        if kind not in ('off','pending'):
            out+=text(x+w-24,y+183,'↻',16,MUTED,400,'middle')
        out+=line(x+20,y+202,x+w-20,y+202)
        out+=text(x+20,y+230,'应用代理',13,INK,500)+switch(x+w-54,y+214,enabled,kind=='paused')
        out+=circle(x+24,y+254,3,color)+text(x+34,y+258,status,11,color)
        if kind in ('held','error'):
            out+=text(x+w-20,y+258,'查看并移交' if kind=='held' else '查看原因',11,BLUE,400,'end')
    else:
        out+=text(x+w/2,y+157,'安装后可配置应用代理',12,MUTED,400,'middle')
    out+=button(x+20,y+276,w-40,action,kind=='off')
    return out

NAV_PATHS=[
    'M3 3h16v16H3z M3 8h16 M9 8v11',
    'M3 7h15l-4-4 M19 15H4l4 4',
    'M10 2l2 5 5 2-5 2-2 5-2-5-5-2 5-2z M18 14l1 3 3 1-3 1-1 3-1-3-3-1 3-1z',
    'M11 20V8 M11 12L4 5 M11 12l7-7 M1 7l3-3 3 3 M15 7l3-3 3 3',
    'M11 2a9 9 0 1 0 0 18 9 9 0 1 0 0-18 M2 11h18 M11 2c-6 5-6 13 0 18 M11 2c6 5 6 13 0 18',
    'M3 3h16v6H3z M3 14h16v6H3z M6 6h1 M6 17h1',
]

def shell():
    out=rect(0,0,1102,832,'#f6f7f9','#d8dde5',10)+rect(1,1,1100,30,'#f6f7f9',r=10)
    out+=rect(9,8,15,15,BLUE,r=4)+text(31,20,'Routa',11)
    out+=text(990,20,'—',13)+text(1035,20,'□',13)+text(1078,21,'×',17)
    out+=rect(1,32,183,799,'#f1f3f6')
    brand=(ROOT.parent/'ai-apps-review-v1'/'brand.svg').read_bytes()
    out+=tag('image',x=24,y=52,width=102,height=30,href='data:image/svg+xml;base64,'+base64.b64encode(brand).decode())
    for i,label in enumerate(['概览','代理','AI 应用','进程分流','订阅','节点']):
        yy=111+i*52
        if i==2:
            out+=rect(9,yy-14,166,46,'#e3eaf2',r=6)+rect(9,yy-5,3,28,BLUE,r=1.5)
        out+=f'<g transform="translate(26 {yy-2})" fill="none" stroke="{BLUE if i==2 else "#526074"}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="{NAV_PATHS[i]}"/></g>'
        out+=text(60,yy+14,label,15,INK,600 if i==2 else 400)
    out+=text(28,765,'⚙',22,'#526074')+text(60,762,'设置',14)+text(22,810,'v0.8.4',10,MUTED)
    out+=text(210,85,'AI 应用',24,INK,600)
    return out

def main():
    img=Image.open(SOURCE)
    for name,box in {'chatgpt':(285,126,334,175),'claude':(503,126,552,175),'cursor':(721,126,770,175)}.items():
        img.crop(box).save(ROOT/f'{name}.png')
    art=shell()
    art+=text(895,81,'进程分流',13,INK,500)+info(961,77)+switch(984,67,True)
    art+=card(210,123)
    art+=card(494,123,'Claude','off')
    art+=card(778,123,'Cursor','uninstalled')
    (ROOT/'01-main.svg').write_text(svg(1102,832,art),encoding='utf-8')

    board=rect(0,0,1200,604,'#f4f6f9')
    board+=text(32,46,'状态与联动',24,INK,600)
    board+=text(32,75,'应用运行、代理规则、访问延迟分别展示；状态变化保留相同位置。',13,MUTED)
    samples=[('paused','总开关关闭'),('pending','等待服务确认'),('error','规则异常'),('held','进程归属冲突')]
    for i,(kind,title) in enumerate(samples):
        x=32+i*286
        board+=text(x,119,title,14,INK,600)
        board+=card(x,138,kind=kind,w=278)
    notes=[
        ['开关保留原设置，状态显示暂停。','恢复操作会开启整个进程分流。'],
        ['“等待生效”不等于失败。','访问延迟可以独立处于测量中。'],
        ['查看原因，展示后端返回的说明。','应用仍可运行，不标为应用故障。'],
        ['查看涉及的进程和手动规则。','确认移交后才改变规则归属。'],
    ]
    for i,lines in enumerate(notes):
        for j,t in enumerate(lines): board+=text(32+i*286,494+j*23,t,12,MUTED)
    board+=text(32,571,'评审示例 · 节点名称、延迟及状态为示意数据',11,'#929baa')
    (ROOT/'02-states.svg').write_text(svg(1200,604,board),encoding='utf-8')

    detail=rect(0,0,1102,700,'#f4f6f9')
    detail+=text(32,46,'交互细节',24,INK,600)+text(32,75,'说明按需出现，不占用页面的常驻空间。',13,MUTED)
    detail+=text(32,120,'总开关旁的 ⓘ',14,INK,600)
    detail+=rect(32,140,488,107,'#ffffff','#dce2e9',8)
    detail+=text(52,170,'进程分流总开关',14,INK,600)
    detail+=text(52,198,'同时影响 AI 应用和手动进程分流规则。',13)
    detail+=text(52,223,'关闭后保留各应用的代理设置。',13,MUTED)
    detail+=text(32,290,'访问延迟旁的 ⓘ',14,INK,600)
    detail+=rect(32,310,488,130,'#ffffff','#dce2e9',8)
    detail+=text(52,340,'经当前代理出口访问 ChatGPT 的延迟',14,INK,600)
    detail+=text(52,369,'测试地址：https://chatgpt.com',13)
    detail+=text(52,396,'不代表应用已登录或所有功能可用。',13,MUTED)
    detail+=text(52,422,'点击 ↻ 重新测量。',13,MUTED)
    detail+=text(558,120,'总开关关闭时，点击恢复操作',14,INK,600)
    detail+=rect(558,140,512,300,'#ffffff','#dce2e9',10)
    detail+=text(582,178,'恢复分流并打开 ChatGPT？',19,INK,600)
    detail+=text(582,220,'将开启进程分流总开关。',14)
    detail+=text(582,250,'所有已启用的 AI 应用及手动规则都会恢复。',14)
    detail+=text(582,285,'随后打开 ChatGPT；已有窗口会切到前台。',13,MUTED)
    detail+=line(558,365,1070,365)
    detail+=button(770,384,92,'取消')+button(878,384,168,'恢复并打开',True)
    detail+=text(558,468,'新增交互：先说明全局影响，再调用现有恢复流程。',12,MUTED)
    detail+=text(32,509,'节点选择',14,INK,600)
    detail+=text(32,540,'点击整块节点区域打开现有选择器；选中节点本身不等于开启代理。',13)
    detail+=text(32,568,'首次开启或启动时未选节点，继续复用现有的选节点 → 冲突确认 → 连接重建确认流程。',13)
    detail+=text(32,613,'未运行：启用代理并启动 / 启动应用 / 恢复分流并启动，按实际状态切换文案。',12,MUTED)
    detail+=text(32,640,'已运行且代理关闭：打开应用；不会自动开启代理或恢复总开关。',12,MUTED)
    detail+=text(32,674,'评审稿 · 确认前不修改 src 或 src-tauri',11,'#929baa')
    (ROOT/'03-details.svg').write_text(svg(1102,700,detail),encoding='utf-8')
    semantics={
        'scope':'Review artwork only. Application source is unchanged.',
        'master':{'field':'model.process_routing.enabled','label':'进程分流','scope':'AI 应用和手动进程规则'},
        'app_switch':{'field':'app.enabled / rule.user_enabled','label':'应用代理','enable_side_effect':'开启内核和组件、开启总开关；可能移交手动规则并重建连接'},
        'running':{'field':'app.running','meaning':'应用目录内任一进程名匹配；不保证存在可见窗口','poll_ms':3000},
        'delay':{'command':'testAiAppDelay','meaning':'经当前代理出口访问该应用 test_url，不是登录状态或应用进程状态'},
        'route_status':{'source':'procroute.actions[rule_id] + app.held','priority':['not enabled -> 应用代理未开启','master off -> 已暂停','non-Pending reason -> 代理规则异常','held processes -> 部分进程待移交','Proxy -> 代理已生效','Pending -> 等待规则生效','otherwise -> 状态待确认']},
        'actions':[
            {'when':'running && !enabled','label':'打开应用','effect':'置前现有窗口；无可见窗口则重新发起启动。不启用代理，不恢复总开关。'},
            {'when':'running && enabled && master','label':'打开应用','effect':'准备运行环境和规则后置前/启动'},
            {'when':'running && enabled && !master','label':'恢复分流并打开','effect':'确认全局恢复影响后调用现有流程'},
            {'when':'!running && !enabled','label':'启用代理并启动','effect':'启用应用规则与总开关后启动；总开关原关闭时先确认全局恢复影响'},
            {'when':'!running && enabled && master','label':'启动应用','effect':'准备运行环境后启动'},
            {'when':'!running && enabled && !master','label':'恢复分流并启动','effect':'确认全局恢复影响后准备环境并启动'},
        ],
        'new_interaction':'任意将 master 从关闭改为开启的应用操作，先说明其会恢复所有启用的规则；总开关的 ⓘ 说明同样覆盖该影响。',
        'source_files':['src/pages/AiApps.tsx','src/components/AiAppCard.tsx','src/api/aiApps.ts','src-tauri/src/aiapps/commands.rs','src-tauri/src/aiapps/rules.rs','src-tauri/src/aiapps/launch.rs','src-tauri/src/aiapps/detect.rs','src-tauri/src/desktop.rs'],
    }
    (ROOT/'interaction-spec.json').write_text(json.dumps(semantics,ensure_ascii=False,indent=2),encoding='utf-8')

if __name__=='__main__': main()
