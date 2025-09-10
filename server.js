// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*", methods: ["GET", "POST"] } });

// Serve static files from /public
app.use(express.static("public"));

// rooms: Map<roomCode, { players:Set<id>, level:number, totalCards:number, maxPlayers:number, decks:Map<id,values[]> }>
const rooms = new Map();

// NEW: helper to decide shared-table mode (adjust threshold as you like)
function isShared(room) {
  return room.level >= 5; // solo for levels 1-4, shared for 5+
}

io.on("connection", (socket) => {
  let currentRoom = null;

  // Create a room
  socket.on("createRoom", ({ roomId, maxPlayers = 2 } = {}) => {
    const code = (roomId || genCode()).toUpperCase();
    if (rooms.has(code)) {
      return socket.emit("errorMsg", "Room code already exists. Try again.");
    }

    rooms.set(code, {
      players: new Set(),
      level: 1,
      totalCards: 6,
      maxPlayers: Math.min(Math.max(parseInt(maxPlayers, 10) || 2, 2), 4),
      decks: new Map()
    });

    socket.emit("roomCreated", { roomId: code });
  });

  // Join a room
  socket.on("joinRoom", ({ roomId }) => {
    if (!roomId) return socket.emit("errorMsg", "Missing room code.");
    const code = roomId.toUpperCase();
    if (!rooms.has(code)) return socket.emit("invalidRoom");

    const room = rooms.get(code);
    if (room.players.size >= room.maxPlayers) {
      return socket.emit("roomFull");
    }

    socket.join(code);
    room.players.add(socket.id);
    currentRoom = code;

    emitCounts(code);

    // Start when full
    if (room.players.size === room.maxPlayers) {
      startLevel(code);
    }
  });

  // Handle card flip
  // OLD:
  // socket.on("flip", ({ roomId, id }) => {
  //   const code = roomId && roomId.toUpperCase();
  //   if (!code || !rooms.has(code)) return;
  //   socket.to(code).emit("flip", { id });
  // });
  // NEW: in solo mode, only the flipper updates; in shared mode, broadcast to all
  socket.on("flip", ({ roomId, id }) => {
    const code = roomId && roomId.toUpperCase();
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);

    if (isShared(room)) {
      // shared deck — everyone mirrors the flip
      io.to(code).emit("flip", { id, playerId: socket.id });
    } else {
      // solo decks — only the flipper should update their own board
      io.to(socket.id).emit("flip", { id, playerId: socket.id });
    }
  });

  // Next level
  socket.on("nextLevel", ({ roomId }) => {
    const code = roomId && roomId.toUpperCase();
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);

    if (room.players.size === room.maxPlayers) {
      startLevel(code, true);
    }
  });

  // Disconnect
  socket.on("disconnect", () => {
    if (!currentRoom || !rooms.has(currentRoom)) return;
    const room = rooms.get(currentRoom);
    room.players.delete(socket.id);
    room.decks.delete(socket.id);

    emitCounts(currentRoom);

    if (room.players.size === 0) {
      rooms.delete(currentRoom);
    }
  });
});

// Send player counts to everyone
function emitCounts(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;

  io.to(roomId).emit("playerJoined", {
    playerCount: room.players.size,
    maxPlayers: room.maxPlayers
  });

  for (const sid of room.players) {
    io.to(sid).emit("roomJoined", {
      playerCount: room.players.size,
      maxPlayers: room.maxPlayers
    });
  }
}

function startLevel(roomId, advance = false) {
  const room = rooms.get(roomId);
  if (!room) return;

  if (advance) {
    room.level += 1;
    room.totalCards += 2; // +1 pair per level
  } else {
    room.level = 1;
    room.totalCards = 6;
  }

  const numPairs = room.totalCards / 2;
  room.decks = new Map();
  const usedDecks = new Set();

  for (const socketId of room.players) {
    let values, key;
    do {
      values = [];
      for (let i = 1; i <= numPairs; i++) values.push(i, i);

      // Shuffle
      for (let i = values.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [values[i], values[j]] = [values[j], values[i]];
      }

      // Make a string key to compare uniqueness
      key = values.join(",");
    } while (usedDecks.has(key));

    usedDecks.add(key);
    room.decks.set(socketId, values);

    // OLD:
    // io.to(socketId).emit("startLevel", {
    //   level: room.level,
    //   totalCards: room.totalCards,
    //   values
    // });

    // NEW: include 'shared' flag so clients know whether to mirror flips
    io.to(socketId).emit("startLevel", {
      level: room.level,
      totalCards: room.totalCards,
      values,
      shared: isShared(room)
    });
  }
}

// Generate random room code
function genCode(len = 5) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < len; i++) {
    s += chars[Math.floor(Math.random() * chars.length)];
  }
  return s;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
