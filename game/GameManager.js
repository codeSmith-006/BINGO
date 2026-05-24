/**
 * GameManager — Manages all rooms and game state.
 * This is the single source of truth for game data.
 */
const { v4: uuidv4 } = require('uuid');
const { validateBoard, validateMove } = require('./validation');

const DISCONNECT_GRACE_MS = 120000;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 3;
const WIN_LINES = 5;

function sanitizePlayerName(name, fallback) {
  const trimmed = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (!trimmed) return fallback;
  return trimmed.slice(0, 18);
}

class GameManager {
  constructor() {
    this.rooms = new Map();
    this.socketToRoom = new Map();
    this.disconnectTimers = new Map();
  }

  createRoom(socketId, maxPlayers = 2, playerName) {
    const validatedMaxPlayers = [MIN_PLAYERS, MAX_PLAYERS].includes(maxPlayers) ? maxPlayers : MIN_PLAYERS;
    const roomId = uuidv4().slice(0, 8).toUpperCase();
    const playerId = uuidv4().slice(0, 6);

    const room = {
      id: roomId,
      maxPlayers: validatedMaxPlayers,
      phase: 'lobby',
      players: [
        {
          id: playerId,
          socketId,
          role: 'host',
          name: sanitizePlayerName(playerName, 'Player 1'),
          isConnected: true,
        },
      ],
      boards: {},
      readyStatus: {},
      markedNumbers: new Set(),
      lineCount: {},
      winner: null,
      completedLines: {},
      currentTurnPlayerId: null,
      placements: [],
    };

    this.rooms.set(roomId, room);
    this.socketToRoom.set(socketId, roomId);

    return { room, playerId };
  }

  joinRoom(roomId, socketId, playerName) {
    const room = this.rooms.get(roomId);

    if (!room) {
      return { error: 'Room not found' };
    }

    if (room.phase === 'playing' || room.phase === 'gameOver') {
      return { error: 'Game already in progress' };
    }

    if (room.players.length >= room.maxPlayers) {
      return { error: 'Room is full' };
    }

    const playerId = uuidv4().slice(0, 6);
    const playerNumber = room.players.length + 1;
    room.players.push({
      id: playerId,
      socketId,
      role: 'joiner',
      name: sanitizePlayerName(playerName, `Player ${playerNumber}`),
      isConnected: true,
    });
    room.phase = room.players.length > 1 ? 'setup' : 'lobby';

    this.socketToRoom.set(socketId, roomId);

    return { room, playerId };
  }

  submitBoard(roomId, playerId, board) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const validation = validateBoard(board);
    if (!validation.valid) return { error: validation.error };

    room.boards[playerId] = board;
    return { success: true };
  }

  setReady(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    if (!room.boards[playerId]) {
      return { error: 'Submit your board first' };
    }

    room.readyStatus[playerId] = true;
    room.phase = 'setup';
    return { success: true, allReady: this.areAllReady(roomId) };
  }

  areAllReady(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return false;

    return room.players.length === room.maxPlayers
      && room.players.every((player) => room.readyStatus[player.id] === true);
  }

  startGame(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const player = room.players.find((entry) => entry.id === playerId);
    if (!player || player.role !== 'host') {
      return { error: 'Only the host can start the game' };
    }

    if (!this.areAllReady(roomId)) {
      return { error: 'The room must be full and every player must be ready' };
    }

    room.phase = 'playing';
    room.winner = null;
    room.placements = [];
    room.players.forEach((entry) => {
      room.lineCount[entry.id] = 0;
      room.completedLines[entry.id] = new Set();
    });
    room.currentTurnPlayerId = this._getNextPlayablePlayerId(room.players, room.placements, -1);

    return { success: true };
  }

  markNumber(roomId, playerId, number) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const moveValidation = validateMove(room, number, playerId);
    if (!moveValidation.valid) return { error: moveValidation.error };

    room.markedNumbers.add(number);

    const lineUpdates = {};
    for (const player of room.players) {
      const board = room.boards[player.id];
      const completedLines = room.completedLines[player.id] || new Set();
      const newLineCount = board
        ? this._countLines(board, room.markedNumbers, completedLines)
        : (room.lineCount[player.id] || 0);

      room.completedLines[player.id] = completedLines;
      room.lineCount[player.id] = newLineCount;
      lineUpdates[player.id] = newLineCount;
    }

    const newlyFinished = this._applyPlacements(room, playerId);
    const activePlayers = this._getActivePlayers(room);
    const currentPlayerIndex = room.players.findIndex((player) => player.id === playerId);

    if (room.phase === 'playing') {
      room.currentTurnPlayerId = activePlayers.length > 0
        ? this._getNextPlayablePlayerId(room.players, room.placements, currentPlayerIndex)
        : null;
    }

    this._finalizeGameIfNeeded(room);

    return {
      success: true,
      number,
      markedBy: playerId,
      lineUpdates,
      winner: room.winner,
      markedNumbers: Array.from(room.markedNumbers),
      placements: room.placements,
      newlyFinished,
      gameOver: room.phase === 'gameOver',
    };
  }

  _applyPlacements(room, actorPlayerId) {
    const placedIds = new Set(room.placements.map((entry) => entry.playerId));
    const newlyFinished = room.players
      .filter((player) => !placedIds.has(player.id) && (room.lineCount[player.id] || 0) >= WIN_LINES)
      .sort((left, right) => {
        if (left.id === actorPlayerId) return -1;
        if (right.id === actorPlayerId) return 1;
        return room.players.findIndex((player) => player.id === left.id)
          - room.players.findIndex((player) => player.id === right.id);
      });

    for (const player of newlyFinished) {
      room.placements.push({
        playerId: player.id,
        rank: room.placements.length + 1,
      });
    }

    if (!room.winner && room.placements.length > 0) {
      room.winner = room.placements[0].playerId;
    }

    return newlyFinished.map((player) => ({
      playerId: player.id,
      rank: room.placements.find((entry) => entry.playerId === player.id)?.rank,
    }));
  }

  _finalizeGameIfNeeded(room) {
    const activePlayers = this._getActivePlayers(room);

    if (activePlayers.length > 1) {
      return;
    }

    if (activePlayers.length === 1) {
      const lastPlayer = activePlayers[0];
      if (!room.placements.some((entry) => entry.playerId === lastPlayer.id)) {
        room.placements.push({
          playerId: lastPlayer.id,
          rank: room.placements.length + 1,
        });
      }
    }

    room.phase = 'gameOver';
    room.currentTurnPlayerId = null;

    if (!room.winner && room.placements.length > 0) {
      room.winner = room.placements[0].playerId;
    }
  }

  _getActivePlayers(room) {
    const placedIds = new Set(room.placements.map((entry) => entry.playerId));
    return room.players.filter((player) => player.isConnected !== false && !placedIds.has(player.id));
  }

  _countLines(board, markedNumbers, completedLines) {
    for (let row = 0; row < 5; row += 1) {
      const lineId = `row-${row}`;
      if (!completedLines.has(lineId) && board[row].every((num) => markedNumbers.has(num))) {
        completedLines.add(lineId);
      }
    }

    for (let col = 0; col < 5; col += 1) {
      const lineId = `col-${col}`;
      if (!completedLines.has(lineId)) {
        const allMarked = [0, 1, 2, 3, 4].every((row) => markedNumbers.has(board[row][col]));
        if (allMarked) {
          completedLines.add(lineId);
        }
      }
    }

    return completedLines.size;
  }

  getRoomState(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    return {
      id: room.id,
      maxPlayers: room.maxPlayers,
      phase: room.phase,
      players: room.players.map((player) => ({
        id: player.id,
        role: player.role,
        name: player.name,
        isConnected: player.isConnected,
      })),
      readyStatus: room.readyStatus,
      markedNumbers: Array.from(room.markedNumbers),
      lineCount: room.lineCount,
      winner: room.winner,
      currentTurnPlayerId: room.currentTurnPlayerId,
      placements: room.placements,
      disconnectedPlayerIds: room.players.filter((player) => !player.isConnected).map((player) => player.id),
    };
  }

  getPlayerBoard(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    return room.boards[playerId] || null;
  }

  handleDisconnect(socketId, io) {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (!room) return;

    const player = room.players.find((entry) => entry.socketId === socketId);
    if (!player) return;

    player.isConnected = false;
    this.socketToRoom.delete(socketId);

    io.to(roomId).emit('playerDisconnected', {
      playerId: player.id,
      name: player.name,
      roomState: this.getRoomState(roomId),
    });
    io.to(roomId).emit('roomStateUpdated', { roomState: this.getRoomState(roomId) });

    if (this.disconnectTimers.has(player.id)) {
      clearTimeout(this.disconnectTimers.get(player.id));
    }

    const timer = setTimeout(() => {
      this.disconnectTimers.delete(player.id);
      this._removeDisconnectedPlayer(roomId, player.id, io);
    }, DISCONNECT_GRACE_MS);

    this.disconnectTimers.set(player.id, timer);
  }

  handleReconnect(roomId, playerId, newSocketId) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const player = room.players.find((entry) => entry.id === playerId);
    if (!player) return { error: 'Player not found in room' };

    if (this.disconnectTimers.has(playerId)) {
      clearTimeout(this.disconnectTimers.get(playerId));
      this.disconnectTimers.delete(playerId);
    }

    player.socketId = newSocketId;
    player.isConnected = true;
    this.socketToRoom.set(newSocketId, roomId);

    return { success: true, room: this.getRoomState(roomId), board: room.boards[playerId] || null };
  }

  _removeDisconnectedPlayer(roomId, playerId, io) {
    const room = this.rooms.get(roomId);
    if (!room) return;

    const playerIndex = room.players.findIndex((player) => player.id === playerId);
    if (playerIndex === -1) return;

    const [player] = room.players.splice(playerIndex, 1);
    delete room.boards[player.id];
    delete room.readyStatus[player.id];
    delete room.lineCount[player.id];
    delete room.completedLines[player.id];
    room.placements = room.placements.filter((entry) => entry.playerId !== player.id);

    if (room.players.length === 0) {
      this.deleteRoom(roomId);
      return;
    }

    if (!room.players.some((entry) => entry.role === 'host')) {
      room.players[0].role = 'host';
    }

    if (room.phase === 'playing') {
      room.currentTurnPlayerId = this._getNextPlayablePlayerId(room.players, room.placements, playerIndex - 1);
      this._finalizeGameIfNeeded(room);

      if (room.phase === 'gameOver') {
        io.to(roomId).emit('gameOver', {
          winner: room.winner,
          reason: 'player_disconnected',
          roomState: this.getRoomState(roomId),
        });
      }
    } else {
      room.phase = room.players.length > 1 ? 'setup' : 'lobby';
    }

    io.to(roomId).emit('roomStateUpdated', { roomState: this.getRoomState(roomId) });
  }

  _getNextPlayablePlayerId(players, placements, currentIndex) {
    if (players.length === 0) return null;

    const placedIds = new Set(placements.map((entry) => entry.playerId));

    for (let offset = 1; offset <= players.length; offset += 1) {
      const candidate = players[(currentIndex + offset + players.length) % players.length];
      if (candidate?.isConnected !== false && !placedIds.has(candidate.id)) {
        return candidate.id;
      }
    }

    return null;
  }

  deleteRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (room) {
      room.players.forEach((player) => {
        this.socketToRoom.delete(player.socketId);
        if (this.disconnectTimers.has(player.id)) {
          clearTimeout(this.disconnectTimers.get(player.id));
          this.disconnectTimers.delete(player.id);
        }
      });
      this.rooms.delete(roomId);
    }
  }
}

module.exports = new GameManager();
