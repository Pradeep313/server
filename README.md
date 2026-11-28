# ZBProxy (Node.js Edition)

A complete **Node.js** port of [layou233/ZBProxy](https://github.com/layou233/ZBProxy) (v3.1.0), pre-configured as a **Hypixel reverse proxy** (`mc.hypixel.net:25565`) and ready to host on a **Pterodactyl Node.js Panel** with **zero external npm dependencies**.

## Features

- **Hypixel Hostname Rewriting**: Rewrites the client's Minecraft handshake (`Hostname` + `Port`, preserving Forge/FML `\0FML\0` suffixes unless `IgnoreFMLSuffix` is enabled) to `mc.hypixel.net:25565` so players can join Hypixel directly through your proxy IP.
- **Custom & Passthrough MOTD**: Displays custom MOTD, favicon (`{DEFAULT_MOTD}`), live player count, and configurable `PingMode` (`""`, `"0ms"`, `"disconnect"`), or forwards Hypixel's native MOTD when `MotdFavicon` and `MotdDescription` are left empty (`""`).
- **Rule-Based Router**: Supports `always`, `and`, `or`, `ServiceName`, `SourceIPVersion`, `SourceIP`, `SourcePort`, `MinecraftHostname`, `MinecraftPlayerName`, `MinecraftStatus`, `MinecraftTransfer`, `Invert`, and `list:<tag>` lookups.
- **Access Control & Player Limiter**: IP allow/block lists, hostname allow/block lists, Minecraft username allow/block lists, and `OnlineCount.EnableMaxLimit`.
- **PROXY Protocol & SOCKS**: Supports inbound/outbound PROXY protocol v1 & v2, outbound SRV lookup (`_minecraft._tcp.<host>`), and SOCKS4 / SOCKS4a / SOCKS5 outbounds.
- **Hot Reload & Console Commands**: Automatically reloads `ZBProxy.json` when edited on disk, or via `reload` / `status` / `stop` commands in the Pterodactyl console.

---

## Hosting on Pterodactyl Node.js Panel

1. **Create a Node.js Server** on your Pterodactyl panel (Node.js **18+**, **20**, **22**, or **24** recommended).
2. **Upload all project files** (`index.js`, `package.json`, `ZBProxy.json`, and the `src/` folder) into the container root (`/home/container`).
3. **Startup Settings** (in Pterodactyl's **Startup** tab):
   - **Startup Command**: `node index.js` (or `npm start`)
   - **Main File / JS File**: `index.js`
   - **Auto Update / Git**: optional
   - No `npm install` is required because ZBProxy-NodeJS uses only built-in Node.js modules.
4. **Port Allocation (Automatic Migration)**:
   - Pterodactyl automatically passes your server's assigned port via `SERVER_PORT` (or `PORT`).
   - When `ZBProxy.json` has a single service, `SERVER_PORT` automatically overrides `Services[0].Listen` (even if `ZBProxy.json` has a previous server's port like `24719` or `25565`), so you can migrate files between Pterodactyl servers without editing `ZBProxy.json`.
   - Set `USE_ENV_PORT=false` to force the exact `Listen` port in `ZBProxy.json`, or `FORCE_ENV_PORT=true` when using `PORT` on non-Pterodactyl panels.
5. **Start the Server**:
   - Connect in Minecraft Java Edition using your Pterodactyl node's `IP:PORT` (or just `IP` if the allocation port is `25565`).

### Pterodactyl Console Commands

Type directly into the Pterodactyl server console:
- `status` — Show active services, outbounds, and current online player counts
- `reload` — Reload `ZBProxy.json` without restarting the container
- `stop` — Gracefully shut down the proxy

---

## Running Locally

```bash
node index.js
```

Run tests:

```bash
npm test
```

## Hypixel Configuration Notes (`ZBProxy.json`)

- **Default behavior**: Players connecting to your proxy are sniffed (`minecraft`), rewritten to `mc.hypixel.net:25565`, and relayed to `mc.hypixel.net:25565` with a custom MOTD.
- **Pass through Hypixel's real MOTD**: Set `"MotdFavicon": ""` and `"MotdDescription": ""` inside `Outbounds[0].Minecraft`.
- **Whitelist specific players**: Add a list under `"Lists": { "players": ["YourIGN"] }` and add `"NameAccess": { "Mode": "allow", "ListTags": ["players"], "LowerCase": true }` under `Outbounds[0].Minecraft`.
