import { randomBytes } from "node:crypto";
import { VERSION } from "../../version.js";

export const DEFAULT_MOTD_FAVICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAMAAACdt4HsAAAAAXNSR0IB2cksfwAAAAlwSFlzAAALEwAACxMBAJqcGAAAAeZQTFRF/+IAzrcHKyodHx8fR0IZ89cC2MAFKikdw64IIyMeXFQX/eAAxa8IIiIfrpwLISAfgHQRnYwOuKQKaF4VJyYecGUUj4AQ99sBUUsYMS4d38YE+98AWVEXrJkM7dMCQDsaPzsb9NgCTkgYuqYJ3sYEUEoYODQcJiUe0LkHW1MX+94B178GMC4dcmgTwq0I5s0DpJINoZAN69shjLi/i7i/ZZfEU4fHVIfHeqnB0NFOZqr/f7PWY1sVtcd7n7+g+NwBm76nv8tq7tMCRkEagLPU4Nc06M4DPjob4McE49cvgLTUxMxjnL6lpMCYi6B7s8d/ssZ/a4iJQmWPZaj7NUdcXnNvYJ7sMkVcu8pxW5XdLjtMNjMcssaBVovNKTI9qMORUYG+JCgtnr6hTHiu+N8MlbuxR26f7twci7fBQ2SPfXES5dgsgbTRPVuA29U8ebLgxMxdiHoQ0tFLb63w0dFMOFFverHe3NU6PVl9hLTN5tkpQWKLj7m78d0XRWqZmb2q++EGSnOnICIkTny0rsSHqpgMJSoxUoTCuch1KTNAV43QZHlxSXKkcY6IdrDl+N4EZqn8lLuy2tQ+t8h40tJMmLyr8N0ZtqIKerHdd7DjloYPkbq3dGkT59ooq8OMxM1ixs1gzbYH1nu7OAAAA1JJREFUeJyFl/dfE0EQxZesRkPU0CIlGCACIiAWrBhFQQELotjF3sGK2HvD3huK2P5TL7nL7bwZPnvvR/bNl83eu5k9pajyQpppylQwhKdxg0JNj3BDfhQMM2baAWpWjBMK7AYOUIUcoAutBgFQBRwQK7IZJEAVc0JJHqxH4wCYLQClZZxQXgGGRCUF6DmCkKzihOokGGpSFBCbKwi15ZxQh3FI1hOAntcgCHklnDC/EQxNIQLQzWFBKBJxWICGlggB6PqFgiDjwE57EQXwxGck4qAXT2pwATzxS1pbly5bzrRiZasn1xSnAJb4VW02rXZNiTQFYOLXWAFrPVd7igIg8eusgPU5W0cnAUDiN1gBG31fVzcB0MRb69vIVnuaCcAkfpO1fjM9rQYK8BO/xQrYinmArHiJ77UCtlkAXuL7iLbv6O+H+p27WiwAnnhHid1Qv2evDtVaADzxSu2D+v0HHM9AjwXA+8tBqD90OGvq7jCGOk7A/nIE6o8e80ypGt+RrOYE2l+OQ/0JY6pM+J4K0QAHurylk6eg/jQ1pU0DkAOz0/2JZ85C/SCahsw+xcDUqXbnz+fOQ/0FbiJPXE7U4qi6eAnqL6e5hz5x2UKHr4zQ8pGrbvsARUgkRQu9Bv/++g3ltg9UqMkH4MDU+ibU37qdNTntg6nejDwYmPoO1N+955l6mjmhrNQn0IF5H+ofPPRNDeKJV5pjMAPzEdT30mTLJ04WvYH5+AnUP1WgUQvAHZjPnkP9C8U0bAFkBubLV1D-OsoB0WILwInDG6gf7H/bx8RvQIwfxw1IveOBYoD3HwIAHx1T1wAF4I/8FFDf1pdxhUmg1DAAPgcBvmRtJFBKj1LA1yDAN9c3FjMA+lKq7wH1P3LGcQOAORG0gZ++c8IAyJz4FQT47QMa8w3AzIk/QYC/ZrPe6+tOJjInXPHEaz2uuDq6DYDOiax44h2NCUK2v+RmY5q9NfLOX/JPEDJx8IfrEFuULbS8VhCc/mKmM78ZQOKzqpIX4ln0lsZvBmHRQrMDCzVOAJEWtihbKD+pjMgymROuxsTI4yeFADonvA1ywCR3KFgmc8LVhCCIOxQu80DlEm8kvtHYepwdU42Yyfwbja+zb20v8VT4jfYfTXskk4+wbR0AAAAASUVORK5CYII=";

function formatUUIDFromBytes(bytes) {
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function prepareMinecraftOutboundConfig(outboundConfig) {
  const mc = outboundConfig.Minecraft;
  if (!mc) return;

  if (mc.MotdFavicon === "{DEFAULT_MOTD}") {
    mc.MotdFavicon = DEFAULT_MOTD_FAVICON;
  }

  if (typeof mc.MotdDescription === "string" && mc.MotdDescription.length > 0) {
    mc.MotdDescription = mc.MotdDescription.replaceAll("{INFO}", `ZBProxy ${VERSION}`)
      .replaceAll("{NAME}", outboundConfig.Name || "")
      .replaceAll("{HOST}", outboundConfig.TargetAddress || "")
      .replaceAll("{PORT}", String(outboundConfig.TargetPort || 0));
  }

  const samples = mc.OnlineCount?.Sample;
  if (samples != null) {
    const converted = [];
    if (Array.isArray(samples)) {
      for (let i = 0; i < samples.length; i++) {
        const name = samples[i];
        if (typeof name === "object" && name !== null && "name" in name && "id" in name) {
          converted.push({ name: String(name.name), id: String(name.id) });
          continue;
        }
        const u = randomBytes(16);
        u[0] = i & 0xff;
        u[1] = 0x24; // '$'
        u[2] = 0x5a; // 'Z'
        u[3] = 0x42; // 'B'
        u[4] = 0x24; // '$'
        converted.push({
          name: String(name),
          id: formatUUIDFromBytes(u),
        });
      }
    } else if (typeof samples === "object") {
      for (const [uuid, name] of Object.entries(samples)) {
        converted.push({ name: String(name), id: uuid });
      }
    } else {
      throw new Error(`unknown player samples type: ${typeof samples}`);
    }
    mc.OnlineCount.Sample = converted;
  }
}

export function generateMOTD(protocolVersion, outboundConfig, onlineCount) {
  const mc = outboundConfig.Minecraft;
  const oc = mc.OnlineCount || { Max: 20, Online: -1 };
  let online = oc.Online ?? -1;
  if (online < 0) {
    online = onlineCount;
  }

  const obj = {
    version: {
      name: `ZBProxy ${VERSION}`,
      protocol: protocolVersion,
    },
    players: {
      max: oc.Max ?? 20,
      online,
    },
  };

  if (oc.Sample && oc.Sample.length > 0) {
    obj.players.sample = oc.Sample;
  }
  if (mc.MotdDescription) {
    obj.description = { text: mc.MotdDescription };
  }
  if (mc.MotdFavicon) {
    obj.favicon = mc.MotdFavicon;
  }

  return Buffer.from(JSON.stringify(obj), "utf8");
}
