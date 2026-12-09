const $ = id => document.getElementById(id);
let socket = null, game = null, selected = new Set(), toastTimer = null;
let currentCode = null, currentToken = null;
let handOrder = [], draggingCardId = null;

function notify(message) {
  $("notice").textContent = message;
  $("notice").classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("notice").classList.add("hidden"), 3600);
}
function getName() { return $("name").value.trim() || "Player"; }
function tokenFor(code) {
  const key = `friends-card-token-${code}`;
  let token = localStorage.getItem(key);
  if (!token) {
    token = crypto.randomUUID() + crypto.randomUUID();
    localStorage.setItem(key, token);
  }
  return token;
}
async function createRoom() {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const response = await fetch("/api/create", {
    method: "POST", headers: {"content-type":"application/json"},
    body: JSON.stringify({token})
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Couldn't create room.");
  localStorage.setItem(`friends-card-token-${data.code}`, token);
  connect(data.code, token);
}
function joinRoom(code) {
  code = String(code || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error("Enter the 6-character room code.");
  connect(code, tokenFor(code));
}
function connect(code, token) {
  if (socket) socket.close();
  currentCode = code; currentToken = token;
  localStorage.setItem(`friends-card-name-${code}`, getName());
  const url = new URL(`/room/${code}`, location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("name", getName());
  url.searchParams.set("token", token);
  socket = new WebSocket(url);
  socket.onopen = () => {
    $("lobby").classList.add("hidden");
    $("room").classList.remove("hidden");
    $("roomCode").textContent = code;
    history.replaceState({}, "", `?room=${code}`);
  };
  socket.onmessage = event => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.type === "state") { game = data; render(); }
    if (data.type === "notice") notify(data.message);
    if (data.type === "error") notify(data.message);
  };
  socket.onerror = () => notify("Connection issue. Check your internet and try again.");
  socket.onclose = () => {
    if (game && !game.winner) notify("Disconnected. Refresh this page to reconnect to your saved game.");
  };
}
function send(type, payload={}) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return notify("Not connected. Refresh to reconnect.");
  socket.send(JSON.stringify({type, ...payload}));
}
$("create").onclick = async () => {
  try { await createRoom(); } catch (e) { notify(e.message); }
};
$("join").onclick = () => {
  try { joinRoom($("code").value); } catch (e) { notify(e.message); }
};
$("start").onclick = () => send("start");
$("drawPosition").onclick = () => send("drawPosition");
$("nextRound").onclick = () => send("nextRound");
$("rematch").onclick = () => send("rematch");
$("pickStock").onclick = () => { selected.clear(); send("pick",{from:"stock"}); };
$("pickDiscard").onclick = () => { selected.clear(); send("pick",{from:"discard"}); };
$("confirm").onclick = () => {
  const ids = [...selected]; selected.clear(); send("confirmPureSet",{ids});
};
$("triplet").onclick = () => {
  const ids = [...selected];
  if (game) { const rest = orderedHand(game.you.hand).filter(c => !selected.has(c.id)); handOrder = [...rest.map(c=>c.id), ...ids]; }
  selected.clear(); send("addTriplet",{ids});
};
$("declareHand").onclick = () => {
  if (selected.size !== 1) return notify("Select the extra card you want to discard, then press Declare.");
  const id = [...selected][0];
  send("declare", {id});
};
$("discard").onclick = () => {
  if (selected.size !== 1) return notify("Select exactly one card to discard.");
  const id = [...selected][0]; selected.clear(); send("discard",{id});
};
$("copyInvite").onclick = async () => {
  try {
    await navigator.clipboard.writeText(`${location.origin}/?room=${game.code}`);
    notify("Invite link copied. Send it to your friends.");
  } catch { notify(`Room code: ${game.code}`); }
};

function cardElement(card, chosen=false, locked=false, onClick=null) {
  const el = document.createElement("button");
  el.type = "button";
  const red = ["♥","♦"].includes(card.suit);
  el.className = `card ${red?"red":"black"}${chosen?" selected":""}${locked?" locked":""}${card.joker?" joker":""}`;
  const rank = document.createElement("span"); rank.className = "rank";
  rank.textContent = card.joker ? "JOKER" : card.rank;
  const suit = document.createElement("span"); suit.className = "suit";
  suit.textContent = card.joker ? "★" : card.suit;
  el.append(rank,suit);
  if (onClick) el.onclick = onClick;
  return el;
}
function rankValue(card) { return ({A:1,J:11,Q:12,K:13}[card.rank] || Number(card.rank) || 0); }
function orderedHand(hand) {
  const ids = new Set(hand.map(c => c.id));
  handOrder = handOrder.filter(id => ids.has(id));
  hand.forEach(c => { if (!handOrder.includes(c.id)) handOrder.push(c.id); });
  return [...hand].sort((a,b) => handOrder.indexOf(a.id) - handOrder.indexOf(b.id));
}
function moveSelected(delta) {
  if (selected.size !== 1 || !game) return notify("Select one card to move.");
  const id = [...selected][0], hand = orderedHand(game.you.hand), i = hand.findIndex(c => c.id === id), j = Math.max(0, Math.min(hand.length-1, i+delta));
  if (i < 0 || i === j) return;
  [hand[i],hand[j]] = [hand[j],hand[i]]; handOrder = hand.map(c=>c.id); render();
}
$("moveLeft").onclick = () => moveSelected(-1);
$("moveRight").onclick = () => moveSelected(1);
function sortByRank() { if (!game) return; handOrder = [...game.you.hand].sort((a,b)=>rankValue(a)-rankValue(b) || String(a.suit).localeCompare(String(b.suit))).map(c=>c.id); selected.clear(); render(); }
$("sortRankBottom").onclick = sortByRank;
function render() {
  if (!game) return;
  const me = game.you;
  $("lobby").classList.add("hidden");
  $("room").classList.toggle("hidden", game.started);
  $("game").classList.toggle("hidden", !game.started);
  document.body.classList.toggle("playing", game.started);

  $("roomMsg").textContent = game.message || "Waiting for friends…";
  $("players").innerHTML = "";
  game.players.forEach(p => {
    const item = document.createElement("div"); item.className = "player";
    item.textContent = `${p.name}${p.isHost?" · Host":""}`;
    const sub = document.createElement("small");
    sub.textContent = `${p.cardCount} cards · ${p.pureLocked?"Pure set confirmed":"Pure set not confirmed"} · ${p.online?"Online":"Disconnected"}`;
    item.appendChild(sub);
    if (me.token === game.hostToken && p.token !== me.token) {
      const kick = document.createElement("button");
      kick.className = "kick-button";
      kick.textContent = "Kick";
      kick.title = `Remove ${p.name} from this room`;
      kick.onclick = () => {
        if (confirm(`Remove ${p.name} from this room?`)) send("kick", {token:p.token});
      };
      item.appendChild(kick);
    }
    $("players").appendChild(item);
  });
  $("start").classList.toggle("hidden", game.started || me.token !== game.hostToken);
  $("start").disabled = game.players.length < 2 || game.players.length > 5;

  if (!game.started) return;
  const myTurn = game.currentTurnToken === me.token;
  const winnerName = game.players.find(p => p.token === game.winner)?.name;
  const phase = game.phase || "playing";
  $("game").classList.toggle("position-phase", phase === "position-draw" || phase === "position-tiebreak");
  $("game").classList.toggle("winner-phase", phase === "round-complete" || phase === "tournament-complete");
  $("turn").textContent = winnerName ? `${winnerName} wins!` : (phase === "position-draw" || phase === "position-tiebreak" ? "Draw for position" : `Round ${game.roundNo || 1} · ${myTurn ? "Your turn" : `${game.players.find(p=>p.token===game.currentTurnToken)?.name || "Player"}'s turn`}`);
  const positionPanel = $("positionPanel");
  const positioning = phase === "position-draw" || phase === "position-tiebreak";
  positionPanel.classList.toggle("hidden", !positioning);
  $("drawPosition").disabled = !positioning || !!game.positionDraws?.find(x=>x.token===me.token)?.card;
  $("drawPosition").textContent = game.positionDraws?.find(x=>x.token===me.token)?.card ? "Card drawn — waiting" : "Draw my position card";
  $("positionMessage").textContent = game.message || "Draw for starting position.";
  $("positionDraws").innerHTML = "";
  (game.positionDraws || []).forEach(entry => {
    const item = document.createElement("div"); item.className = "position-player";
    item.textContent = `${entry.name}: ${entry.card ? `${entry.card.rank}${entry.card.suit}` : "Waiting to draw"}`;
    $("positionDraws").appendChild(item);
  });
  const winnerBanner = $("winnerBanner");
  winnerBanner.classList.toggle("hidden", phase !== "round-complete" && phase !== "tournament-complete");
  if (phase === "round-complete" || phase === "tournament-complete") {
    if (phase === "tournament-complete") {
      const champs = (game.tournamentWinners || []).map(token=>game.players.find(p=>p.token===token)?.name).filter(Boolean);
      winnerBanner.textContent = `🏆 Tournament complete · ${champs.join(" & ") || "Results recorded"}`;
    } else winnerBanner.textContent = `🏆 ${winnerName || "Round complete"} ${winnerName ? "wins" : ""} · Round ${game.roundNo} of ${game.roundsTotal}`;
  }
  const roundControls = $("roundControls");
  roundControls.classList.toggle("hidden", phase !== "round-complete" && phase !== "tournament-complete");
  const isHost = me.token === game.hostToken;
  $("nextRound").classList.toggle("hidden", phase !== "round-complete" || !isHost);
  $("nextRound").textContent = game.roundNo >= game.roundsTotal ? "Finish tournament" : `Start round ${(game.roundNo || 1)+1}`;
  $("rematch").classList.toggle("hidden", phase !== "tournament-complete" || !isHost);
  $("gameMsg").textContent = me.eliminated ? "You are eliminated for this round. Your cards are removed; you can return next round." : (game.message || "");
  $("stock").textContent = `Draw pile: ${game.stockCount}`;
  $("discardTop").textContent = game.topDiscard ? `Top: ${game.topDiscard.rank}${game.topDiscard.suit}` : "Discard pile empty";
  if ($("tableRoomCode")) $("tableRoomCode").textContent = game.code || currentCode || "------";
  const discardCards = game.discardPile || (game.topDiscard ? [game.topDiscard] : []);
  $("discardStack").innerHTML = "";
  discardCards.slice(-5).forEach((card,i) => { const el=cardElement(card,false,true); el.classList.add("discard-mini"); el.style.setProperty("--stack-index",i); $("discardStack").appendChild(el); });
  if (!discardCards.length) $("discardStack").innerHTML = '<span class="empty-pile">No discards yet</span>';
  $("discardHistory").innerHTML = "";
  const historyCards = game.discardHistory || discardCards;
  historyCards.forEach(card => { const el=cardElement(card,false,true); el.classList.add("history-card"); $("discardHistory").appendChild(el); });
  if (!historyCards.length) $("discardHistory").innerHTML = '<span class="history-empty">Discarded cards appear here throughout the hand.</span>';
  $("discardHistory").scrollLeft = $("discardHistory").scrollWidth;
  // Compact player-specific discard tabs stay inside the table.
  let tabs = $("playerDiscardTabs");
  if (tabs) {
    tabs.innerHTML = "";
    (game.playerDiscardHistories || []).forEach((entry, index) => {
      const tab = document.createElement("button");
      tab.className = "discard-player-tab";
      tab.textContent = `${entry.name} · ${(entry.cards||[]).length}`;
      tab.onclick = () => {
        const panel = $("playerDiscardCards");
        panel.innerHTML = "";
        (entry.cards||[]).forEach(card => {
          const el = cardElement(card,false,true);
          el.classList.add("history-card");
          panel.appendChild(el);
        });
        panel.classList.toggle("hidden", !(entry.cards||[]).length);
        tab.parentElement.querySelectorAll("button").forEach(b=>b.classList.remove("active"));
        tab.classList.add("active");
      };
      tabs.appendChild(tab);
    });
  }
  $("joker").textContent = me.jokerUnlocked && me.cardJoker ? `${me.cardJoker.rank}${me.cardJoker.suit} · WILD` : "LOCKED";
  $("joker").style.color = me.jokerUnlocked ? "#176b49" : "#89948d";
  $("count").textContent = `${me.hand.length + me.pureSet.length} cards`;
  const pickedLabel = $("pickedCardLabel");
  if (pickedLabel) {
    const picked = me.pickedCardId && me.hand.find(c=>c.id===me.pickedCardId);
    pickedLabel.textContent = picked ? `JUST PICKED: ${picked.rank}${picked.suit}` : "No new card picked";
    pickedLabel.classList.toggle("has-picked", !!picked);
  }

  $("opponents").innerHTML = "";
  game.players.filter(p=>p.token!==me.token).forEach(p=>{
    const el=document.createElement("div");el.className="opponent";
    el.textContent=p.name;
    const small=document.createElement("small");
    small.textContent=p.eliminated ? "Eliminated for this round · returns next round" : `${p.cardCount} cards · ${p.pureLocked?"Pure set confirmed":"Collecting cards"}`;
    el.appendChild(small);
    if (me.token === game.hostToken) {
      const kick = document.createElement("button");
      kick.className = "kick-button";
      kick.textContent = "Kick";
      kick.onclick = () => {
        if (confirm(`Remove ${p.name} from this room?`)) send("kick", {token:p.token});
      };
      el.appendChild(kick);
    }
    $("opponents").appendChild(el);
  });

  // Locked pure-set cards remain in the same horizontal hand row.
  $("pure").innerHTML = "";

  $("hand").innerHTML = "";
  const baseOrder = orderedHand(me.hand);
  const groups = me.triplets || [];
  const groupedIds = groups.flat();
  const groupStarts = new Set(groups.map(g=>g[0]));
  const displayHand = [...(me.pureSet || []).map(c=>({...c, __locked:true})),
    ...baseOrder.filter(c => !groupedIds.includes(c.id)),
    ...groups.flatMap(g=>g.map(id=>me.hand.find(c=>c.id===id)).filter(Boolean))];
  if (me.pureSet?.length) $("hand").classList.add("has-locked-pure");
  else $("hand").classList.remove("has-locked-pure");
  displayHand.forEach(c=>{
    const handCard = cardElement(c,selected.has(c.id),!!c.__locked,c.__locked ? null : ()=>{
      if(selected.has(c.id)) selected.delete(c.id); else selected.add(c.id);
      render();
    });
    if (groupedIds.includes(c.id)) handCard.classList.add("grouped-card");
    if (groupStarts.has(c.id)) handCard.classList.add("group-start");
    handCard.draggable = !c.__locked;
    handCard.dataset.cardId = c.id;
    if (c.__locked) {
      handCard.title = "Confirmed pure set — locked";
      handCard.classList.add("pure-locked-card");
      $("hand").appendChild(handCard);
      return;
    }
    handCard.addEventListener("dragstart", e => { draggingCardId = c.id; handCard.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.id); });
    handCard.addEventListener("dragend", () => { draggingCardId = null; handCard.classList.remove("dragging"); document.querySelectorAll(".drop-target").forEach(x=>x.classList.remove("drop-target")); });
    handCard.addEventListener("dragover", e => { if (draggingCardId && draggingCardId !== c.id) { e.preventDefault(); handCard.classList.add("drop-target"); } });
    handCard.addEventListener("dragleave", () => handCard.classList.remove("drop-target"));
    handCard.addEventListener("drop", e => { e.preventDefault(); const from=e.dataTransfer.getData("text/plain") || draggingCardId; const order=orderedHand(me.hand); const a=order.findIndex(x=>x.id===from), b=order.findIndex(x=>x.id===c.id); if(a>=0&&b>=0){const [moved]=order.splice(a,1);order.splice(b,0,moved);handOrder=order.map(x=>x.id);render();} });
    $("hand").appendChild(handCard);
  });

  // Triplets are displayed together in the hand row; no duplicate group panel.

  const pureCanConfirm = !me.pureSet.length && selected.size===4 &&
    (!me.hasEverPicked || (myTurn && me.pickedThisTurn));
  $("confirm").disabled = !pureCanConfirm || !!game.winner || phase !== "playing";
  $("confirm").textContent = me.pureSet.length ? "Pure set locked" : "Confirm pure set";
  $("triplet").disabled = selected.size<1 || !!game.winner || phase !== "playing";
  $("triplet").textContent = "Group";
  $("sortRankBottom").disabled = !me.hand.length;
  $("discard").disabled = !myTurn || !me.pickedThisTurn || selected.size!==1 || !!game.winner || phase !== "playing";
  $("declareHand").disabled = !myTurn || !me.pickedThisTurn || me.pureSet.length!==4 || selected.size!==1 || !!game.winner || phase !== "playing";
  $("pickStock").disabled = !myTurn || me.pickedThisTurn || !!game.winner || phase !== "playing";
  $("pickDiscard").disabled = !myTurn || me.pickedThisTurn || !game.topDiscard || !!game.winner || phase !== "playing";
}
const initialRoom = new URLSearchParams(location.search).get("room");
if (initialRoom) {
  const code = initialRoom.toUpperCase();
  $("code").value = code;
  const savedName = localStorage.getItem(`friends-card-name-${code}`);
  if (savedName) $("name").value = savedName;
  try { connect(code, tokenFor(code)); } catch (e) { notify(e.message); }
}
