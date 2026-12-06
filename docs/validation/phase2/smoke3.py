import os
from playwright.sync_api import sync_playwright
from lib import *
def seed(page,n=5):
    page.evaluate("""async(n)=>{const m=await import('/src/storage/projectStore.js');const now=Date.now();
      for(let i=0;i<n;i++){const notes=[];for(let k=0;k<(i%3)*4+2;k++)notes.push({id:'n'+k,pitch:60+k,velocity:0.8,startBeat:k,durationBeats:0.5});
        await m.saveProject({id:'seed_'+i,name:['Midnight Run','Café Sketch','夜の歌','Beat Tape 2','Demo — verse'][i%5]+(i>=5?' '+i:''),createdAt:now-i*9e5,updatedAt:now-i*9e5,savedBy:i%2?'auto':'manual',bpm:80+i*6,tracks:[],audio:[],lyrics:{lines:i%2?[{text:'la'}]:[],key:i%2?'A minor':''},midi:{clips:[{id:'c',name:'m',instrument:'synth',color:'#6FA8DC',lengthBeats:16,notes}],drumPattern:null,sampler:{name:'',rootNote:60,audio:null}},favorite:i===1})}}""",n)
with serve(REPO), sync_playwright() as p:
    b=p.chromium.launch()
    # ---- themes
    for theme in ('dark','light'):
        ctx=b.new_context(viewport={'width':1440,'height':900},service_workers='block',color_scheme=theme); page=ctx.new_page(); errs=[]
        page.on('pageerror',lambda e:errs.append(str(e))); page.add_init_script(f"localStorage.setItem('reeltape-theme','{theme}')"); page.goto(URL); page.wait_for_timeout(700); seed(page); page.reload(); page.wait_for_timeout(1000)
        page.screenshot(path=f'/home/claude/val/home_{theme}.png'); cs=page.evaluate("(()=>{const g=(s,p)=>getComputedStyle(document.querySelector(s))[p];return [g('.project-card','backgroundColor'),g('.project-name','color'),getComputedStyle(document.querySelector('.project-visual-svg path')).fill]})()")
        globals()[theme]=cs; ck(f"H[{theme}]: Home themed, no errors", errs==[] and cs[0] and cs[2]!='rgb(0, 0, 0)', cs); ctx.close()
    ck("H: dark and light are genuinely different themes", globals()['dark']!=globals()['light'])
    # ---- keyboard / menu / history / search / favorites / duplicate
    ctx=b.new_context(viewport={'width':1440,'height':900},service_workers='block'); page=ctx.new_page(); errs=[]; dl=[]
    page.on('pageerror',lambda e:errs.append(str(e))); page.on('dialog',lambda d:(dl.append(d.type),d.dismiss())); page.add_init_script(GUM)
    page.goto(URL); page.wait_for_timeout(700); seed(page); page.reload(); page.wait_for_timeout(1000)
    foc=lambda: page.evaluate("(()=>{const e=document.activeElement;return (e.id||e.className||e.tagName)+'|'+(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,40)})()")
    page.locator('.project-card').first.locator('.project-open').focus(); page.keyboard.press('Tab')
    ck("I: Tab from a card reaches its ⋯ button", 'More actions' in foc(), foc())
    ring=page.evaluate("(()=>{const c=getComputedStyle(document.activeElement);return c.outlineStyle+' '+c.outlineWidth})()"); ck("I: visible 2px focus ring", 'solid' in ring and '2px' in ring, ring)
    page.keyboard.press('Enter'); page.wait_for_timeout(200)
    ck("I: Enter opens menu, focus on first item, aria-expanded", page.evaluate("document.activeElement.getAttribute('role')")=='menuitem' and page.evaluate("!!document.querySelector('.project-menu-btn[aria-expanded=true]')"))
    page.keyboard.press('ArrowDown'); page.keyboard.press('ArrowDown'); ck("I: arrows move", 'Duplicate' in foc(), foc())
    page.keyboard.press('Escape'); page.wait_for_timeout(150); ck("I: Esc closes menu and returns focus to the button", page.locator('.menu').count()==0 and 'More actions' in foc(), foc())
    page.keyboard.press('Enter'); page.keyboard.press('ArrowUp'); ck("I: ArrowUp wraps to Delete", 'Delete' in foc()); page.keyboard.press('Escape')
    page.keyboard.press('Enter'); page.wait_for_timeout(120); page.mouse.click(5,300); page.wait_for_timeout(150); ck("I: outside click closes the menu", page.locator('.menu').count()==0)
    page.locator('.project-card').first.locator('.project-menu-btn').focus(); page.keyboard.press('Enter'); page.keyboard.press('ArrowDown'); page.keyboard.press('Enter'); page.wait_for_timeout(300)
    page.keyboard.press('Control+A'); page.keyboard.type('Keyboard Renamed'); page.keyboard.press('Enter'); page.wait_for_timeout(700)
    ck("I: rename fully by keyboard; focus returns to the renamed card", 'Keyboard Renamed' in cards(page) and 'Keyboard Renamed' in foc(), foc())
    page.keyboard.press('Tab'); page.keyboard.press('Enter'); page.keyboard.press('ArrowUp'); page.keyboard.press('Enter'); page.wait_for_timeout(300); page.keyboard.press('Escape'); page.wait_for_timeout(300)
    ck("I: Esc on delete dialog keeps the project and returns focus to ⋯", 'Keyboard Renamed' in cards(page) and 'More actions' in foc(), foc())
    page.focus('#homeFavBtn'); page.keyboard.press('Space'); page.wait_for_timeout(250)
    ck("I: Space on focused Favorites button toggles it (Phase 1 shortcut fix holds)", page.eval_on_selector('#homeFavBtn','b=>b.getAttribute("aria-pressed")')=='true'); page.keyboard.press('Space')
    page.fill('#homeSearch','夜'); page.wait_for_timeout(200); ck("I: CJK search + live result count", cards(page)==['夜の歌'] and '1 project found' in page.inner_text('#homeHub .sr-only[role=status]'))
    page.fill('#homeSearch','zzzz'); page.wait_for_timeout(200); ck("I: no-match state with Clear filters", page.locator('button:has-text("Clear filters")').count()==1); page.click('button:has-text("Clear filters")')
    page.locator('.project-card').first.locator('.project-menu-btn').click(); page.click('.menu [role=menuitem]:has-text("Add to favorites")'); page.wait_for_timeout(500)
    ck("I: favourite marked with ★ and SR text", page.locator('.project-fav').count()>=2 and '(favorite)' in page.locator('.project-card').first.inner_text())
    n0=len(cards(page)); page.locator('.project-card').first.locator('.project-menu-btn').click(); page.click('.menu [role=menuitem]:has-text("Duplicate")'); page.wait_for_timeout(800); ck("I: Duplicate adds a copy", len(cards(page))==n0+1 and any('copy' in c for c in cards(page)))
    page.locator('.project-card').first.locator('.project-menu-btn').click(); page.click('.menu [role=menuitem]:has-text("Version history")'); page.wait_for_timeout(500)
    ck("I: Version history opens as a modal dialog with an honest empty state", page.evaluate("document.querySelector('#versionHistoryPanel').matches(':modal')") and 'No saved versions' in page.inner_text('#versionHistoryList'))
    page.keyboard.press('Escape'); page.wait_for_timeout(300); ck("I: Esc closes history; focus back on ⋯", not page.is_visible('#versionHistoryPanel') and 'More actions' in foc(), foc())
    ck("I: no mic, no native dialogs, no errors", page.evaluate("window.__gum")==0 and dl==[] and errs==[], (dl,errs)); ctx.close()
    # ---- reduced motion
    ctx=b.new_context(viewport={'width':1440,'height':900},service_workers='block',reduced_motion='reduce'); page=ctx.new_page(); errs=[]; page.on('pageerror',lambda e:errs.append(str(e)))
    page.goto(URL); page.wait_for_timeout(600); seed(page); page.reload(); page.wait_for_timeout(900)
    rm=page.evaluate("[getComputedStyle(document.querySelector('#view-home')).animationDuration,getComputedStyle(document.querySelector('.project-card')).transitionDuration]")
    ck("J: reduced motion collapses animation/transition", all(x in ('1e-05s','0.00001s','0s') for x in rm), rm)
    page.locator('.project-card').first.locator('.project-menu-btn').click(); page.click('.menu [role=menuitem]:has-text("Rename")'); page.fill('dialog[open] input','Calm'); page.keyboard.press('Enter'); page.wait_for_timeout(600); page.click('#homeNewBtn'); page.wait_for_timeout(1300)
    ck("J: menus, dialogs, rename, New Project all work", 'Calm' in cards(page) or tab(page)=='record', errs); ctx.close()
    # ---- responsive + touch
    for theme in ('dark','light'):
        for name,w,h,touch in (('desktop',1440,900,False),('laptop',1024,768,False),('tablet',820,1180,True),('mobile',390,844,True)):
            ctx=b.new_context(viewport={'width':w,'height':h},has_touch=touch,is_mobile=touch,service_workers='block',color_scheme=theme); page=ctx.new_page(); errs=[]; page.on('pageerror',lambda e:errs.append(str(e)))
            page.add_init_script(f"localStorage.setItem('reeltape-theme','{theme}')"); page.goto(URL); page.wait_for_timeout(600); seed(page,6); page.reload(); page.wait_for_timeout(900)
            ov=page.evaluate("document.documentElement.scrollWidth-window.innerWidth"); clip=page.evaluate("[...document.querySelectorAll('.project-card')].filter(c=>{const r=c.getBoundingClientRect();return r.right>innerWidth+1||r.left<-1}).length")
            tap=page.evaluate("Math.round(Math.min(...[...document.querySelectorAll('#homeNewBtn,#homeImportBtn,.project-menu-btn,.template-card,#homeContinueBtn')].map(b=>{const r=b.getBoundingClientRect();return Math.min(r.width,r.height)})))") if touch else None
            if name=='mobile': page.screenshot(path=f'/home/claude/val/resp_{theme}_mobile.png')
            mb=page.locator('.project-card').nth(1).locator('.project-menu-btn'); mb.scroll_into_view_if_needed(); page.wait_for_timeout(300); mb.click(); page.wait_for_timeout(250)
            bx=page.evaluate("(()=>{const r=document.querySelector('.menu').getBoundingClientRect();return [r.left,r.top,r.right,r.bottom,innerWidth,innerHeight]})()")
            ck(f"RESP[{theme} {name} {w}px]: no overflow/clipping"+(f", touch>={tap}px" if touch else "")+", menu inside viewport, no errors", ov<=0 and clip==0 and (tap is None or tap>=44) and bx[0]>=0 and bx[2]<=bx[4] and bx[1]>=0 and bx[3]<=bx[5] and errs==[], {'ov':ov,'clip':clip,'tap':tap,'menu':[round(x) for x in bx]}); ctx.close()
    b.close()
summary()
