/**
 * GameManager — Manages all rooms and game state.
 * This is the single source of truth for game data.
 */
const { v4: uuidv4 } = require('uuid');
const { validateBoard, validateMove } = require('./validation');

class GameManager {
  constructor() {
    /** @type {Map<string, Object>} roomId → room state */
    this.rooms = new Map();
    /** @type {Map<string, string>} socketId → roomId (for disconnect handling) */
    this.socketToRoom = new Map();
    /** @type {Map<string, NodeJS.Timeout>} playerId → disconnect timeout */
    this.disconnectTimers = new Map();
  }

  /**
   * Create a new room. Returns the room object.
   */
  createRoom(socketId) {
    const roomId = uuidv4().slice(0, 8).toUpperCase();
    const playerId = uuidv4().slice(0, 6);

    const room = {
      id: roomId,
      phase: 'lobby',       // lobby | setup | playing | gameOver
      players: [
        { id: playerId, socketId, role: 'host', name: 'Player 1' }
      ],
      boards: {},            // playerId → 5×5 number grid
      readyStatus: {},       // playerId → boolean
      markedNumbers: new Set(),
      lineCount: {},         // playerId → number of completed lines
      winner: null,
      completedLines: {},    // playerId → Set of line identifiers already counted
      currentTurnPlayerId: null,
    };

    this.rooms.set(roomId, room);
    this.socketToRoom.set(socketId, roomId);

    return { room, playerId };
  }

  /**
   * Join an existing room. Returns the room + new player ID or an error.
   */
  joinRoom(roomId, socketId) {
    const room = this.rooms.get(roomId);

    if (!room) {
      return { error: 'Room not found' };
    }

    if (room.players.length >= 2) {
      return { error: 'Room is full' };
    }

    if (room.phase !== 'lobby') {
      return { error: 'Game already in progress' };
    }

    const playerId = uuidv4().slice(0, 6);
    room.players.push({ id: playerId, socketId, role: 'joiner', name: 'Player 2' });
    room.phase = 'setup';

    this.socketToRoom.set(socketId, roomId);

    return { room, playerId };
  }

  /**
   * Submit a player's board. Returns validation result.
   */
  submitBoard(roomId, playerId, board) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const validation = validateBoard(board);
    if (!validation.valid) return { error: validation.error };

    room.boards[playerId] = board;
    return { success: true };
  }

  /**
   * Mark a player as ready.
   */
  setReady(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    if (!room.boards[playerId]) {
      return { error: 'Submit your board first' };
    }

    room.readyStatus[playerId] = true;
    return { success: true, allReady: this.areAllReady(roomId) };
  }

  /**
   * Check if all players are ready.
   */
  areAllReady(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return false;
    return room.players.length === 2 &&
      room.players.every(p => room.readyStatus[p.id] === true);
  }

  /**
   * Start the game (host only).
   */
  startGame(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const player = room.players.find(p => p.id === playerId);
    if (!player || player.role !== 'host') {
      return { error: 'Only the host can start the game' };
    }

    if (!this.areAllReady(roomId)) {
      return { error: 'Not all players are ready' };
    }

    room.phase = 'playing';
    room.players.forEach(p => {
      room.lineCount[p.id] = 0;
      room.completedLines[p.id] = new Set();
    });
    room.currentTurnPlayerId = room.players[0]?.id || null;

    return { success: true };
  }

  /**
   * Mark a number. Returns the updated state or an error.
   * When a number is clicked, it's marked globally (on both boards).
   */
  markNumber(roomId, playerId, number) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const moveValidation = validateMove(room, number, playerId);
    if (!moveValidation.valid) return { error: moveValidation.error };

    // Mark the number globally
    room.markedNumbers.add(number);
    const currentPlayerIndex = room.players.findIndex(player => player.id === playerId);
    const nextPlayer = room.players[(currentPlayerIndex + 1) % room.players.length];
    room.currentTurnPlayerId = nextPlayer?.id || null;

    // Calculate lines for each player
    const lineUpdates = {};
    for (const player of room.players) {
      const board = room.boards[player.id];
      const newLineCount = this._countLines(board, room.markedNumbers, room.completedLines[player.id]);
      room.lineCount[player.id] = newLineCount;
      lineUpdates[player.id] = newLineCount;
    }

    // Check win condition (first to 5 lines)
    let winner = null;
    for (const player of room.players) {
      if (room.lineCount[player.id] >= 5) {
        winner = player.id;
        room.winner = player.id;
        room.phase = 'gameOver';
        break;
      }
    }

    return {
      success: true,
      number,
      markedBy: playerId,
      lineUpdates,
      winner,
      markedNumbers: Array.from(room.markedNumbers),
    };
  }

  /**
   * Count completed lines (rows + columns) on a board given marked numbers.
   * Updates the completedLines set to avoid double-counting.
   */
  _countLines(board, markedNumbers, completedLines) {
    let totalLines = 0;

    // Check rows
    for (let row = 0; row < 5; row++) {
      const lineId = `row-${row}`;
      if (!completedLines.has(lineId)) {
        const allMarked = board[row].every(num => markedNumbers.has(num));
        if (allMarked) {
          completedLines.add(lineId);
        }
      }
    }

    // Check columns
    for (let col = 0; col < 5; col++) {
      const lineId = `col-${col}`;
      if (!completedLines.has(lineId)) {
        const allMarked = [0, 1, 2, 3, 4].every(row => markedNumbers.has(board[row][col]));
        if (allMarked) {
          completedLines.add(lineId);
        }
      }
    }

    totalLines = completedLines.size;
    return totalLines;
  }

  /**
   * Get room state (safe for sending to clients).
   */
  getRoomState(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    return {
      id: room.id,
      phase: room.phase,
      players: room.players.map(p => ({
        id: p.id,
        role: p.role,
        name: p.name,
      })),
      readyStatus: room.readyStatus,
      markedNumbers: Array.from(room.markedNumbers),
      lineCount: room.lineCount,
      winner: room.winner,
      currentTurnPlayerId: room.currentTurnPlayerId,
    };
  }

  /**
   * Get a specific player's board (for sending only their board to them).
   */
  getPlayerBoard(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    return room.boards[playerId] || null;
  }

  /**
   * Handle player disconnect — starts a 30-second grace period.
   */
  handleDisconnect(socketId, io) {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (!room) return;

    const player = room.players.find(p => p.socketId === socketId);
    if (!player) return;

    // Notify the other player
    io.to(roomId).emit('playerDisconnected', { playerId: player.id, name: player.name });

    // Start a 30-second grace period
    const timer = setTimeout(() => {
      // If still disconnected after 30s, end the game
      const currentRoom = this.rooms.get(roomId);
      if (currentRoom && currentRoom.phase !== 'gameOver') {
        const otherPlayer = currentRoom.players.find(p => p.id !== player.id);
        if (otherPlayer) {
          currentRoom.winner = otherPlayer.id;
          currentRoom.phase = 'gameOver';
          io.to(roomId).emit('gameOver', {
            winner: otherPlayer.id,
            reason: 'opponent_disconnected',
          });
        }
      }
      this.disconnectTimers.delete(player.id);
    }, 30000);

    this.disconnectTimers.set(player.id, timer);
    this.socketToRoom.delete(socketId);
  }

  /**
   * Handle player reconnect — clears the grace period and updates socket ID.
   */
  handleReconnect(roomId, playerId, newSocketId) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };

    const player = room.players.find(p => p.id === playerId);
    if (!player) return { error: 'Player not found in room' };

    // Clear disconnect timer
    if (this.disconnectTimers.has(playerId)) {
      clearTimeout(this.disconnectTimers.get(playerId));
      this.disconnectTimers.delete(playerId);
    }

    // Update socket ID
    player.socketId = newSocketId;
    this.socketToRoom.set(newSocketId, roomId);

    return { success: true, room: this.getRoomState(roomId), board: room.boards[playerId] };
  }

  /**
   * Clean up a room.
   */
  deleteRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (room) {
      room.players.forEach(p => {
        this.socketToRoom.delete(p.socketId);
        if (this.disconnectTimers.has(p.id)) {
          clearTimeout(this.disconnectTimers.get(p.id));
          this.disconnectTimers.delete(p.id);
        }
      });
      this.rooms.delete(roomId);
    }
  }
}

module.exports = new GameManager();
