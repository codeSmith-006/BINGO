/**
 * Bingo Game Server — Entry Point
 * Express + Socket.IO server for real-time multiplayer Bingo.
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { registerHandlers } = require('./socket/handlers');

const app = express();
const server = http.createServer(app);

// Configure Socket.IO with CORS for the React dev server
const io = new Server(server, {
  cors: {
    origin: ['http://localhost:5173', 'http://localhost:3000'],
    methods: ['GET', 'POST'],
  },
});

// Middleware
app.use(cors());
app.use(express.json());

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

// Socket.IO connection handler
io.on('connection', (socket) => {
  console.log(`🔌 Player connected: ${socket.id}`);
  registerHandlers(io, socket);
});

// Start server
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`🎯 Bingo server running on http://localhost:${PORT}`);
});
