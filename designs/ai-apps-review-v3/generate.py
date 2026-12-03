"""Compact revision of the review artwork; no application changes."""
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).parent
spec = importlib.util.spec_from_file_location('previous', ROOT.parent/'ai-apps-review-v2'/'generate.py')
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)

def compact_button(x,y,w,label,primary=False):
    return p.rect(x,y,w,28,p.BLUE if primary else '#ffffff','none' if primary else '#dce2e9',5)+p.text(x+w/2,y+18,label,12,'#ffffff' if primary else p.INK,500,'middle')

def card(x,y,name='ChatGPT',kind='live'):
    w,h=204,232
    installed=kind!='uninstalled'
    running=kind not in ('off','uninstalled')
    enabled=kind not in ('off','uninstalled')
    states={
        'live':('代理已生效',p.GREEN,'打开应用'),
        'off':('代理未开启',p.MUTED,'启用代理并启动'),
        'paused':('已暂停 · 总开关关闭',p.MUTED,'恢复分流并打开'),
        'pending':('等待规则生效',p.MUTED,'打开应用'),
        'error':('代理规则异常',p.RED,'打开应用'),
        'held':('部分进程待移交',p.AMBER,'打开应用'),
        'uninstalled':('未安装',p.MUTED,'下载应用 ↗'),
    }
    status,color,action=states[kind]
    out=p.rect(x,y,w,h,'#ffffff','#e0e5ec',8)
    out+=p.icon(name.lower(),x+12,y+12,32)
    out+=p.text(x+55,y+26,name,14,p.INK,600)
    out+=p.text(x+55,y+43,'未安装' if not installed else '运行中' if running else '未运行',11,p.MUTED)
    if installed:
        out+=p.text(x+12,y+65,'代理节点',11,p.MUTED)
        out+=p.rect(x+12,y+74,w-24,30,'#fafbfd','#dce2e9',5)
        out+=p.text(x+22,y+94,'选择节点' if kind=='off' else 'us 美国02',12,p.MUTED if kind=='off' else p.INK)
        out+=p.tag('path',d=f'M{x+w-31} {y+87}l4 4 4-4',stroke=p.MUTED,fill='none',stroke_width=1.5)
        out+=p.text(x+12,y+123,'访问延迟',11,p.MUTED)
        out+=p.tag('circle',cx=x+65,cy=y+119,r=6,fill='none',stroke='#8590a0')+p.text(x+65,y+123,'i',10,'#8590a0',600,'middle')
        result='—' if kind=='off' else '测量中…' if kind=='pending' else '未测试' if kind=='error' else '128 ms'
        out+=p.text(x+w-32,y+123,result,11,p.GREEN if kind in ('live','held') else p.MUTED,500,'end')
        if kind not in ('off','pending'): out+=p.text(x+w-16,y+123,'↻',14,p.MUTED,400,'middle')
        out+=p.line(x+12,y+135,x+w-12,y+135)
        out+=p.text(x+12,y+156,'应用代理',12,p.INK,500)+p.switch(x+w-46,y+141,enabled,kind=='paused')
        out+=p.circle(x+15,y+175,2.5,color)+p.text(x+23,y+179,status,11,color)
        if kind in ('held','error'): out+=p.text(x+w-15,y+179,'›',15,p.BLUE,400,'end')
    else:
        out+=p.text(x+w/2,y+119,'安装后可配置代理',11,p.MUTED,400,'middle')
    return out+compact_button(x+12,y+192,w-24,action,kind=='off')

art=p.shell()
art+=p.text(895,81,'进程分流',13,p.INK,500)+p.info(961,77)+p.switch(984,67,True)
art+=card(210,110)+card(430,110,'Claude','off')+card(650,110,'Cursor','uninstalled')
(ROOT/'01-main.svg').write_text(p.svg(1102,832,art),encoding='utf-8')

board=p.rect(0,0,928,464,'#f4f6f9')
board+=p.text(32,44,'紧凑卡片 · 状态变化',22,p.INK,600)
board+=p.text(32,71,'204 × 232 px；加载、暂停和异常保持相同尺寸。',12,p.MUTED)
samples=[('paused','总开关关闭'),('pending','等待服务确认'),('error','规则异常'),('held','进程归属冲突')]
for i,(kind,title) in enumerate(samples):
    x=32+i*220
    board+=p.text(x,108,title,13,p.INK,600)+card(x,122,kind=kind)
notes=[['保留应用开关设置。','恢复会开启整个进程分流。'],['等待确认时不标为失败。','延迟与规则状态分别更新。'],['点击异常状态查看原因。','保留独立的应用运行状态。'],['点击状态查看并确认移交。','不再使用无标签的小圆点。']]
for i,lines in enumerate(notes):
    for j,t in enumerate(lines):board+=p.text(32+i*220,383+j*21,t,11,p.MUTED)
board+=p.text(32,443,'评审示例 · 状态及延迟为示意数据',10,'#929baa')
(ROOT/'02-states.svg').write_text(p.svg(928,464,board),encoding='utf-8')

semantics=json.loads((p.ROOT/'interaction-spec.json').read_text(encoding='utf-8'))
semantics['layout']={'card_width':204,'card_height':232,'padding':12,'gap':16,'icon':32,'node_height':30,'button_height':28,'previous_card':[266,326]}
semantics['compact_interactions']='异常和进程归属冲突的整条状态可点击，悬停及键盘焦点显示说明；详情复用上一版。'
(ROOT/'interaction-spec.json').write_text(json.dumps(semantics,ensure_ascii=False,indent=2),encoding='utf-8')
