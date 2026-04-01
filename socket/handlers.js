/**
 * Socket.IO event handlers.
 * Each handler validates input via GameManager, then emits results.
 */
const gameManager = require('../game/GameManager');

function registerHandlers(io, socket) {
  /**
   * CREATE ROOM — Host creates a new game room.
   * Emits: roomCreated (to host)
   */
  socket.on('createRoom', (callback) => {
    const { room, playerId } = gameManager.createRoom(socket.id);
    socket.join(room.id);

    const response = {
      roomId: room.id,
      playerId,
      role: 'host',
      roomState: gameManager.getRoomState(room.id),
    };

    if (typeof callback === 'function') {
      callback(response);
    }
    socket.emit('roomCreated', response);
  });

  /**
   * JOIN ROOM — Second player joins an existing room.
   * Emits: roomJoined (to joiner), playerJoined (to room)
   */
  socket.on('joinRoom', ({ roomId }, callback) => {
    if (!roomId) {
      const err = { error: 'Room ID is required' };
      if (typeof callback === 'function') callback(err);
      return;
    }

    const result = gameManager.joinRoom(roomId.toUpperCase(), socket.id);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    socket.join(result.room.id);

    const joinerResponse = {
      roomId: result.room.id,
      playerId: result.playerId,
      role: 'joiner',
      roomState: gameManager.getRoomState(result.room.id),
    };

    if (typeof callback === 'function') {
      callback(joinerResponse);
    }
    socket.emit('roomJoined', joinerResponse);

    // Notify all players in the room
    io.to(result.room.id).emit('playerJoined', {
      roomState: gameManager.getRoomState(result.room.id),
    });
  });

  /**
   * SUBMIT BOARD — Player submits their 5×5 number arrangement.
   * Emits: boardSubmitted (to player)
   */
  socket.on('submitBoard', ({ roomId, playerId, board }, callback) => {
    const result = gameManager.submitBoard(roomId, playerId, board);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    const response = { success: true };
    if (typeof callback === 'function') callback(response);
    socket.emit('boardSubmitted', response);
  });

  /**
   * PLAYER READY — Player indicates they're ready to play.
   * Emits: playerReady (to room)
   */
  socket.on('playerReady', ({ roomId, playerId }, callback) => {
    const result = gameManager.setReady(roomId, playerId);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    io.to(roomId).emit('playerReady', {
      playerId,
      allReady: result.allReady,
      roomState: gameManager.getRoomState(roomId),
    });

    if (typeof callback === 'function') callback({ success: true });
  });

  /**
   * START GAME — Host starts the game (both players must be ready).
   * Emits: gameStarted (to room) with each player's board
   */
  socket.on('startGame', ({ roomId, playerId }, callback) => {
    const result = gameManager.startGame(roomId, playerId);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    // Send each player their own board
    const room = gameManager.rooms.get(roomId);
    room.players.forEach(player => {
      const playerSocket = io.sockets.sockets.get(player.socketId);
      if (playerSocket) {
        playerSocket.emit('gameStarted', {
          board: gameManager.getPlayerBoard(roomId, player.id),
          roomState: gameManager.getRoomState(roomId),
        });
      }
    });

    if (typeof callback === 'function') callback({ success: true });
  });

  /**
   * NUMBER CLICKED — A player clicks a number to mark it.
   * Emits: numberMarked (to room), lineCompleted (to room), gameOver (to room)
   */
  socket.on('numberClicked', ({ roomId, playerId, number }, callback) => {
    const result = gameManager.markNumber(roomId, playerId, number);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    // Broadcast the marked number to all players
    io.to(roomId).emit('numberMarked', {
      number: result.number,
      markedBy: result.markedBy,
      markedNumbers: result.markedNumbers,
      lineUpdates: result.lineUpdates,
      roomState: gameManager.getRoomState(roomId),
    });

    // Check if any player completed new lines
    for (const [pid, count] of Object.entries(result.lineUpdates)) {
      if (count > 0) {
        io.to(roomId).emit('lineCompleted', {
          playerId: pid,
          lineCount: count,
        });
      }
    }

    // Check for winner
    if (result.winner) {
      io.to(roomId).emit('gameOver', {
        winner: result.winner,
        reason: 'bingo',
        lineUpdates: result.lineUpdates,
      });
    }

    if (typeof callback === 'function') callback({ success: true });
  });

  /**
   * RECONNECT — Player reconnects to an ongoing game.
   * Emits: reconnected (to player), playerReconnected (to room)
   */
  socket.on('reconnect_attempt', ({ roomId, playerId }, callback) => {
    const result = gameManager.handleReconnect(roomId, playerId, socket.id);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      return;
    }

    socket.join(roomId);

    socket.emit('reconnected', {
      roomState: result.room,
      board: result.board,
    });

    io.to(roomId).emit('playerReconnected', { playerId });
    if (typeof callback === 'function') callback({ success: true });
  });

  /**
   * DISCONNECT — Handle player disconnection.
   */
  socket.on('disconnect', () => {
    gameManager.handleDisconnect(socket.id, io);
  });
}

module.exports = { registerHandlers };
