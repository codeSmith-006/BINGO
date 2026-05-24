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
const defaultOrigins = ['http://localhost:5173', 'http://localhost:3000'];
const configuredOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const corsOrigins = configuredOrigins.length > 0 ? configuredOrigins : defaultOrigins;

function isAllowedOrigin(origin) {
  if (!origin) return true;

  return corsOrigins.some((allowedOrigin) => {
    if (allowedOrigin === origin) return true;

    if (!allowedOrigin.includes('*')) return false;

    const escapedOrigin = allowedOrigin
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    const wildcardPattern = new RegExp(`^${escapedOrigin}$`);

    return wildcardPattern.test(origin);
  });
}

const corsOptions = {
  origin(origin, callback) {
    if (isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }

    callback(new Error(`Origin not allowed by CORS: ${origin}`));
  },
  methods: ['GET', 'POST'],
  credentials: true,
};

app.set('trust proxy', 1);

// Configure Socket.IO with CORS for the client app
const io = new Server(server, {
  cors: corsOptions,
  pingInterval: 25000,
  pingTimeout: 60000,
  transports: ['polling', 'websocket'],
});

// Middleware
app.use(cors(corsOptions));
app.use(express.json());

app.get('/', (req, res) => {
  res.json({
    name: 'bingo-socket-server',
    status: 'ok',
    socket: true,
  });
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: Date.now(),
    allowedOrigins: corsOrigins,
  });
});

// Socket.IO connection handler
io.on('connection', (socket) => {
  console.log(`🔌 Player connected: ${socket.id}`);
  registerHandlers(io, socket);
});

// Start server
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`🎯 Bingo server running on port ${PORT}`);
  console.log(`🌐 Allowed origins: ${corsOrigins.join(', ')}`);
});
