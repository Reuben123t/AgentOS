export const setupPortal = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AgentOS device setup</title>
  <style>
    :root{font-family:Inter,system-ui,sans-serif;color:#e8eef7;background:#0d131d}*{box-sizing:border-box}body{margin:0;min-height:100vh}main{width:min(920px,94vw);margin:0 auto;padding:2rem 0 4rem}header{display:flex;justify-content:space-between;gap:1rem;align-items:flex-start;border-bottom:1px solid #304157;padding-bottom:1rem;margin-bottom:1rem}h1{margin:0;font-size:1.8rem}h2{font-size:1.05rem;margin:0 0 .7rem}p{line-height:1.45}.muted,small{color:#91a1b6}.card{background:#182230;border:1px solid #304157;border-radius:14px;padding:1rem;margin:1rem 0}.access{display:grid;grid-template-columns:repeat(3,1fr);gap:.7rem}.access div{background:#101822;border-radius:9px;padding:.7rem}.access b,.access code{display:block;overflow-wrap:anywhere}label{display:grid;gap:.35rem;margin:.8rem 0;font-size:.9rem}input,select{font:inherit;border:1px solid #40546d;border-radius:7px;background:#0d131d;color:#e8eef7;padding:.7rem;width:100%}.targets{display:grid;grid-template-columns:repeat(3,1fr);gap:.7rem}.target{border:1px solid #40546d;border-radius:10px;padding:.8rem;cursor:pointer}.target:has(input:checked){border-color:#76e4f7;background:#102b37}.target input{width:auto;accent-color:#76e4f7}.target b{display:block;margin:.35rem 0}.agents{display:grid;grid-template-columns:repeat(2,1fr);gap:.4rem}.agents label{display:flex;align-items:center;gap:.5rem;background:#101822;padding:.6rem;border-radius:7px;margin:0}.agents input{width:auto}button{border:0;border-radius:8px;padding:.7rem 1rem;background:#76e4f7;color:#09202a;font-weight:800;cursor:pointer}button:disabled{opacity:.55;cursor:wait}.status{border-left:3px solid #76e4f7;padding:.65rem .8rem;background:#101822;white-space:pre-wrap}.error{color:#ff9ca8;border-color:#ff7686}.success{color:#83f2a0;border-color:#83f2a0}.steps{padding-left:1.2rem}.steps li{margin:.4rem 0}@media(max-width:700px){main{padding-top:1rem}.access,.targets{grid-template-columns:1fr}.agents{grid-template-columns:1fr}header{display:block}}
  </style>
</head>
<body><main>
  <header><div><h1>AgentOS device setup</h1><p class="muted">Keyboard-free setup over the device hotspot or a direct LAN cable.</p></div><strong id="device">Locked</strong></header>
  <section class="card"><h2>1. Connect this computer</h2><ol class="steps"><li>Use the Wi-Fi password from the device setup file to join AgentOS Wi‑Fi, or connect the device and computer by Ethernet.</li><li>Only continue on a trusted private network.</li><li>Enter the device setup password, then choose a profile and tools.</li></ol><div class="access" id="access" hidden style="display:none"><div><small>Setup addresses</small><b>Loading…</b></div><div><small>Wi‑Fi network</small><b>Loading…</b></div><div><small>LAN addresses</small><b>Loading…</b></div></div></section>
  <form id="setup" class="card"><h2>2. Configure the device</h2><label>Device setup password<input id="password" type="password" autocomplete="one-time-code" required /></label><button id="unlock" type="button">Unlock device</button><div id="options" hidden><label>Device name<input id="name" maxlength="64" placeholder="agentos-pi" /></label><h2>Record a preferred OS</h2><p class="muted">This saves a preference, not a distribution change. Omarchy is for x86‑64 PCs; Ubuntu and Kali support ARM64 Pi devices. Replacing an operating system still requires a separate confirmed image flash.</p><div class="targets" id="targets"></div><h2>Install essentials and AI coding agents</h2><div class="agents" id="agents"></div><button id="submit" type="submit">Start AgentOS setup</button></div><p id="message" class="status" hidden></p></form>
  <section class="card"><h2>What happens next</h2><p class="muted">The device installs selected packages on the existing OS. AI tools are optional downloads from third parties. Review their sources before enabling them. Configure models and agent definitions separately.</p></section>
</main><script>
const $=id=>document.getElementById(id); const message=(text,kind='')=>{const el=$('message');el.hidden=false;el.textContent=text;el.className='status '+kind};

let password='', timer;
const headers=()=>({'x-agentos-setup-password':password});
function showPlan(plan){
 clearTimeout(timer);
 const busy=plan && ['queued','running'].includes(plan.status);
 $('submit').disabled=!!busy;
 if(plan)message([plan.status,plan.step,plan.error].filter(Boolean).join('\n'),plan.status==='failed'?'error':plan.status==='completed'?'success':'');
 else message('Device unlocked.');
 if(busy)timer=setTimeout(()=>load(true),2500);
}
function choice(parent,type,name,item,selected){
 const label=document.createElement('label'), input=document.createElement('input');
 input.type=type; input.name=name; input.value=item.id;input.checked=selected;input.disabled=item.supported===false;
 if(type==='radio')label.className='target';
 const span=document.createElement('span'),title=document.createElement('b'),details=document.createElement('small');
 title.textContent=item.label; details.textContent=item.description;
 span.append(title,document.createElement('br'),details);label.append(input,span);$(parent).append(label);
}
async function load(poll=false){
 try{
 const r=await fetch('/api/setup/status',{headers:headers(),redirect:'error'});
 if(!r.ok)throw Error(r.status===401?'Check the device setup password.':'Device status unavailable.');
 const s=await r.json();
 if(!poll){
 $('device').textContent=s.deviceId;
 $('name').value=s.deviceName;
 $('access').style.display='grid';$('access').hidden=false;
 const slots=$('access').querySelectorAll('b');
 slots[0].textContent=s.setupUrl;slots[1].textContent=s.wifi?.ssid||'Ethernet';slots[2].textContent=s.lanIps.join(', ');
 const selected=s.setup?.os||s.targets.find(t=>t.supported)?.id;
 s.targets.forEach(t=>choice('targets','radio','os',t,t.id===selected));
 s.agents.forEach(a=>choice('agents','checkbox','agent',a,s.setup?.agents?.includes(a.id)??a.default));
 $('password').disabled=true;$('unlock').hidden=true;$('options').hidden=false;
 }
 showPlan(s.setup)
 }catch(e){message(e.message,'error');if(poll)timer=setTimeout(()=>load(true),5000)}
}
$('unlock').onclick=async()=>{password=$('password').value;$('unlock').disabled=true;await load();$('unlock').disabled=false};
$('setup').onsubmit=async e=>{
 e.preventDefault();
 if($('options').hidden){$('unlock').click();return}
 $('submit').disabled=true;
 const data=new FormData(e.target);
 try{
 const r=await fetch('/api/setup/config',{method:'POST',redirect:'error',headers:{...headers(),'content-type':'application/json'},body:JSON.stringify({os:data.get('os'),agents:data.getAll('agent'),deviceName:$('name').value})});
 const plan=await r.json();if(!r.ok)throw Error(plan.error||'Setup failed');showPlan(plan)
 }catch(e){$('submit').disabled=false;message(e.message,'error')}
};
</script></body></html>`;
