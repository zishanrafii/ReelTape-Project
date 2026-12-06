import os
from playwright.sync_api import sync_playwright
from lib import *
def trk(page):
    page.click('#tabs button[data-tab="record"]'); page.wait_for_timeout(300)
    return page.eval_on_selector_all('#takesList .take-item','els=>els.map(e=>e.querySelector(".take-name").innerText+" "+e.querySelector(".take-meta").innerText)')
SEED="""async([n,kb])=>{const m=await import('/src/storage/projectStore.js');for(let i=0;i<n;i++){const data=new ArrayBuffer(kb*1024);new Uint8Array(data).fill(i%250+1);
 await m.saveProject({id:'big_'+i,name:'Project '+i+' '+['Blues','Dub','Ambient','Funk'][i%4],createdAt:Date.now()-i*6e4,updatedAt:Date.now()-i*6e4,savedBy:i%2?'auto':'manual',bpm:70+i%90,
 tracks:[{meta:{name:'Take 1',id:'t'+i},audioRef:'a'+i,mimeType:'audio/webm'}],audio:[{id:'a'+i,mimeType:'audio/webm',data}],lyrics:{lines:[],key:''},buses:[],summary:{peaks:Array.from({length:48},(_,k)=>Math.abs(Math.sin((k+i)*0.4))),durationSec:30+i}})}}"""
MEASURE="""async()=>{const m=await import('/src/storage/projectStore.js');const t1=performance.now();const s=await m.listProjectSummaries();const a=Math.round(performance.now()-t1);
 const t2=performance.now();const full=await new Promise(r=>{const q=indexedDB.open('reeltape-db');q.onsuccess=()=>{const g=q.result.transaction('projects').objectStore('projects').getAll();g.onsuccess=()=>r(g.result)}});const d=Math.round(performance.now()-t2);
 return {n:s.length,summaryMs:a,fullLoadMs:d,audioMB:Math.round(full.reduce((x,p)=>x+(p.audio||[]).reduce((y,z)=>y+z.data.byteLength,0),0)/1048576)}}"""
with serve(REPO), sync_playwright() as p:
    b=p.chromium.launch()
    for n,kb in ((100,512),(300,128)):
        ctx=b.new_context(viewport={'width':1440,'height':900},service_workers='block',permissions=[]); page=ctx.new_page(); errs=[]; page.on('pageerror',lambda e:errs.append(str(e))); page.add_init_script(GUM)
        page.goto(URL); page.wait_for_timeout(600); page.evaluate(SEED,[n,kb]); page.reload(); page.wait_for_selector('.project-card'); page.wait_for_timeout(500)
        m=page.evaluate(MEASURE); nodes=page.evaluate("document.querySelectorAll('#view-home *').length")
        lat=page.evaluate("""async()=>{const s=document.getElementById('homeSearch');const t=performance.now();s.value='dub';s.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>requestAnimationFrame(()=>r()));const a=Math.round(performance.now()-t);const so=document.getElementById('homeSort');const t2=performance.now();so.value='name';so.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>requestAnimationFrame(()=>r()));return {search:a,sort:Math.round(performance.now()-t2)}}""")
        ck(f"PERF[{n} projects, {m['audioMB']} MB audio]: all cards listed; summary listing {m['summaryMs']} ms vs {m['fullLoadMs']} ms for the old full-record load", page.locator('.project-card').count()>=1 and m['n']==n and m['summaryMs']<m['fullLoadMs'], m)
        ck(f"PERF[{n}]: search/sort re-render <150 ms ({lat}); {nodes} DOM nodes; no mic; no errors", lat['search']<150 and lat['sort']<150 and page.evaluate("window.__gum")==0 and errs==[], lat); ctx.close()
    b.close()
# ---- regression
with serve(REPO), sync_playwright() as p:
    b=p.chromium.launch(); page=b.new_context(permissions=[],service_workers='block').new_page(); errs=[]; page.on('pageerror',lambda e:errs.append(str(e))); page.on('dialog',lambda d:d.dismiss()); page.add_init_script(GUM)
    page.goto(URL); page.wait_for_timeout(700); page.click('#homeNewBtn'); page.wait_for_timeout(1300); page.click('#recordBtn'); page.wait_for_timeout(900)
    ck("REG: Record with mic denied -> clear error, app intact", 'blocked' in page.inner_text('.toast-region') or 'icrophone' in page.inner_text('.toast-region'), page.inner_text('.toast-region')[:80])
    page.click('#monitorBtn'); page.wait_for_timeout(400); page.click('#tabs button[data-tab="midi"]'); page.wait_for_timeout(500); bx=page.locator('#pianoRollCanvas').bounding_box(); page.mouse.click(bx['x']+200,bx['y']+150); page.click('#midiPlayBtn'); page.wait_for_timeout(400); page.click('#midiStopBtn')
    ck("REG: mic requested only by Record/Monitor (2 calls); MIDI works while denied", page.evaluate("window.__gum")==2 and errs==[], (page.evaluate("window.__gum"),errs)); b.close()
    b=p.chromium.launch(args=FAKE); ctx=b.new_context(service_workers='block',accept_downloads=True,viewport={'width':1440,'height':900}); page=ctx.new_page(); errs=[]; page.on('pageerror',lambda e:errs.append(str(e))); page.on('dialog',lambda d:d.dismiss()); page.add_init_script(GUM)
    page.goto(URL); page.wait_for_timeout(700); page.click('#homeNewBtn'); page.wait_for_timeout(1300); page.select_option('#countInSelect','0')
    page.click('#recordBtn'); page.wait_for_timeout(2500)
    ck("REG: recording shows REC text state", page.evaluate("getComputedStyle(document.getElementById('transportRecLabel')).display")!='none'); page.click('#stopBtn'); page.wait_for_timeout(1500)
    page.click('#recordBtn'); page.wait_for_timeout(1800); page.click('#stopBtn'); page.wait_for_timeout(1500)
    ck("REG: two takes, mic prompted once", len(trk(page))==2 and page.evaluate("window.__gum")==1)
    page.click('#playBtn'); page.wait_for_timeout(1000); ck("REG: playback starts", page.inner_text('#playBtn')=='❚❚'); page.click('#playBtn')
    page.click('#tabs button[data-tab="midi"]'); page.wait_for_timeout(500); bx=page.locator('#pianoRollCanvas').bounding_box()
    for f,y in ((0.1,0.4),(0.4,0.5),(0.7,0.3)): page.mouse.click(bx['x']+bx['width']*f,bx['y']+bx['height']*y); page.wait_for_timeout(80)
    page.select_option('#midiInstrumentSelect','sampler'); page.set_input_files('#midiSamplerFile','/home/claude/val/hit.wav'); page.wait_for_timeout(800)
    for i in (0,4,8): page.locator('.drum-step').nth(i).click()
    page.click('#midiBounceBtn'); page.wait_for_timeout(2500); src=trk(page); ck("REG: MIDI bounce adds a generated track", len(src)==3, src)
    page.click('#tabs button[data-tab="home"]'); page.wait_for_timeout(900); ck("REG: Home shows 3 tracks + duration for the open project", '3 tracks' in page.inner_text('.hero-meta'), page.inner_text('.hero-meta'))
    page.reload(); page.wait_for_timeout(900); page.click('#homeContinueBtn'); page.wait_for_timeout(2500); got=trk(page)
    ck("REG: recorded + generated tracks restored after reload (durations equal)", [g.split(' ')[-1] for g in got]==[s.split(' ')[-1] for s in src], got)
    page.click('#tabs button[data-tab="midi"]'); page.wait_for_timeout(500); ck("REG: drum pattern + sampler restored", page.locator('.drum-step.on').count()==3 and page.input_value('#midiInstrumentSelect')=='sampler' and 'hit.wav' in page.inner_text('#midiSamplerName'))
    page.click('#tabs button[data-tab="mixer"]'); page.wait_for_timeout(400); ck("REG: mixer strips for all tracks", page.locator('#mixerConsole .channel-strip').count()>=3)
    page.click('#tabs button[data-tab="export"]'); page.wait_for_timeout(300)
    for label,test in (('WAV',lambda d:d[:4]==b'RIFF'),('MP3',lambda d:d[:3]==b'ID3' or (d[0]==0xFF and d[1]&0xE0==0xE0))):
        page.locator(f'#exportFormatList button:has-text("{label}")').first.click()
        with page.expect_download(timeout=60000) as dl: page.click('#exportBtn')
        data=open(dl.value.path(),'rb').read(); ck(f"REG: {label} export valid ({len(data)} B)", test(data))
    with page.expect_download() as dl: page.click('#exportProjectZipBtn')
    ck("REG: Export > Project .rtzip still works", os.path.getsize(dl.value.path())>5000); ck("REG: no page errors", errs==[], errs); b.close()
    b=p.chromium.launch(); page=b.new_page(); errs=[]; page.on('pageerror',lambda e:errs.append(str(e))); page.goto("http://localhost:5195/design-system.html"); page.wait_for_timeout(700)
    page.click('#menuBtn'); page.wait_for_timeout(200); ck("gallery: menu + prompt demos work", page.locator('.menu [role=menuitem]').count()==4 and errs==[]); b.close()
summary()
