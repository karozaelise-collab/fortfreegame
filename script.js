const WORLD = { width: 1000, height: 600 };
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
let zone = { x: WORLD.width / 2, y: WORLD.height / 2, radius: 470, closesIn: 0, shrinking: false };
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
  ctx.setTransform(canvas.width / WORLD.width, 0, 0, canvas.height / WORLD.height, 0, 0);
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
    await requestJson('/api/game/input', { method: 'POST', body: JSON.stringify({ playerId, ...currentInput() }) });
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
    if (localPlayer && Math.hypot(localPlayer.x - zone.x, localPlayer.y - zone.y) > zone.radius) showMessage('Tempête ! Rejoins la zone sûre.');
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
    row.append(rank, avatar, name, score);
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
  ctx.clearRect(0, 0, WORLD.width, WORLD.height);
  const background = ctx.createLinearGradient(0, 0, 0, WORLD.height);
  background.addColorStop(0, '#1d2940'); background.addColorStop(1, '#121a29');
  ctx.fillStyle = background; ctx.fillRect(0, 0, WORLD.width, WORLD.height);
  ctx.strokeStyle = '#ffffff0c'; ctx.lineWidth = 1;
  for (let x = 0; x <= WORLD.width; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, WORLD.height); ctx.stroke(); }
  for (let y = 0; y <= WORLD.height; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(WORLD.width, y); ctx.stroke(); }
  ctx.strokeStyle = '#9a83ff66'; ctx.lineWidth = 3; ctx.strokeRect(14, 14, WORLD.width - 28, WORLD.height - 28);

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
  ctx.strokeStyle = zone.shrinking ? '#ff668b' : '#7de8d3';
  ctx.lineWidth = 4;
  ctx.setLineDash(zone.shrinking ? [12, 9] : []);
  ctx.shadowColor = zone.shrinking ? '#ff668b' : '#7de8d3';
  ctx.shadowBlur = 15;
  ctx.stroke();
  ctx.restore();
  for (const bullet of bullets) {
    ctx.beginPath(); ctx.arc(bullet.x, bullet.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = bullet.color || '#ffe18d'; ctx.shadowColor = bullet.color || '#ffe18d'; ctx.shadowBlur = 12; ctx.fill(); ctx.shadowBlur = 0;
  }
  for (const player of players) drawPlayer(player);
  if (!players.length) drawDecorativeHints();
  animationFrame = requestAnimationFrame(drawArena);
}

const arenaObstacles = [
  { x: 250, y: 155, w: 82, h: 62 }, { x: 668, y: 155, w: 82, h: 62 },
  { x: 250, y: 383, w: 82, h: 62 }, { x: 668, y: 383, w: 82, h: 62 },
  { x: 455, y: 245, w: 90, h: 110 }
];

function drawPlayer(player) {
  const isSelf = player.id === playerId;
  const radius = 17;
  ctx.save();
  ctx.globalAlpha = player.invulnerable ? .55 + Math.sin(performance.now() / 70) * .25 : 1;
  ctx.beginPath(); ctx.arc(player.x, player.y, radius + 5, 0, Math.PI * 2);
  ctx.fillStyle = `${player.color}25`; ctx.fill();
  ctx.beginPath(); ctx.moveTo(player.x, player.y); ctx.lineTo(player.x + Math.cos(player.angle) * 39, player.y + Math.sin(player.angle) * 39);
  ctx.strokeStyle = player.color; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.stroke();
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

function pointFromEvent(event) {
  const rect = canvas.getBoundingClientRect();
  pointer.x = (event.clientX - rect.left) / rect.width * WORLD.width;
  pointer.y = (event.clientY - rect.top) / rect.height * WORLD.height;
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

drawArena();
