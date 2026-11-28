import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { ZBProxyInstance } from "../src/zbproxy.js";
import { Logger } from "../src/common/logger.js";
import { CachedConn } from "../src/common/cachedConn.js";
import {
  BufferReader,
  INTENT_LOGIN,
  INTENT_STATUS,
  buildMCPacket,
  encodeMCString,
  encodeVarInt,
  readVarIntFromConn,
} from "../src/common/mcprotocol.js";

function buildHandshake(protoVer, host, port, intent) {
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port, 0);
  return buildMCPacket(0, [encodeVarInt(protoVer), encodeMCString(host), portBuf, Buffer.from([intent])]);
}

function buildLoginStart(playerName) {
  return buildMCPacket(0, [encodeMCString(playerName)]);
}

function createMockMinecraftServer() {
  const receivedConnections = [];
  const server = net.createServer((socket) => {
    const conn = new CachedConn(socket);
    (async () => {
      const { value: hsLen } = await readVarIntFromConn(conn, 5000);
      const hsBuf = await conn.peek(hsLen, 5000);
      const hsReader = new BufferReader(hsBuf);
      const hsId = hsReader.readByte();
      const protocolVersion = hsReader.readVarInt();
      const hostname = hsReader.readString();
      const port = hsReader.readUInt16BE();
      const intent = hsReader.readByte();

      const info = { hsId, protocolVersion, hostname, port, intent };

      if (intent === INTENT_STATUS) {
        await conn.peek(2, 5000); // 0x01 0x00
        receivedConnections.push(info);
        const motdJson = JSON.stringify({
          version: { name: "MockHypixel", protocol: protocolVersion },
          players: { max: 100000, online: 42000 },
          description: { text: "Mock Hypixel Network" },
        });
        socket.write(buildMCPacket(0, [encodeMCString(motdJson)]));
        const { value: pingLen } = await readVarIntFromConn(conn, 5000);
        const pingBody = await conn.peek(pingLen, 5000);
        socket.write(Buffer.concat([encodeVarInt(pingLen), pingBody]));
        socket.end();
      } else if (intent === INTENT_LOGIN) {
        const { value: loginLen } = await readVarIntFromConn(conn, 5000);
        const loginBuf = await conn.peek(loginLen, 5000);
        const loginReader = new BufferReader(loginBuf);
        loginReader.readByte();
        info.playerName = loginReader.readString(16);
        receivedConnections.push(info);

        // Echo any subsequent bytes back to client to verify bidirectional relay
        const remaining = conn.consumeRemainingCache();
        conn.detach();
        if (remaining.length > 0) socket.write(remaining);
        socket.pipe(socket);
      }
    })().catch(() => {
      socket.destroy();
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port, receivedConnections });
    });
  });
}

function connectAsync(port, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ port, host });
    sock.once("connect", () => resolve(sock));
    sock.once("error", reject);
  });
}

test("ZBProxy end-to-end: Hypixel hostname rewrite, FML preservation, custom MOTD, kick, and bidirectional relay", async () => {
  const mock = await createMockMinecraftServer();

  // Allocate an ephemeral port for the proxy
  const tempSrv = net.createServer();
  const proxyPort = await new Promise((resolve) => {
    tempSrv.listen(0, "127.0.0.1", () => {
      const p = tempSrv.address().port;
      tempSrv.close(() => resolve(p));
    });
  });

  const config = {
    Log: { Level: "error" },
    Services: [{ Name: "Hypixel-in", Listen: proxyPort, ListenHost: "127.0.0.1" }],
    Router: {
      Rules: [
        { Type: "always", Sniff: ["minecraft"] },
        {
          Type: "ServiceName",
          Parameter: "Hypixel-in",
          Rewrite: {
            Minecraft: {
              Hostname: "mc.hypixel.net",
              Port: 25565,
            },
          },
          Outbound: "Hypixel-out",
        },
      ],
      DefaultOutbound: "RESET",
    },
    Outbounds: [
      {
        Name: "Hypixel-out",
        TargetAddress: "127.0.0.1",
        TargetPort: mock.port,
        Minecraft: {
          IgnoreSRVRedirect: true,
          OnlineCount: { Max: 20, Online: -1, EnableMaxLimit: false },
          NameAccess: { Mode: "block", ListTags: ["banned"], LowerCase: true },
          MotdFavicon: "{DEFAULT_MOTD}",
          MotdDescription: "§d{NAME} §a{HOST}:{PORT}",
        },
      },
    ],
    Lists: {
      banned: ["evilplayer"],
    },
  };

  const instance = new ZBProxyInstance({
    config,
    logger: new Logger("error"),
  });
  await instance.start();

  try {
    // 1. Test custom MOTD + Ping/Pong
    {
      const sock = await connectAsync(proxyPort);
      const conn = new CachedConn(sock);
      sock.write(
        Buffer.concat([
          buildHandshake(765, "my.proxy.local", proxyPort, INTENT_STATUS),
          Buffer.from([0x01, 0x00]),
        ])
      );
      const { value: respLen } = await readVarIntFromConn(conn, 5000);
      const respBody = await conn.peek(respLen, 5000);
      const reader = new BufferReader(respBody);
      assert.equal(reader.readByte(), 0);
      const motd = JSON.parse(reader.readString());
      assert.equal(motd.description.text, `§dHypixel-out §a127.0.0.1:${mock.port}`);
      assert.ok(motd.favicon.startsWith("data:image/png;base64,"));

      const pingPayload = Buffer.from([0x01, 0, 1, 2, 3, 4, 5, 6, 7]);
      sock.write(Buffer.concat([encodeVarInt(pingPayload.length), pingPayload]));
      const { value: pongLen } = await readVarIntFromConn(conn, 5000);
      const pongBody = await conn.peek(pongLen, 5000);
      assert.deepEqual(pongBody, pingPayload);
      sock.destroy();
    }

    // 2. Test blocked player receives Minecraft Kick JSON packet
    {
      const sock = await connectAsync(proxyPort);
      const conn = new CachedConn(sock);
      sock.write(
        Buffer.concat([
          buildHandshake(765, "my.proxy.local", proxyPort, INTENT_LOGIN),
          buildLoginStart("EvilPlayer"),
        ])
      );
      const { value: kickLen } = await readVarIntFromConn(conn, 5000);
      const kickBody = await conn.peek(kickLen, 5000);
      const reader = new BufferReader(kickBody);
      assert.equal(reader.readByte(), 0);
      const msg = JSON.parse(reader.readString());
      assert.ok(JSON.stringify(msg).includes("Connection Rejected"));
      sock.destroy();
    }

    // 3. Test valid player login rewrites Hostname -> mc.hypixel.net:25565 and preserves FML suffix + relays data
    {
      const sock = await connectAsync(proxyPort);
      const conn = new CachedConn(sock);
      sock.write(
        Buffer.concat([
          buildHandshake(758, "my.proxy.local\x00FML2\0", proxyPort, INTENT_LOGIN),
          buildLoginStart("GoodPlayer"),
          Buffer.from("HELLO_HYPIXEL"),
        ])
      );

      const echoed = await conn.peek(Buffer.byteLength("HELLO_HYPIXEL"), 5000);
      assert.equal(echoed.toString("utf8"), "HELLO_HYPIXEL");
      assert.equal(instance.outboundMap.get("Hypixel-out").onlineCount, 1);

      sock.destroy();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(instance.outboundMap.get("Hypixel-out").onlineCount, 0);

      assert.equal(mock.receivedConnections.length, 1);
      assert.equal(mock.receivedConnections[0].hostname, "mc.hypixel.net\x00FML2\0");
      assert.equal(mock.receivedConnections[0].port, 25565);
      assert.equal(mock.receivedConnections[0].playerName, "GoodPlayer");
    }
  } finally {
    await instance.stop();
    await new Promise((resolve) => mock.server.close(resolve));
  }
});
