const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
function makeDeck(playerCount) {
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
function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}
function validatePure(cards) {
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
function allTripletsValid(player, wildRank) {
  if (!player.pureSet?.length || player.triplets?.length !== 3) return false;
  const groups = player.triplets;
  const ids = groups.flat();
  if (ids.length !== 9 || new Set(ids).size !== 9) return false;
  if (player.hand.length !== 9) return false;
  if (new Set(player.hand.map(c => c.id)).size !== 9) return false;
  if (!player.hand.every(c => ids.includes(c.id))) return false;
  return groups.every(group => validTriplet(findCards(player, group), wildRank));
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
        message: "Room created. Waiting for friends to join."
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

      let player = this.room.players.find(p => p.token === token);
      if (!player) {
        if (this.room.started) return json({ error: "This game has already started. Rejoin using the same browser session." }, 403);
        if (this.room.players.length >= 5) return json({ error: "This room is full." }, 403);
        player = {
          token, name, hand: [], pureSet: [], triplets: [], discardHistory: [],
          jokerUnlocked: false, pickedThisTurn: false, pickedCardId: null,
          hasEverPicked: false, pendingJokerUnlock: false,
          isHost: token === this.room.hostToken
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
        token: p.token, name: p.name, isHost: p.isHost,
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
      message: room.message,
      you: {
        token: player.token, name: player.name,
        hand: clone(player.hand), pureSet: clone(player.pureSet),
        triplets: clone(player.triplets),
        jokerUnlocked: player.jokerUnlocked,
        cardJoker: player.jokerUnlocked ? clone(room.cardJoker) : null,
        pickedThisTurn: player.pickedThisTurn,
        hasEverPicked: player.hasEverPicked,
        pendingJokerUnlock: player.pendingJokerUnlock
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

  isTurn(player) {
    if (this.room.winner) this.fail("This game has already ended.");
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

  async handle(player, action, ws) {
    if (!action || typeof action.type !== "string") this.fail("Unknown action.");
    const room = this.room;

    if (action.type === "kick") {
      if (player.token !== room.hostToken) this.fail("Only the room host can remove players.");
      const targetToken = String(action.token || "");
      if (!targetToken || targetToken === room.hostToken) this.fail("The host cannot be removed.");
      const targetIndex = room.players.findIndex(p => p.token === targetToken);
      if (targetIndex < 0) this.fail("That player is no longer in the room.");
      const target = room.players[targetIndex];
      room.players.splice(targetIndex, 1);
      room.kickedTokens ||= [];
      room.kickedTokens.push(targetToken);
      if (room.started) {
        if (targetIndex < room.currentTurn) room.currentTurn--;
        else if (targetIndex === room.currentTurn && room.players.length) room.currentTurn %= room.players.length;
        if (!room.players.length) room.currentTurn = 0;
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
      if (room.started) this.fail("The game has already started.");
      if (![2,3,4,5].includes(room.players.length)) this.fail("This version supports 2, 3, 4 or 5 players.");
      const deck = makeDeck(room.players.length);
      for (const p of room.players) {
        p.hand = deck.splice(0, 13);
        p.pureSet = [];
        p.triplets = [];
        p.discardHistory = [];
        p.jokerUnlocked = false;
        p.pickedThisTurn = false;
        p.pickedCardId = null;
        p.hasEverPicked = false;
        p.pendingJokerUnlock = false;
      }
      room.stock = deck;
      room.discards = [];
      room.cardJoker = null;
      room.winner = null;
      room.started = true;
      room.currentTurn = 0;
      room.message = "Cards shuffled and dealt. " + room.players[0].name + " starts.";
      return this.saveAndBroadcast();
    }

    if (action.type === "confirmPureSet") {
      if (!room.started) this.fail("The game hasn't started.");
      if (player.pureSet.length) this.fail("Your pure set is already locked.");
      if (player.hasEverPicked) this.isTurn(player);
      const ids = Array.isArray(action.ids) ? action.ids : [];
      if (ids.length !== 4 || new Set(ids).size !== 4) this.fail("Select exactly four different cards.");
      const cards = ids.map(id => player.hand.find(c => c.id === id)).filter(Boolean);
      if (cards.length !== 4 || !validatePure(cards)) this.fail("A pure set must be four cards of the same rank.");
      player.pureSet = cards;
      player.hand = player.hand.filter(c => !ids.includes(c.id));
      player.triplets = player.triplets.filter(group => !group.some(id => ids.includes(id)));
      if (player.hasEverPicked) {
        if (!player.pickedThisTurn) this.fail("After your first pickup, confirm your pure set during your turn after picking.");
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
      room.message = `${player.name} picked a card.`;
      return this.saveAndBroadcast();
    }

    if (action.type === "addTriplet") {
      if (!room.started || room.winner) this.fail("The game isn't active.");
      const ids = Array.isArray(action.ids) ? action.ids : [];
      if (ids.length < 1 || new Set(ids).size !== ids.length) this.fail("Select one or more different cards to group.");
      if (ids.some(id => !player.hand.some(c => c.id === id))) this.fail("A selected card is not in your hand.");
      player.triplets = (player.triplets || []).filter(group => !group.some(id => ids.includes(id)));
      player.triplets.push(ids);
      room.message = `${player.name} grouped ${ids.length} card${ids.length===1?"":"s"}.`;
      return this.saveAndBroadcast();
    }

    if (action.type === "removeTriplet") {
      if (!room.started || room.winner) this.fail("The game isn't active.");
      const index = Number(action.index);
      if (!Number.isInteger(index) || index < 0 || index >= player.triplets.length) this.fail("Triplet not found.");
      player.triplets.splice(index, 1);
      room.message = `${player.name} changed a triplet arrangement.`;
      return this.saveAndBroadcast();
    }

    if (action.type === "declare") {
      this.isTurn(player);
      if (!player.pickedThisTurn || !player.pickedCardId) this.fail("Pick a card before declaring.");
      if (!player.jokerUnlocked || !player.pureSet || player.pureSet.length !== 4) this.fail("Confirm your pure set and unlock your joker before declaring.");
      const pickedId = player.pickedCardId;
      const remaining = player.hand.filter(c => c.id !== pickedId);
      const originalHand = player.hand;
      player.hand = remaining;
      const valid = allTripletsValid(player, room.cardJoker?.rank);
      player.hand = originalHand;
      if (valid) {
        const picked = player.hand.find(c => c.id === pickedId);
        player.hand = player.hand.filter(c => c.id !== pickedId);
        room.discards.push(picked);
        room.discardHistory ||= [];
        room.discardHistory.push(clone(picked));
        player.discardHistory ||= [];
        player.discardHistory.push(clone(picked));
        player.pickedThisTurn = false;
        player.pickedCardId = null;
        room.winner = player.token;
        room.message = `${player.name} declared a valid hand and wins!`;
      } else {
        const name = player.name;
        const index = room.players.findIndex(p => p.token === player.token);
        room.players.splice(index, 1); // eliminated player's cards are permanently removed
        if (room.players.length <= 1) {
          room.winner = room.players[0]?.token || null;
          room.message = room.players[0] ? `${name} made a foul declaration and was eliminated. ${room.players[0].name} wins by default.` : `${name} was eliminated.`;
        } else {
          room.currentTurn = index % room.players.length;
          room.message = `${name} made a foul declaration and was eliminated. ${room.players[room.currentTurn].name}'s turn.`;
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

      room.currentTurn = (room.currentTurn + 1) % room.players.length;
      room.message = `${player.name} discarded. ${room.players[room.currentTurn].name}'s turn.`;
      return this.saveAndBroadcast();
    }

    this.fail("Unknown action.");
  }
}
