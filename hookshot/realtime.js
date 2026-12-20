const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { createSubscriberConnection, FEED_CHANNEL } = require('./config/redis');

function initRealtime(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: 'http://localhost:5173', credentials: true },
  });

  // Runs once for every connection attempt, BEFORE the socket is accepted.
  // Same JWT rules as middleware/authMiddleware.js: same secret, signature and expiry.
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required.'));

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.data.userId = String(decoded.id);      // the ONLY source of the user's identity
      socket.data.tokenExp = decoded.exp;
      next();
    } catch (err) {
      next(new Error('Invalid or expired token.'));
    }
  });

  io.on('connection', (socket) => {
    // The server picks the room from the verified token. There is no "join" event a client could use.
    socket.join(`tenant:${socket.data.userId}`);

    // A socket must not outlive its token (Task 3 tokens last 15 minutes)
    const msLeft = socket.data.tokenExp * 1000 - Date.now();
    const timer = setTimeout(() => socket.disconnect(true), Math.max(msLeft, 0));
    socket.on('disconnect', () => clearTimeout(timer));
  });

  // The dedicated subscriber connection: used for nothing except subscribing to the feed
  const subscriber = createSubscriberConnection();
  subscriber
    .subscribe(FEED_CHANNEL)
    .then(() => console.log(`[realtime] subscribed to ${FEED_CHANNEL}`))
    .catch((err) => console.error('[realtime] subscribe failed:', err.message));

  subscriber.on('message', (channel, raw) => {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message?.userId || !message.delivery) return;

    // Forward ONLY to the room of the user the delivery belongs to
    io.to(`tenant:${message.userId}`).emit('delivery:update', message.delivery);
  });

  return io;
}

module.exports = { initRealtime };