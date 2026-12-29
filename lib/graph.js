// Memory map: visual associative graph of the signed-in user's memory.
// Session required — nodes are words from private memory, never public.
import { sessionLogin } from './dashboard.js';
import { registryTenants } from './registry.js';
import { envTenants } from './tenants.js';
import { loadMemory } from './repo.js';
import { buildGraph, scanMemory } from './associative.js';
import { layout, esc } from './ui.js';

const safeJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

export async function graphPage(req) {
  const login = sessionLogin(req);
  if (!login) return Response.redirect(new URL('/dashboard', req.url), 303);
  const tenants = [...envTenants(), ...await registryTenants()];
  const tenant = tenants.find((t) => t.githubOwner?.toLowerCase() === login.toLowerCase() ||
    t.id === login.toLowerCase());
  if (!tenant) {
    return layout({
      title: 'MoiMemory map',
      user: login,
      body: `<h1>Memory map</h1><div class="card"><p>No workspace found for <b>@${esc(login)}</b> yet.</p><a class="btn" href="/dashboard">Go to dashboard</a></div>`,
    });
  }
  const files = await loadMemory(tenant);
  const cue = new URL(req.url).searchParams.get('cue')?.trim();
  if (cue) {
    const scan = scanMemory(files, cue, 6);
    return new Response(JSON.stringify(scan), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  const { edges } = buildGraph(files);
  const degree = [...edges.entries()].map(([w, m]) => [w,
    [...m.values()].reduce((a, b) => a + b, 0)]).sort((a, b) => b[1] - a[1]).slice(0, 120);
  const keep = new Set(degree.map(([w]) => w));
  const nodes = degree.map(([id, d]) => ({ id, d }));
  const links = [];
  for (const [a, m] of edges) if (keep.has(a))
    for (const [b, w] of m) if (keep.has(b) && a < b && w >= 3) links.push({ a, b, w });
  const body = `<h1>Memory map</h1>
<p>Your associative memory: words are neurons, lines are weighted synapses (co-occurrence). Bigger = stronger. Drag nodes, scroll to zoom, click a word to scan.</p>
<canvas id="g" width="1100" height="700" style="width:100%;border:1px solid #333;border-radius:12px;background:#0b0f14"></canvas>
<p id="info">Top ${nodes.length} concepts · ${links.length} synapses</p>
<div id="scan-results"></div>
<script>
const nodes=${safeJson(nodes)}, links=${safeJson(links)};
const byId={}; nodes.forEach((n,i)=>{n.x=550+400*Math.cos(i*2.4);n.y=350+280*Math.sin(i*2.4);n.vx=0;n.vy=0;byId[n.id]=n});
const c=document.getElementById('g'),x=c.getContext('2d');let drag=null,zoom=1,downPos=null;
async function runScan(word){
  const box=document.getElementById('scan-results');
  box.innerHTML='<p class="muted">Scanning memories for <code>'+word+'</code>…</p>';
  try{
    const r=await fetch('/graph?cue='+encodeURIComponent(word));
    const d=await r.json();
    if(!d.results?.length){box.innerHTML='<p class="muted">No memories activated for <code>'+word+'</code>.</p>';return;}
    box.innerHTML='<div class="card"><h3>Activated memories for <code>'+word+'</code></h3>'+
      d.results.map(m=>'<p><strong>'+m.citation+'</strong> (activation '+m.activation+')<br><span class="muted">'+
      m.text.replace(/[<>&]/g,ch=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[ch]))+'</span></p>').join('')+'</div>';
  }catch{box.innerHTML='';}
}
c.onmousedown=e=>{const r=c.getBoundingClientRect(),mx=(e.clientX-r.left)*1100/r.width,my=(e.clientY-r.top)*700/r.height;
 downPos={x:mx,y:my};
 drag=nodes.find(n=>Math.hypot(n.x-mx,n.y-my)<16); if(drag)document.getElementById('info').textContent=drag.id+' — strength '+drag.d.toFixed(1)};
c.onmousemove=e=>{if(!drag)return;const r=c.getBoundingClientRect();drag.x=(e.clientX-r.left)*1100/r.width;drag.y=(e.clientY-r.top)*700/r.height};
c.onmouseup=e=>{if(drag&&downPos){const r=c.getBoundingClientRect(),mx=(e.clientX-r.left)*1100/r.width,my=(e.clientY-r.top)*700/r.height;
 if(Math.hypot(mx-downPos.x,my-downPos.y)<6)runScan(drag.id);}drag=null;downPos=null;};
c.onwheel=e=>{e.preventDefault();zoom*=e.deltaY<0?1.1:0.9};
function tick(){
 for(const n of nodes){for(const m of nodes){if(n===m)continue;const dx=n.x-m.x,dy=n.y-m.y,d=Math.max(30,Math.hypot(dx,dy));n.vx+=dx/d*18/d;n.vy+=dy/d*18/d}
  n.vx+=(550-n.x)*0.0006;n.vy+=(350-n.y)*0.0006}
 for(const l of links){const a=byId[l.a],b=byId[l.b],dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1,f=(d-130)*0.0009*Math.min(l.w,10);
  a.vx+=dx/d*f;a.vy+=dy/d*f;b.vx-=dx/d*f;b.vy-=dy/d*f}
 for(const n of nodes){if(n!==drag){n.x+=n.vx;n.y+=n.vy}n.vx*=0.82;n.vy*=0.82}
 x.clearRect(0,0,1100,700);x.save();x.translate(550,350);x.scale(zoom,zoom);x.translate(-550,-350);
 x.strokeStyle='rgba(120,160,255,0.25)';
 for(const l of links){const a=byId[l.a],b=byId[l.b];x.lineWidth=Math.min(3,l.w/8);x.beginPath();x.moveTo(a.x,a.y);x.lineTo(b.x,b.y);x.stroke()}
 for(const n of nodes){const r=4+Math.min(14,Math.sqrt(n.d));x.fillStyle='#e8b64c';x.beginPath();x.arc(n.x,n.y,r,0,7);x.fill();
  x.fillStyle='#e6edf3';x.font='12px sans-serif';x.fillText(n.id,n.x+r+3,n.y+4)}
 x.restore();requestAnimationFrame(tick)}
tick();
</script>`;
  return layout({ title: 'MoiMemory map', body, user: login, maxWidth: 1150 });
}
