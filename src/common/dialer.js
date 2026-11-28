import net from "node:net";
import dns from "node:dns/promises";
import { SocksClient } from "./socks.js";
import {
  PP_VERSION_UNSPECIFIED,
  PP_VERSION_1,
  PP_VERSION_2,
  encodeProxyProtocolHeader,
} from "./proxyprotocol.js";

export function connectTCP(host, port, socketOptions = null, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const options = {
      host,
      port: Number(port),
      noDelay: socketOptions?.TCPNoDelay !== undefined ? Boolean(socketOptions.TCPNoDelay) : true,
    };
    if (socketOptions?.SendThrough) {
      options.localAddress = socketOptions.SendThrough;
    }

    const socket = net.createConnection(options);
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error(`TCP connect timeout to ${host}:${port}`));
      }
    }, timeoutMs);

    socket.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socketOptions?.KeepAlive !== false) {
        socket.setKeepAlive(true, (socketOptions?.KeepAliveInterval || 15) * 1000);
      }
      resolve(socket);
    });

    socket.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

export async function connectWithSRV(host, port, serviceName, socketOptions = null) {
  if (serviceName && !net.isIP(host)) {
    try {
      const records = await dns.resolveSrv(`_${serviceName}._tcp.${host}`);
      if (records && records.length > 0) {
        // Sort by priority asc, then weight desc
        records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
        for (const record of records) {
          try {
            return await connectTCP(record.name, record.port, socketOptions);
          } catch {
            // Try next SRV record
          }
        }
      }
    } catch {
      // Fallback to direct connect if no SRV record exists
    }
  }
  return connectTCP(host, port, socketOptions);
}

export function buildOutboundDialer(config, provider) {
  let baseDial = async (host, port, metadata) => {
    if (metadata?.srvServiceName) {
      return connectWithSRV(host, port, metadata.srvServiceName, config.SocketOptions);
    }
    return connectTCP(host, port, config.SocketOptions);
  };

  if (config.Dialer) {
    if (config.SocketOptions) {
      throw new Error("socket options are not available when dialer is specified");
    }
    const chainedOutbound = provider.findOutboundByName(config.Dialer);
    baseDial = async (host, port, metadata) => chainedOutbound.dial(host, port, metadata);
  }

  const ppVer = config.ProxyProtocolVersion || PP_VERSION_UNSPECIFIED;
  if (ppVer !== PP_VERSION_UNSPECIFIED && ppVer !== PP_VERSION_1 && ppVer !== PP_VERSION_2) {
    throw new Error(`invalid proxy protocol version: ${ppVer}`);
  }

  let dial = baseDial;
  const proxyType = config.ProxyOptions?.Type;
  if (proxyType === "socks" || proxyType === "socks5" || proxyType === "socks4a" || proxyType === "socks4") {
    const socks = new SocksClient(config.ProxyOptions);
    const underlying = dial;
    dial = async (host, port, metadata) => socks.connect(host, port, (h, p) => underlying(h, p, metadata));
  }

  return async (host, port, metadata) => {
    const conn = await dial(host, port, metadata);
    if (ppVer !== PP_VERSION_UNSPECIFIED && metadata?.sourceIp) {
      try {
        const header = encodeProxyProtocolHeader(
          ppVer,
          metadata.sourceIp,
          metadata.sourcePort || 0,
          conn.localAddress || (net.isIPv6(metadata.sourceIp) ? "::" : "0.0.0.0"),
          conn.localPort || 0
        );
        conn.write(header);
      } catch (err) {
        conn.destroy();
        throw err;
      }
    }
    return conn;
  };
}
