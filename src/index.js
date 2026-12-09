const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
export function makeDeck(playerCount) {
  const cards = [];
  let serial = 0;
  const addDeck = deckNo => {
    for (const suit of SUITS) for (const rank of RANKS) {
      cards.push({ id: `d${deckNo}-${serial++}`, suit, rank, joker: false });
    }
  };
  addDeck(1);
  if (playerCount === 2) { /* one standard deck plus printed jokers is the balanced two-player pack */ }
  else if (playerCount === 3) {
    const second = [];
    let n = 0;
    for (const suit of SUITS) for (const rank of RANKS) {
      second.push({ id: `d2-${n++}`, suit, rank, joker: false });
    }
    shuffle(second);
    cards.push(...second.slice(0, 26));
  } else {
    addDeck(2);
  }
  cards.push(
    { id: "printed-joker-1", suit: "★", rank: "JOKER", joker: true },
    { id: "printed-joker-2", suit: "★", rank: "JOKER", joker: true }
  );
  return shuffle(cards);
}
function makePositionDeck() {
  return shuffle(makeDeck(5).filter(card => !card.joker));
}
function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}
export function validatePure(cards) {
  return cards.length === 4 && cards.every(c => !c.joker && c.rank === cards[0].rank);
}
function isWild(card, wildRank) {
  return !!card.joker || (!!wildRank && card.rank === wildRank);
}
function validTriplet(cards, wildRank) {
  if (cards.length !== 3) return false;
  const natural = cards.filter(c => !isWild(c, wildRank));
  return natural.length === 0 || natural.every(c => c.rank === natural[0].rank);
}
function findCards(player, ids) {
  return ids.map(id => player.hand.find(c => c.id === id)).filter(Boolean);
}
export function allTripletsValid(cards, wildRank) {
  if (cards.length !== 9 || new Set(cards.map(c => c.id)).size !== 9) return false;
  // Find any partition into three valid triplets. Visual grouping is private
  // convenience only and must never determine whether a hand wins.
  const remaining = [...cards];
  function solve(pool) {
    if (!pool.length) return true;
    const first = pool[0];
    for (let i = 1; i < pool.length - 1; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const group = [first, pool[i], pool[j]];
        if (!validTriplet(group, wildRank)) continue;
        const next = pool.filter((_, k) => k !== 0 && k !== i && k !== j);
        if (solve(next)) return true;
      }
    }
    return false;
  }
  return solve(remaining);
}
function safeName(value) {
  return String(value || "Player").trim().slice(0, 18) || "Player";
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/create" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const hostToken = String(body.token || "");
      if (hostToken.length < 20) return json({ error: "Please refresh and try again." }, 400);

      let code;
      for (let attempt = 0; attempt < 5; attempt++) {
        code = crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
        const id = env.ROOMS.idFromName(code);
        const stub = env.ROOMS.get(id);
        const response = await stub.fetch("https://room.internal/init", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, hostToken })
        });
        const result = await response.json();
        if (result.ok) return json({ code });
      }
      return json({ error: "Couldn't create a room. Please try again." }, 500);
    }

    const roomMatch = url.pathname.match(/^\/room\/([A-Z0-9]{6})$/);
    if (roomMatch) {
      const code = roomMatch[1];
      const id = env.ROOMS.idFromName(code);
      const roomUrl = new URL(request.url);
      roomUrl.pathname = "/ws";
      return env.ROOMS.get(id).fetch(new Request(roomUrl.toString(), request));
    }

    return env.ASSETS.fetch(request);
  }
};

export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.room = null;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      this.room = await ctx.storage.get("room") || null;
    });
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);

    if (url.pathname === "/init" && request.method === "POST") {
      const { code, hostToken } = await request.json();
      if (this.room) return json({ ok: false });
      this.room = {
        code, hostToken, players: [], kickedTokens: [], started: false, currentTurn: 0,
        stock: [], discards: [], discardHistory: [], cardJoker: null, winner: null,
        phase: "lobby", roundNo: 0, roundsTotal: 5, positionDeck: [], positionDraws: {},
        turnOrderReady: false, positionGroups: [], positionPending: [], roundWins: {}, tournamentWinners: [], message: "Room created. Waiting for friends to join."
      };
      await this.save();
      return json({ ok: true });
    }

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
      if (!this.room) return json({ error: "Room not found." }, 404);

      const name = safeName(url.searchParams.get("name"));
      const token = String(url.searchParams.get("token") || "");
      if (token.length < 20) return json({ error: "Invalid player session." }, 400);

      if ((this.room.kickedTokens || []).includes(token)) return json({ error: "The room host removed this player from the room." }, 403);
      let player = this.room.players.find(p => p.token === token);
      if (!player) {
        if (this.room.started) return json({ error: "This game has already started. Rejoin using the same browser session." }, 403);
        if (this.room.players.length >= 5) return json({ error: "This room is full." }, 403);
        player = {
          token, name, hand: [], pureSet: [], triplets: [], discardHistory: [],
          jokerUnlocked: false, pickedThisTurn: false, pickedCardId: null,
          hasEverPicked: false, pendingJokerUnlock: false,
          isHost: token === this.room.hostToken, eliminated: false
        };
        this.room.players.push(player);
        this.room.message = `${player.name} joined the room.`;
        await this.save();
      } else {
        player.name = name || player.name;
      }

      // Replace any older connection using the same browser session.
      for (const ws of this.ctx.getWebSockets()) {
        const attachment = ws.deserializeAttachment();
        if (attachment?.token === token) {
          try { ws.close(4001, "Reconnected in another tab"); } catch {}
        }
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ token });
      this.sendState(server, player);
      await this.broadcast();
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws, message) {
    await this.ready;
    const attachment = ws.deserializeAttachment();
    const player = this.room?.players.find(p => p.token === attachment?.token);
    if (!player) return;
    let action;
    try { action = JSON.parse(message); } catch { return this.send(ws, { type: "notice", message: "Invalid message." }); }

    try {
      await this.handle(player, action, ws);
    } catch (error) {
      this.send(ws, { type: "notice", message: error?.message || "That move could not be completed." });
    }
  }

  async webSocketClose(ws, code, reason) {
    // The room and player's hand remain stored, allowing the same browser to reconnect.
    // Hibernatable WebSockets are intentionally used so idle rooms can sleep.
    try {
      if (code >= 1000 && code < 5000 && ![1004,1005,1006,1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch {}
  }

  send(ws, payload) {
    try { if (ws.readyState === 1) ws.send(JSON.stringify(payload)); } catch {}
  }

  sendState(ws, player) {
    const room = this.room;
    const state = {
      type: "state",
      code: room.code,
      started: room.started,
      players: room.players.map(p => ({
        token: p.token, name: p.name, isHost: p.isHost, eliminated: !!p.eliminated,
        cardCount: p.hand.length + p.pureSet.length,
        pureLocked: p.pureSet.length === 4,
        online: this.ctx.getWebSockets().some(s => s.deserializeAttachment()?.token === p.token)
      })),
      currentTurnToken: room.players[room.currentTurn]?.token || null,
      hostToken: room.hostToken,
      stockCount: room.stock.length,
      topDiscard: room.discards.at(-1) || null,
      discardPile: clone(room.discards),
      discardHistory: clone(room.discardHistory || room.discards),
      playerDiscardHistories: room.players.map(p => ({ token:p.token, name:p.name, cards:clone(p.discardHistory || []) })),
      winner: room.winner,
      phase: room.phase || (room.started ? "playing" : "lobby"),
      roundNo: room.roundNo || 0,
      roundsTotal: room.roundsTotal || 5,
      roundWins: room.roundWins || {},
      tournamentWinners: room.tournamentWinners || [],
      positionDraws: (room.players || []).map(p => ({ token:p.token, name:p.name, card:clone(room.positionDraws?.[p.token] || null) })),
      message: room.message,
      you: {
        token: player.token, name: player.name,
        hand: clone(player.hand), pureSet: clone(player.pureSet),
        triplets: clone(player.triplets),
        jokerUnlocked: player.jokerUnlocked,
        cardJoker: player.jokerUnlocked ? clone(room.cardJoker) : null,
        pickedThisTurn: player.pickedThisTurn,
        hasEverPicked: player.hasEverPicked,
        pendingJokerUnlock: player.pendingJokerUnlock,
        eliminated: !!player.eliminated
      }
    };
    this.send(ws, state);
  }

  async broadcast() {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      const token = ws.deserializeAttachment()?.token;
      const player = this.room.players.find(p => p.token === token);
      if (player) this.sendState(ws, player);
    }
  }

  async saveAndBroadcast() {
    await this.save();
    await this.broadcast();
  }

  async save() {
    await this.ctx.storage.put("room", this.room);
  }

  fail(message) {
    throw new Error(message);
  }

  nextActiveIndex(fromIndex) {
    const players = this.room.players;
    if (!players.length) return 0;
    for (let step=1; step<=players.length; step++) {
      const index = (fromIndex + step) % players.length;
      if (!players[index].eliminated) return index;
    }
    return 0;
  }

  isTurn(player) {
    if (this.room.winner || this.room.phase !== "playing") this.fail("This round has already ended.");
    if (player.eliminated) this.fail("You were eliminated for this round.");
    if (this.room.players[this.room.currentTurn]?.token !== player.token) this.fail("It's not your turn.");
  }

  recycleDiscards() {
    if (this.room.discards.length <= 1) return;
    const top = this.room.discards.pop();
    this.room.stock.push(...this.room.discards);
    this.room.discards = [top];
    shuffle(this.room.stock);
    this.room.message = "The discarded cards were shuffled into a new draw pile.";
  }

  drawCard() {
    if (!this.room.stock.length) this.recycleDiscards();
    return this.room.stock.pop() || null;
  }

  revealCommonJoker(player) {
    if (!this.room.cardJoker) {
      let index = this.room.stock.findIndex(c => !c.joker);
      if (index < 0) {
        this.recycleDiscards();
        index = this.room.stock.findIndex(c => !c.joker);
      }
      if (index < 0) this.fail("There is no regular card left to reveal as the joker.");
      this.room.cardJoker = this.room.stock.splice(index, 1)[0];
      this.room.message = "The common card joker has been selected.";
    }
    player.jokerUnlocked = true;
  }

  dealRound() {
    const room = this.room;
    const deck = makeDeck(room.players.length);
    for (const p of room.players) {
      p.hand = deck.splice(0, 13);
      p.eliminated = false;
      p.pureSet = []; p.triplets = []; p.discardHistory = [];
      p.jokerUnlocked = false; p.pickedThisTurn = false; p.pickedCardId = null;
      p.hasEverPicked = false; p.pendingJokerUnlock = false;
    }
    room.stock = deck; room.discards = []; room.discardHistory = [];
    room.cardJoker = null; room.winner = null; room.currentTurn = 0;
    room.started = true; room.phase = "playing";
    room.message = `Round ${room.roundNo} started. ${room.players[0].name} plays first.`;
  }

  positionScore(card) {
    const rank = RANKS.indexOf(card.rank) + 2;
    const suit = ({"♣":1,"♦":2,"♥":3,"♠":4})[card.suit] || 0;
    return rank * 10 + suit;
  }

  recordRoundWinner(token) {
    if (!token || this.room.roundScored) return;
    this.room.roundWins ||= {};
    this.room.roundWins[token] = (this.room.roundWins[token] || 0) + 1;
    this.room.roundScored = true;
  }

  async handle(player, action, ws) {
    if (!action || typeof action.type !== "string") this.fail("Unknown action.");
    const room = this.room;

    if (action.type === "kick") {
      if (player.token !== room.hostToken) this.fail("Only the room host can remove players.");
      const targetToken = String(action.token || "");
      if (!targetToken || targetToken === room.hostToken) this.fail("The host cannot be removed.");
      const targetIndex = room.players.findIndex(p => p.token === targetToken);
      if (targetIndex < 0) this.fail("That player is no longer in the room.");
      if (["position-draw","position-tiebreak"].includes(room.phase) && room.players.length <= 2) this.fail("A game needs at least two players to begin.");
      const target = room.players[targetIndex];
      room.players.splice(targetIndex, 1);
      room.kickedTokens ||= [];
      room.kickedTokens.push(targetToken);
      if (["position-draw","position-tiebreak"].includes(room.phase)) {
        room.positionDeck = makePositionDeck(); room.positionDraws = {}; room.positionGroups = [];
        room.positionPending = room.players.map(p=>p.token);
        room.players.forEach(p=>{ room.positionDraws[p.token] = null; });
        room.phase = "position-draw";
        room.message = `${target.name} was removed. Starting-position draw restarted for the remaining players.`;
      } else if (room.started) {
        if (targetIndex < room.currentTurn) room.currentTurn--;
        else if (targetIndex === room.currentTurn && room.players.length) room.currentTurn %= room.players.length;
        if (!room.players.length) room.currentTurn = 0;
        else if (room.phase === "playing" && room.players[room.currentTurn]?.eliminated) room.currentTurn = this.nextActiveIndex(room.currentTurn-1);
        if (room.started && room.players.filter(p=>!p.eliminated).length === 1 && room.phase === "playing") { room.winner = room.players.find(p=>!p.eliminated)?.token || null; this.recordRoundWinner(room.winner); room.phase = "round-complete"; room.message = `${room.players.find(p=>!p.eliminated)?.name} wins by default.`; }
      } else if (targetIndex < room.currentTurn) {
        room.currentTurn--;
      }
      for (const peer of this.ctx.getWebSockets()) {
        if (peer.deserializeAttachment()?.token === targetToken) {
          try { peer.close(4003, "Removed by room host"); } catch {}
        }
      }
      room.message = `${target.name} was removed by the room host.`;
      return this.saveAndBroadcast();
    }

    if (action.type === "start") {
      if (player.token !== room.hostToken) this.fail("Only the room creator can start.");
      if (room.started && room.phase !== "lobby") this.fail("A game or tournament is already active.");
      if (![2,3,4,5].includes(room.players.length)) this.fail("This version supports 2, 3, 4 or 5 players.");
      room.roundNo = 1; room.roundsTotal = room.players.length; room.roundWins = {}; room.tournamentWinners = []; room.roundScored = false; room.positionDeck = makePositionDeck();
      room.positionDraws = {}; room.players.forEach(p => { room.positionDraws[p.token] = null; });
      room.positionGroups = []; room.positionPending = room.players.map(p => p.token);
      room.phase = "position-draw"; room.started = true; room.winner = null;
      room.message = "Starting order: every player draws one card. Highest rank wins; suits break ties (♠ ♥ ♦ ♣). Tied players redraw.";
      return this.saveAndBroadcast();
    }

    if (action.type === "drawPosition") {
      if (!room.started || !["position-draw","position-tiebreak"].includes(room.phase)) this.fail("Starting-position draw is not active.");
      if (!room.positionPending?.includes(player.token)) this.fail("Your position is already decided. Only tied players redraw.");
      if (room.positionDraws[player.token]) this.fail("You have already drawn. Wait for the other players.");
      if (!room.positionDeck.length) room.positionDeck = makePositionDeck();
      room.positionDraws[player.token] = room.positionDeck.pop();
      const waiting = room.positionPending.filter(token => !room.positionDraws[token]);
      if (waiting.length) {
        room.message = `${player.name} drew a position card. Waiting for ${waiting.length} player(s).`;
        return this.saveAndBroadcast();
      }
      const score = token => this.positionScore(room.positionDraws[token]);
      if (!room.positionGroups.length) {
        const sorted = [...room.players].sort((a,b) => score(b.token)-score(a.token));
        const groups = [];
        for (const p of sorted) {
          const last = groups[groups.length-1];
          if (last && score(last[0]) === score(p.token)) last.push(p.token);
          else groups.push([p.token]);
        }
        room.positionGroups = groups;
      } else {
        const nextGroups = [];
        for (const group of room.positionGroups) {
          if (group.length === 1) { nextGroups.push(group); continue; }
          const sorted = [...group].sort((a,b)=>score(b)-score(a));
          for (const token of sorted) {
            const last = nextGroups[nextGroups.length-1];
            if (last && last._tieParent === group && score(last[0]) === score(token)) last.push(token);
            else { const g=[token]; g._tieParent=group; nextGroups.push(g); }
          }
        }
        room.positionGroups = nextGroups.map(g=>[...g]);
      }
      const tied = room.positionGroups.filter(group=>group.length>1).flat();
      if (tied.length) {
        room.positionPending = tied;
        for (const token of tied) room.positionDraws[token] = null;
        room.phase = "position-tiebreak";
        room.message = `Tie for starting position. ${room.players.filter(p=>tied.includes(p.token)).map(p=>p.name).join(" and ")} redraw; other positions are held.`;
        return this.saveAndBroadcast();
      }
      const orderedTokens = room.positionGroups.flat();
      room.players = orderedTokens.map(token=>room.players.find(p=>p.token===token)).filter(Boolean);
      room.positionPending = [];
      room.phase = "dealing";
      this.dealRound();
      return this.saveAndBroadcast();
    }

    if (action.type === "nextRound") {
      if (player.token !== room.hostToken) this.fail("Only the room host can advance the tournament.");
      if (room.phase !== "round-complete") this.fail("The current round must finish first.");
      if (room.roundNo >= room.roundsTotal) {
        const maxWins = Math.max(0, ...Object.values(room.roundWins || {}));
        room.tournamentWinners = room.players.filter(p => (room.roundWins?.[p.token] || 0) === maxWins).map(p => p.token);
        room.phase = "tournament-complete";
        const names = room.players.filter(p=>room.tournamentWinners.includes(p.token)).map(p=>p.name).join(", ");
        room.message = `Tournament complete after ${room.roundsTotal} rounds. Winner${room.tournamentWinners.length===1?"":"s"}: ${names || "No winner"}.`;
        return this.saveAndBroadcast();
      }
      room.players.push(room.players.shift());
      room.roundNo += 1; room.roundScored = false;
      this.dealRound();
      return this.saveAndBroadcast();
    }

    if (action.type === "rematch") {
      if (player.token !== room.hostToken) this.fail("Only the room host can start a rematch.");
      if (room.phase !== "tournament-complete") this.fail("Finish the tournament before starting a rematch.");
      room.roundNo = 1; room.roundsTotal = room.players.length; room.roundWins = {}; room.tournamentWinners = []; room.roundScored = false; room.positionDeck = makePositionDeck(); room.positionDraws = {}; room.positionGroups = [];
      room.players.forEach(p => { room.positionDraws[p.token] = null; });
      room.positionPending = room.players.map(p=>p.token);
      room.winner = null; room.phase = "position-draw"; room.message = "New tournament: draw for starting position.";
      return this.saveAndBroadcast();
    }

    if (action.type === "confirmPureSet") {
      if (!room.started) this.fail("The game hasn't started.");
      if (player.pureSet.length) this.fail("Your pure set is already locked.");
      // Before a player's first pickup, an initial 13-card pure set may be
      // confirmed at any time. After their first pickup, confirmation is only
      // allowed on their turn after picking. Validate everything before mutation.
      if (player.hasEverPicked) {
        this.isTurn(player);
        if (!player.pickedThisTurn) this.fail("After your first pickup, confirm your pure set during your turn after picking.");
      }
      const ids = Array.isArray(action.ids) ? action.ids : [];
      if (ids.length !== 4 || new Set(ids).size !== 4) this.fail("Select exactly four different cards.");
      const cards = ids.map(id => player.hand.find(c => c.id === id)).filter(Boolean);
      if (cards.length !== 4 || !validatePure(cards)) this.fail("A pure set must be four cards of the same rank.");
      // Commit only after every validation above has passed.
      player.pureSet = cards;
      player.hand = player.hand.filter(c => !ids.includes(c.id));
      player.triplets = (player.triplets || []).filter(group => !group.some(id => ids.includes(id)));
      if (player.hasEverPicked) {
        player.pendingJokerUnlock = true;
        room.message = `${player.name} confirmed a pure set. Discard a card to unlock their joker.`;
      } else {
        this.revealCommonJoker(player);
        room.message = `${player.name} confirmed a pure set and unlocked their joker view.`;
      }
      return this.saveAndBroadcast();
    }

    if (action.type === "pick") {
      this.isTurn(player);
      if (player.pickedThisTurn) this.fail("You have already picked this turn.");
      let card;
      if (action.from === "discard") card = room.discards.pop();
      else card = this.drawCard();
      if (!card) this.fail("There are no cards available to pick.");
      player.hand.push(card);
      player.pickedThisTurn = true;
      player.pickedCardId = card.id;
      player.hasEverPicked = true;
      // Picking is private: the picked card is shown only in that player's hand UI.
      return this.saveAndBroadcast();
    }

    if (action.type === "addTriplet") {
      if (!room.started || room.winner) this.fail("The game isn't active.");
      const ids = Array.isArray(action.ids) ? action.ids : [];
      if (ids.length < 1 || new Set(ids).size !== ids.length) this.fail("Select one or more different cards to group.");
      if (ids.some(id => !player.hand.some(c => c.id === id))) this.fail("A selected card is not in your hand.");
      player.triplets = (player.triplets || []).filter(group => !group.some(id => ids.includes(id)));
      player.triplets.push(ids);
      // Card arrangement is private; do not announce grouping to opponents.
      return this.saveAndBroadcast();
    }

    if (action.type === "removeTriplet") {
      if (!room.started || room.winner) this.fail("The game isn't active.");
      const index = Number(action.index);
      if (!Number.isInteger(index) || index < 0 || index >= player.triplets.length) this.fail("Triplet not found.");
      player.triplets.splice(index, 1);
      // Card arrangement is private; do not announce grouping to opponents.
      return this.saveAndBroadcast();
    }

    if (action.type === "declare") {
      this.isTurn(player);
      if (!player.pickedThisTurn || !player.pickedCardId) this.fail("Pick a card before declaring.");
      if (!player.pureSet || player.pureSet.length !== 4) this.fail("Confirm your four-card pure set before declaring.");
      // A winning declaration lets the player choose ANY one of their ten
      // remaining cards as the final discard, including a card from the
      // original deal. The selected physical card is removed before validating
      // the other nine cards; the newly picked card is not automatically forced.
      const discardId = String(action.id || "");
      if (!discardId) this.fail("Select the extra card you want to discard before declaring.");
      const discardCard = player.hand.find(c => c.id === discardId);
      if (!discardCard) this.fail("Your selected declaration discard is not in your hand.");
      if (player.hand.length !== 10) this.fail("A declaration requires exactly ten cards after your pure set is locked.");
      const winningNine = player.hand.filter(c => c.id !== discardId);
      // The common joker is usable only after this player has unlocked it.
      // A player who has not seen it can still win with natural cards and printed jokers.
      const wildRank = player.jokerUnlocked && room.cardJoker ? room.cardJoker.rank : null;
      const valid = winningNine.length === 9 && allTripletsValid(winningNine, wildRank);

      if (valid) {
        player.hand = [];
        player.triplets = [];
        player.pickedThisTurn = false;
        player.pickedCardId = null;
        room.discards.push(discardCard);
        room.discardHistory ||= [];
        room.discardHistory.push(clone(discardCard));
        player.discardHistory ||= [];
        player.discardHistory.push(clone(discardCard));
        room.winner = player.token;
        this.recordRoundWinner(player.token);
        room.phase = "round-complete";
        room.message = `${player.name} declared a valid hand and wins Round ${room.roundNo}!`;
      } else {
        const name = player.name;
        const index = room.players.findIndex(p => p.token === player.token);
        // Keep the participant in the room roster for later rounds, but remove
        // every card from play and skip this player until the next round.
        player.hand = []; player.pureSet = []; player.triplets = [];
        player.pickedThisTurn = false; player.pickedCardId = null;
        player.pendingJokerUnlock = false; player.eliminated = true;
        const active = room.players.filter(p => !p.eliminated);
        if (active.length <= 1) {
          room.winner = active[0]?.token || null;
          this.recordRoundWinner(room.winner);
          room.phase = "round-complete";
          room.message = active[0]
            ? `${name} made a foul declaration and was eliminated. ${active[0].name} wins by default.`
            : `${name} was eliminated. No active players remain.`;
        } else {
          room.currentTurn = this.nextActiveIndex(index);
          room.phase = "playing";
          room.message = `${name} made a foul declaration and was eliminated for this round. ${room.players[room.currentTurn].name}'s turn.`;
        }
      }
      return this.saveAndBroadcast();
    }

    if (action.type === "discard") {
      this.isTurn(player);
      if (!player.pickedThisTurn) this.fail("Pick a card before discarding.");
      const card = player.hand.find(c => c.id === action.id);
      if (!card) this.fail("Select a card from your hand to discard.");
      const discardedPickedCard = action.id === player.pickedCardId;
      player.hand = player.hand.filter(c => c.id !== action.id);
      player.triplets = player.triplets.filter(group => !group.includes(action.id));
      room.discards.push(card);
      room.discardHistory ||= [];
      room.discardHistory.push(clone(card));
      player.discardHistory ||= [];
      player.discardHistory.push(clone(card));

      if (player.pendingJokerUnlock) {
        player.pendingJokerUnlock = false;
        this.revealCommonJoker(player);
      }

      player.pickedThisTurn = false;
      player.pickedCardId = null;

      room.currentTurn = this.nextActiveIndex(room.currentTurn);
      room.message = `${player.name} discarded. ${room.players[room.currentTurn].name}'s turn.`;
      return this.saveAndBroadcast();
    }

    this.fail("Unknown action.");
  }
}
