import subprocess, time, contextlib
R=[]
def ck(n,ok,d=""):
    R.append((n,bool(ok))); print(("PASS " if ok else "FAIL ")+n+(f" | {d}" if d!="" else ""))
def summary():
    bad=[r for r in R if not r[1]]; print(f"\n{len(R)-len(bad)}/{len(R)} checks passed"); return not bad
@contextlib.contextmanager
def serve(root, port=5195):
    p = subprocess.Popen(['node','/home/claude/val/devserver.mjs',root,str(port)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1.2)
    try: yield p
    finally: p.terminate(); p.wait()
REPO="/home/claude/repo/ReelTape Project"; URL="http://localhost:5195/"
GUM="window.__gum=0;const md=navigator.mediaDevices;if(md){const o=md.getUserMedia.bind(md);md.getUserMedia=(...a)=>{window.__gum++;return o(...a);}}"
FAKE=['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']
def cards(page): return page.eval_on_selector_all('.project-card .project-name','e=>e.map(x=>x.innerText.replace(/^★\\s*/,"").replace(/\\s*\\(favorite\\)$/,""))')
def tab(page): return page.eval_on_selector('#tabs button.active','b=>b.dataset.tab')
IDB="""()=>new Promise(res=>{const r=indexedDB.open('reeltape-db');r.onsuccess=()=>{const db=r.result;const o={ver:db.version};const a=db.transaction('projects').objectStore('projects').getAll();a.onsuccess=()=>{o.names=a.result.map(p=>p.name);o.recs=a.result.length;const m=db.transaction('projectMeta').objectStore('projectMeta').getAll();m.onsuccess=()=>{o.meta=m.result.map(x=>x.name);res(o)}}}})"""
