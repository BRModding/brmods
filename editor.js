// Page maker: build a page in the browser, then copy it into pages.json on GitHub.
const ACCENTS = ['#ff7a45', '#ffd166', '#7bdff2', '#b388ff', '#5ee6a0', '#ff5d8f', '#f3f1ea', '#3d8bff'];
const DRAFT = 'bands:draft';
const blank = () => ({ name: '', display: '', emoji: '', avatar: '', bio: '', accent: '#ff7a45', theme: 'ink',
  links: [{ title: '', url: '' }], files: [], unlock: { url: '', label: '' } });
let page, original = null, pages = [], site = {}, session = null;

const get = (o, k) => k.split('.').reduce((a, b) => a?.[b], o);
const set = (o, k, v) => { const ks = k.split('.'); const last = ks.pop(); ks.reduce((a, b) => (a[b] ||= {}), o)[last] = v; };

function clean(p) {
  const out = {
    name: p.name.trim(), display: p.display.trim(), emoji: p.emoji.trim(), avatar: safeUrl(p.avatar), bio: p.bio.trim(),
    accent: safeColor(p.accent), theme: p.theme,
    links: p.links.map((l) => ({ title: l.title.trim(), url: safeUrl(l.url) })).filter((l) => l.url),
    files: p.files.map((f) => ({ name: f.name.trim(), url: safeUrl(f.url) })).filter((f) => f.url),
    unlock: { url: safeUrl(p.unlock?.url), label: (p.unlock?.label || '').trim() },
  };
  const perks = session?.admin ? p : original; // only the admin changes roles / Plus / CSS
  if (perks?.plus) { out.plus = true; if (perks.css) out.css = perks.css; }
  if (perks?.roles?.length) out.roles = [...perks.roles];
  for (const k of ['display', 'emoji', 'avatar', 'bio']) if (!out[k]) delete out[k];
  if (!out.unlock.url) delete out.unlock;
  return out;
}

let previewTimer;
function update() {
  try { localStorage.setItem(DRAFT, JSON.stringify(page)); } catch {}
  $('#url-preview').textContent = location.host + BASE + (page.name || 'yourname');
  const taken = !(session && !session.admin) && pages.some((p) => p.name.toLowerCase() === page.name.toLowerCase()) && (!original || original.name.toLowerCase() !== page.name.toLowerCase());
  $('#name-err').textContent = !page.name ? '' : !NAME_RE.test(page.name) ? 'Page name: 2–24 letters, numbers, . _ -' : taken ? `“${page.name}” is already taken.` : '';
  $('#mode').textContent = original ? `editing @${original.name}` : 'new page';
  if (session) { $('#save-state').textContent = dirty() ? 'Unsaved changes' : ''; $('#save-state').className = 'save-state'; }
  const c = clean(page);
  $('#plus-note').hidden = !!c.plus; $('#plus-have').hidden = !c.plus || !!session?.admin;
  applyTheme($('#preview-wrap'), c);
  $('#preview').innerHTML = renderProfile(c, { preview: true });
  clearTimeout(previewTimer); previewTimer = setTimeout(() => hydrateFiles($('#preview'), c), 500);
}

function renderFields() {
  $$('[data-k]').forEach((el) => (el.value = get(page, el.dataset.k) ?? ''));
  $$('#themes button').forEach((b) => b.classList.toggle('on', b.dataset.theme === page.theme));
  $('#swatches').innerHTML = ACCENTS.map((c) => `<button style="background:${c}" data-c="${c}" class="${c === page.accent ? 'on' : ''}" aria-label="${c}"></button>`).join('');
  renderList('links', ['title', 'Title'], ['url', 'https://…']);
  renderList('files', ['name', 'menu-v4.apk (optional)'], ['url', 'https://github.com/…/releases/download/…']);
}
function renderList(kind, [k1, ph1], [k2, ph2]) {
  $('#' + kind).innerHTML = page[kind].map((it, i) => `
    <div class="link-row" draggable="true" data-i="${i}">
      <span class="handle" title="Drag">⋮⋮</span>
      <input class="input" data-f="${k1}" placeholder="${ph1}" value="${esc(it[k1])}">
      <input class="input" data-f="${k2}" placeholder="${ph2}" value="${esc(it[k2])}">
      <button class="btn-ghost" data-del title="Remove">✕</button>
    </div>`).join('');
}

// field edits
$$('[data-k]').forEach((el) => el.addEventListener('input', () => {
  let v = el.value;
  if (el.dataset.k === 'name') { v = v.replace(/[^a-z0-9_.-]/gi, ''); el.value = v; }
  set(page, el.dataset.k, v); update();
}));
$('#themes').addEventListener('click', (e) => { const b = e.target.closest('[data-theme]'); if (!b) return; page.theme = b.dataset.theme; renderFields(); update(); });
$('#swatches').addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (!b) return; page.accent = b.dataset.c; renderFields(); update(); });

// list editors (links + files)
for (const kind of ['links', 'files']) {
  const box = $('#' + kind); let from = null;
  box.addEventListener('input', (e) => { const r = e.target.closest('.link-row'); page[kind][r.dataset.i][e.target.dataset.f] = e.target.value; update(); });
  box.addEventListener('click', (e) => { if (!e.target.closest('[data-del]')) return; page[kind].splice(e.target.closest('.link-row').dataset.i, 1); renderFields(); update(); });
  box.addEventListener('dragstart', (e) => { from = Number(e.target.closest('.link-row').dataset.i); });
  box.addEventListener('dragover', (e) => e.preventDefault());
  box.addEventListener('drop', (e) => {
    e.preventDefault(); const r = e.target.closest('.link-row'); if (!r || from === null) return;
    const [m] = page[kind].splice(from, 1); page[kind].splice(Number(r.dataset.i), 0, m); from = null; renderFields(); update();
  });
}
$('#add-link').onclick = () => { page.links.push({ title: '', url: '' }); renderFields(); $$('#links .link-row').at(-1).querySelector('input').focus(); };
$('#add-file').onclick = () => { page.files.push({ name: '', url: '' }); renderFields(); $$('#files .link-row').at(-1).querySelector('input').focus(); };

// publishing
function ready() {
  if (!NAME_RE.test(page.name)) { toast('Pick a page name first'); $('[data-k=name]').focus(); return false; }
  if ($('#name-err').textContent) { toast($('#name-err').textContent); return false; }
  return true;
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { prompt('Copy this:', text); }
}
$('#copy-all').onclick = () => {
  if (!ready()) return;
  const mine = clean(page);
  const others = pages.filter((p) => p.name.toLowerCase() !== (original?.name || mine.name).toLowerCase());
  copy(JSON.stringify([...others, mine], null, 2) + '\n', 'Copied — now paste it over pages.json on GitHub');
};
$('#copy-one').onclick = () => { if (ready()) copy(JSON.stringify(clean(page), null, 2), 'Your page is copied'); };
$('#reset').onclick = () => {
  if (!confirm('Clear the page maker and start over?')) return;
  try { localStorage.removeItem(DRAFT); } catch {}
  original = null; page = blank(); renderFields(); update();
};

// ---- logged-in saving ----
let savedJson = '';
const dirty = () => savedJson && JSON.stringify(clean(page)) !== savedJson;
function loadInto(existing, name) {
  original = existing || null;
  page = existing ? { ...blank(), ...JSON.parse(JSON.stringify(existing)) } : { ...blank(), name: name || '' };
  page.unlock ||= { url: '', label: '' };
  page.files = (page.files || []).map((f) => ({ name: f.name || '', url: f.url || '' }));
  page.links = page.links?.length ? page.links : [{ title: '', url: '' }];
  savedJson = existing ? JSON.stringify(clean(page)) : '';
  renderFields(); renderAdmin(); update();
}
async function save() {
  if (!ready()) return;
  const st = $('#save-state'); $('#save-btn').disabled = true;
  st.className = 'save-state saving'; st.textContent = 'Saving…';
  try {
    const r = await callApi('/save', { page: clean(page) });
    const i = pages.findIndex((p) => p.name.toLowerCase() === r.page.name.toLowerCase());
    if (i >= 0) pages[i] = r.page; else pages.push(r.page);
    original = r.page; savedJson = JSON.stringify(clean(page));
    st.className = 'save-state saved'; st.textContent = 'Saved — live in about a minute';
    $('#view-btn').href = pageUrl(r.page.name);
    if (session.admin) fillPicker(r.page.name);
    try { localStorage.removeItem(DRAFT); } catch {}
  } catch (err) {
    st.className = 'save-state'; st.textContent = 'Not saved'; toast(err.message);
    if (err.status === 401) setTimeout(() => (location.href = 'login.html'), 1200);
  }
  $('#save-btn').disabled = false;
}
$('#save-btn').onclick = save;
document.addEventListener('keydown', (e) => { if (session && (e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });
window.addEventListener('beforeunload', (e) => { if (session && dirty()) e.preventDefault(); });

$('#pw-go').onclick = async () => {
  try {
    const r = await callApi('/password', { oldPassword: $('#pw-old').value, newPassword: $('#pw-new').value });
    setSession({ ...session, token: r.token }); session = getSession();
    $('#pw-old').value = $('#pw-new').value = ''; toast('Password changed');
  } catch (err) { toast(err.message); }
};
$('#logout').onclick = $('#admin-logout').onclick = () => { setSession(null); location.href = './'; };
$('#del-page').onclick = async () => {
  const pw = prompt('This deletes your page for good. Type your password to confirm:'); if (!pw) return;
  try { await callApi('/delete', { password: pw }); setSession(null); alert('Your page was deleted.'); location.href = './'; }
  catch (err) { toast(err.message); }
};

// ---- admin ----
const ROLE_NAMES = { owner: '👑 Owner', admin: '🛡️ Admin', vip: '💎 VIP', mod: '🔧 Mod', verified: '✓ Verified' };
function fillPicker(selected) {
  const names = [...pages].map((p) => p.name).sort((a, b) => a.localeCompare(b));
  $('#admin-pick').innerHTML = `<option value="">+ New page</option>` +
    names.map((n) => `<option value="${esc(n)}" ${n === selected ? 'selected' : ''}>@${esc(n)}</option>`).join('');
}
function renderAdmin() {
  if (!session?.admin) return;
  const roles = page.roles || [];
  $('#admin-roles').innerHTML = Object.entries(ROLE_NAMES).map(([k, v]) =>
    `<label class="switch" style="margin:0"><input type="checkbox" value="${k}" ${roles.includes(k) ? 'checked' : ''}> ${v}</label>`).join('');
  $('#admin-plus').checked = !!page.plus;
  $('#admin-css').value = page.css || '';
  $('#admin-pw').closest('.row2').hidden = !original;
}
$('#admin-roles').addEventListener('change', () => { page.roles = $$('#admin-roles input:checked').map((i) => i.value); update(); });
$('#admin-plus').onchange = () => { page.plus = $('#admin-plus').checked; update(); };
$('#admin-css').oninput = () => { page.css = $('#admin-css').value; update(); };
$('#admin-pick').onchange = () => {
  if (dirty() && !confirm('You have unsaved changes. Switch pages anyway?')) { fillPicker(original?.name); return; }
  const n = $('#admin-pick').value;
  loadInto(pages.find((p) => p.name === n), '');
  $('[data-k=name]').readOnly = !!n;
  history.replaceState(null, '', 'editor.html' + (n ? '?name=' + encodeURIComponent(n) : ''));
};
$('#admin-pw-go').onclick = async () => {
  try { await callApi('/password', { name: original.name, newPassword: $('#admin-pw').value }); $('#admin-pw').value = ''; toast(`Password set for @${original.name}`); }
  catch (err) { toast(err.message); }
};

// start: logged in → load your page; ?name=existing → edit it; ?name=new → prefill; else restore draft
(async () => {
  [site, pages] = await Promise.all([getSite(), getPages()]);
  const repo = site.repo, branch = site.branch || 'main';
  if (repo) {
    $('#gh-edit').href = `https://github.com/${repo}/edit/${branch}/pages.json`;
    $('#rel-link').href = `https://github.com/${repo}/releases/new`;
  } else { $('#gh-edit').remove(); $('#rel-link').removeAttribute('href'); }

  session = site.api ? getSession() : null;
  const want = new URLSearchParams(location.search).get('name');
  if (session) {
    $('#publish').hidden = true; $('#save-panel').hidden = false;
    if (session.admin) {
      $('#admin-panel').hidden = false;
      $('#save-btn').textContent = 'Save page';
      const existing = want && pages.find((p) => p.name.toLowerCase() === want.toLowerCase());
      fillPicker(existing?.name);
      loadInto(existing, '');
      $('[data-k=name]').readOnly = !!existing;
    } else {
      $('#account-panel').hidden = false; $('#acct-name').textContent = '@' + session.name;
      const mine = pages.find((p) => p.name.toLowerCase() === session.name.toLowerCase());
      loadInto(mine, session.name); // a brand-new page may not be published yet
      if (!mine) original = { name: session.name };
      $('[data-k=name]').readOnly = true;
      if (want && want.toLowerCase() !== session.name.toLowerCase()) toast(`You’re logged in as @${session.name}`);
    }
    $('#view-btn').href = pageUrl(page.name || session.name || '');
    return;
  }
  $('#login-hint').hidden = !site.api;

  const existing = want && pages.find((p) => p.name.toLowerCase() === want.toLowerCase());
  let draft = null; try { draft = JSON.parse(localStorage.getItem(DRAFT)); } catch {}
  if (existing) loadInto(existing);
  else if (want) loadInto(null, want.replace(/[^a-z0-9_.-]/gi, ''));
  else {
    page = draft ? { ...blank(), ...draft } : blank();
    original = page.name ? pages.find((p) => p.name.toLowerCase() === page.name.toLowerCase() && draft?.name === p.name) || null : null;
    renderFields(); update();
  }
})();
