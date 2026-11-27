const sections = {
  cours: { title: 'Documents de cours', eyebrow: 'RESSOURCES PÉDAGOGIQUES', description: 'Supports, notes et documents utiles à la formation.', tag: 'Cours' },
  colles: { title: 'Programmes de colles', eyebrow: 'PRÉPARATION', description: 'Thèmes, programmes et ressources de préparation.', tag: 'Colles' },
  concours: { title: 'Concours & échéances', eyebrow: 'DATES IMPORTANTES', description: 'Repères de concours, échéances et dates à retenir.', tag: 'Échéance' },
  reunions: { title: 'Réunions', eyebrow: 'VIE DE L’ÉQUIPE', description: 'Ordres du jour, comptes rendus et prochaines réunions.', tag: 'Réunion' },
  suivi: { title: 'Suivi pédagogique', eyebrow: 'OUTILS PÉDAGOGIQUES', description: 'Cahier de texte, calendrier et repères de suivi.', tag: 'Suivi' },
  administratif: { title: 'Gestion administrative', eyebrow: 'ORGANISATION INTERNE', description: 'Repères et documents administratifs partagés par l’équipe.', tag: 'Administration' }
};
const navNames = { accueil: 'Vue d’ensemble', ...Object.fromEntries(Object.entries(sections).map(([key, value]) => [key, value.title])), confidentialite: 'Confidentialité', communication: 'Communication interne' };
let data = [];
let currentView = 'accueil';
let me = null;
const $ = (selector) => document.querySelector(selector);
const loginScreen = $('#login-screen');
const portal = $('#portal');
const dialog = $('#add-dialog');

function esc(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function showToast(message) {
  const toast = $('#toast'); toast.textContent = message; toast.classList.add('show');
  clearTimeout(showToast.timer); showToast.timer = setTimeout(() => toast.classList.remove('show'), 2600);
}
async function api(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Une erreur est survenue.');
  return result;
}
async function startPortal() {
  const result = await api('/api/me');
  me = result.user; data = result.items || [];
  loginScreen.hidden = true; portal.hidden = false;
  $('#user-name').textContent = `${me.firstName} ${me.lastName}`;
  $('#user-avatar').textContent = (me.firstName[0] + me.lastName[0]).toUpperCase();
  $('#welcome-name').textContent = me.firstName;
  $('#today-label').textContent = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date());
  $('#message-count').textContent = String(data.filter((item) => item.type === 'communication').length);
  render();
}
function activateView(name) {
  currentView = name;
  document.querySelectorAll('.view').forEach((view) => view.classList.remove('active'));
  const target = name === 'accueil' ? $('#view-accueil') : name === 'confidentialite' ? $('#view-confidentialite') : name === 'communication' ? $('#view-communication') : $('#view-content');
  target.classList.add('active');
  document.querySelectorAll('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === name));
  $('#breadcrumb-current').textContent = navNames[name] || navNames.accueil;
  if (name !== 'accueil' && name !== 'confidentialite' && name !== 'communication') {
    const section = sections[name];
    $('#page-title').textContent = section.title; $('#page-eyebrow').textContent = section.eyebrow; $('#page-description').textContent = section.description;
    $('#search-input').value = '';
  }
  render(); $('#sidebar').classList.remove('open'); window.scrollTo({ top: 0, behavior: 'smooth' });
}
function render() {
  if (!me) return;
  renderUpcoming();
  renderResources();
  renderMessages();
}
function renderUpcoming() {
  const entries = data.filter((item) => item.date && item.type === 'concours').sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3);
  const container = $('#upcoming-list');
  if (!entries.length) { container.innerHTML = '<div class="upcoming-empty">Les prochaines échéances ajoutées apparaîtront ici.</div>'; return; }
  container.innerHTML = entries.map((item) => {
    const date = new Date(`${item.date}T12:00:00`);
    return `<div class="upcoming-item"><div class="date-chip"><strong>${date.toLocaleDateString('fr-FR', { day: '2-digit' })}</strong><span>${date.toLocaleDateString('fr-FR', { month: 'short' })}</span></div><div><strong>${esc(item.title)}</strong><small>${date.toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric' })}</small></div></div>`;
  }).join('');
}
function renderResources() {
  if (currentView === 'accueil' || currentView === 'confidentialite' || currentView === 'communication') return;
  const container = $('#resource-grid'); const empty = $('#empty-state');
  const query = ($('#search-input').value || '').trim().toLocaleLowerCase('fr');
  const list = data.filter((item) => item.type === currentView && `${item.title} ${item.description || ''}`.toLocaleLowerCase('fr').includes(query));
  if ($('#sort-select').value === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'fr'));
  else list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  container.innerHTML = list.map((item) => {
    const section = sections[item.type] || { tag: item.type };
    const date = item.date ? new Date(`${item.date}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : new Date(item.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
    const file = item.file ? `<a class="file-link" href="/api/files/${encodeURIComponent(item.id)}" target="_blank" rel="noopener">↓ ${esc(item.file.name)}</a>` : '';
    return `<article class="resource-card"><div class="resource-type"><span class="type-chip">${esc(section.tag)}</span><span class="resource-date">${esc(date)}</span></div><h3>${esc(item.title)}</h3><p>${esc(item.description || 'Aucune description pour le moment.')}</p><div class="resource-card-foot"><span>Par ${esc(item.author || 'Membre')}</span>${file}</div></article>`;
  }).join('');
  empty.hidden = list.length > 0;
}
function renderMessages() {
  const container = $('#messages-panel');
  if (!container) return;
  const messages = data.filter((item) => item.type === 'communication').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  container.innerHTML = messages.length ? messages.map((item) => `<article class="message-row"><div class="message-meta"><span class="message-author">${esc(item.author || 'Membre')}</span><span>${new Date(item.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</span></div><h3>${esc(item.title)}</h3><p>${esc(item.description || '')}</p></article>`).join('') : '<div class="upcoming-empty" style="padding:24px">Aucun message pour le moment. Les messages ajoutés par l’équipe apparaîtront ici.</div>';
}

document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => activateView(button.dataset.view)));
document.querySelectorAll('[data-open-add]').forEach((button) => button.addEventListener('click', () => {
  if (currentView !== 'accueil' && currentView !== 'confidentialite' && currentView !== 'communication' && sections[currentView]) $('#resource-type').value = currentView;
  else if (currentView === 'communication') $('#resource-type').value = 'communication';
  dialog.showModal();
}));
$('#search-input').addEventListener('input', renderResources);
$('#sort-select').addEventListener('change', renderResources);
$('#mobile-menu').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
$('#dialog-close').addEventListener('click', () => dialog.close());
$('#cancel-add').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
$('#add-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const button = $('#save-resource'); button.disabled = true; $('#add-error').textContent = '';
  try {
    const file = $('#resource-file').files[0]; let encodedFile = null;
    if (file) {
      if (file.size > 1024 * 1024) throw new Error('Le fichier dépasse la limite de 1 Mo.');
      encodedFile = { name: file.name, type: file.type || 'application/octet-stream', data: await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); }) };
    }
    const form = new FormData(event.currentTarget);
    const item = await api('/api/items', { method: 'POST', body: JSON.stringify({ type: form.get('type'), title: form.get('title'), description: form.get('description'), date: form.get('date'), file: encodedFile }) });
    data.unshift(item); $('#message-count').textContent = String(data.filter((entry) => entry.type === 'communication').length); event.currentTarget.reset(); dialog.close(); render(); showToast('Votre ressource a été enregistrée.');
  } catch (error) { $('#add-error').textContent = error.message; }
  finally { button.disabled = false; }
});
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const button = event.currentTarget.querySelector('button'); const errorBox = $('#login-error'); errorBox.textContent = ''; button.disabled = true;
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ firstName: $('#first-name').value, lastName: $('#last-name').value, code: $('#access-code').value }) });
    await startPortal();
  } catch (error) { errorBox.textContent = error.message; }
  finally { button.disabled = false; }
});
$('#logout-button').addEventListener('click', async () => { try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch {} me = null; portal.hidden = true; loginScreen.hidden = false; $('#access-code').value = ''; showToast('Vous êtes déconnecté·e.'); });
startPortal().catch(() => { loginScreen.hidden = false; portal.hidden = true; });
