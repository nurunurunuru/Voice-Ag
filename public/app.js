const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let token = localStorage.getItem('vd_token'), me = JSON.parse(localStorage.getItem('vd_user') || 'null'), tenant, timer;

async function api(path, opt = {}) {
  const o = { method: opt.method || 'GET', headers: { Authorization: 'Bearer ' + token } };
  if (opt.form) o.body = opt.form; else if (opt.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opt.body); }
  const r = await fetch('/api' + path, o); const j = await r.json().catch(() => ({}));
  if (r.status === 401) return logout();
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}
const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.remove('hidden'); setTimeout(() => t.classList.add('hidden'), 3000); };
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
const fmtDur = (s) => (s ? `${Math.floor(s / 60)}m ${s % 60}s` : '-');
const fmtTime = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });
const pill = (s) => `<span class="pill ${esc(s)}">${['calling', 'in-progress'].includes(s) ? '<span class="live"><s></s><s></s><s></s></span>' : ''}${esc(String(s).replace('_', ' '))}</span>`;

// ---------- login ----------
$('#lf').addEventListener('submit', guard(async (e) => {
  e.preventDefault();
  const mode = e.submitter.dataset.m;
  const r = await fetch('/api/auth/' + mode, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ company: $('#company').value, email: $('#email').value, password: $('#password').value }) });
  const j = await r.json(); if (!r.ok) { $('#lerr').textContent = j.error; return; }
  token = j.token; me = j.user; localStorage.setItem('vd_token', token); localStorage.setItem('vd_user', JSON.stringify(me)); boot();
}));
function logout() { localStorage.clear(); token = null; boot(); }

// ---------- shell ----------
const VIEWS = { overview: 'Overview', calls: 'Calls', orders: 'Orders & dialer', test: 'Test agent', flow: 'Call flow', tunes: 'Caller tunes', team: 'Team', connect: 'Integrations', phone: 'Softphone' };
function nav(active) {
  $('#nav').innerHTML = '<b>Voice Desk</b>' + Object.entries(VIEWS).map(([k, v]) => `<a data-v="${k}" class="${k === active ? 'on' : ''}" tabindex="0">${v}</a>`).join('') + `<span class="sp"></span><a id="out">Sign out (${esc(me?.name)})</a>`;
  $('#nav').querySelectorAll('a[data-v]').forEach((a) => (a.onclick = () => go(a.dataset.v)));
  $('#out').onclick = logout;
}
async function boot() {
  $('#login').classList.toggle('hidden', !!token); $('#app').classList.toggle('hidden', !token);
  if (token) { tenant = await api('/tenant'); go(location.hash.slice(1) in VIEWS ? location.hash.slice(1) : 'overview'); }
}
function go(v) { clearInterval(timer); location.hash = v; nav(v); guard(views[v])(); }
const head = (t, s) => `<h2>${t}</h2><p class="sub">${s}</p>`;

const views = {
  async overview() {
    const draw = async () => {
      const [s, calls] = await Promise.all([api('/stats'), api('/calls?limit=8')]);
      const max = Math.max(1, ...s.byDay.map((d) => d.calls)), o = s.orders, t = s.totals;
      $('#view').innerHTML = head('Overview', 'Last 7 days, Dhaka time.') + `
      <div class="stats">
        <div class="stat"><b>${t.total}</b><span>Total calls</span></div>
        <div class="stat"><b>${t.total ? Math.round((t.ai / t.total) * 100) : 0}%</b><span>Handled by AI</span></div>
        <div class="stat"><b>${t.transferred}</b><span>Transferred to humans</span></div>
        <div class="stat"><b>${fmtDur(Math.round(t.avg || 0))}</b><span>Average length</span></div>
        <div class="stat"><b>${o.confirmed || 0}</b><span>Orders confirmed</span></div>
        <div class="stat"><b>${(o.queued || 0) + (o.calling || 0)}</b><span>In call queue</span></div>
      </div>
      <div class="panel"><h3 style="margin-top:0">Calls per day</h3><div class="bars">${s.byDay.map((d) => `<div><i style="height:${(d.calls / max) * 90}px"></i>${d.calls}<br>${d._id.slice(5)}</div>`).join('') || '<span class="muted">No calls yet. Add an order or call your number.</span>'}</div></div>
      <div class="panel tbl"><h3 style="margin-top:0">Latest calls</h3>${callTable(calls)}</div>`;
    };
    await draw(); timer = setInterval(guard(draw), 8000);
  },

  async calls() {
    const calls = await api('/calls?limit=200');
    $('#view').innerHTML = head('Calls', 'Every inbound and outbound call, with recording, transcript and AI summary.') + `<div class="panel tbl">${callTable(calls, true)}</div>`;
    $('#view').querySelectorAll('[data-play]').forEach((b) => (b.onclick = () => { b.outerHTML = `<audio controls autoplay src="/api/calls/${b.dataset.play}/recording?t=${token}"></audio>`; }));
    $('#view').querySelectorAll('[data-tr]').forEach((d) => (d.ontoggle = guard(async () => {
      if (!d.open || d.dataset.done) return; d.dataset.done = 1;
      const c = await api('/calls/' + d.dataset.tr);
      d.querySelector('div').innerHTML = (c.summary ? `<p><b>Summary:</b> ${esc(c.summary)} (${esc(c.sentiment || '')})</p>` : '') + (c.transcript || []).map((t) => `<p><b>${esc(t.role)}:</b> ${esc(t.text)}</p>`).join('') || '<p class="muted">No transcript.</p>';
    })));
  },

  async orders() {
    const orders = await api('/orders');
    $('#view').innerHTML = head('Orders & auto-dialer', 'New orders are called by the AI to confirm. Failed calls retry automatically.') + `
    <div class="panel"><h3 style="margin-top:0">Add an order</h3><div class="grid">
      <label>Customer<input id="o_name"></label><label>Phone<input id="o_phone" placeholder="01XXXXXXXXX"></label>
      <label>Order #<input id="o_ext"></label><label>Total (BDT)<input id="o_total" type="number"></label>
      <label>Items (name x qty, comma separated)<input id="o_items" placeholder="T-shirt x2, Cap x1"></label><label>Address<input id="o_addr"></label></div>
      <div class="row" style="margin-top:12px"><button id="o_add">Add and call</button></div></div>
    <div class="panel"><h3 style="margin-top:0">Import contacts for an AI campaign</h3>
      <textarea id="imp" placeholder="One per line: name, phone, what to say&#10;Rahim, 01711000000, Tell him about the Eid offer"></textarea>
      <div class="row" style="margin-top:8px"><button id="o_imp" class="ghost">Import and call</button></div></div>
    <div class="panel tbl"><table><tr><th>Customer</th><th>Order</th><th>Total</th><th>Status</th><th>Tries</th><th>Note</th><th></th></tr>
    ${orders.map((o) => `<tr><td>${esc(o.customerName)}<br><span class="muted">${esc(o.phone)}</span></td><td>${esc(o.externalId || o.kind)}</td><td>${o.total ?? ''}</td><td>${pill(o.status)}</td><td>${o.attempts}</td><td>${esc(o.decisionNote)}</td>
      <td class="row"><button class="sm" data-call="${o._id}">Call now</button><button class="sm ghost" data-del="${o._id}">Delete</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">No orders yet.</td></tr>'}</table></div>`;
    $('#o_add').onclick = guard(async () => {
      const items = $('#o_items').value.split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const [n, q] = s.split(/\s*x\s*/i); return { name: n, qty: Number(q) || 1 }; });
      await api('/orders', { method: 'POST', body: { customerName: $('#o_name').value, phone: $('#o_phone').value, externalId: $('#o_ext').value, total: Number($('#o_total').value) || undefined, items, address: $('#o_addr').value } });
      toast('Order added, call queued'); views.orders();
    });
    $('#o_imp').onclick = guard(async () => {
      const rows = $('#imp').value.split('\n').map((l) => l.split(',').map((x) => x.trim())).filter((p) => p[1]).map(([name, phone, ...note]) => ({ name, phone, note: note.join(', ') }));
      const r = await api('/orders/import', { method: 'POST', body: { rows } }); toast(r.created + ' contacts queued'); views.orders();
    });
    $('#view').querySelectorAll('[data-call]').forEach((b) => (b.onclick = guard(async () => { await api(`/orders/${b.dataset.call}/call`, { method: 'POST' }); toast('Queued'); views.orders(); })));
    $('#view').querySelectorAll('[data-del]').forEach((b) => (b.onclick = guard(async () => { await api('/orders/' + b.dataset.del, { method: 'DELETE' }); views.orders(); })));
  },

  async test() {
    const orders = await api('/orders');
    $('#view').innerHTML = head('Test agent', 'Talk to your AI agent from this browser. Use Chrome and allow the microphone. Wear headphones to avoid echo.') + `
    <div class="panel"><div class="grid">
      <label>Scenario<select id="x_dir"><option value="outbound">Outbound: AI calls a customer to confirm an order</option><option value="inbound">Inbound: a customer calls your number</option></select></label>
      <label>Order to use<select id="x_order"><option value="sample">Sample order (Rahim, T-shirt x2, Cap x1)</option>${orders.map((o) => `<option value="${o._id}">${esc(o.customerName)} ${esc(o.externalId || '')}</option>`).join('')}<option value="">No order</option></select></label></div>
      <div class="row" style="margin-top:12px"><button id="x_go">Start test call</button><button id="x_stop" class="danger">End</button><span id="x_state" class="muted"></span></div></div>
    <div class="panel"><h3 style="margin-top:0">Conversation</h3><div id="x_log" class="tr"><p class="muted">Nothing yet.</p></div></div>`;
    let ws, inCtx, outCtx, stream, node, nextT = 0, srcs = [];
    const st = (m) => ($('#x_state').textContent = m);
    const log = (role, text) => { const l = $('#x_log'); if (l.querySelector('.muted')) l.innerHTML = ''; const last = l.lastElementChild; if (last && last.dataset.r === role) last.lastChild.textContent += text; else l.insertAdjacentHTML('beforeend', `<p data-r="${role}"><b>${esc(role)}:</b><span></span></p>`), (l.lastElementChild.lastChild.textContent = ' ' + text); };
    const stop = () => { try { ws?.close(); node?.disconnect(); stream?.getTracks().forEach((t) => t.stop()); inCtx?.close(); outCtx?.close(); } catch {} st('Ended'); };
    const flush = () => { srcs.forEach((s) => { try { s.stop(); } catch {} }); srcs = []; nextT = 0; };
    $('#x_stop').onclick = stop;
    $('#x_go').onclick = guard(async () => {
      stop(); st('Connecting…');
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      inCtx = new AudioContext({ sampleRate: 16000 }); outCtx = new AudioContext({ sampleRate: 24000 });
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/test/stream?t=${token}&direction=${$('#x_dir').value}&orderId=${$('#x_order').value}`);
      ws.binaryType = 'arraybuffer';
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') { // 24k PCM16 from the agent
          const i16 = new Int16Array(e.data), f = new Float32Array(i16.length); for (let i = 0; i < i16.length; i++) f[i] = i16[i] / 32768;
          const b = outCtx.createBuffer(1, f.length, 24000); b.copyToChannel(f, 0);
          const s = outCtx.createBufferSource(); s.buffer = b; s.connect(outCtx.destination);
          nextT = Math.max(nextT, outCtx.currentTime + 0.05); s.start(nextT); nextT += b.duration; srcs.push(s); return;
        }
        const m = JSON.parse(e.data);
        if (m.type === 'ready') st('Live. Say "hello".');
        else if (m.type === 'interrupted') flush();
        else if (m.type === 'transcript') log(m.role, m.text);
        else if (m.type === 'tool') { const t = m.name === 'confirm_order' ? `Order decision: ${m.args?.decision} ${m.args?.note || ''}` : m.name === 'transfer_call' ? `Would transfer to: ${m.args?.department}` : 'Agent ended the call'; $('#x_log').insertAdjacentHTML('beforeend', `<p><span class="pill confirmed">${esc(t)}</span></p>`); }
        else if (m.type === 'error') { toast(m.message); st('Error'); }
      };
      ws.onclose = () => st('Ended');
      const src = inCtx.createMediaStreamSource(stream); node = inCtx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e) => { if (ws.readyState !== 1) return; const f = e.inputBuffer.getChannelData(0), i16 = new Int16Array(f.length); for (let i = 0; i < f.length; i++) i16[i] = Math.max(-1, Math.min(1, f[i])) * 32767; ws.send(i16.buffer); };
      src.connect(node); node.connect(inCtx.destination);
    });
  },

  async flow() {
    tenant = await api('/tenant'); const tunes = await api('/tunes'), t = tenant;
    const tuneOpts = (sel) => '<option value="">Use text-to-speech</option>' + tunes.map((x) => `<option value="${x._id}" ${x._id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
    $('#view').innerHTML = head('Call flow', 'How calls are answered, which departments exist, and how the AI agent behaves.') + `
    <div class="panel"><h3 style="margin-top:0">Numbers & answering</h3><div class="grid">
      <label>Your phone numbers (comma separated, first one is used for outgoing calls)<input id="f_nums" value="${esc((t.numbers || []).join(', '))}"></label>
      <label>When a customer calls<select id="f_mode"><option value="ai" ${t.ivr.mode === 'ai' ? 'selected' : ''}>AI agent answers directly</option><option value="menu" ${t.ivr.mode === 'menu' ? 'selected' : ''}>Press-a-key menu (IVR)</option></select></label>
      <label>Greeting caller tune<select id="f_greet">${tuneOpts(t.ivr.greetingTuneId)}</select></label>
      <label>Hold tune (before transfer)<select id="f_hold">${tuneOpts(t.ivr.holdTuneId)}</select></label></div>
      <label style="margin-top:12px">Greeting text (read aloud when no tune is chosen; in menu mode say the options)<textarea id="f_text" style="font-family:inherit;font-size:15px">${esc(t.ivr.greetingText)}</textarea></label></div>
    <div class="panel"><h3 style="margin-top:0">Menu options</h3><p class="muted">One per line: <code>digit | label | action | department key</code>. Actions: department, ai, voicemail, hangup.</p>
      <textarea id="f_opts">${esc((t.ivr.options || []).map((o) => [o.digit, o.label, o.action, o.department || ''].join(' | ')).join('\n'))}</textarea></div>
    <div class="panel"><h3 style="margin-top:0">Departments</h3><p class="muted">One per line: <code>key | name | phone (optional)</code>. Agents with this department ring in their browser; the phone rings too.</p>
      <textarea id="f_deps">${esc((t.departments || []).map((d) => [d.key, d.name, d.phone || ''].join(' | ')).join('\n'))}</textarea></div>
    <div class="panel"><h3 style="margin-top:0">AI agent</h3><div class="grid">
      <label>Business name spoken by the agent<input id="a_co" value="${esc(t.agent.company)}"></label>
      <label>Voice<select id="a_voice">${['Aoede', 'Kore', 'Puck', 'Charon', 'Fenrir', 'Leda'].map((v) => `<option ${t.agent.voice === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
      <label style="margin-top:12px">Your instructions (delivery areas, return policy, product facts, tone)<textarea id="a_prompt" style="font-family:inherit;font-size:15px">${esc(t.agent.prompt)}</textarea></label></div>
    <div class="panel"><h3 style="margin-top:0">Auto-dialer & webhooks</h3><div class="grid">
      <label>Auto-dial<select id="d_on"><option value="1" ${t.autoDial ? 'selected' : ''}>On</option><option value="0" ${!t.autoDial ? 'selected' : ''}>Off</option></select></label>
      <label>Calls at the same time<input id="d_conc" type="number" value="${t.maxConcurrent}"></label>
      <label>Attempts per order<input id="d_att" type="number" value="${t.maxAttempts}"></label>
      <label>Retry after (minutes)<input id="d_retry" type="number" value="${t.retryMinutes}"></label>
      <label>Calling hours from (Dhaka)<input id="d_from" type="number" value="${t.hours.start}"></label>
      <label>Calling hours until<input id="d_to" type="number" value="${t.hours.end}"></label>
      <label>Webhook URL (order.confirmed, call.completed ...)<input id="w_url" value="${esc(t.webhookUrl)}"></label>
      <label>Webhook secret (signs x-signature)<input id="w_sec" value="${esc(t.webhookSecret)}"></label></div></div>
    <button id="f_save">Save call flow</button>`;
    const lines = (id) => $(id).value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((p) => p[0]);
    $('#f_save').onclick = guard(async () => {
      await api('/tenant', { method: 'PUT', body: {
        numbers: $('#f_nums').value.split(',').map((s) => s.trim()).filter(Boolean),
        ivr: { mode: $('#f_mode').value, greetingText: $('#f_text').value, greetingTuneId: $('#f_greet').value || undefined, holdTuneId: $('#f_hold').value || undefined, options: lines('#f_opts').map(([digit, label, action, department]) => ({ digit, label, action, department })) },
        departments: lines('#f_deps').map(([key, name, phone]) => ({ key, name, phone })),
        agent: { enabled: true, company: $('#a_co').value, voice: $('#a_voice').value, prompt: $('#a_prompt').value },
        autoDial: $('#d_on').value === '1', maxConcurrent: +$('#d_conc').value, maxAttempts: +$('#d_att').value, retryMinutes: +$('#d_retry').value, hours: { start: +$('#d_from').value, end: +$('#d_to').value },
        webhookUrl: $('#w_url').value, webhookSecret: $('#w_sec').value } });
      toast('Saved');
    });
  },

  async tunes() {
    const tunes = await api('/tunes');
    $('#view').innerHTML = head('Caller tunes', 'Upload greetings and hold music (.mp3 or .wav), then pick them in Call flow.') + `
    <div class="panel"><div class="grid"><label>Name<input id="t_name"></label><label>Type<select id="t_kind"><option value="greeting">Greeting</option><option value="hold">Hold music</option></select></label><label>File<input id="t_file" type="file" accept=".mp3,.wav"></label></div>
    <div class="row" style="margin-top:12px"><button id="t_up">Upload tune</button></div></div>
    <div class="panel tbl"><table>${tunes.map((t) => `<tr><td>${esc(t.name)}<br><span class="muted">${esc(t.kind)}</span></td><td><audio controls preload="none" src="${t.url}"></audio></td><td><button class="sm ghost" data-del="${t._id}">Delete</button></td></tr>`).join('') || '<tr><td class="muted">No tunes yet.</td></tr>'}</table></div>`;
    $('#t_up').onclick = guard(async () => {
      const f = new FormData(); f.append('name', $('#t_name').value); f.append('kind', $('#t_kind').value); f.append('file', $('#t_file').files[0]);
      await api('/tunes', { method: 'POST', form: f }); toast('Uploaded'); views.tunes();
    });
    $('#view').querySelectorAll('[data-del]').forEach((b) => (b.onclick = guard(async () => { await api('/tunes/' + b.dataset.del, { method: 'DELETE' }); views.tunes(); })));
  },

  async team() {
    const users = await api('/users');
    $('#view').innerHTML = head('Team', 'Add as many agents and supervisors as you need.') + `
    <div class="panel"><div class="grid"><label>Name<input id="u_name"></label><label>Email<input id="u_email"></label><label>Password<input id="u_pw" type="password"></label>
      <label>Role<select id="u_role"><option>agent</option><option>supervisor</option><option>admin</option></select></label><label>Department key<input id="u_dep" placeholder="sales"></label></div>
      <div class="row" style="margin-top:12px"><button id="u_add">Add user</button></div></div>
    <div class="panel tbl"><table><tr><th>Name</th><th>Role</th><th>Department</th><th>Status</th><th></th></tr>${users.map((u) => `<tr><td>${esc(u.name)}<br><span class="muted">${esc(u.email)}</span></td><td>${u.role}</td><td>${esc(u.department)}</td><td>${u.active ? 'Active' : 'Disabled'}</td>
      <td class="row"><button class="sm ghost" data-tog="${u._id}" data-on="${u.active}">${u.active ? 'Disable' : 'Enable'}</button><button class="sm ghost" data-del="${u._id}">Delete</button></td></tr>`).join('')}</table></div>`;
    $('#u_add').onclick = guard(async () => { await api('/users', { method: 'POST', body: { name: $('#u_name').value, email: $('#u_email').value, password: $('#u_pw').value, role: $('#u_role').value, department: $('#u_dep').value } }); toast('User added'); views.team(); });
    $('#view').querySelectorAll('[data-tog]').forEach((b) => (b.onclick = guard(async () => { await api('/users/' + b.dataset.tog, { method: 'PUT', body: { active: b.dataset.on !== 'true' } }); views.team(); })));
    $('#view').querySelectorAll('[data-del]').forEach((b) => (b.onclick = guard(async () => { await api('/users/' + b.dataset.del, { method: 'DELETE' }); views.team(); })));
  },

  async connect() {
    const keys = await api('/keys'), base = location.origin;
    $('#view').innerHTML = head('Integrations', 'Connect your website or CRM. New orders get an AI confirmation call automatically.') + `
    <div class="panel"><div class="row"><input id="k_name" placeholder="Key name, e.g. My website" style="max-width:280px"><button id="k_add">Create API key</button></div><div id="k_new"></div>
    <table style="margin-top:10px">${keys.map((k) => `<tr><td>${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${k.lastUsedAt ? 'used ' + fmtTime(k.lastUsedAt) : 'never used'}</td><td><button class="sm ghost" data-del="${k._id}">Revoke</button></td></tr>`).join('')}</table></div>
    <div class="panel"><h3 style="margin-top:0">Send an order from any site or CRM</h3><pre>curl -X POST ${base}/api/v1/orders \\
  -H "x-api-key: YOUR_KEY" -H "Content-Type: application/json" \\
  -d '{"externalId":"1042","customerName":"Rahim","phone":"01711000000",
       "items":[{"name":"T-shirt","qty":2,"price":650}],"total":1300,
       "address":"House 5, Road 3, Dhanmondi","callbackUrl":"https://yourshop.com/hooks/voice"}'</pre>
    <p class="muted">The customer is called, the AI confirms, and your callbackUrl and webhook receive <code>order.confirmed</code>, <code>order.cancelled</code>, <code>order.change_request</code>, <code>order.callback</code> or <code>order.no_answer</code> (signed with <code>x-signature</code>).</p>
    <h3>Ready-made connectors</h3><p class="muted">Add a webhook for "Order created" in your store settings:</p>
    <pre>WooCommerce: ${base}/api/v1/connectors/woocommerce?key=YOUR_KEY
Shopify:     ${base}/api/v1/connectors/shopify?key=YOUR_KEY</pre>
    <h3>Other endpoints</h3><pre>GET  /api/v1/orders/:id        order status
POST /api/v1/calls             {"to":"01711000000"}  start an AI call
GET  /api/v1/calls             latest calls</pre></div>`;
    $('#k_add').onclick = guard(async () => { const r = await api('/keys', { method: 'POST', body: { name: $('#k_name').value } }); $('#k_new').innerHTML = `<p>Copy it now, it will not be shown again:<br><code>${esc(r.key)}</code></p>`; });
    $('#view').querySelectorAll('[data-del]').forEach((b) => (b.onclick = guard(async () => { await api('/keys/' + b.dataset.del, { method: 'DELETE' }); views.connect(); })));
  },

  async phone() {
    $('#view').innerHTML = head('Softphone', 'Take and make calls in your browser. No desk phone or headset hardware beyond a microphone.') + `
    <div class="panel"><p id="ph_state" class="muted">Connecting…</p><div class="row"><input id="ph_num" placeholder="01XXXXXXXXX" style="max-width:240px"><button id="ph_dial">Call</button><button id="ph_hang" class="danger">Hang up</button></div></div>`;
    const { token: tk } = await api('/softphone/token');
    await new Promise((res, rej) => { if (window.Twilio) return res(); const s = document.createElement('script'); s.src = '/vendor/twilio.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    const dev = new Twilio.Device(tk, { codecPreferences: ['opus', 'pcmu'] }); let cur;
    const st = (m) => ($('#ph_state').textContent = m);
    dev.on('registered', () => st('Ready. You will ring when a customer is transferred to your department.'));
    dev.on('error', (e) => st('Error: ' + e.message));
    dev.on('incoming', (c) => { cur = c; st('Incoming call…'); if (confirm('Answer incoming call?')) c.accept(); else c.reject(); c.on('disconnect', () => st('Call ended')); });
    await dev.register();
    $('#ph_dial').onclick = guard(async () => { cur = await dev.connect({ params: { To: $('#ph_num').value } }); st('On a call'); cur.on('disconnect', () => st('Call ended')); });
    $('#ph_hang').onclick = () => dev.disconnectAll();
  },
};

function callTable(calls, full) {
  return `<table><tr><th>When</th><th>Direction</th><th>Number</th><th>Status</th><th>Length</th><th>Handled by</th>${full ? '<th>Recording</th><th>Details</th>' : ''}</tr>` +
    (calls.map((c) => `<tr><td>${fmtTime(c.createdAt)}</td><td>${c.direction}</td><td>${esc(c.direction === 'inbound' ? c.from : c.to)}</td><td>${pill(c.status)}${c.voicemail ? ' <span class="pill">voicemail</span>' : ''}</td><td>${fmtDur(c.duration)}</td><td>${esc(c.handledBy)}${c.transferredTo ? ' → ' + esc(c.transferredTo) : ''}</td>` +
      (full ? `<td>${c.recordingUrl ? `<button class="sm ghost" data-play="${c._id}">Play</button>` : '-'}</td><td><details data-tr="${c._id}"><summary>${esc(c.outcome || 'Open')}</summary><div class="tr"></div></details></td>` : '') + '</tr>').join('') || '<tr><td colspan="8" class="muted">No calls yet.</td></tr>') + '</table>';
}
boot();
