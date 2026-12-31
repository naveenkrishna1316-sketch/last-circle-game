
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const rooms = new Map();

const CONFIG = {
  maxPlayers: 12,
  world: 220,
  health: 100,
  damage: 25,
  zoneStart: 95,
  zoneMin: 12,
  zoneShrink: 0.12,
  bulletRange: 45
};

// ==========================================
// MULTIPLAYER SERVER
// ==========================================

function createRoom(code, host) {
  return {
    code,
    host,
    players: {},
    started: false,
    zone: CONFIG.zoneStart,
    winner: null
  };
}

function createPlayer(id, name) {
  return {
    id,
    name: String(name || "Player").slice(0, 18),
    x: Math.random() * 30 - 15,
    z: Math.random() * 30 - 15,
    rotation: 0,
    health: 100,
    kills: 0,
    alive: true,
    color: [
      "#ff5252", "#42a5f5", "#ffca28",
      "#ab47bc", "#26a69a", "#ec407a",
      "#ffffff", "#ff9800", "#8bc34a"
    ][Math.floor(Math.random() * 9)]
  };
}

function alivePlayers(room) {
  return Object.values(room.players).filter(p => p.alive);
}

function sendState(room) {
  io.to(room.code).emit("state", {
    players: room.players,
    zone: room.zone,
    started: room.started,
    winner: room.winner
  });
}

function checkWinner(room) {
  const alive = alivePlayers(room);

  if (room.started && alive.length <= 1) {
    room.started = false;
    room.winner = alive.length ? alive[0].name : "Nobody";

    io.to(room.code).emit("gameOver", {
      winner: room.winner
    });

    sendState(room);
  }
}

io.on("connection", socket => {

  console.log("Connected:", socket.id);

  socket.on("createRoom", name => {

    let code;

    do {
      code = Math.random()
        .toString(36)
        .substring(2, 7)
        .toUpperCase();
    } while (rooms.has(code));

    const room = createRoom(code, socket.id);

    room.players[socket.id] =
      createPlayer(socket.id, name);

    rooms.set(code, room);

    socket.join(code);
    socket.roomCode = code;

    socket.emit("roomJoined", {
      code,
      id: socket.id,
      host: true
    });

    sendState(room);
  });

  socket.on("joinRoom", data => {

    const code = String(data.code || "").toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      socket.emit("errorMsg", "Room not found!");
      return;
    }

    if (room.started) {
      socket.emit("errorMsg", "Game already started!");
      return;
    }

    if (Object.keys(room.players).length >= CONFIG.maxPlayers) {
      socket.emit("errorMsg", "Room is full!");
      return;
    }

    room.players[socket.id] =
      createPlayer(socket.id, data.name);

    socket.join(code);
    socket.roomCode = code;

    socket.emit("roomJoined", {
      code,
      id: socket.id,
      host: false
    });

    sendState(room);
  });

  socket.on("startGame", () => {

    const room = rooms.get(socket.roomCode);

    if (!room || room.host !== socket.id) return;

    if (Object.keys(room.players).length < 2) {
      socket.emit("errorMsg", "Invite at least one friend!");
      return;
    }

    room.started = true;
    room.zone = CONFIG.zoneStart;
    room.winner = null;

    Object.values(room.players).forEach(p => {
      p.health = 100;
      p.alive = true;
      p.kills = 0;
    });

    io.to(room.code).emit("gameStarted");

    sendState(room);
  });

  socket.on("move", data => {

    const room = rooms.get(socket.roomCode);

    if (!room || !room.started) return;

    const p = room.players[socket.id];

    if (!p || !p.alive) return;

    const x = Number(data.x);
    const z = Number(data.z);
    const rotation = Number(data.rotation);

    if (![x, z, rotation].every(Number.isFinite)) return;

    p.x = Math.max(
      -CONFIG.world / 2,
      Math.min(CONFIG.world / 2, x)
    );

    p.z = Math.max(
      -CONFIG.world / 2,
      Math.min(CONFIG.world / 2, z)
    );

    p.rotation = rotation;

    socket.to(room.code).emit("playerMoved", {
      id: socket.id,
      x: p.x,
      z: p.z,
      rotation: p.rotation
    });
  });

  socket.on("shoot", direction => {

    const room = rooms.get(socket.roomCode);

    if (!room || !room.started) return;

    const shooter = room.players[socket.id];

    if (!shooter || !shooter.alive) return;

    const dx = Number(direction.x);
    const dz = Number(direction.z);

    if (![dx, dz].every(Number.isFinite)) return;

    const length = Math.hypot(dx, dz);

    if (length < 0.5 || length > 1.5) return;

    let target = null;
    let closestDistance = CONFIG.bulletRange;

    for (const p of alivePlayers(room)) {

      if (p.id === shooter.id) continue;

      const tx = p.x - shooter.x;
      const tz = p.z - shooter.z;

      const distance = Math.hypot(tx, tz);

      if (distance > closestDistance) continue;

      const dot =
        (tx * dx + tz * dz) / (distance * length);

      if (dot > 0.96) {
        target = p;
        closestDistance = distance;
      }
    }

    if (!target) return;

    target.health -= CONFIG.damage;

    io.to(room.code).emit("hit", {
      shooter: shooter.name,
      target: target.name,
      health: target.health
    });

    if (target.health <= 0) {

      target.health = 0;
      target.alive = false;

      shooter.kills++;

      io.to(room.code).emit("eliminated", {
        name: target.name,
        killer: shooter.name
      });
    }

    sendState(room);
    checkWinner(room);
  });

  socket.on("chat", message => {

    const room = rooms.get(socket.roomCode);

    if (!room) return;

    const player = room.players[socket.id];

    if (!player) return;

    io.to(room.code).emit("chat", {
      name: player.name,
      message: String(message).slice(0, 180)
    });
  });

  socket.on("disconnect", () => {

    const room = rooms.get(socket.roomCode);

    if (!room) return;

    delete room.players[socket.id];

    if (room.host === socket.id) {
      room.host = Object.keys(room.players)[0] || null;
    }

    if (!Object.keys(room.players).length) {
      rooms.delete(room.code);
    } else {
      sendState(room);
      checkWinner(room);
    }

  });

});

// ==========================================
// SHRINKING SURVIVAL ZONE
// ==========================================

setInterval(() => {

  for (const room of rooms.values()) {

    if (!room.started) continue;

    room.zone = Math.max(
      CONFIG.zoneMin,
      room.zone - CONFIG.zoneShrink
    );

    for (const p of alivePlayers(room)) {

      const distance = Math.hypot(p.x, p.z);

      if (distance > room.zone) {

        p.health -= 5;

        if (p.health <= 0) {

          p.health = 0;
          p.alive = false;

          io.to(room.code).emit("eliminated", {
            name: p.name,
            killer: "Survival Zone"
          });
        }
      }
    }

    sendState(room);
    checkWinner(room);
  }

}, 1000);

// ==========================================
// GAME CLIENT
// ==========================================

app.get("/", (req, res) => {

res.send(`<!DOCTYPE html>
<html lang="en">
<head>

<meta charset="UTF-8">

<meta name="viewport"
content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">

<title>LAST CIRCLE - Battle Royale</title>

<script src="/socket.io/socket.io.js"></script>

<script type="importmap">
{
 "imports": {
  "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js"
 }
}
</script>

<style>

* {
 box-sizing:border-box;
 margin:0;
 padding:0;
}

body {
 background:#080d14;
 color:white;
 font-family:Arial,sans-serif;
 overflow:hidden;
}

#game {
 position:fixed;
 inset:0;
 display:none;
}

canvas {
 display:block;
}

.panel {
 position:absolute;
 top:50%;
 left:50%;
 transform:translate(-50%,-50%);
 width:min(92%,420px);
 background:rgba(12,19,30,.96);
 border:1px solid #35455a;
 border-radius:18px;
 padding:25px;
 text-align:center;
 z-index:10;
 box-shadow:0 15px 60px #0009;
}

h1 {
 font-size:32px;
 letter-spacing:3px;
 color:#ffca28;
 margin-bottom:8px;
}

.subtitle {
 color:#9eabbc;
 margin-bottom:22px;
 font-size:13px;
}

input {
 width:100%;
 padding:14px;
 margin:6px 0;
 background:#172334;
 border:1px solid #43536b;
 color:white;
 border-radius:9px;
 outline:none;
 font-size:15px;
}

button {
 border:0;
 border-radius:9px;
 padding:13px 17px;
 background:#ffb300;
 color:#171717;
 font-weight:bold;
 cursor:pointer;
 margin:5px;
 font-size:14px;
}

button:hover {
 filter:brightness(1.1);
}

button.secondary {
 background:#26374c;
 color:white;
}

.full {
 width:100%;
 margin:7px 0;
}

#menu {
 display:block;
}

#lobby {
 display:none;
}

#game {
 display:none;
}

#hud {
 position:absolute;
 inset:0;
 pointer-events:none;
 display:none;
}

#topbar {
 position:absolute;
 top:12px;
 left:12px;
 right:12px;
 display:flex;
 justify-content:space-between;
 align-items:center;
 gap:8px;
}

.hudbox {
 background:#101b2bdc;
 border:1px solid #445268;
 padding:9px 13px;
 border-radius:9px;
 font-size:12px;
}

#healthBox {
 position:absolute;
 bottom:20px;
 left:15px;
 width:190px;
}

#healthBar {
 background:#3a3030;
 height:12px;
 border-radius:10px;
 margin-top:7px;
 overflow:hidden;
}

#healthFill {
 background:#35d47c;
 height:100%;
 width:100%;
 transition:width .2s;
}

#players {
 position:absolute;
 top:65px;
 right:12px;
 background:#101b2bdc;
 padding:10px;
 border-radius:9px;
 font-size:12px;
 min-width:125px;
}

#zoneText {
 position:absolute;
 top:65px;
 left:12px;
 color:#8bdcff;
 font-weight:bold;
 text-shadow:0 2px 5px black;
}

#message {
 position:absolute;
 top:43%;
 left:50%;
 transform:translate(-50%,-50%);
 font-size:23px;
 font-weight:bold;
 text-shadow:0 2px 8px black;
 text-align:center;
 width:90%;
}

#crosshair {
 position:absolute;
 left:50%;
 top:50%;
 transform:translate(-50%,-50%);
 font-size:25px;
 color:white;
 text-shadow:0 1px 5px black;
}

#chatbox {
 position:absolute;
 left:12px;
 bottom:85px;
 width:220px;
 max-height:130px;
 overflow:auto;
 font-size:12px;
 text-shadow:0 2px 4px black;
}

#chatForm {
 position:absolute;
 bottom:12px;
 left:12px;
 width:220px;
 display:flex;
 pointer-events:auto;
}

#chatForm input {
 padding:9px;
 margin:0;
 font-size:12px;
}

#chatForm button {
 margin:0 0 0 4px;
 padding:8px;
}

#joystick {
 position:absolute;
 left:25px;
 bottom:115px;
 width:115px;
 height:115px;
 border:2px solid #ffffff66;
 border-radius:50%;
 background:#ffffff18;
 pointer-events:auto;
 touch-action:none;
 display:none;
}

#stick {
 position:absolute;
 width:45px;
 height:45px;
 left:33px;
 top:33px;
 background:#ffffff99;
 border-radius:50%;
}

#shootBtn {
 position:absolute;
 right:30px;
 bottom:110px;
 width:75px;
 height:75px;
 border-radius:50%;
 background:#e53935;
 color:white;
 font-size:16px;
 pointer-events:auto;
 display:none;
}

#lobbyCode {
 color:#ffca28;
 font-size:25px;
 letter-spacing:4px;
 margin:12px;
}

#status {
 color:#80cbc4;
 min-height:20px;
 font-size:13px;
 margin:10px;
}

#endScreen {
 display:none;
}

@media (pointer:coarse) {
 #joystick,#shootBtn {
  display:block;
 }
}

</style>
</head>

<body>

<div id="menu" class="panel">

<h1>LAST CIRCLE</h1>

<p class="subtitle">
MULTIPLAYER SURVIVAL BATTLE
</p>

<input id="playerName"
placeholder="Enter your player name"
maxlength="18">

<button class="full" onclick="createRoom()">
CREATE ROOM
</button>

<input id="roomCodeInput"
placeholder="Enter room code">

<button class="full secondary" onclick="joinRoom()">
JOIN FRIEND'S ROOM
</button>

<div id="status"></div>

</div>

<div id="lobby" class="panel">

<h1>GAME LOBBY</h1>

<p>Share this code with your friends</p>

<div id="lobbyCode">------</div>

<button onclick="copyCode()">
COPY INVITE CODE
</button>

<div id="lobbyPlayers" style="margin:15px"></div>

<button id="startGameBtn"
class="full"
style="display:none"
onclick="startGame()">
START BATTLE
</button>

<button class="secondary full"
onclick="location.reload()">
LEAVE ROOM
</button>

</div>

<div id="game"></div>

<div id="hud">

<div id="topbar">

<div class="hudbox">LAST CIRCLE</div>

<div class="hudbox" id="killCount">
KILLS: 0
</div>

</div>

<div id="zoneText">SAFE ZONE</div>

<div id="players">ALIVE: 0</div>

<div id="crosshair">+</div>

<div id="message"></div>

<div id="healthBox" class="hudbox">

<div>
HEALTH <span id="healthNumber">100</span>
</div>

<div id="healthBar">
<div id="healthFill"></div>
</div>

</div>

<div id="chatbox"></div>

<form id="chatForm">

<input id="chatInput"
placeholder="Message friends...">

<button>></button>

</form>

<div id="joystick">
<div id="stick"></div>
</div>

<button id="shootBtn">FIRE</button>

</div>

<div id="endScreen" class="panel">

<h1 id="winnerText">WINNER!</h1>

<p id="endDescription"></p>

<button class="full" onclick="location.reload()">
PLAY AGAIN
</button>

</div>

<script type="module">

import * as THREE from "three";

// ==========================================
// CONNECTION
// ==========================================

const socket = io();

let myId = null;
let roomCode = null;
let isHost = false;
let gameStarted = false;
let myPlayer = null;

let allPlayers = {};

let scene;
let camera;
let renderer;

let playerMesh;
let zoneMesh;

let remoteMeshes = {};

let clock = new THREE.Clock();

let keys = {};
let rotation = 0;
let pitch = 0.35;

let joyX = 0;
let joyY = 0;

let health = 100;
let kills = 0;

let lastShot = 0;
let lastMove = 0;

const world = 220;

const $ = id => document.getElementById(id);

// ==========================================
// LOBBY
// ==========================================

window.createRoom = () => {

 const name =
  $("playerName").value.trim() || "Player";

 socket.emit("createRoom", name);
};

window.joinRoom = () => {

 const name =
  $("playerName").value.trim() || "Player";

 const code =
  $("roomCodeInput").value.trim();

 if (!code) {
  $("status").textContent = "Enter room code!";
  return;
 }

 socket.emit("joinRoom", {name, code});
};

window.copyCode = () => {

 if (navigator.clipboard) {
  navigator.clipboard.writeText(roomCode);
  $("status").textContent = "Room code copied!";
 }
};

window.startGame = () => {
 socket.emit("startGame");
};

// ==========================================
// SOCKET EVENTS
// ==========================================

socket.on("connect", () => {
 $("status").textContent = "Connected to server!";
});

socket.on("roomJoined", data => {

 myId = data.id;
 roomCode = data.code;
 isHost = data.host;

 $("menu").style.display = "none";
 $("lobby").style.display = "block";

 $("lobbyCode").textContent = roomCode;

 $("startGameBtn").style.display =
  isHost ? "block" : "none";
});

socket.on("errorMsg", msg => {
 $("status").textContent = msg;
});

socket.on("state", data => {

 allPlayers = data.players;

 if (!gameStarted) {

  const count = Object.keys(allPlayers).length;

  $("lobbyPlayers").textContent =
   count + " player(s) in room";
 }

 if (myId && allPlayers[myId]) {

  myPlayer = allPlayers[myId];

  health = myPlayer.health;
  kills = myPlayer.kills;
 }

 if (zoneMesh) {
  zoneMesh.scale.set(data.zone,1,data.zone);
 }

 updateHUD();
});

socket.on("gameStarted", () => {

 gameStarted = true;

 $("lobby").style.display = "none";
 $("game").style.display = "block";
 $("hud").style.display = "block";

 initGame();
});

socket.on("playerMoved", data => {

 const mesh = remoteMeshes[data.id];

 if (mesh) {

  mesh.position.set(data.x,0,data.z);
  mesh.rotation.y = data.rotation;

 }

 // Keep the latest movement for the game loop.
 if (allPlayers[data.id]) {

  allPlayers[data.id].x = data.x;
  allPlayers[data.id].z = data.z;
  allPlayers[data.id].rotation = data.rotation;

 }
});

socket.on("hit", data => {

 if (myPlayer && data.target === myPlayer.name) {

  $("message").textContent = "YOU ARE HIT!";

  setTimeout(() => {
   $("message").textContent = "";
  },700);

 }
});

socket.on("eliminated", data => {

 $("message").textContent =
  data.name + " ELIMINATED";

 setTimeout(() => {
  $("message").textContent = "";
 },1500);

});

socket.on("chat", data => {

 const line = document.createElement("div");

 line.textContent =
  data.name + ": " + data.message;

 $("chatbox").appendChild(line);

 $("chatbox").scrollTop =
  $("chatbox").scrollHeight;

});

socket.on("gameOver", data => {

 gameStarted = false;

 $("endScreen").style.display = "block";

 $("winnerText").textContent =
  data.winner === "Nobody"
   ? "DRAW!"
   : data.winner + " WINS!";

 $("endDescription").textContent =
  "Battle has ended. Congratulations!";

});

// ==========================================
// 3D GAME WORLD
// ==========================================

function initGame() {

 scene = new THREE.Scene();

 scene.background =
  new THREE.Color(0x9bc9df);

 scene.fog = new THREE.Fog(
  0x9bc9df,
  100,
  260
 );

 camera = new THREE.PerspectiveCamera(
  70,
  window.innerWidth / window.innerHeight,
  0.1,
  500
 );

 renderer = new THREE.WebGLRenderer({
  antialias:true
 });

 renderer.setSize(
  window.innerWidth,
  window.innerHeight
 );

 renderer.setPixelRatio(
  Math.min(window.devicePixelRatio,2)
 );

 renderer.shadowMap.enabled = true;

 renderer.shadowMap.type =
  THREE.PCFSoftShadowMap;

 $("game").appendChild(renderer.domElement);

 // Lighting

 const ambient = new THREE.HemisphereLight(
  0xffffff,
  0x506040,
  2
 );

 scene.add(ambient);

 const sun = new THREE.DirectionalLight(
  0xffffff,
  2
 );

 sun.position.set(60,100,50);
 sun.castShadow = true;

 scene.add(sun);

 // Ground

 const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(world,world),
  new THREE.MeshStandardMaterial({
   color:0x527d42,
   roughness:1
  })
 );

 ground.rotation.x = -Math.PI/2;
 ground.receiveShadow = true;

 scene.add(ground);

 // Grid

 const grid = new THREE.GridHelper(
  world,
  55,
  0x355a36,
  0x52734c
 );

 grid.position.y = 0.03;

 scene.add(grid);

 // Environment

 createEnvironment();

 // Safe zone

 zoneMesh = new THREE.Mesh(
  new THREE.CylinderGeometry(
   1,1,.08,80,1,true
  ),

  new THREE.MeshBasicMaterial({
   color:0x00d9ff,
   wireframe:true,
   transparent:true,
   opacity:.7
  })
 );

 zoneMesh.position.y = .2;

 scene.add(zoneMesh);

 // Local player

 playerMesh = makePlayer(
  0x2196f3,
  true
 );

 scene.add(playerMesh);

 // Mouse camera controls

 renderer.domElement.addEventListener(
  "click",
  () => {
   renderer.domElement.requestPointerLock();
  }
 );

 document.addEventListener("mousemove", e => {

  if (
   document.pointerLockElement === renderer.domElement
  ) {

   rotation -= e.movementX * .003;

   pitch = Math.max(
    -.2,
    Math.min(.9,pitch + e.movementY * .002)
   );

  }

 });

 // Keyboard controls

 document.addEventListener("keydown", e => {

  keys[e.key.toLowerCase()] = true;

 });

 document.addEventListener("keyup", e => {

  keys[e.key.toLowerCase()] = false;

 });

 window.addEventListener("resize", resize);

 setupJoystick();
 setupShooting();

 animate();
}

// ==========================================
// ENVIRONMENT
// ==========================================

function createEnvironment() {

 const treeMat = new THREE.MeshStandardMaterial({
  color:0x285d32
 });

 const trunkMat = new THREE.MeshStandardMaterial({
  color:0x69452d
 });

 const buildingMat = new THREE.MeshStandardMaterial({
  color:0xb3a28a
 });

 for (let i = 0; i < 65; i++) {

  const x = Math.random() * 180 - 90;
  const z = Math.random() * 180 - 90;

  if (Math.hypot(x,z) < 18) continue;

  if (i % 5 === 0) {

   const building = new THREE.Mesh(
    new THREE.BoxGeometry(9,6,9),
    buildingMat
   );

   building.position.set(x,3,z);
   building.castShadow = true;
   building.receiveShadow = true;

   scene.add(building);

  } else {

   const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(
     .35,.5,3,8
    ),
    trunkMat
   );

   trunk.position.set(x,1.5,z);

   scene.add(trunk);

   const leaves = new THREE.Mesh(
    new THREE.ConeGeometry(2.4,6,8),
    treeMat
   );

   leaves.position.set(x,5,z);
   leaves.castShadow = true;

   scene.add(leaves);

  }
 }
}

// ==========================================
// PLAYER MODEL
// ==========================================

function makePlayer(color,local) {

 const group = new THREE.Group();

 const body = new THREE.Mesh(
  new THREE.CapsuleGeometry(.55,.8,4,8),
  new THREE.MeshStandardMaterial({
   color,
   roughness:.7
  })
 );

 body.position.y = 1.15;
 body.castShadow = true;

 group.add(body);

 const head = new THREE.Mesh(
  new THREE.SphereGeometry(.42,16,16),
  new THREE.MeshStandardMaterial({
   color:0xe8b995
  })
 );

 head.position.y = 2.15;

 group.add(head);

 const gun = new THREE.Mesh(
  new THREE.BoxGeometry(.16,.16,1.3),
  new THREE.MeshStandardMaterial({
   color:0x252525,
   metalness:.6
  })
 );

 gun.position.set(.5,1.5,-.7);

 group.add(gun);

 return group;
}

// ==========================================
// OTHER PLAYERS
// ==========================================

function updateRemotePlayers() {

 for (const id of Object.keys(allPlayers)) {

  if (id === myId) continue;

  const p = allPlayers[id];

  if (!p.alive) {

   if (remoteMeshes[id]) {

    scene.remove(remoteMeshes[id]);

    delete remoteMeshes[id];

   }

   continue;
  }

  if (!remoteMeshes[id]) {

   const mesh = makePlayer(p.color,false);

   scene.add(mesh);

   remoteMeshes[id] = mesh;
  }

  remoteMeshes[id].position.set(
   p.x,0,p.z
  );

  remoteMeshes[id].rotation.y =
   p.rotation;
 }

 for (const id of Object.keys(remoteMeshes)) {

  if (!allPlayers[id]) {

   scene.remove(remoteMeshes[id]);

   delete remoteMeshes[id];
  }
 }
}

// ==========================================
// PLAYER MOVEMENT
// ==========================================

function movePlayer(delta) {

 if (!myPlayer || !myPlayer.alive) return;

 let forward = 0;
 let sideways = 0;

 if (keys["w"] || keys["arrowup"]) forward += 1;
 if (keys["s"] || keys["arrowdown"]) forward -= 1;

 if (keys["a"] || keys["arrowleft"]) sideways -= 1;
 if (keys["d"] || keys["arrowright"]) sideways += 1;

 forward += joyY;
 sideways += joyX;

 const magnitude = Math.hypot(
  forward,sideways
 );

 if (magnitude > 1) {

  forward /= magnitude;
  sideways /= magnitude;

 }

 const speed = 13 * delta;

 const moveX =
  -Math.sin(rotation) * forward +
  Math.cos(rotation) * sideways;

 const moveZ =
  -Math.cos(rotation) * forward -
  Math.sin(rotation) * sideways;

 myPlayer.x += moveX * speed;
 myPlayer.z += moveZ * speed;

 myPlayer.x = THREE.MathUtils.clamp(
  myPlayer.x,
  -world/2,
  world/2
 );

 myPlayer.z = THREE.MathUtils.clamp(
  myPlayer.z,
  -world/2,
  world/2
 );

 playerMesh.position.set(
  myPlayer.x,0,myPlayer.z
 );

 playerMesh.rotation.y = rotation;

 if (Date.now() - lastMove > 40) {

  socket.emit("move",{
   x:myPlayer.x,
   z:myPlayer.z,
   rotation
  });

  lastMove = Date.now();
 }
}

// ==========================================
// THIRD PERSON CAMERA
// ==========================================

function updateCamera() {

 if (!myPlayer) return;

 const distance = 9;
 const height = 5 + pitch * 4;

 const x =
  myPlayer.x + Math.sin(rotation) * distance;

 const z =
  myPlayer.z + Math.cos(rotation) * distance;

 camera.position.lerp(
  new THREE.Vector3(x,height,z),
  .12
 );

 camera.lookAt(
  myPlayer.x,
  1.3,
  myPlayer.z
 );
}

// ==========================================
// SHOOTING
// ==========================================

function shoot() {

 if (
  !gameStarted ||
  !myPlayer ||
  !myPlayer.alive
 ) return;

 if (Date.now() - lastShot < 350) return;

 lastShot = Date.now();

 socket.emit("shoot",{
  x:-Math.sin(rotation),
  z:-Math.cos(rotation)
 });

 const flash = new THREE.PointLight(
  0xffa500,
  4,
  8
 );

 flash.position.set(
  myPlayer.x,
  1.8,
  myPlayer.z
 );

 scene.add(flash);

 setTimeout(() => {
  scene.remove(flash);
 },100);
}

function setupShooting() {

 $("shootBtn").addEventListener(
  "touchstart",
  e => {
   e.preventDefault();
   shoot();
  }
 );

 $("shootBtn").addEventListener(
  "click",
  shoot
 );

 document.addEventListener("keydown", e => {

  if (e.code === "Space") {

   e.preventDefault();
   shoot();

  }

 });
}

// ==========================================
// MOBILE JOYSTICK
// ==========================================

function setupJoystick() {

 const joystick = $("joystick");
 const stick = $("stick");

 let active = false;

 function update(e) {

  const rect =
   joystick.getBoundingClientRect();

  const cx = rect.left + rect.width/2;
  const cy = rect.top + rect.height/2;

  let x = e.clientX - cx;
  let y = e.clientY - cy;

  const distance = Math.hypot(x,y);
  const max = 37;

  if (distance > max) {

   x = x/distance*max;
   y = y/distance*max;

  }

  stick.style.transform =
   "translate(" + x + "px," + y + "px)";

  joyX = x/max;
  joyY = -y/max;
 }

 joystick.addEventListener("pointerdown", e => {

  active = true;

  joystick.setPointerCapture(e.pointerId);

  update(e);
 });

 joystick.addEventListener("pointermove", e => {

  if (active) update(e);

 });

 function reset() {

  active = false;

  joyX = 0;
  joyY = 0;

  stick.style.transform = "translate(0,0)";
 }

 joystick.addEventListener("pointerup",reset);

 joystick.addEventListener("pointercancel",reset);
}

// ==========================================
// HUD
// ==========================================

function updateHUD() {

 const alive = Object.values(allPlayers)
  .filter(p => p.alive).length;

 $("players").textContent =
  "ALIVE: " + alive;

 $("healthNumber").textContent =
  health;

 $("healthFill").style.width =
  health + "%";

 $("killCount").textContent =
  "KILLS: " + kills;

 $("healthFill").style.background =
  health > 50
   ? "#35d47c"
   : health > 25
     ? "#ffca28"
     : "#ef5350";

 if (myPlayer && !myPlayer.alive) {
  $("message").textContent =
   "YOU ARE ELIMINATED";
 }
}

// ==========================================
// GAME LOOP
// ==========================================

function animate() {

 if (!gameStarted) return;

 requestAnimationFrame(animate);

 const delta = Math.min(
  clock.getDelta(),
  .05
 );

 movePlayer(delta);

 updateCamera();

 updateRemotePlayers();

 if (playerMesh) {

  playerMesh.visible =
   myPlayer ? myPlayer.alive : true;

 }

 renderer.render(scene,camera);
}

function resize() {

 if (!camera || !renderer) return;

 camera.aspect =
  window.innerWidth/window.innerHeight;

 camera.updateProjectionMatrix();

 renderer.setSize(
  window.innerWidth,
  window.innerHeight
 );
}

// ==========================================
// LIVE CHAT
// ==========================================

$("chatForm").addEventListener("submit", e => {

 e.preventDefault();

 const message =
  $("chatInput").value.trim();

 if (!message) return;

 socket.emit("chat",message);

 $("chatInput").value = "";

});

</script>

</body>
</html>`);
});

// ==========================================
// START SERVER
// ==========================================

server.listen(PORT, () => {

 console.log("--------------------------------");
 console.log(" LAST CIRCLE BATTLE ROYALE ");
 console.log(" Server running on port " + PORT);
 console.log("--------------------------------");

});
