export function gamePage({ dname, snum }, origin, cdn, lobbyOnly = false) {
  const vars = JSON.stringify({ dname, snum, net: "M", cdnversion: "v26", jotscaleroot: origin + "/" })
    .replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wild Ones · Flash Arcade</title>
<style>
body{margin:0;background:#111728;color:white;font:16px system-ui;display:grid;grid-template-rows:auto 1fr;height:100dvh}
header{padding:.6rem 1rem;display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
button,select{font:inherit;padding:.25rem .6rem}main{min-height:0}main>*{width:100%;height:100%}
</style>
<header><strong id="name"></strong><select id="friends" aria-label="Friends"></select>
<button id="invite">Invite to room</button><output id="status"></output></header>
<main>${lobbyOnly ? "Local lobby check only. Supply FA_WILD_ONES_ASSETS for Ruffle gameplay." : ""}</main>
<script>
(function(){
  if (window.parent === window) return;
  var m = location.hostname.match(/^[^.]+\\.play\\.(.+)$/);
  if (!m) return;
  var hub = location.protocol + "//" + m[1] + (location.port ? ":" + location.port : "");
  var sent = false;
  window.__faNotifyReady = function() {
    if (sent) return;
    sent = true;
    try { window.parent.postMessage({ type: "fa:ready", slug: "wild-ones" }, hub); } catch (e) {}
  };
})();
const parameters = ${vars};
document.querySelector("#name").textContent = parameters.dname;
const proxyUrl = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/socket";
// v26 can include the HTTP port in its legacy socket hostname.
const socketProxy = [...new Set(["localhost",location.hostname,location.host])].flatMap(host =>
  [80,8000,443].map(port => ({host,port,proxyUrl})));
const constrained = navigator.hardwareConcurrency <= 4 || navigator.deviceMemory <= 4;
window.RufflePlayer = {config:{socketProxy, autoplay:"on", splashScreen:false, unmuteOverlay:"hidden", scale:"showAll", frameRate:24,
  quality:constrained ? "low" : "medium", logLevel:"error",
  publicPath:${JSON.stringify(cdn + "/ruffle/")}}};
const friends = document.querySelector("#friends");
const statusText = document.querySelector("#status");
let lastRoster;
async function roster(){
  const res = await fetch("/api/friends");
  if (!res.ok) return;
  const body = await res.text();
  if (body === lastRoster) return;
  const list = JSON.parse(body);
  lastRoster = body;
  const selected = friends.value;
  friends.replaceChildren(...list.map(f => new Option(f.dname + (f.room ? " · Join " + f.room : ""),f.playerId)));
  if (!list.length) friends.add(new Option("No Friends in this Title",""));
  if (list.some(f => f.playerId === selected)) friends.value = selected;
  document.querySelector("#invite").disabled = !list.length;
}
document.querySelector("#invite").onclick = async () => {
  const res = await fetch("/api/invites", {method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({recipient:friends.value})});
  statusText.textContent = res.ok ? "Invitation sent" : "Create a private room first";
};
roster();
setInterval(() => { if (!document.hidden) roster(); },30000);
</script>
${lobbyOnly ? lobbyCheck : `<script src="${cdn}/ruffle/ruffle.js"></script>
<script>
async function play(){
  const player = window.RufflePlayer.newest().createPlayer();
  document.querySelector("main").append(player);
  await player.load({url:"/gamewo-v26.swf",parameters});
  window.__faNotifyReady && window.__faNotifyReady();
}
play().catch(() => {statusText.textContent="Unable to load Wild Ones. Reload to retry."; window.__faNotifyReady && window.__faNotifyReady();});
</script>`}</html>`;
}

// Exercise the real lobby login when local client assets are unavailable.
const lobbyCheck = String.raw`
<script>
window.__faNotifyReady && window.__faNotifyReady();
friends.hidden = true;
document.querySelector("#invite").hidden = true;
const socket = new WebSocket(proxyUrl);
socket.binaryType = "arraybuffer";
socket.onopen = () => {
  const encode = s => new TextEncoder().encode(s);
  const login = JSON.stringify({command:"logIn", dname:parameters.dname, snum:parameters.snum});
  socket.send(encode("POST /fa/lobby HTTP/1.1\r\n\r\n" + String(encode(login).length).padStart(6,"0") + login));
};
let bytes = new Uint8Array();
socket.onmessage = event => {
  const combined = new Uint8Array(bytes.length + event.data.byteLength);
  combined.set(bytes);
  combined.set(new Uint8Array(event.data), bytes.length);
  bytes = combined;
  const header = new TextDecoder().decode(bytes.subarray(0,256));
  const start = header.indexOf("\r\n\r\n") + 4;
  if (start < 4 || bytes.length < start + 6) return;
  const end = start + 6 + Number(header.slice(start, start+6));
  if (bytes.length < end) return;
  const player = JSON.parse(new TextDecoder().decode(bytes.subarray(start+6,end)));
  statusText.textContent = "Lobby connected · Gold " + player.gold + " · Treats " + player.treats;
  socket.onmessage = null;
};
socket.onclose = () => { statusText.textContent = "Lobby disconnected"; };
</script>`;
