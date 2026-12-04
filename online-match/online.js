
const frameFields = ['active', 'turn', 'phase', 'remaining', 'charge', 'charging', 'firingCue',
  'wind', 'pillar', 'pillarRollTurn', 'pillarThroughTurn', 'shot', 'blast', 'notice', 'pause', 'result', 'pickups', 'pickupTurn',
  'reconnectUsed', 'reconnectHandled', 'resigned', 'first', 'seriesRound'];

function packArena(arena) {
  const frame = Object.fromEntries(frameFields.map(key => [key, arena[key] ?? null]));
  frame.mapId = arena.mapId;
  frame.players = arena.players.map(({ character, ...player }) => ({
    ...player, characterId: characters.indexOf(character),
  }));
  frame.craters = arena.craters;
  return frame;
}

function restoreArena(arena, frame) {
  for (const key of frameFields) arena[key] = frame[key] ?? null;
  arena.pickups ??= [];
  arena.players = frame.players.map(({ characterId, ...player }) => ({
    previousPower: null, ...player, character: characters[characterId],
  }));
  const craters = frame.craters ?? [];
  for (const crater of craters.slice(arena.craters.length)) arena.carve(...crater);
}

function isRoomPin(value) {
  return typeof value === 'string' && /^[0-9]{4}$/.test(value);
}

function roomLabel(room) {
  return room.private ? '🔒 ' + room.title : room.title;
}

function isAvailableRoom(room, now, ownUid) {
  return !!room && room.owner !== ownUid && room.expires > now &&
    Number.isFinite(room.lastSeen) && room.lastSeen > 0 &&
    room.lastSeen >= now - 15000 && room.lastSeen <= now + 5000;
}

const TRIP_LIMIT = 30000;
const MATCH_LIMIT = 60000;
const COUNTDOWN = 3000;

function reconnectState(players, now, used = 0, handled = 0) {
  if (!players[0] || !players[1]) return { phase: 'waiting', seconds: null };
  const losses = players.map(player => player.lostAt ?? 0);
  const pending = losses.filter(loss => loss > handled);
  if (!pending.length) {
    return players.every(player => player.online) ? { phase: 'playing' } : { phase: 'waiting', seconds: null };
  }
  const start = Math.min(...pending);
  const deadline = start + Math.min(TRIP_LIMIT, Math.max(0, MATCH_LIMIT - used));
  const missed = players.map((player, index) => losses[index] > handled &&
    (!player.online || player.returnedAt > deadline));
  if (now >= deadline && missed.some(Boolean)) {
    return { phase: 'forfeit', result: missed[0] && missed[1] ? 'void' : missed[0] ? 'right' : 'left' };
  }
  if (!players.every(player => player.online)) {
    return { phase: 'waiting', seconds: Math.max(0, Math.ceil((deadline - now) / 1000)) };
  }
  const returned = Math.max(...players.filter((_, index) => losses[index] > handled)
    .map(player => player.returnedAt));
  if (now < returned + COUNTDOWN) {
    return { phase: 'countdown', seconds: Math.ceil((returned + COUNTDOWN - now) / 1000) };
  }
  return { phase: 'resume', used: used + Math.max(0, returned - start), handled: Math.max(...pending) };
}

const REMATCH_LIMIT = 30000;

function hasIncomingMapChange(proposal, player) {
  return Boolean(proposal && !proposal.agreed && proposal.revision > 1 && proposal.by !== player);
}

function proposeRematchMap(current, side, requester, mapId) {
  if (current?.agreed || current?.by === side || (!current && side !== requester)) return;
  if (!Number.isInteger(mapId) || mapId < 0 || mapId > 4 || current?.mapId === mapId) return;
  return { by: side, mapId, revision: (current?.revision ?? 0) + 1, agreed: false };
}

function acceptRematchMap(current, side, expectedRevision) {
  if (!current || current.agreed || current.by === side || current.revision !== expectedRevision) return;
  return { ...current, agreed: true };
}

function rematchStatus(votes, now) {
  const host = votes?.host;
  const guest = votes?.guest;
  if (host?.declined || guest?.declined) return { phase: 'declined' };
  const accepted = [host?.acceptedAt, guest?.acceptedAt].filter(Number.isFinite);
  if (!accepted.length) return { phase: 'idle' };
  const deadline = Math.min(...accepted) + REMATCH_LIMIT;
  if (accepted.length < 2) {
    return now >= deadline ? { phase: 'expired' } : { phase: 'offered', deadline };
  }
  if (Math.max(...accepted) > deadline) return { phase: 'expired' };
  if (![host.character, guest.character].every(id => Number.isInteger(id) && id >= 0 && id <= 5)) {
    return { phase: 'select' };
  }
  return { phase: 'ready', characters: [host.character, guest.character] };
}

const firebaseConfig = {
  apiKey: 'AIzaSyDepu-qCYSt6f-RZKyrWw8ojzx8Y1hmVmg',
  authDomain: 'scentress-4ce59.firebaseapp.com',
  projectId: 'scentress-4ce59',
  appId: '1:950471531333:web:95e15759bd8d5c1335bc2c',
  databaseURL: 'https://scentress-4ce59-default-rtdb.asia-southeast1.firebasedatabase.app',
};
let connection;
let room;
let remoteKeys = new Set();
let inputSequence = Date.now() * 1000;
const FRAME_SEND_INTERVAL = 55;
const MAX_PENDING_FRAMES = 3;
const SHOT_LOOKAHEAD_SECONDS = 0.25;
const MOVE_BUFFER_MS = 120;
let listedRooms = new Map();
let unsubscribeLobby;
let lobbyRefresh;
const SESSION_KEY = 'scentress-online-session';
const sdk = 'https://www.gstatic.com/firebasejs/11.10.0/';

function connect() {
  if (!connection) {
    connection = Promise.all([
      import(sdk + 'firebase-app.js'), import(sdk + 'firebase-auth.js'), import(sdk + 'firebase-database.js'),
    ]).then(async ([appSdk, authSdk, databaseSdk]) => {
      const app = appSdk.initializeApp(firebaseConfig);
      const auth = authSdk.getAuth(app);
      await auth.authStateReady();
      const account = auth.currentUser ?? (await authSdk.signInAnonymously(auth)).user;
      return { database: databaseSdk.getDatabase(app), ...databaseSdk, uid: account.uid };
    }).catch(error => { connection = undefined; throw error; });
  }
  return connection;
}

function onlineMode() { return Boolean(room); }
function onlineSpectator() { return room?.side === 1; }
function seriesRound() { return game?.seriesRound ?? 1; }
function sideName(session) { return session.side === 0 ? 'host' : 'guest'; }
function resignationFor(session) {
  return seriesRound() === 1 ? session.resigned
    : session.rematches?.[seriesRound()]?.resignation?.side;
}
function onlinePressed(key) {
  return game.active === 0 ? pressed(key) : remoteKeys.has(key);
}
function onlineRemotePressed(key) { return remoteKeys.has(key); }
function clearOnlineTurnActions() {
  remoteKeys = new Set([...remoteKeys].filter(key => key === 'ArrowUp' || key === 'ArrowDown'));
}

function onlineDisplayPlayer(index) {
  return (room?.side === 1 && room.visualPlayers?.[index]) || game.players[index];
}

function onlineDisplayShot() {
  return room?.side === 1 && game.shot ? room.visualShot ?? game.shot : game.shot;
}

function smoothOnlinePose(previous, next, blend, fields) {
  if (!previous || !next) return next;
  const pose = { ...next };
  for (const key of fields) {
    if (Number.isFinite(previous[key]) && Number.isFinite(next[key])) {
      pose[key] = previous[key] + (next[key] - previous[key]) * blend;
    }
  }
  return pose;
}

function projectOnlineShot(shot, elapsed) {
  if (!shot) {
    room.flightPreview = null;
    return null;
  }
  if (room.flightPreview?.source !== shot) {
    const preview = Object.create(game);
    preview.players = game.players.map(player => ({ ...player }));
    preview.pickups = game.pickups.slice();
    preview.shot = {};
    preview.carve = () => {};
    preview.finishTurn = () => { preview.contact = true; };
    preview.explode = () => { preview.contact = true; return true; };
    room.flightPreview = {
      source: shot, preview, elapsed: 0,
      projectiles: (shot.yoyos ?? [shot]).map(pose => ({ pose, stopped: false })),
    };
  }
  const flight = room.flightPreview;
  while (flight.elapsed + 1 / 120 <= elapsed) {
    flight.elapsed += 1 / 120;
    for (const projectile of flight.projectiles) {
      if (projectile.stopped) continue;
      const next = { ...projectile.pose, ignore: [...projectile.pose.ignore] };
      flight.preview.contact = false;
      if (flight.preview.advanceProjectile(1 / 120, next) || flight.preview.contact) {
        projectile.stopped = true;
      } else {
        projectile.pose = next;
      }
    }
  }
  if (!shot.yoyos) return flight.projectiles[0].pose;
  const yoyos = flight.projectiles.map(projectile => projectile.pose);
  const lead = yoyos[Math.floor(yoyos.length / 2)];
  return { ...shot, ...(lead && { x: lead.x, y: lead.y }), yoyos };
}

function onlineChargeDisplay(now = performance.now()) {
  const charge = room?.guestCharge;
  if (!charge || charge.turn !== game.turn || game.phase !== 'aim') return null;
  return charge.released ?? clamp((now - charge.started) / (PLAYER_CHARGE_SECONDS * 1000), 0, 1);
}

function updateOnlineGuest(elapsed) {
  const blend = 1 - Math.exp(-24 * elapsed);
  const now = performance.now();
  const frameAge = (now - (room.frameReceivedAt ?? now)) / 1000;
  const movement = room.movementFrames;
  const displayAt = now - MOVE_BUFFER_MS;
  while (movement?.length > 1 && movement[1].time <= displayAt) movement.shift();
  const from = movement?.[0];
  const to = movement?.[1];
  const progress = to ? clamp((displayAt - from.time) / (to.time - from.time), 0, 1) : 0;
  room.visualPlayers = game.players.map((next, index) => {
    if (from && !next.falling && !next.fell) {
      const before = from.players[index];
      const pose = to ? smoothOnlinePose(before, to.players[index], progress, ['x', 'y', 'slope', 'move']) : before;
      return { ...next, x: pose.x, y: pose.y, slope: pose.slope, move: pose.move, facing: before.facing };
    }
    const previous = room.visualPlayers?.[index];
    return previous && !next.fell && Math.hypot(previous.x - next.x, previous.y - next.y) <= 120
      ? smoothOnlinePose(previous, next, blend, ['x', 'y', 'slope']) : next;
  });
  const shot = game.shot;
  const previousShot = room.visualShot;
  const sameShot = shot && previousShot && game.turn === room.visualShotTurn &&
    shot.age >= room.authoritativeShotAge;
  room.visualShotTurn = game.turn;
  room.authoritativeShotAge = shot?.age;
  const lookahead = clamp(frameAge, 0, SHOT_LOOKAHEAD_SECONDS);
  const shotTarget = projectOnlineShot(shot, lookahead);
  room.visualShot = sameShot
    ? smoothOnlinePose(previousShot, shotTarget, blend, ['x', 'y', 'vx', 'vy', 'age', 'cradleLift']) : shotTarget;
  if (sameShot && shot.yoyos) {
    room.visualShot.yoyos = shotTarget.yoyos.map(yoyo => smoothOnlinePose(
      previousShot.yoyos?.find(previous => previous.trailId === yoyo.trailId),
      yoyo, blend, ['x', 'y', 'age']));
  }

  const player = game.players[1];
  if (game.active !== 1 || game.phase !== 'aim' || player.falling || player.fell) {
    room.guestCharge = null;
  }
}

function routeOnlineKey(key, down) {
  if (!room) return false;
  if (room.paused || !room.connected) return true;
  const turn = game?.active === room.side;
  const aiming = key === 'ArrowUp' || key === 'ArrowDown';
  if (room.side === 0) return !turn && !aiming;
  if (!game || game.result || (!turn && !aiming)) return true;
  const keysDown = [...inputs].filter(input => pressed(input) &&
    (turn || input === 'ArrowUp' || input === 'ArrowDown'));
  let power;
  if (key === 'Space' && game.phase === 'aim' && !game.players[1].falling) {
    if (down && !game.charging && !room.guestCharge) {
      room.guestCharge = { turn: game.turn, started: performance.now() };
    } else if (!down && room.guestCharge?.turn === game.turn) {
      power = onlineChargeDisplay();
      room.guestCharge.released = power;
    }
  }
  room.service.set(room.input, JSON.stringify({
    keysDown, key, down, power, turn: game.turn, round: seriesRound(), sequence: ++inputSequence,
  })).catch(networkError);
  return true;
}

function networkError(error) {
  console.error(error);
  if (room && game) {
    game.notice = '연결 오류 · 새 방에서 다시 시도해 주세요';
    get('notice').hidden = false;
    get('notice').textContent = game.notice;
  } else {
    get('roomStatus').textContent = '연결을 확인하고 방 목록에서 다시 시도해 주세요.';
  }
}

function publishOnlineFrame(now) {
  const session = room;
  if (session?.side !== 0 || !session.connected) return;
  const final = Boolean(game.result);
  const state = [seriesRound(), game.turn, game.phase, game.terrainVersion,
    game.pickups.length,
    ...game.players.map(player => player.hp)].join(':');
  const urgent = state !== session.sentState;
  const pending = session.pendingFrames ?? 0;
  if (!final && (pending >= MAX_PENDING_FRAMES + Number(urgent) ||
      (!urgent && now - (session.lastFrameAt ?? -Infinity) < FRAME_SEND_INTERVAL))) return;
  const frame = JSON.stringify(packArena(game));
  if (final && session.finalFrame === frame) return;
  if (final) session.finalFrame = frame;
  session.sentState = state;
  session.lastFrameAt = now;
  session.pendingFrames = pending + 1;
  session.service.set(session.frame, frame)
    .catch(error => {
      if (final && session.finalFrame === frame) session.finalFrame = null;
      if (room === session) networkError(error);
    }).finally(() => {
      session.pendingFrames--;
      if (!final && room === session && game?.result) publishOnlineFrame(performance.now());
    });
}

function openRoom(service, code, side) {
  const path = 'testRooms/' + code + '/';
  const pathRef = name => service.ref(service.database, path + name);
  room = {
    code, side, service, input: pathRef('input'), frame: pathRef('frame'), resignation: pathRef('resignation'),
    subscriptions: [], presence: null, connected: false, paused: true, timeOffset: 0, rematches: {},
  };
  return pathRef;
}

function onlineCanAdvance(now) {
  if (room.resigning) return false;
  const participants = room.presence ?? {};
  const decision = room.connected
    ? reconnectState([participants.host, participants.guest], Date.now() + room.timeOffset,
      game.reconnectUsed ?? 0, game.reconnectHandled ?? 0)
    : { phase: 'waiting', seconds: null };
  if (decision.phase === 'forfeit') {
    game.result = decision.result;
    game.phase = 'result';
    if (room.side === 0) publishOnlineFrame(now);
    showMatchResult();
    return false;
  }
  const active = decision.phase === 'playing' || decision.phase === 'resume';
  if (decision.phase === 'resume' && room.side === 0) {
    game.reconnectUsed = decision.used;
    game.reconnectHandled = decision.handled;
  }
  if (!active && !room.paused) {
    keys.clear();
    remoteKeys.clear();
    room.movementFrames = [];
    room.guestCharge = null;
  }
  room.paused = !active;
  get('connectionOverlay').hidden = active;
  if (!active) {
    get('connectionStatus').textContent = decision.phase === 'countdown'
      ? decision.seconds + '초 뒤 경기를 다시 시작해요.'
      : decision.seconds === null ? '연결이 복구되기를 기다리는 중이에요.'
        : '상대의 재접속을 기다리는 중이에요. ' + decision.seconds + '초 남았어요.';
  }
  return active;
}

function rememberRoom(session) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      code: session.code, side: session.side, uid: session.service.uid,
      randomCharacter: session.randomCharacter === true,
    }));
  } catch {}
}

function forgetRoom() {
  try { localStorage.removeItem(SESSION_KEY); } catch {}
}

function watchConnection(path) {
  const session = room;
  const { service } = session;
  const refInfo = name => service.ref(service.database, '.info/' + name);
  const own = path('presence/' + (session.side === 0 ? 'host' : 'guest'));
  session.subscriptions.push(service.onValue(session.resignation, snapshot => {
    if (!snapshot.exists()) return;
    session.resigned = snapshot.val().side;
    if (game && seriesRound() === 1) applyResignation(session);
  }, networkError));
  session.subscriptions.push(service.onValue(path('rematches'), snapshot => {
    session.rematches = snapshot.val() ?? {};
    if (game && resignationFor(session)) applyResignation(session);
    updateRematch();
  }, networkError));
  const rematchTimer = setInterval(updateRematch, 250);
  session.subscriptions.push(() => clearInterval(rematchTimer));
  session.subscriptions.push(service.onValue(refInfo('serverTimeOffset'), snapshot => {
    session.timeOffset = snapshot.val() ?? 0;
  }));
  session.subscriptions.push(service.onValue(path('presence'), snapshot => {
    session.presence = snapshot.val();
    maybeStartHost();
  }, networkError));
  session.subscriptions.push(service.onValue(refInfo('connected'), snapshot => {
    session.connected = false;
    if (!snapshot.val() || room !== session) {
      session.lobbyDisconnect = undefined;
      return;
    }
    const stamp = service.serverTimestamp();
    const disconnect = service.onDisconnect(own);
    disconnect.update({ online: false, lostAt: stamp }).then(async () => {
      if (room !== session) { await disconnect.cancel(); return; }
      await service.update(own, { online: true, returnedAt: stamp });
      if (room !== session) return;
      session.connected = true;
      session.disconnect = disconnect;
      renewLobbyListing(session);
      maybeStartHost();
    }).catch(networkError);
  }));
}

function renewLobbyListing(session) {
  if (room !== session || session.side !== 0 || !session.connected ||
      session.guestCharacter !== undefined || session.leaving || game) return;
  const { service, code } = session;
  const listing = service.ref(service.database, 'lobbyRooms/' + code);
  if (!session.lobbyDisconnect) {
    const afterDisconnect = service.onDisconnect(listing);
    session.lobbyDisconnect = afterDisconnect;
    void afterDisconnect.update({ lastSeen: 0 }).catch(() => {});
  }
  void service.update(listing, { lastSeen: service.serverTimestamp() }).catch(() => {});
}

function maybeStartHost() {
  if (room?.side !== 0 || game || !room.connected || room.restoring || room.leaving ||
      !room.presence?.guest?.online || room.guestCharacter === undefined) return;
  startArena(new Arena([room.hostCharacter, room.guestCharacter], Math.random, undefined, room.hostMap));
  game.seriesRound = 1;
  publishOnlineFrame(performance.now() + 100);
}

function watchHost(path, character) {
  room.hostCharacter = character;
  const session = room;
  const { service } = session;
  const listingTimer = setInterval(() => renewLobbyListing(session), 5000);
  session.subscriptions.push(() => clearInterval(listingTimer));
  room.subscriptions.push(service.onValue(path('guest'), snapshot => {
    const guest = snapshot.val();
    if (room !== session || !guest) return;
    room.guestCharacter = guest.character;
    session.lobbyDisconnect?.cancel().catch(() => {});
    if (!game) service.remove(service.ref(service.database, 'lobbyRooms/' + room.code)).catch(networkError);
    maybeStartHost();
  }, networkError));
  room.subscriptions.push(service.onValue(room.input, snapshot => {
    if (!snapshot.exists() || !game || game.result || room.paused) return;
    const input = JSON.parse(snapshot.val());
    if (input.turn !== game.turn || (input.round ?? 1) !== seriesRound() || input.sequence <= (room.sequence ?? 0) ||
        !Array.isArray(input.keysDown)) return;
    room.sequence = input.sequence;
    remoteKeys = new Set(input.keysDown.filter(key => inputs.has(key) &&
      (game.active === 1 || key === 'ArrowUp' || key === 'ArrowDown')));
    if (input.key === 'Space' && game.active === 1) {
      if (input.down) game.pressFire();
      else {
        if (Number.isFinite(input.power) && game.phase === 'aim' && !game.players[1].falling) {
          game.pressFire();
          game.charge = clamp(input.power, 0, 1) * CHARGE_SECONDS;
        }
        game.releaseFire();
      }
    }
    if (input.down && input.key === 'ArrowUp') game.adjust(1, 1);
    if (input.down && input.key === 'ArrowDown') game.adjust(-1, 1);
  }, networkError));
}

function applyFrame(frame) {
  const incomingRound = frame.seriesRound ?? 1;
  if (game && incomingRound < seriesRound()) return;
  if (game?.result && !frame.result && incomingRound === seriesRound()) return;
  if (!game || incomingRound > seriesRound()) {
    startArena(new Arena(frame.players.map(player => player.characterId), Math.random, frame.first ?? undefined, frame.mapId));
    room.rematchSelection = null;
    room.visualPlayers = null;
    room.visualShot = null;
    room.movementFrames = [];
    room.frameReceivedAt = undefined;
  }
  const previousTurn = game.turn;
  const previousPhase = game.phase;
  const previousTerrain = game.terrainVersion;
  const wasResult = game.result;
  restoreArena(game, frame);
  const receivedAt = performance.now();
  if (game.turn !== previousTurn || previousPhase !== 'aim' ||
      game.terrainVersion !== previousTerrain || game.phase !== 'aim' || game.result) {
    room.movementFrames = [];
  }
  if (game.phase === 'aim' && !game.result) {
    const frames = room.movementFrames ??= [];
    if (receivedAt > (frames.at(-1)?.time ?? -Infinity)) {
      frames.push({ time: receivedAt, players: game.players });
      if (frames.length > 12) frames.shift();
    }
  }
  room.frameReceivedAt = receivedAt;
  if (game.turn !== previousTurn) clearTurnActions();
  if (resignationFor(room) && !game.result) { applyResignation(room); return; }
  if (game.turn !== previousTurn || game.phase === 'flight' || game.phase === 'blast') follow = true;
  if (game.result && !wasResult) {
    render();
    showMatchResult();
  }
}

function applyResignation(session) {
  if (!game || game.result || session.resigning) return;
  game.resigned = resignationFor(session);
  if (!game.resigned) return;
  game.result = game.resigned === 'host' ? 'right' : 'left';
  game.phase = 'result';
  if (session.side === 0) publishOnlineFrame(performance.now());
  render();
  showMatchResult();
}

async function resignFromMatch() {
  const session = room;
  if (!session || session.resigning || game.result) return;
  if (!session.connected) {
    get('connectionOverlay').hidden = false;
    get('connectionStatus').textContent = '연결이 복구되면 나갈 수 있어요.';
    return;
  }
  session.resigning = true;
  session.paused = true;
  get('leaveMatch').disabled = true;
  try {
    const { service, side } = session;
    const target = seriesRound() === 1 ? session.resignation : service.ref(service.database,
      'testRooms/' + session.code + '/rematches/' + seriesRound() + '/resignation');
    await service.set(target, { side: side === 0 ? 'host' : 'guest', uid: service.uid });
    music.pause();
    get('music').textContent = '음악 켜기';
    showSetupScreen();
    returnToSetup(session);
  } catch {
    session.resigning = false;
    get('leaveMatch').disabled = false;
    if (resignationFor(session)) applyResignation(session);
    else networkError(Error('Could not record resignation'));
  }
}

function votePath(session) {
  return session.service.ref(session.service.database,
    'testRooms/' + session.code + '/rematches/' + seriesRound() + '/' + sideName(session));
}

function canOfferRematch(session) {
  return Boolean(game?.result && game.result !== 'void' && !game.resigned && session?.connected &&
    session.presence?.host?.online && session.presence?.guest?.online);
}

function updateRematch() {
  if (!room || !game?.result) return;
  const session = room;
  const round = seriesRound();
  session.resultRound = round;
  const votes = session.rematches[round];
  const order = rematchStatus(votes, Date.now() + session.timeOffset);
  const actions = get('rematchActions');
  if (!canOfferRematch(session)) {
    actions.hidden = true;
    return;
  }
  actions.hidden = false;
  const mine = votes?.[sideName(session)];
  const offer = get('rematchOffer');
  const status = get('rematchStatus');
  const choosing = order.phase === 'select' || order.phase === 'ready';
  if (choosing) {
    if (session.rematchSelection !== round) {
      session.rematchSelection = round;
      get('rematchCharacter').value = String(Math.min(4, characters.indexOf(game.players[session.side].character)));
      get('rematchMap').value = String(game.mapId);
      get('ending').hidden = true;
      get('rematchSelection').hidden = false;
    }
    const proposal = votes.mapProposal;
    get('mapAgreement').hidden = Boolean(proposal?.agreed);
    get('rematchCharacterPanel').hidden = !proposal?.agreed;
    if (!proposal?.agreed) {
      const side = sideName(session);
      const requester = votes.host.acceptedAt <= votes.guest.acceptedAt ? 'host' : 'guest';
      const canPropose = proposal ? proposal.by !== side : requester === side;
      const alert = get('mapChangeAlert');
      const incomingChange = hasIncomingMapChange(proposal, side);
      const alertText = incomingChange ? '상대가 맵 변경을 요청했어요.' : '';
      alert.hidden = !incomingChange;
      if (alert.textContent !== alertText) alert.textContent = alertText;
      get('rematchSelection').querySelector('h2').textContent = '재대결 맵 합의';
      const mapName = get('mapProposalName');
      mapName.hidden = !proposal;
      mapName.textContent = proposal ? maps[proposal.mapId].name : '';
      get('mapProposalStatus').textContent = proposal
        ? (canPropose ? '이 맵으로 진행하거나 다른 맵을 제안해 주세요.' : '상대의 응답을 기다리는 중이에요.')
        : (canPropose ? '재대결에 사용할 맵을 제안해 주세요.' : '상대의 맵 제안을 기다리는 중이에요.');
      get('rematchMapLabel').hidden = !canPropose;
      get('proposeMap').hidden = !canPropose;
      get('proposeMap').textContent = proposal ? '맵 변경 요청' : '맵 제안';
      get('acceptMap').hidden = !proposal || !canPropose;
      get('proposeMap').disabled = Boolean(session.mapBusy);
      get('acceptMap').disabled = Boolean(session.mapBusy);
      return;
    }
    get('rematchSelection').querySelector('h2').textContent = '재대결 캐릭터 선택';
    const chose = Number.isInteger(mine?.character);
    get('rematchReady').disabled = Boolean(session.rematchBusy || chose);
    get('rematchCharacter').disabled = Boolean(session.rematchBusy || chose);
    get('rematchSelectionStatus').textContent = maps[proposal.mapId].name +
      (chose ? ' · 상대 캐릭터 선택 대기 중' : '');
    if (order.phase === 'ready' && session.side === 0) {
      const next = new Arena(order.characters, Math.random, game.first === 0 ? 1 : 0,
        proposal.mapId);
      next.seriesRound = round + 1;
      remoteKeys.clear();
      startArena(next);
      publishOnlineFrame(performance.now() + 100);
    }
    return;
  }
  if (session.rematchSelection === round) {
    session.rematchSelection = null;
    get('rematchSelection').hidden = true;
    get('ending').hidden = false;
  }
  offer.hidden = order.phase === 'declined' || order.phase === 'expired';
  offer.disabled = Boolean(session.rematchBusy || mine?.acceptedAt);
  offer.textContent = order.phase === 'offered'
    ? (mine?.acceptedAt ? '응답 대기 중' : '재대결 수락') : '재대결 신청';
  status.textContent = order.phase === 'offered'
    ? '응답 시간 ' + Math.max(0, Math.ceil((order.deadline - Date.now() - session.timeOffset) / 1000)) + '초'
    : order.phase === 'expired' ? '재대결 응답 시간이 지났어요.'
      : order.phase === 'declined' ? '재대결이 취소됐어요.' : '';
}

async function submitRematch(values, selection = false) {
  const session = room;
  if (!canOfferRematch(session) || session.rematchBusy) return;
  session.rematchBusy = true;
  updateRematch();
  try { await session.service.update(votePath(session), values); }
  catch {
    get(selection ? 'rematchSelectionStatus' : 'rematchStatus').textContent = '전송하지 못했어요. 다시 시도해 주세요.';
  } finally {
    session.rematchBusy = false;
    if (room === session) updateRematch();
  }
}

for (let index = 0; index < 5; index++) {
  get('rematchCharacter').add(new Option(characters[index].name, index));
}
get('rematchCharacter').add(new Option('랜덤', 'random'));
for (const id of ['matchMap', 'rematchMap']) {
  maps.forEach((map, index) => get(id).add(new Option(map.name, index)));
  get(id).add(new Option('랜덤 맵', 'random'));
}
get('rematchOffer').onclick = () => {
  if (!room) return;
  const votes = room.rematches[seriesRound()];
  const phase = rematchStatus(votes, Date.now() + room.timeOffset).phase;
  if ((phase === 'idle' || phase === 'offered') && !votes?.[sideName(room)]?.acceptedAt) {
    void submitRematch({ acceptedAt: room.service.serverTimestamp() });
  }
};
get('rematchReady').onclick = () => {
  const votes = room?.rematches[seriesRound()];
  if (votes?.mapProposal?.agreed && rematchStatus(votes, Date.now() + room.timeOffset).phase === 'select') {
    void submitRematch({ character: selected('rematchCharacter') }, true);
  }
};
async function sendMapDecision(accept) {
  const session = room;
  const round = seriesRound();
  const votes = session?.rematches[round];
  if (!canOfferRematch(session) || session.mapBusy || !votes?.host?.acceptedAt || !votes?.guest?.acceptedAt) return;
  const side = sideName(session);
  const requester = votes.host.acceptedAt <= votes.guest.acceptedAt ? 'host' : 'guest';
  const revision = votes.mapProposal?.revision ?? 0;
  const mapId = resolveMap(get('rematchMap').value);
  session.mapBusy = true;
  try {
    const { service, code } = session;
    const target = service.ref(service.database, 'testRooms/' + code + '/rematches/' + round + '/mapProposal');
    await service.runTransaction(target, current => {
      if ((current?.revision ?? 0) !== revision) return;
      return accept ? acceptRematchMap(current, side, revision) : proposeRematchMap(current, side, requester, mapId);
    }, { applyLocally: false });
  } catch (error) {
    networkError(error);
  } finally {
    session.mapBusy = false;
    if (room === session) updateRematch();
  }
}
get('proposeMap').onclick = () => void sendMapDecision(false);
get('acceptMap').onclick = () => void sendMapDecision(true);
get('rematchCancel').onclick = () => get('replay').click();

function watchGuest() {
  const { service, frame } = room;
  room.subscriptions.push(service.onValue(frame, snapshot => {
    if (snapshot.exists()) applyFrame(JSON.parse(snapshot.val()));
  }, networkError));
}

function showWaitingRoom(character, side, privateRoom, randomCharacter) {
  get('waitingTitle').textContent = privateRoom ? '🔒 비공개 대기방' : '온라인 대기방';
  const label = randomCharacter ? '랜덤' : characters[character].name;
  get('waitingPlayer').textContent = '플레이어 ' + (side + 1) + ' · ' + label;
  get('waitingMessage').textContent = side === 0
    ? '상대가 방 목록에서 참가하면 바로 경기가 시작돼요.'
    : '방에 참가했어요. 경기를 연결하는 중…';
  get('setupPanel').hidden = true;
  get('waitingRoom').hidden = false;
  get('leaveWaitingRoom').hidden = side !== 0;
  get('leaveWaitingRoom').disabled = false;
}

function returnToSetup(session) {
  if (room === session) room = undefined;
  session.subscriptions.forEach(unsubscribe => unsubscribe());
  session.disconnect?.cancel().catch(() => {});
  session.lobbyDisconnect?.cancel().catch(() => {});
  forgetRoom();
  remoteKeys.clear();
  get('roomList').value = '';
  get('roomList').dispatchEvent(new Event('change'));
  get('roomPin').value = '';
  get('roomStatus').textContent = '';
  get('waitingRoom').hidden = true;
  get('setupPanel').hidden = false;
  for (const id of ['makeRoom', 'joinRoom', 'start']) get(id).disabled = false;
  showPinField();
}

get('leaveWaitingRoom').onclick = () => {
  const session = room;
  if (session?.side !== 0 || game || session.leaving) return;
  session.leaving = true;
  get('leaveWaitingRoom').disabled = true;
  const { service, code } = session;
  returnToSetup(session);
  void Promise.allSettled([
    service.set(service.ref(service.database, 'testRooms/' + code + '/closed'), true),
    service.remove(service.ref(service.database, 'lobbyRooms/' + code)),
  ]);
};

async function createRoom() {
  const privateRoom = get('visibility').value === 'private';
  const pin = get('roomPin').value;
  if (privateRoom && !isRoomPin(pin)) {
    get('roomStatus').textContent = '비공개방 비밀번호는 숫자 4자리로 입력해 주세요.';
    get('roomPin').focus();
    return;
  }
  const service = await connect();
  const code = Array.from(crypto.getRandomValues(new Uint8Array(12)),
    value => value.toString(16).padStart(2, '0')).join('');
  const path = openRoom(service, code, 0);
  room.randomCharacter = get('left').value === 'random';
  const character = selected('left');
  const mapChoice = get('matchMap').value;
  const mapId = resolveMap(mapChoice);
  room.hostMap = mapId;
  const expires = Date.now() + 7200000;
  const entries = {
    ['testRooms/' + code + '/host']: { uid: service.uid, character, mapId, expires, private: privateRoom },
    ['lobbyRooms/' + code]: {
      title: (mapChoice === 'random' ? '랜덤 맵' : maps[mapId].name) + ' 대전',
      private: privateRoom, expires,
      owner: service.uid, lastSeen: service.serverTimestamp(),
    },
  };
  if (privateRoom) entries['testRooms/' + code + '/pin'] = pin;
  await service.update(service.ref(service.database), entries);
  get('roomPin').value = '';
  showWaitingRoom(character, 0, privateRoom, room.randomCharacter);
  rememberRoom(room);
  watchHost(path, character);
  watchConnection(path);
}

async function joinRoom() {
  const code = get('roomList').value;
  const roomInfo = listedRooms.get(code);
  if (!roomInfo) {
    get('roomStatus').textContent = '방 목록에서 참가할 방을 먼저 선택해 주세요.';
    return;
  }
  const pin = get('roomPin').value;
  if (roomInfo.private && !isRoomPin(pin)) {
    get('roomStatus').textContent = '비밀번호는 숫자 4자리로 입력해 주세요.';
    get('roomPin').hidden = false;
    get('roomPin').focus();
    return;
  }
  const service = await connect();
  const path = openRoom(service, code, 1);
  room.randomCharacter = get('right').value === 'random';
  const character = selected('right');
  if (roomInfo.private) {
    await service.set(path('attempt'), { uid: service.uid, pin, at: service.serverTimestamp() });
  }
  await service.set(path('guest'), { uid: service.uid, character });
  get('roomPin').value = '';
  showWaitingRoom(character, 1, roomInfo.private, room.randomCharacter);
  rememberRoom(room);
  watchGuest();
  watchConnection(path);
}

async function restoreRoom() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return; }
  if (!saved || !/^[a-f0-9]{24}$/.test(saved.code) || ![0, 1].includes(saved.side)) return;
  for (const id of ['makeRoom', 'joinRoom', 'start']) get(id).disabled = true;
  get('roomStatus').textContent = '이전 온라인 경기에 다시 연결하는 중…';
  try {
    const service = await connect();
    if (service.uid !== saved.uid) throw Error('Session identity changed');
    const path = openRoom(service, saved.code, saved.side);
    room.restoring = true;
    const self = saved.side === 0 ? 'host' : 'guest';
    const [membership, host] = await Promise.all([service.get(path(self)), service.get(path('host'))]);
    if (membership.val()?.uid !== service.uid || host.val()?.expires <= Date.now()) {
      throw Error('The saved room is unavailable');
    }
    room.randomCharacter = saved.randomCharacter === true;
    showWaitingRoom(membership.val().character, saved.side, Boolean(host.val().private), room.randomCharacter);
    if (saved.side === 0) {
      room.hostMap = resolveMap(host.val().mapId);
      const [guest, closed] = await Promise.all([service.get(path('guest')), service.get(path('closed'))]);
      if (closed.val()) throw Error('The saved room is closed');
      if (guest.exists()) {
        const frame = await service.get(room.frame);
        if (frame.exists()) applyFrame(JSON.parse(frame.val()));
      }
      watchHost(path, membership.val().character);
    } else {
      watchGuest();
    }
    room.restoring = false;
    watchConnection(path);
  } catch (error) {
    room?.subscriptions.forEach(unsubscribe => unsubscribe());
    room = undefined;
    forgetRoom();
    get('setupPanel').hidden = false;
    get('waitingRoom').hidden = true;
    get('roomStatus').textContent = '이전 방에 다시 연결할 수 없어요. 새 방에서 시작해 주세요.';
    for (const id of ['makeRoom', 'joinRoom', 'start']) get(id).disabled = false;
  }
}

function runRoomAction(action) {
  return async () => {
    if (room) return;
    for (const id of ['makeRoom', 'joinRoom', 'start']) get(id).disabled = true;
    get('roomStatus').textContent = action === createRoom ? '방을 만드는 중…' : '방에 참가하는 중…';
    try { await action(); }
    catch (error) {
      room?.subscriptions.forEach(unsubscribe => unsubscribe());
      room = undefined;
      networkError(error);
      if (action === joinRoom && /permission.denied/i.test(String(error))) {
        get('roomStatus').textContent = '입장할 수 없어요. 비밀번호나 방 상태를 확인하고 3초 뒤 다시 시도해 주세요.';
      }
    }
    if (!room) for (const id of ['makeRoom', 'joinRoom', 'start']) get(id).disabled = false;
  };
}
get('makeRoom').onclick = runRoomAction(createRoom);
get('joinRoom').onclick = runRoomAction(joinRoom);
function showPinField() {
  const info = listedRooms.get(get('roomList').value);
  get('roomPin').hidden = info ? !info.private : get('visibility').value !== 'private';
}
get('visibility').onchange = showPinField;
get('roomList').onchange = () => {
  get('roomPin').value = '';
  showPinField();
};
get('loadRooms').onclick = async () => {
  try {
    const service = await connect();
    unsubscribeLobby?.();
    clearInterval(lobbyRefresh);
    const listQuery = service.query(service.ref(service.database, 'lobbyRooms'),
      service.orderByChild('lastSeen'), service.startAt(1), service.limitToLast(25));
    let snapshotRooms = new Map();
    let offset = 0;
    function updateList() {
      const selection = get('roomList').value;
      const now = Date.now() + offset;
      const readyRooms = new Map([...snapshotRooms].filter(([, entry]) => isAvailableRoom(entry, now, service.uid)));
      const changed = readyRooms.size !== listedRooms.size ||
        [...readyRooms.keys()].some(code => !listedRooms.has(code));
      listedRooms = readyRooms;
      const list = get('roomList');
      const compact = Boolean(document.querySelector('[data-multi-setup]'));
      const placeholder = compact ? '새 방 만들기'
        : listedRooms.size ? '대기 중인 방 선택' : '대기 중인 방 없음';
      if (!changed && list.options[0]?.text === placeholder) return;
      list.replaceChildren(new Option(placeholder, ''));
      for (const [code, details] of listedRooms) {
        const display = compact ? { ...details, title: details.title.split(' · ').at(-1) } : details;
        list.add(new Option(roomLabel(display), code));
      }
      if (listedRooms.has(selection)) list.value = selection;
      showPinField();
    }
    const unsubscribeOffset = service.onValue(service.ref(service.database, '.info/serverTimeOffset'), snapshot => {
      offset = snapshot.val() ?? 0;
      updateList();
    });
    const unsubscribeRooms = service.onValue(listQuery, snapshot => {
      snapshotRooms = new Map(Object.entries(snapshot.val() ?? {}));
      updateList();
    }, networkError);
    unsubscribeLobby = () => { unsubscribeOffset(); unsubscribeRooms(); };
    lobbyRefresh = setInterval(updateList, 1000);
  } catch (error) {
    networkError(error);
  }
};
get('replay').addEventListener('click', () => {
  if (!room) return;
  const session = room;
  const phase = rematchStatus(session.rematches[session.resultRound ?? 1], Date.now() + session.timeOffset).phase;
  if (phase === 'offered' || phase === 'select') {
    const path = session.service.ref(session.service.database,
      'testRooms/' + session.code + '/rematches/' + (session.resultRound ?? 1) + '/' + sideName(session));
    void session.service.update(path, { declined: true }).catch(() => {});
  }
  returnToSetup(session);
});
void restoreRoom();
