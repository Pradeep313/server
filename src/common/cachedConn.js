export class CachedConn {
  /**
   * Wraps a net.Socket so protocol sniffers can peek, rewind, and inspect
   * inbound bytes before handing off to zero-loss bidirectional streaming.
   */
  constructor(socket) {
    this.socket = socket;
    this.cache = Buffer.alloc(0);
    this.readPos = 0;
    this.ended = socket.readableEnded || false;
    this.closed = socket.destroyed || false;
    this.socketError = null;
    this.waiters = [];
    this.timeoutTimer = null;
    this.handedOff = false;

    this._onData = (chunk) => {
      if (this.handedOff) return;
      this.cache = this.cache.length === 0 ? chunk : Buffer.concat([this.cache, chunk]);
      this._notifyWaiters();
    };

    this._onEnd = () => {
      this.ended = true;
      this._notifyWaiters();
    };

    this._onClose = () => {
      this.closed = true;
      this.ended = true;
      this._notifyWaiters();
    };

    this._onError = (err) => {
      this.socketError = err;
      this.ended = true;
      this._notifyWaiters();
    };

    socket.on("data", this._onData);
    socket.on("end", this._onEnd);
    socket.on("close", this._onClose);
    socket.on("error", this._onError);
  }

  currentPosition() {
    return this.readPos;
  }

  rewind(position) {
    if (position >= 0 && position <= this.cache.length) {
      this.readPos = position;
    }
  }

  available() {
    return this.cache.length - this.readPos;
  }

  consumeRemainingCache() {
    if (this.readPos >= this.cache.length) {
      this.cache = Buffer.alloc(0);
      this.readPos = 0;
      return Buffer.alloc(0);
    }
    const remaining = this.cache.subarray(this.readPos);
    this.cache = Buffer.alloc(0);
    this.readPos = 0;
    return remaining;
  }

  _notifyWaiters() {
    if (this.waiters.length === 0) return;
    const current = this.waiters;
    this.waiters = [];
    for (const resolve of current) {
      resolve();
    }
  }

  _waitForData(timeoutMs) {
    if (this.socketError) {
      return Promise.reject(this.socketError);
    }
    if (this.ended || this.closed) {
      return Promise.reject(new Error("EOF"));
    }
    return new Promise((resolve, reject) => {
      let timer = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        if (this.socketError) {
          reject(this.socketError);
        } else {
          resolve();
        }
      };
      this.waiters.push(done);
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          const idx = this.waiters.indexOf(done);
          if (idx !== -1) this.waiters.splice(idx, 1);
          reject(new Error("read timeout"));
        }, timeoutMs);
      }
    });
  }

  async peek(n, timeoutMs = 10000) {
    if (n < 0) {
      throw new Error(`negative read size: ${n}`);
    }
    if (n === 0) {
      return Buffer.alloc(0);
    }
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
    while (this.available() < n) {
      if (this.socketError) throw this.socketError;
      if (this.ended || this.closed) throw new Error("EOF");
      const remaining = deadline > 0 ? Math.max(1, deadline - Date.now()) : 0;
      await this._waitForData(remaining);
    }
    const slice = this.cache.subarray(this.readPos, this.readPos + n);
    this.readPos += n;
    return slice;
  }

  async readByte(timeoutMs = 10000) {
    const buf = await this.peek(1, timeoutMs);
    return buf[0];
  }

  async peekUntil(delimiters, timeoutMs = 10000) {
    const delimBufs = delimiters.map((d) => (Buffer.isBuffer(d) ? d : Buffer.from(d)));
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;

    while (true) {
      const searchSlice = this.cache.subarray(this.readPos);
      let earliestIdx = -1;
      let matchedDelim = null;
      for (const delim of delimBufs) {
        const idx = searchSlice.indexOf(delim);
        if (idx >= 0 && (earliestIdx === -1 || idx < earliestIdx)) {
          earliestIdx = idx;
          matchedDelim = delim;
        }
      }
      if (earliestIdx >= 0) {
        const result = searchSlice.subarray(0, earliestIdx);
        this.readPos += earliestIdx + matchedDelim.length;
        return { data: result, delimiter: matchedDelim };
      }
      if (this.socketError) throw this.socketError;
      if (this.ended || this.closed) throw new Error("EOF");
      const remaining = deadline > 0 ? Math.max(1, deadline - Date.now()) : 0;
      await this._waitForData(remaining);
    }
  }

  detach() {
    if (this.handedOff) return;
    this.handedOff = true;
    this.socket.off("data", this._onData);
    this.socket.off("end", this._onEnd);
    this.socket.off("close", this._onClose);
    this.socket.off("error", this._onError);
  }

  destroy(immediateReset = false) {
    this.detach();
    if (immediateReset && typeof this.socket.resetAndDestroy === "function") {
      try {
        this.socket.resetAndDestroy();
        return;
      } catch {
        // Fallback to normal destroy
      }
    }
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
  }

  end(data) {
    this.detach();
    if (!this.socket.destroyed) {
      if (data) {
        this.socket.end(data);
      } else {
        this.socket.end();
      }
    }
  }
}

/**
 * Relays traffic bidirectionally between remoteSocket and localCachedConn.
 * Any initialBuffers (e.g. rewritten Minecraft handshake + remaining sniff cache)
 * are written to remoteSocket first without losing a single byte.
 */
export function relayBidirectional(remoteSocket, localCachedConn, initialBuffers = []) {
  return new Promise((resolve, reject) => {
    const localSocket = localCachedConn.socket;
    const remainingCache = localCachedConn.consumeRemainingCache();
    localCachedConn.detach();

    const initialList = [];
    for (const buf of initialBuffers) {
      if (buf && buf.length > 0) initialList.push(buf);
    }
    if (remainingCache.length > 0) {
      initialList.push(remainingCache);
    }

    if (initialList.length > 0 && !remoteSocket.destroyed) {
      const combined = initialList.length === 1 ? initialList[0] : Buffer.concat(initialList);
      remoteSocket.write(combined);
    }

    let settled = false;
    let firstError = null;

    const cleanup = (err) => {
      if (err && !firstError && err.code !== "ECONNRESET" && err.code !== "EPIPE") {
        firstError = err;
      }
      if (!localSocket.destroyed) localSocket.destroy();
      if (!remoteSocket.destroyed) remoteSocket.destroy();
      if (!settled) {
        settled = true;
        if (firstError) reject(firstError);
        else resolve();
      }
    };

    localSocket.on("error", cleanup);
    remoteSocket.on("error", cleanup);

    localSocket.on("close", () => cleanup(null));
    remoteSocket.on("close", () => cleanup(null));

    if (localCachedConn.ended) {
      if (!remoteSocket.destroyed) remoteSocket.end();
    } else {
      localSocket.pipe(remoteSocket);
    }
    remoteSocket.pipe(localSocket);
  });
}
