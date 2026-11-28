import test from "node:test";
import assert from "node:assert/strict";
import { DomainMatcher } from "../src/common/domainMatcher.js";
import { IPMatcher, getIPVersion, normalizeIP } from "../src/common/ipMatcher.js";
import {
  BufferReader,
  INTENT_LOGIN,
  INTENT_STATUS,
  buildMCPacket,
  encodeMCString,
  encodeVarInt,
} from "../src/common/mcprotocol.js";
import {
  PP_VERSION_1,
  PP_VERSION_2,
  encodeProxyProtocolHeader,
  readProxyProtocolHeader,
} from "../src/common/proxyprotocol.js";
import { CachedConn } from "../src/common/cachedConn.js";
import { EventEmitter } from "node:events";
import { buildListMap } from "../src/route/router.js";
import { createRule } from "../src/route/rules.js";
import { MinecraftMetadata } from "../src/protocol/minecraft/sniff.js";
import { ConfigManager } from "../src/config/loader.js";
import { Logger } from "../src/common/logger.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("VarInt encoding and decoding roundtrip", () => {
  for (const val of [0, 1, 127, 128, 765, 25565, 2147483647, -1]) {
    const encoded = encodeVarInt(val);
    const reader = new BufferReader(encoded);
    assert.equal(reader.readVarInt(), val);
    assert.equal(reader.remaining(), 0);
  }
});

test("Minecraft packet build and parse", () => {
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(25565, 0);
  const pkt = buildMCPacket(0, [encodeVarInt(765), encodeMCString("play.example.com"), portBuf, Buffer.from([INTENT_LOGIN])]);
  const reader = new BufferReader(pkt);
  const len = reader.readVarInt();
  assert.equal(len, pkt.length - encodeVarInt(len).length);
  assert.equal(reader.readByte(), 0);
  assert.equal(reader.readVarInt(), 765);
  assert.equal(reader.readString(), "play.example.com");
  assert.equal(reader.readUInt16BE(), 25565);
  assert.equal(reader.readByte(), INTENT_LOGIN);
});

test("DomainMatcher matches exact, root, and suffix rules", () => {
  const matcher = new DomainMatcher(["exact.org"], ["hypixel.net", ".subonly.com"]);
  assert.equal(matcher.match("EXACT.org"), true);
  assert.equal(matcher.match("sub.exact.org"), false);
  assert.equal(matcher.match("hypixel.net"), true);
  assert.equal(matcher.match("mc.hypixel.net"), true);
  assert.equal(matcher.match("nothypixel.net"), false);
  assert.equal(matcher.match("subonly.com"), false);
  assert.equal(matcher.match("a.subonly.com"), true);
});

test("IPMatcher and IP normalization", () => {
  assert.equal(normalizeIP("::ffff:192.168.1.5"), "192.168.1.5");
  assert.equal(getIPVersion("::ffff:192.168.1.5"), 4);
  assert.equal(getIPVersion("2001:db8::1"), 6);

  const matcher = new IPMatcher(["10.0.0.0/8", "192.168.1.42", "2001:db8::/32"]);
  assert.equal(matcher.contains("10.25.0.1"), true);
  assert.equal(matcher.contains("::ffff:192.168.1.42"), true);
  assert.equal(matcher.contains("192.168.1.43"), false);
  assert.equal(matcher.contains("2001:db8::abcd"), true);
  assert.equal(matcher.contains("2001:db9::1"), false);
});

test("PROXY protocol v1 and v2 roundtrip", async () => {
  for (const version of [PP_VERSION_1, PP_VERSION_2]) {
    const headerBytes = encodeProxyProtocolHeader(version, "203.0.113.10", 54321, "127.0.0.1", 25565);
    const fakeSocket = new EventEmitter();
    fakeSocket.destroyed = false;
    fakeSocket.readableEnded = false;
    fakeSocket.destroy = () => {
      fakeSocket.destroyed = true;
    };
    const cached = new CachedConn(fakeSocket);
    fakeSocket.emit("data", headerBytes);
    const parsed = await readProxyProtocolHeader(cached);
    assert.equal(parsed.version, version);
    assert.equal(parsed.sourceIp, "203.0.113.10");
    assert.equal(parsed.sourcePort, 54321);
  }
});

test("Router rules evaluate correctly", () => {
  const listMap = buildListMap({
    vip: ["Notch", "Alex"],
    blockedIps: ["198.51.100.0/24"],
  });

  const mc = new MinecraftMetadata();
  mc.originDestination = "proxy.myserver.net\x00FML\0";
  mc.playerName = "Notch";
  mc.nextState = INTENT_STATUS;

  const metadata = {
    serviceName: "Hypixel-in",
    sourceIp: "198.51.100.25",
    sourcePort: 40000,
    minecraft: mc,
  };

  assert.equal(createRule({ Type: "ServiceName", Parameter: "Hypixel-in" }, listMap).match(metadata), true);
  assert.equal(createRule({ Type: "SourceIP", Parameter: "list:blockedIps" }, listMap).match(metadata), true);
  assert.equal(createRule({ Type: "SourceIPVersion", Parameter: 4 }, listMap).match(metadata), true);
  assert.equal(createRule({ Type: "SourcePort", Parameter: [40000] }, listMap).match(metadata), true);
  assert.equal(
    createRule({ Type: "MinecraftHostname", Parameter: { DomainSuffix: "myserver.net" } }, listMap).match(metadata),
    true
  );
  assert.equal(
    createRule({ Type: "MinecraftPlayerName", Parameter: { Lists: ["list:vip"], LowerCase: false } }, listMap).match(
      metadata
    ),
    true
  );
  assert.equal(createRule({ Type: "MinecraftStatus" }, listMap).match(metadata), true);
  assert.equal(createRule({ Type: "MinecraftStatus", Invert: true }, listMap).match(metadata), false);
  assert.equal(
    createRule(
      {
        Type: "and",
        Parameter: [
          { Type: "ServiceName", Parameter: "Hypixel-in" },
          { Type: "MinecraftStatus" },
        ],
      },
      listMap
    ).match(metadata),
    true
  );
});

test("ConfigManager migrates single-service Listen port when SERVER_PORT is set", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zbproxy-cfg-"));
  const cfgPath = path.join(tmpDir, "ZBProxy.json");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({ Services: [{ Name: "Hypixel-in", Listen: 24719 }] }),
    "utf8"
  );

  const prevServerPort = process.env.SERVER_PORT;
  const prevUseEnvPort = process.env.USE_ENV_PORT;
  try {
    process.env.SERVER_PORT = "30120";
    delete process.env.USE_ENV_PORT;
    const cm1 = new ConfigManager(cfgPath, new Logger("error"), false);
    const loaded1 = cm1.load();
    assert.equal(loaded1.Services[0].Listen, 30120);

    process.env.USE_ENV_PORT = "false";
    const cm2 = new ConfigManager(cfgPath, new Logger("error"), false);
    const loaded2 = cm2.load();
    assert.equal(loaded2.Services[0].Listen, 24719);
  } finally {
    if (prevServerPort === undefined) delete process.env.SERVER_PORT;
    else process.env.SERVER_PORT = prevServerPort;
    if (prevUseEnvPort === undefined) delete process.env.USE_ENV_PORT;
    else process.env.USE_ENV_PORT = prevUseEnvPort;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
