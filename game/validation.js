/**
 * Server-side validation helpers for the Bingo game.
 * Ensures all game actions are legitimate before processing.
 */

/**
 * Validates a submitted 5×5 board.
 * - Must be a 5×5 array
 * - Must contain exactly the numbers 1–25 with no duplicates
 */
function validateBoard(board) {
  if (!Array.isArray(board) || board.length !== 5) {
    return { valid: false, error: 'Board must be a 5×5 grid' };
  }

  const seen = new Set();

  for (let row = 0; row < 5; row++) {
    if (!Array.isArray(board[row]) || board[row].length !== 5) {
      return { valid: false, error: `Row ${row} must have exactly 5 numbers` };
    }

    for (let col = 0; col < 5; col++) {
      const num = board[row][col];

      if (typeof num !== 'number' || num < 1 || num > 25 || !Number.isInteger(num)) {
        return { valid: false, error: `Invalid number at [${row}][${col}]: ${num}` };
      }

      if (seen.has(num)) {
        return { valid: false, error: `Duplicate number: ${num}` };
      }

      seen.add(num);
    }
  }

  if (seen.size !== 25) {
    return { valid: false, error: 'Board must contain all numbers from 1 to 25' };
  }

  return { valid: true };
}

/**
 * Validates a number click action.
 * - Number must be 1–25
 * - Number must not already be marked
 * - Game must be in 'playing' phase
 */
function validateMove(room, number, playerId) {
  if (room.phase !== 'playing') {
    return { valid: false, error: 'Game is not in progress' };
  }

  if (typeof number !== 'number' || number < 1 || number > 25 || !Number.isInteger(number)) {
    return { valid: false, error: `Invalid number: ${number}` };
  }

  if (room.markedNumbers.has(number)) {
    return { valid: false, error: `Number ${number} already marked` };
  }

  if (!room.players.some((p) => p.id === playerId)) {
    return { valid: false, error: 'Player not in this room' };
  }

  const player = room.players.find((entry) => entry.id === playerId);
  if (player?.isConnected === false) {
    return { valid: false, error: 'Player is disconnected' };
  }

  if (room.players.some((entry) => entry.isConnected === false)) {
    return { valid: false, error: 'A player is reconnecting. Please wait.' };
  }

  if (room.phase === 'gameOver') {
    return { valid: false, error: 'Game is already over' };
  }

  if (room.placements?.some((entry) => entry.playerId === playerId)) {
    return { valid: false, error: 'You already finished. Keep watching the game.' };
  }

  if (room.currentTurnPlayerId !== playerId) {
    return { valid: false, error: 'Wait for your turn' };
  }

  return { valid: true };
}

module.exports = { validateBoard, validateMove };
