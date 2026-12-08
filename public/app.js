const $ = id => document.getElementById(id);
let socket = null, game = null, selected = new Set(), toastTimer = null;
let currentCode = null, currentToken = null;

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
$("pickStock").onclick = () => { selected.clear(); send("pick",{from:"stock"}); };
$("pickDiscard").onclick = () => { selected.clear(); send("pick",{from:"discard"}); };
$("confirm").onclick = () => {
  const ids = [...selected]; selected.clear(); send("confirmPureSet",{ids});
};
$("triplet").onclick = () => {
  const ids = [...selected]; selected.clear(); send("addTriplet",{ids});
};
$("discard").onclick = () => {
  if (selected.size !== 1) return notify("Select exactly one card to discard.");
  const id = [...selected][0]; selected.clear(); send("discard",{id});
};
$("copy").onclick = async () => {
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
function render() {
  if (!game) return;
  const me = game.you;
  $("lobby").classList.add("hidden");
  $("room").classList.toggle("hidden", game.started);
  $("game").classList.toggle("hidden", !game.started);

  $("roomMsg").textContent = game.message || "Waiting for friends…";
  $("players").innerHTML = "";
  game.players.forEach(p => {
    const item = document.createElement("div"); item.className = "player";
    item.textContent = `${p.name}${p.isHost?" · Host":""}`;
    const sub = document.createElement("small");
    sub.textContent = `${p.cardCount} cards · ${p.pureLocked?"Pure set confirmed":"Pure set not confirmed"} · ${p.online?"Online":"Disconnected"}`;
    item.appendChild(sub); $("players").appendChild(item);
  });
  $("start").classList.toggle("hidden", game.started || me.token !== game.hostToken);
  $("start").disabled = game.players.length < 3 || game.players.length > 5;

  if (!game.started) return;
  const myTurn = game.currentTurnToken === me.token;
  const winnerName = game.players.find(p => p.token === game.winner)?.name;
  $("turn").textContent = winnerName ? `${winnerName} wins!` : (myTurn ? "Your turn" : `${game.players.find(p=>p.token===game.currentTurnToken)?.name || "Player"}'s turn`);
  $("gameMsg").textContent = game.message || "";
  $("stock").textContent = `Draw pile: ${game.stockCount}`;
  $("discardTop").textContent = game.topDiscard ? `Top discard: ${game.topDiscard.rank}${game.topDiscard.suit}` : "Discard: empty";
  $("joker").textContent = me.jokerUnlocked && me.cardJoker ? `${me.cardJoker.rank}${me.cardJoker.suit} · WILD` : "LOCKED";
  $("joker").style.color = me.jokerUnlocked ? "#176b49" : "#89948d";
  $("count").textContent = `${me.hand.length + me.pureSet.length} cards`;

  $("opponents").innerHTML = "";
  game.players.filter(p=>p.token!==me.token).forEach(p=>{
    const el=document.createElement("div");el.className="opponent";
    el.textContent=p.name;
    const small=document.createElement("small");
    small.textContent=`${p.cardCount} cards · ${p.pureLocked?"Pure set confirmed":"Collecting cards"}`;
    el.appendChild(small);$("opponents").appendChild(el);
  });

  $("pure").innerHTML = "";
  if (me.pureSet.length) {
    const label=document.createElement("div");label.className="purelabel";label.textContent="🔒 CONFIRMED PURE SET";
    const row=document.createElement("div");row.className="cards";
    me.pureSet.forEach(c=>row.appendChild(cardElement(c,false,true)));
    $("pure").append(label,row);
  }

  $("hand").innerHTML = "";
  me.hand.forEach(c=>{
    $("hand").appendChild(cardElement(c,selected.has(c.id),false,()=>{
      if(selected.has(c.id)) selected.delete(c.id); else selected.add(c.id);
      render();
    }));
  });

  $("groups").innerHTML = "";
  me.triplets.forEach((group,index)=>{
    const box=document.createElement("div");box.className="group";
    const title=document.createElement("strong");title.textContent=`TRIPLET ${index+1}`;
    const cards=document.createElement("div");cards.className="cards";
    group.forEach(id=>{
      const card=me.hand.find(c=>c.id===id);
      if(card) cards.appendChild(cardElement(card,false,true));
    });
    const remove=document.createElement("button");remove.textContent="Remove triplet";
    remove.onclick=()=>send("removeTriplet",{index});
    box.append(title,cards,remove);$("groups").appendChild(box);
  });

  const pureCanConfirm = !me.pureSet.length && selected.size===4 &&
    (!me.hasEverPicked || (myTurn && me.pickedThisTurn));
  $("confirm").disabled = !pureCanConfirm || !!game.winner;
  $("confirm").textContent = me.pureSet.length ? "Pure set locked" : "Confirm selected 4 as pure set";
  $("triplet").disabled = selected.size!==3 || me.triplets.length>=3 || !!game.winner;
  $("discard").disabled = !myTurn || !me.pickedThisTurn || selected.size!==1 || !!game.winner;
  $("pickStock").disabled = !myTurn || me.pickedThisTurn || !!game.winner;
  $("pickDiscard").disabled = !myTurn || me.pickedThisTurn || !game.topDiscard || !!game.winner;
}
const initialRoom = new URLSearchParams(location.search).get("room");
if (initialRoom) {
  const code = initialRoom.toUpperCase();
  $("code").value = code;
  const savedName = localStorage.getItem(`friends-card-name-${code}`);
  if (savedName) $("name").value = savedName;
  try { connect(code, tokenFor(code)); } catch (e) { notify(e.message); }
}
