/**
 * Socket.IO event handlers.
 */
const gameManager = require('../game/GameManager');

function emitRoomState(io, roomId) {
  io.to(roomId).emit('roomStateUpdated', {
    roomState: gameManager.getRoomState(roomId),
  });
}

function registerHandlers(io, socket) {
  socket.on('createRoom', ({ maxPlayers, playerName } = {}, callback) => {
    const { room, playerId } = gameManager.createRoom(socket.id, maxPlayers, playerName);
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
  });

  socket.on('joinRoom', ({ roomId, playerName }, callback) => {
    if (!roomId) {
      const err = { error: 'Room ID is required' };
      if (typeof callback === 'function') callback(err);
      return;
    }

    const result = gameManager.joinRoom(roomId.toUpperCase(), socket.id, playerName);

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

    io.to(result.room.id).emit('playerJoined', {
      roomState: gameManager.getRoomState(result.room.id),
    });
    emitRoomState(io, result.room.id);
  });

  socket.on('submitBoard', ({ roomId, playerId, board }, callback) => {
    const result = gameManager.submitBoard(roomId, playerId, board);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    if (typeof callback === 'function') callback({ success: true });
  });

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
    emitRoomState(io, roomId);

    if (typeof callback === 'function') callback({ success: true });
  });

  socket.on('startGame', ({ roomId, playerId }, callback) => {
    const result = gameManager.startGame(roomId, playerId);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    const room = gameManager.rooms.get(roomId);
    room.players.forEach((player) => {
      const playerSocket = io.sockets.sockets.get(player.socketId);
      if (playerSocket) {
        playerSocket.emit('gameStarted', {
          board: gameManager.getPlayerBoard(roomId, player.id),
          roomState: gameManager.getRoomState(roomId),
        });
      }
    });
    emitRoomState(io, roomId);

    if (typeof callback === 'function') callback({ success: true });
  });

  socket.on('numberClicked', ({ roomId, playerId, number }, callback) => {
    const result = gameManager.markNumber(roomId, playerId, number);

    if (result.error) {
      const err = { error: result.error };
      if (typeof callback === 'function') callback(err);
      socket.emit('error', err);
      return;
    }

    io.to(roomId).emit('numberMarked', {
      number: result.number,
      markedBy: result.markedBy,
      markedNumbers: result.markedNumbers,
      lineUpdates: result.lineUpdates,
      placements: result.placements,
      newlyFinished: result.newlyFinished,
      roomState: gameManager.getRoomState(roomId),
    });

    if (result.newlyFinished?.length > 0 && !result.gameOver) {
      io.to(roomId).emit('playerFinished', {
        finishedPlayers: result.newlyFinished,
        roomState: gameManager.getRoomState(roomId),
      });
    }

    if (result.gameOver) {
      io.to(roomId).emit('gameOver', {
        winner: result.winner,
        reason: 'bingo',
        lineUpdates: result.lineUpdates,
        roomState: gameManager.getRoomState(roomId),
      });
    }

    if (typeof callback === 'function') callback({ success: true });
  });

  socket.on('reconnectPlayer', ({ roomId, playerId }, callback) => {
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

    io.to(roomId).emit('playerReconnected', {
      playerId,
      roomState: gameManager.getRoomState(roomId),
    });
    emitRoomState(io, roomId);

    if (typeof callback === 'function') callback({ success: true });
  });

  socket.on('disconnect', () => {
    gameManager.handleDisconnect(socket.id, io);
  });
}

module.exports = { registerHandlers };
