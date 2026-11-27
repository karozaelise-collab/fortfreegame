const WORLD = { width: 2800, height: 1800 };
const VIEW_HEIGHT = 700;
let viewWidth = 1120;
let worldScale = 1;
let camera = { x: WORLD.width / 2, y: WORLD.height / 2 };
const weaponSkins = {
  classic: { color: '#e9edf5', glow: 0, width: 5 },
  pulse: { color: '#65e8ff', glow: 14, width: 6 },
  ember: { color: '#ff995f', glow: 12, width: 7 },
  glacier: { color: '#9febff', glow: 16, width: 6 },
  shadow: { color: '#b8b3d9', glow: 11, width: 6 },
  gold: { color: '#ffd45a', glow: 18, width: 7 }
};
const WEEKLY_EVENTS = [
  { id: 'headshots', name: 'Headshots en folie', detail: 'Les headshots rapportent le double de points.' },
  { id: 'storm', name: 'Tempête rapide', detail: 'La zone se referme beaucoup plus vite.' },
  { id: 'survive', name: 'Survie renforcée', detail: 'La tempête inflige moins de dégâts.' },
  { id: 'rapid', name: 'Gâchette chaude', detail: 'La cadence de tir est accélérée.' },
  { id: 'precise', name: 'Visée fatale', detail: 'Les headshots infligent plus de dégâts.' }
];
function computeEvent(now = Date.now()) {
  const date = new Date(now);
  const start = Date.UTC(date.getFullYear(), 0, 1);
  const today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const week = Math.floor((today - start) / 604800000);
  const weekly = WEEKLY_EVENTS[((week % WEEKLY_EVENTS.length) + WEEKLY_EVENTS.length) % WEEKLY_EVENTS.length];
  const month = date.getMonth() + 1;
  const day = date.getDate();
  let seasonal = null;
  if ((month === 10 && day >= 15) || (month === 11 && day <= 2)) seasonal = { id: 'halloween', name: 'Halloween', tagline: 'Brouillard spectral : la tempête prend des teintes d’effroi.', theme: 'halloween' };
  else if ((month === 12 && day >= 10) || (month === 1 && day <= 2)) seasonal = { id: 'christmas', name: 'Noël', tagline: 'Neige et lumières : l’arène passe en mode fêtes.', theme: 'christmas' };
  else if (month === 2 && day >= 10 && day <= 16) seasonal = { id: 'valentine', name: 'Saint-Valentin', tagline: 'L’arène s’embrase pour un duel enflammé.', theme: 'valentine' };
  else if (month === 4) seasonal = { id: 'spring', name: 'Printemps', tagline: 'Événement de saison : l’arène se met au vert.', theme: 'spring' };
  else if (month === 7 || month === 8) seasonal = { id: 'summer', name: 'Été', tagline: 'Chaleur sur la zone : visuels estivaux toute la saison.', theme: 'summer' };
  return { weekly, seasonal };
}
function loadCareer() {
  try {
    const data = JSON.parse(localStorage.getItem('pixel-arena-career') || '{}');
    return {
      wins: Math.max(0, Math.min(9999, Number(data.wins) || 0)),
      headshots: Math.max(0, Math.min(99999, Number(data.headshots) || 0)),
      kills: Math.max(0, Math.min(99999, Number(data.kills) || 0))
    };
  } catch {
    return { wins: 0, headshots: 0, kills: 0 };
  }
}
function saveCareer() {
  try { localStorage.setItem('pixel-arena-career', JSON.stringify(career)); } catch {}
}
let career = loadCareer();
let selectedSkin = localStorage.getItem('pixel-arena-skin');
if (!['classic', 'pulse', 'ember', 'glacier', 'shadow', 'gold'].includes(selectedSkin)) selectedSkin = 'classic';
let sessionSnapshot = { wins: 0, headshots: 0, kills: 0 };
const weatherParticles = Array.from({ length: 70 }, () => ({
  x: Math.random() * WORLD.width,
  y: Math.random() * WORLD.height,
  r: 1 + Math.random() * 2.2,
  v: 18 + Math.random() * 42,
  a: 0.3 + Math.random() * 0.5
}));
const canvas = document.querySelector('#game-canvas');
const ctx = canvas.getContext('2d');
const canvasWrap = document.querySelector('#canvas-wrap');
const joinOverlay = document.querySelector('#join-overlay');
const joinForm = document.querySelector('#join-form');
const joinButton = document.querySelector('#join-button');
const nicknameInput = document.querySelector('#nickname');
const formError = document.querySelector('#form-error');
const leaderboard = document.querySelector('#leaderboard-list');
const held = new Set();
const keyMap = { w: 'up', ArrowUp: 'up', z: 'up', s: 'down', ArrowDown: 'down', a: 'left', q: 'left', ArrowLeft: 'left', d: 'right', ArrowRight: 'right' };
let playerId = null;
let localPlayer = null;
let players = [];
let bullets = [];
let zone = { x: WORLD.width / 2, y: WORLD.height / 2, radius: 1280, closesIn: 0, shrinking: false };
let pointer = { x: WORLD.width / 2, y: WORLD.height / 2 };
let mouseFiring = false;
let touchFiring = false;
let lastInput = 0;
let lastState = 0;
let lastStateAt = 0;
let pollTimer;
let inputTimer;
let animationFrame;
let joined = false;

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  worldScale = canvas.height / VIEW_HEIGHT;
  viewWidth = canvas.width / worldScale;
  ctx.setTransform(worldScale, 0, 0, worldScale, 0, 0);
}
new ResizeObserver(resizeCanvas).observe(canvasWrap);
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

function setConnection(connected, label) {
  document.querySelector('#connection-dot').style.background = connected ? '#72dba9' : '#e4a85f';
  document.querySelector('#connection-label').textContent = label;
}

function showMessage(message) {
  document.querySelector('#arena-message').textContent = message;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Le serveur ne répond pas. Réessaie dans un instant.');
  return data;
}

joinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = nicknameInput.value.trim().slice(0, 18);
  if (!name) { formError.textContent = 'Choisis un pseudo pour rejoindre.'; nicknameInput.focus(); return; }
  joinButton.disabled = true;
  formError.textContent = '';
  joinButton.innerHTML = 'CONNEXION…';
  setConnection(false, 'Connexion…');
  try {
    const data = await requestJson('/api/game/join', { method: 'POST', body: JSON.stringify({ name }) });
    playerId = data.playerId;
    localPlayer = data.player;
    joined = true;
    sessionSnapshot = { wins: 0, headshots: 0, kills: 0 };
    joinOverlay.hidden = true;
    document.querySelector('#game-hud').hidden = false;
    document.querySelector('#match-hud').hidden = false;
    document.querySelector('#hud-name').textContent = localPlayer.name;
    document.querySelector('#hud-avatar').textContent = localPlayer.name.charAt(0).toUpperCase();
    setConnection(true, 'Connecté à la partie');
    showMessage('Bonne partie !');
    await fetchState();
    inputTimer = setInterval(sendInput, 65);
    pollTimer = setInterval(fetchState, 140);
  } catch (error) {
    formError.textContent = error.message;
    setConnection(false, 'Connexion impossible');
  } finally {
    joinButton.disabled = false;
    joinButton.innerHTML = 'JOUER <span>→</span>';
  }
});

function getGamepad() {
  if (!navigator.getGamepads) return null;
  return Array.from(navigator.getGamepads()).find((pad) => pad && pad.connected) || null;
}

function currentInput() {
  let x = Number(held.has('right')) - Number(held.has('left'));
  let y = Number(held.has('down')) - Number(held.has('up'));
  let angle = Math.atan2(pointer.y - (localPlayer?.y ?? 300), pointer.x - (localPlayer?.x ?? 500));
  let firing = mouseFiring || touchFiring || held.has('fire');
  const pad = getGamepad();
  if (pad) {
    const axisX = Math.abs(pad.axes[0] || 0) > 0.2 ? pad.axes[0] : 0;
    const axisY = Math.abs(pad.axes[1] || 0) > 0.2 ? pad.axes[1] : 0;
    x += axisX;
    y += axisY;
    const aimX = Math.abs(pad.axes[2] || 0) > 0.25 ? pad.axes[2] : 0;
    const aimY = Math.abs(pad.axes[3] || 0) > 0.25 ? pad.axes[3] : 0;
    if (aimX || aimY) angle = Math.atan2(aimY, aimX);
    firing ||= Boolean(pad.buttons[7]?.pressed || pad.buttons[0]?.pressed || pad.buttons[5]?.pressed);
    if (pad.buttons[14]?.pressed) x = -1;
    if (pad.buttons[15]?.pressed) x = 1;
    if (pad.buttons[12]?.pressed) y = -1;
    if (pad.buttons[13]?.pressed) y = 1;
  }
  const length = Math.hypot(x, y);
  if (length > 1) { x /= length; y /= length; }
  if (touchFiring && localPlayer && !players.some((item) => item.id !== playerId)) angle = localPlayer.angle || angle;
  if (touchFiring && localPlayer) {
    const enemies = players.filter((item) => item.id !== playerId);
    if (enemies.length) {
      const target = enemies.reduce((best, item) => Math.hypot(item.x-localPlayer.x,item.y-localPlayer.y) < Math.hypot(best.x-localPlayer.x,best.y-localPlayer.y) ? item : best);
      angle = Math.atan2(target.y-localPlayer.y,target.x-localPlayer.x);
    }
  }
  return { x, y, angle, fire: firing };
}

async function sendInput() {
  if (!joined || !playerId) return;
  const now = performance.now();
  if (now - lastInput < 45) return;
  lastInput = now;
  try {
    await requestJson('/api/game/input', { method: 'POST', body: JSON.stringify({ playerId, skin: selectedSkin, ...currentInput() }) });
  } catch {
    setConnection(false, 'Reconnexion…');
  }
}

async function fetchState() {
  if (!joined || !playerId) return;
  try {
    const data = await requestJson(`/api/game/state?playerId=${encodeURIComponent(playerId)}`);
    players = data.players || [];
    bullets = data.bullets || [];
    zone = data.zone || zone;
    const updated = players.find((item) => item.id === playerId);
    if (updated) localPlayer = updated;
    document.querySelector('#player-count').textContent = String(players.length);
    document.querySelector('#score-value').textContent = String(localPlayer?.score || 0);
    const health = Math.max(0, Math.min(100, localPlayer?.health ?? 100));
    document.querySelector('#health-bar').style.width = `${health}%`;
    document.querySelector('#health-bar').classList.toggle('low', health <= 35);
    document.querySelector('#health-value').textContent = `${health} PV`;
    document.querySelector('#zone-label').textContent = zone.shrinking ? `TEMPÊTE · ${zone.closesIn}s` : zone.closesIn > 0 ? `ZONE · ${zone.closesIn}s` : 'ZONE FINALE';
    const roundLabel = document.querySelector('#round-label');
    if (roundLabel) roundLabel.textContent = `MANCHE ${zone.roundNumber || 1}`;
    if (data.event) applyEvent(data.event);
    renderKillFeed(data.feed || []);
    renderHighlights(data.feed || []);
    mergeCareer(localPlayer);
    if (zone.resetting && zone.winner) showMessage(`${zone.winner} remporte la manche !`);
    else if (localPlayer && Math.hypot(localPlayer.x - zone.x, localPlayer.y - zone.y) > zone.radius) showMessage('Tempête ! Rejoins la zone sûre.');
    else if (localPlayer && health <= 35) showMessage('Attention : tes points de vie sont bas !');
    else showMessage('Reste dans la zone sûre et élimine les adversaires.');
    renderLeaderboard();
    if (performance.now() - lastStateAt > 1500) setConnection(true, 'Connecté à la partie');
    lastStateAt = performance.now();
  } catch (error) {
    if (error.message.includes('joueur') || error.message.includes('introuvable')) {
      endGame('Ta connexion à la partie a expiré.');
      return;
    }
    setConnection(false, 'Reconnexion…');
  }
}

function renderLeaderboard() {
  const ranked = [...players].sort((a, b) => (b.score || 0) - (a.score || 0) || a.name.localeCompare(b.name)).slice(0, 8);
  if (!ranked.length) {
    leaderboard.innerHTML = '<div class="empty-list">Le classement apparaîtra ici quand des joueurs rejoindront.</div>';
    return;
  }
  leaderboard.replaceChildren(...ranked.map((player, index) => {
    const row = document.createElement('div');
    row.className = `leader-row${player.id === playerId ? ' me' : ''}`;
    const rank = document.createElement('span'); rank.className = 'leader-rank'; rank.textContent = String(index + 1).padStart(2, '0');
    const avatar = document.createElement('span'); avatar.className = 'leader-avatar'; avatar.style.background = player.color; avatar.textContent = player.name.charAt(0).toUpperCase();
    const name = document.createElement('span'); name.className = 'leader-name'; name.textContent = player.name;
    const score = document.createElement('span'); score.className = 'leader-score'; score.textContent = `${player.score || 0} ✦`;
    const hs = document.createElement('span'); hs.className = 'leader-hs'; hs.textContent = `${player.headshots || 0} HS`;
    row.append(rank, avatar, name, score, hs);
    return row;
  }));
}

function roundedRect(x, y, width, height, radius, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
}

function drawArena() {
  const target = localPlayer || { x: WORLD.width / 2, y: WORLD.height / 2 };
  camera.x = Math.max(viewWidth / 2, Math.min(WORLD.width - viewWidth / 2, target.x));
  camera.y = Math.max(VIEW_HEIGHT / 2, Math.min(WORLD.height - VIEW_HEIGHT / 2, target.y));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(worldScale, 0, 0, worldScale, canvas.width / 2 - camera.x * worldScale, canvas.height / 2 - camera.y * worldScale);
  const left = camera.x - viewWidth / 2;
  const top = camera.y - VIEW_HEIGHT / 2;
  const background = ctx.createLinearGradient(0, top, 0, top + VIEW_HEIGHT);
  background.addColorStop(0, '#1d2940'); background.addColorStop(1, '#121a29');
  ctx.fillStyle = background; ctx.fillRect(left, top, viewWidth, VIEW_HEIGHT);
  ctx.strokeStyle = '#ffffff0c'; ctx.lineWidth = 1;
  for (let x = Math.max(0, Math.floor(left / 100) * 100); x <= Math.min(WORLD.width, left + viewWidth); x += 100) { ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + VIEW_HEIGHT); ctx.stroke(); }
  for (let y = Math.max(0, Math.floor(top / 100) * 100); y <= Math.min(WORLD.height, top + VIEW_HEIGHT); y += 100) { ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + viewWidth, y); ctx.stroke(); }
  ctx.strokeStyle = '#9a83ff66'; ctx.lineWidth = 5; ctx.strokeRect(14, 14, WORLD.width - 28, WORLD.height - 28);

  for (const obstacle of arenaObstacles) {
    roundedRect(obstacle.x + 5, obstacle.y + 7, obstacle.w, obstacle.h, 10, '#080b12aa');
    roundedRect(obstacle.x, obstacle.y, obstacle.w, obstacle.h, 10, '#303b51');
    ctx.strokeStyle = '#687590'; ctx.lineWidth = 2; ctx.strokeRect(obstacle.x + 2, obstacle.y + 2, obstacle.w - 4, obstacle.h - 4);
    ctx.fillStyle = '#8994aa'; ctx.globalAlpha = .16; ctx.fillRect(obstacle.x + 8, obstacle.y + 8, obstacle.w - 16, 5); ctx.globalAlpha = 1;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, WORLD.width, WORLD.height);
  ctx.arc(zone.x, zone.y, zone.radius, 0, Math.PI * 2, true);
  ctx.fillStyle = '#a14cff20';
  ctx.fill('evenodd');
  ctx.beginPath();
  ctx.arc(zone.x, zone.y, zone.radius, 0, Math.PI * 2);
  const theme = document.body.dataset.theme || 'default';
  ctx.strokeStyle = zone.shrinking ? (theme === 'halloween' ? '#ff7a3a' : '#ff668b') : (theme === 'christmas' ? '#7dffb3' : '#7de8d3');
  ctx.lineWidth = 4;
  ctx.setLineDash(zone.shrinking ? [12, 9] : []);
  ctx.shadowColor = zone.shrinking ? '#ff668b' : '#7de8d3';
  ctx.shadowBlur = 15;
  ctx.stroke();
  ctx.restore();
  drawSeasonalEffects();
  for (const bullet of bullets) {
    ctx.beginPath(); ctx.arc(bullet.x, bullet.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = bullet.color || '#ffe18d'; ctx.shadowColor = bullet.color || '#ffe18d'; ctx.shadowBlur = 12; ctx.fill(); ctx.shadowBlur = 0;
  }
  for (const player of players) drawPlayer(player);
  if (!players.length) drawDecorativeHints();
  animationFrame = requestAnimationFrame(drawArena);
}

const arenaObstacles = [
  { x: 430, y: 300, w: 120, h: 82 }, { x: 2250, y: 300, w: 120, h: 82 },
  { x: 430, y: 1418, w: 120, h: 82 }, { x: 2250, y: 1418, w: 120, h: 82 },
  { x: 1345, y: 845, w: 110, h: 110 }, { x: 900, y: 520, w: 150, h: 55 },
  { x: 1750, y: 520, w: 150, h: 55 }, { x: 900, y: 1225, w: 150, h: 55 },
  { x: 1750, y: 1225, w: 150, h: 55 }, { x: 1320, y: 330, w: 160, h: 60 },
  { x: 1320, y: 1410, w: 160, h: 60 }, { x: 650, y: 880, w: 90, h: 160 },
  { x: 2060, y: 880, w: 90, h: 160 }, { x: 1060, y: 850, w: 65, h: 120 },
  { x: 1675, y: 850, w: 65, h: 120 }
];

function drawPlayer(player) {
  const isSelf = player.id === playerId;
  const radius = 17;
  ctx.save();
  ctx.globalAlpha = player.invulnerable ? .55 + Math.sin(performance.now() / 70) * .25 : 1;
  ctx.beginPath(); ctx.arc(player.x, player.y, radius + 5, 0, Math.PI * 2);
  ctx.fillStyle = `${player.color}25`; ctx.fill();
  const skin = weaponSkins[player.weaponSkin] || weaponSkins.classic;
  ctx.beginPath(); ctx.moveTo(player.x, player.y); ctx.lineTo(player.x + Math.cos(player.angle) * 39, player.y + Math.sin(player.angle) * 39);
  ctx.strokeStyle = skin.color; ctx.lineWidth = skin.width; ctx.lineCap = 'round'; ctx.shadowColor = skin.color; ctx.shadowBlur = skin.glow; ctx.stroke(); ctx.shadowBlur = 0;
  ctx.beginPath(); ctx.arc(player.x, player.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = player.color; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = isSelf ? '#ffffff' : '#111722'; ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.font = 'bold 12px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(player.name.slice(0, 1).toUpperCase(), player.x, player.y + 1);
  if (player.health < 100) {
    const barWidth = 38;
    roundedRect(player.x - barWidth / 2, player.y + 25, barWidth, 5, 2, '#171a24');
    roundedRect(player.x - barWidth / 2, player.y + 25, barWidth * Math.max(0, player.health) / 100, 5, 2, player.health <= 35 ? '#ff647c' : '#72dba9');
  }
  ctx.font = 'bold 11px Arial'; ctx.textBaseline = 'alphabetic';
  const label = `${player.name} · ${player.score || 0}`;
  const labelWidth = ctx.measureText(label).width + 14;
  roundedRect(player.x - labelWidth / 2, player.y - 43, labelWidth, 20, 6, '#101520df');
  ctx.fillStyle = isSelf ? '#d9d0ff' : '#e6eaf2'; ctx.fillText(label, player.x, player.y - 29);
  ctx.restore();
}

function drawDecorativeHints() {
  ctx.fillStyle = '#aab5c866'; ctx.font = '13px Arial'; ctx.textAlign = 'center';
  ctx.fillText('L’arène est prête — invite tes amis à rejoindre cette adresse', WORLD.width / 2, WORLD.height - 35);
}

function drawSeasonalEffects() {
  const theme = document.body.dataset.theme || 'default';
  if (theme === 'default') return;
  const dt = 0.016;
  ctx.save();
  for (const flake of weatherParticles) {
    flake.y += flake.v * dt;
    flake.x += Math.sin(flake.y / 40) * 12 * dt;
    if (flake.y > WORLD.height) flake.y = 0;
    if (flake.x < 0) flake.x = WORLD.width;
    if (flake.x > WORLD.width) flake.x = 0;
    ctx.globalAlpha = flake.a;
    ctx.beginPath();
    if (theme === 'halloween') {
      ctx.fillStyle = '#ff8a3a';
      ctx.arc(flake.x, flake.y, flake.r * 1.6, 0, Math.PI * 2);
    } else if (theme === 'christmas') {
      ctx.fillStyle = '#ffffff';
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
    } else if (theme === 'valentine') {
      ctx.fillStyle = '#ff7aa2';
      ctx.arc(flake.x, flake.y, flake.r * 1.2, 0, Math.PI * 2);
    } else if (theme === 'spring') {
      ctx.fillStyle = '#9dffb4';
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
    } else {
      ctx.fillStyle = '#ffe08a';
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  ctx.restore();
}

function applyEvent(event) {
  const weekly = event?.weekly || computeEvent().weekly;
  const seasonal = event?.seasonal ?? computeEvent().seasonal;
  const pill = document.querySelector('#event-pill');
  const weekBadge = document.querySelector('#event-week-badge');
  const weeklyName = document.querySelector('#weekly-event-name');
  const weeklyDetail = document.querySelector('#weekly-event-detail');
  const seasonalBanner = document.querySelector('#seasonal-banner');
  const seasonalName = document.querySelector('#seasonal-name');
  const seasonalDetail = document.querySelector('#seasonal-detail');
  if (weeklyName) weeklyName.textContent = weekly.name;
  if (weeklyDetail) weeklyDetail.textContent = weekly.detail;
  if (weekBadge) weekBadge.textContent = 'HEBDO';
  if (pill) pill.textContent = seasonal ? seasonal.name.toUpperCase() : weekly.name.toUpperCase();
  document.body.dataset.theme = seasonal?.theme || 'default';
  if (seasonalBanner) seasonalBanner.hidden = !seasonal;
  if (seasonal && seasonalName) seasonalName.textContent = seasonal.name;
  if (seasonal && seasonalDetail) seasonalDetail.textContent = seasonal.tagline;
}

function renderKillFeed(entries) {
  const box = document.querySelector('#kill-feed');
  if (!box) return;
  const recent = entries.slice(0, 5);
  if (!recent.length) { box.replaceChildren(); return; }
  box.replaceChildren(...recent.map((entry) => {
    const line = document.createElement('div');
    line.className = `feed-line ${entry.type}`;
    if (entry.type === 'win') line.textContent = `${entry.killer} remporte la manche`;
    else if (entry.type === 'headshot') line.textContent = `${entry.killer}  headshot  ${entry.victim}`;
    else line.textContent = `${entry.killer}  élimine  ${entry.victim}`;
    return line;
  }));
}

function renderHighlights(entries) {
  const box = document.querySelector('#highlights-list');
  if (!box) return;
  const ranked = [...players].sort((a, b) => (b.wins || 0) - (a.wins || 0) || (b.headshots || 0) - (a.headshots || 0)).slice(0, 6);
  const notable = entries.filter((entry) => entry.type === 'win' || entry.type === 'headshot').slice(0, 5);
  if (!ranked.length && !notable.length) {
    box.innerHTML = '<div class="empty-list">Les victoires et headshots de la partie apparaîtront ici.</div>';
    return;
  }
  const rows = ranked.map((player, index) => {
    const row = document.createElement('div');
    row.className = `highlight-row${player.id === playerId ? ' me' : ''}`;
    row.innerHTML = `<span>${String(index + 1).padStart(2, '0')}</span><strong>${player.name}</strong><em>${player.wins || 0} V · ${player.headshots || 0} HS</em>`;
    return row;
  });
  box.replaceChildren(...rows);
}

function mergeCareer(player) {
  if (!player) return;
  const extraWins = Math.max(0, (player.wins || 0) - sessionSnapshot.wins);
  const extraHs = Math.max(0, (player.headshots || 0) - sessionSnapshot.headshots);
  const extraKills = Math.max(0, (player.kills || 0) - sessionSnapshot.kills);
  if (extraWins || extraHs || extraKills) {
    career.wins += extraWins;
    career.headshots += extraHs;
    career.kills += extraKills;
    sessionSnapshot = { wins: player.wins || 0, headshots: player.headshots || 0, kills: player.kills || 0 };
    saveCareer();
  }
  updateCareerUi();
}

function updateCareerUi() {
  const winsEl = document.querySelector('#stat-wins');
  const hsEl = document.querySelector('#stat-headshots');
  const killsEl = document.querySelector('#stat-kills');
  const unlockEl = document.querySelector('#unlock-wins');
  if (winsEl) winsEl.textContent = String(career.wins);
  if (hsEl) hsEl.textContent = String(career.headshots);
  if (killsEl) killsEl.textContent = String(career.kills);
  if (unlockEl) unlockEl.textContent = String(career.wins);
  document.querySelectorAll('.skin-option').forEach(refreshSkinButton);
}

function refreshSkinButton(button) {
  const needed = Number(button.dataset.unlock || 0);
  const unlocked = career.wins >= needed;
  const equipped = button.dataset.skin === selectedSkin;
  button.classList.toggle('selected', equipped);
  button.classList.toggle('locked', !unlocked);
  button.disabled = !unlocked;
  const tag = button.querySelector('i');
  if (!tag) return;
  if (equipped) tag.textContent = 'ÉQUIPÉ';
  else if (!unlocked) tag.textContent = `${needed} V`;
  else tag.textContent = 'ÉQUIPER';
}

function pointFromEvent(event) {
  const rect = canvas.getBoundingClientRect();
  pointer.x = camera.x - viewWidth / 2 + (event.clientX - rect.left) / rect.width * viewWidth;
  pointer.y = camera.y - VIEW_HEIGHT / 2 + (event.clientY - rect.top) / rect.height * VIEW_HEIGHT;
}
canvas.addEventListener('pointermove', (event) => {
  pointFromEvent(event);
  if (event.pointerType === 'mouse') mouseFiring = event.buttons === 1;
});
canvas.addEventListener('pointerdown', (event) => {
  pointFromEvent(event);
  if (event.pointerType === 'mouse' && event.button === 0) { mouseFiring = true; canvas.setPointerCapture(event.pointerId); }
});
canvas.addEventListener('pointerup', (event) => { if (event.pointerType === 'mouse') mouseFiring = false; });
canvas.addEventListener('pointercancel', () => { mouseFiring = false; });
canvas.addEventListener('contextmenu', (event) => event.preventDefault());

window.addEventListener('keydown', (event) => {
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  const pressedKey = typeof event.key === 'string' ? event.key : '';
  const key = keyMap[pressedKey] || keyMap[pressedKey.toLowerCase()];
  if (key) { event.preventDefault(); held.add(key); }
  if (event.code === 'Space') { event.preventDefault(); held.add('fire'); }
});
window.addEventListener('keyup', (event) => {
  const pressedKey = typeof event.key === 'string' ? event.key : '';
  const key = keyMap[pressedKey] || keyMap[pressedKey.toLowerCase()];
  if (key) held.delete(key);
  if (event.code === 'Space') held.delete('fire');
});
window.addEventListener('blur', () => { held.clear(); mouseFiring = false; touchFiring = false; });

document.querySelectorAll('.move-pad [data-key]').forEach((button) => {
  const direction = button.dataset.key;
  button.addEventListener('pointerdown', (event) => { event.preventDefault(); button.setPointerCapture(event.pointerId); held.add(direction); });
  const release = () => held.delete(direction);
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
});
const fireButton = document.querySelector('#touch-fire');
fireButton.addEventListener('pointerdown', (event) => { event.preventDefault(); fireButton.setPointerCapture(event.pointerId); touchFiring = true; });
['pointerup', 'pointercancel', 'lostpointercapture'].forEach((name) => fireButton.addEventListener(name, () => { touchFiring = false; }));

document.querySelector('#leave-button').addEventListener('click', () => endGame('Tu as quitté la partie.'));
function endGame(message) {
  if (!joined) return;
  const id = playerId;
  joined = false;
  playerId = null;
  clearInterval(pollTimer);
  clearInterval(inputTimer);
  held.clear(); mouseFiring = false; touchFiring = false;
  document.querySelector('#game-hud').hidden = true;
  document.querySelector('#match-hud').hidden = true;
  joinOverlay.hidden = false;
  setConnection(false, 'Tu as quitté la partie');
  showMessage(message);
  requestJson('/api/game/leave', { method: 'POST', body: JSON.stringify({ playerId: id }) }).catch(() => {});
}

window.addEventListener('pagehide', () => {
  if (playerId) navigator.sendBeacon('/api/game/leave', new Blob([JSON.stringify({ playerId })], { type: 'application/json' }));
  cancelAnimationFrame(animationFrame);
});

document.querySelectorAll('.skin-option').forEach((button) => {
  refreshSkinButton(button);
  button.addEventListener('click', () => {
    const needed = Number(button.dataset.unlock || 0);
    if (career.wins < needed) return;
    selectedSkin = button.dataset.skin;
    try { localStorage.setItem('pixel-arena-skin', selectedSkin); } catch {}
    document.querySelectorAll('.skin-option').forEach(refreshSkinButton);
  });
});

if (career.wins < Number(document.querySelector(`.skin-option[data-skin="${selectedSkin}"]`)?.dataset.unlock || 0)) {
  selectedSkin = 'classic';
}
applyEvent(computeEvent());
updateCareerUi();
drawArena();
