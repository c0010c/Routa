"""Quieter card design. Review artwork only."""
import importlib.util
import json
from pathlib import Path

ROOT=Path(__file__).parent
spec=importlib.util.spec_from_file_location('shared',ROOT.parent/'ai-apps-review-v2'/'generate.py')
p=importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
SECONDARY='#7e8795'

def toggle(x,y,on=True,paused=False):
    return p.rect(x,y,30,18,('#aab1bb' if paused else p.BLUE) if on else '#d6dae1',r=9)+p.circle(x+(21 if on else 9),y+9,6.5,'#ffffff')

def action(x,y,w,label,primary=False):
    return p.rect(x,y,w,28,p.BLUE if primary else '#f2f4f7',r=5)+p.text(x+w/2,y+18,label,12,'#ffffff' if primary else '#3f4c60',500,'middle')

def card(x,y,name='ChatGPT',kind='live'):
    w,h=204,208
    installed=kind!='uninstalled'
    enabled=kind not in ('off','uninstalled')
    states={
        'live':('已生效','#3b936b','打开'),
        'off':('未启用','#a0a7b2','代理启动'),
        'paused':('分流已暂停','#a0a7b2','恢复并打开'),
        'pending':('等待生效','#a0a7b2','打开'),
        'error':('规则异常','#c05d5d','打开'),
        'held':('进程待移交','#ae8138','打开'),
        'uninstalled':('',SECONDARY,'下载 ↗'),
    }
    state,color,label=states[kind]
    out=p.rect(x,y,w,h,'#ffffff','#e5e8ed',9)
    out+=p.icon(name.lower(),x+16,y+20,36)
    out+=p.text(x+64,y+35,name,14,'#223047',600)
    if kind!='off': out+=p.text(x+64,y+52,'未安装' if not installed else '运行中',11,SECONDARY)
    if installed:
        out+=p.rect(x+16,y+76,w-32,32,'#f5f6f8',r=5)
        out+=p.text(x+26,y+97,'选择节点' if kind=='off' else 'us 美国02',12,SECONDARY if kind=='off' else '#4c596b')
        out+=p.tag('path',d=f'M{x+w-36} {y+90}l3.5 3.5 3.5-3.5',stroke='#939ca9',fill='none',stroke_width=1.4)
        out+=p.circle(x+19,y+128,2.5,color)
        out+=p.text(x+27,y+132,state,11,SECONDARY if kind in ('off','live','paused','pending') else color)
        if kind in ('held','error'):
            out+=p.text(x+27+len(state)*11+7,y+132,'›',13,color)
        if kind!='off':
            latency='测量中' if kind=='pending' else '未测试' if kind=='error' else '128 ms'
            out+=p.text(x+w-16,y+132,latency,11,'#8d96a3',400,'end')
        out+=p.text(x+16,y+179,'代理',12,'#677487')+toggle(x+46,y+165,enabled,kind=='paused')
    out+=action(x+w-16-(80 if kind in ('off','paused') else 60),y+160,80 if kind in ('off','paused') else 60,label,kind=='off')
    return out

art=p.shell()
art+=p.text(895,81,'进程分流',13,p.INK,500)+p.info(961,77)+p.switch(984,67,True)
art+=card(210,110)+card(430,110,'Claude','off')+card(650,110,'Cursor','uninstalled')
(ROOT/'01-main.svg').write_text(p.svg(1102,832,art),encoding='utf-8')

focus=p.rect(0,0,704,272,'#f6f7f9')+card(24,32)+card(250,32,'Claude','off')+card(476,32,'Cursor','uninstalled')
(ROOT/'02-cards.svg').write_text(p.svg(704,272,focus),encoding='utf-8')

board=p.rect(0,0,928,428,'#f6f7f9')
board+=p.text(32,43,'状态按需展开',20,p.INK,600)
samples=[('paused','暂停'),('pending','等待确认'),('error','异常'),('held','进程归属')]
for i,(kind,title) in enumerate(samples):
    x=32+i*220
    board+=p.text(x,83,title,12,SECONDARY)+card(x,100,kind=kind)
notes=[['悬停：进程分流总开关已关闭。','开关保留设置，点击恢复说明全局影响。'],['悬停：等待服务确认当前规则。','与应用运行、访问延迟分别更新。'],['点击：展开后端返回的原因。','异常说明不常驻占用卡片。'],['点击：查看涉及的进程和规则。','确认后再移交。']]
for i,lines in enumerate(notes):
    for j,t in enumerate(lines):board+=p.text(32+i*220,338+j*21,t,10,SECONDARY)
board+=p.text(32,398,'延迟：悬停或键盘聚焦显示测试地址和完成时间，点击重新测量。未选节点时不显示占位延迟。',11,SECONDARY)
(ROOT/'03-states.svg').write_text(p.svg(928,428,board),encoding='utf-8')

notes=json.loads((p.ROOT/'interaction-spec.json').read_text(encoding='utf-8'))
notes['layout']={'card':[204,208],'padding':16,'gap':16,'icon':36,'node_height':32,'button_height':28,'typography':{'name':14,'controls':12,'secondary':11}}
notes['content_policy']={
    'always_visible':['应用名称','运行中或未安装（未运行省略）','节点名称或选择节点','一行代理状态及延迟','代理开关','主操作'],
    'removed':['代理节点标签','访问延迟标签','卡片内的ⓘ图标','分隔线','未安装解释文案','未测试时无意义的横线','重复的应用/代理字样'],
    'on_demand':['延迟的测试范围及完成时间','重新测量说明','暂停原因','异常原因','进程移交详情','代理启动的完整行为'],
    'keyboard':'所有可展开状态、延迟和节点均可聚焦；焦点说明与悬停说明相同；开关和按钮保留完整无障碍名称。',
    'proxy_start':'可见文案为代理启动；无障碍名称及悬停说明为启用代理并启动 Claude，实际流程不变。',
    'scope':'仅更新设计稿，不修改实际应用。'
}
(ROOT/'interaction-spec.json').write_text(json.dumps(notes,ensure_ascii=False,indent=2),encoding='utf-8')
