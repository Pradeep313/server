import net from "node:net";
import dns from "node:dns/promises";

function readExact(socket, length, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };

    const onData = (chunk) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length >= length) {
        cleanup();
        const result = buffer.subarray(0, length);
        const leftover = buffer.subarray(length);
        if (leftover.length > 0) {
          socket.unshift(leftover);
        }
        resolve(result);
      }
    };

    const onError = (err) => {
      cleanup();
      reject(err);
    };

    const onClose = () => {
      cleanup();
      reject(new Error("SOCKS connection closed unexpectedly"));
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        cleanup();
        reject(new Error("SOCKS handshake timeout"));
      }, timeoutMs);
    }

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

function parseAddressString(addr) {
  const lastColon = addr.lastIndexOf(":");
  if (lastColon === -1) throw new Error(`invalid proxy address: ${addr}`);
  let host = addr.slice(0, lastColon);
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  const port = Number(addr.slice(lastColon + 1));
  return { host, port };
}

export class SocksClient {
  constructor(options = {}) {
    this.version = String(options.Type || options.version || "5").toLowerCase();
    this.address = options.Address || options.address || "";
    this.username = options.Username || options.username || "";
    this.password = options.Password || options.password || "";
  }

  getNormalizedVersion() {
    switch (this.version) {
      case "5":
      case "socks":
      case "socks5":
      case "":
        return "5";
      case "4a":
      case "socks4a":
        return "4a";
      case "4":
      case "socks4":
        return "4";
      default:
        throw new Error(`socks: unknown SOCKS version: ${this.version}`);
    }
  }

  async connect(targetHost, targetPort, baseConnect) {
    const proxy = parseAddressString(this.address);
    const socket = await baseConnect(proxy.host, proxy.port);
    try {
      const ver = this.getNormalizedVersion();
      if (ver === "5") {
        await this.handshake5(socket, targetHost, targetPort);
      } else if (ver === "4a") {
        await this.handshake4A(socket, targetHost, targetPort);
      } else {
        await this.handshake4(socket, targetHost, targetPort);
      }
      return socket;
    } catch (err) {
      socket.destroy();
      throw err;
    }
  }

  async handshake5(socket, host, port) {
    const hasAuth = Boolean(this.username || this.password);
    const methods = hasAuth ? [0x00, 0x02] : [0x00];
    socket.write(Buffer.from([0x05, methods.length, ...methods]));

    const resp = await readExact(socket, 2);
    if (resp[0] !== 0x05) {
      throw new Error(`socks: expected server version 5, got ${resp[0]}`);
    }
    if (resp[1] === 0x02) {
      if (!hasAuth) throw new Error("socks: server requires username/password auth");
      const userBuf = Buffer.from(this.username, "utf8");
      const passBuf = Buffer.from(this.password, "utf8");
      const authReq = Buffer.concat([
        Buffer.from([0x01, userBuf.length]),
        userBuf,
        Buffer.from([passBuf.length]),
        passBuf,
      ]);
      socket.write(authReq);
      const authResp = await readExact(socket, 2);
      if (authResp[1] !== 0x00) {
        throw new Error("socks: username/password authentication failed");
      }
    } else if (resp[1] === 0xff) {
      throw new Error("socks: server responded no acceptable methods");
    } else if (resp[1] !== 0x00) {
      throw new Error(`socks: unsupported auth method ${resp[1]}`);
    }

    let addrPart;
    if (net.isIPv4(host)) {
      addrPart = Buffer.from([0x01, ...host.split(".").map(Number)]);
    } else if (net.isIPv6(host)) {
      // Fall back to domain or resolve 16 bytes
      const hostBuf = Buffer.from(host, "utf8");
      addrPart = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
    } else {
      const hostBuf = Buffer.from(host, "utf8");
      addrPart = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
    }
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(port, 0);

    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrPart, portBuf]));

    const replyHead = await readExact(socket, 4);
    if (replyHead[0] !== 0x05) {
      throw new Error(`socks: expected server version 5, got ${replyHead[0]}`);
    }
    if (replyHead[1] !== 0x00) {
      throw new Error(`socks: fail to connect destination through SOCKS5, code: ${replyHead[1]}`);
    }
    const atyp = replyHead[3];
    if (atyp === 0x01) {
      await readExact(socket, 4 + 2);
    } else if (atyp === 0x03) {
      const [len] = await readExact(socket, 1);
      await readExact(socket, len + 2);
    } else if (atyp === 0x04) {
      await readExact(socket, 16 + 2);
    }
  }

  async handshake4(socket, host, port) {
    let ipStr = host;
    if (!net.isIPv4(ipStr)) {
      if (net.isIPv6(ipStr)) {
        throw new Error(`socks: IPv6 is not supported in SOCKS4: ${host}`);
      }
      const resolved = await dns.resolve4(host);
      if (!resolved || resolved.length === 0) {
        throw new Error(`socks: cannot resolve IPv4 for ${host}`);
      }
      ipStr = resolved[0];
    }
    const ipBytes = Buffer.from(ipStr.split(".").map(Number));
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(port, 0);
    const userBuf = Buffer.from(this.username, "utf8");
    socket.write(Buffer.concat([Buffer.from([0x04, 0x01]), portBuf, ipBytes, userBuf, Buffer.from([0x00])]));
    await this.handleResponse4(socket);
  }

  async handshake4A(socket, host, port) {
    if (net.isIPv4(host)) {
      return this.handshake4(socket, host, port);
    }
    if (net.isIPv6(host)) {
      throw new Error(`socks: IPv6 is not supported in SOCKS4a: ${host}`);
    }
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(port, 0);
    const userBuf = Buffer.from(this.username, "utf8");
    const hostBuf = Buffer.from(host, "utf8");
    socket.write(
      Buffer.concat([
        Buffer.from([0x04, 0x01]),
        portBuf,
        Buffer.from([0x00, 0x00, 0x00, 233]),
        userBuf,
        Buffer.from([0x00]),
        hostBuf,
        Buffer.from([0x00]),
      ])
    );
    await this.handleResponse4(socket);
  }

  async handleResponse4(socket) {
    const resp = await readExact(socket, 2);
    if (resp[0] !== 0x00 && resp[0] !== 0x04) {
      throw new Error(`socks: expected response version 0, got ${resp[0]}`);
    }
    if (resp[1] !== 0x5a) {
      throw new Error(`socks: SOCKS4 request rejected, code: ${resp[1]}`);
    }
    await readExact(socket, 6);
  }
}
