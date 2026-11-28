import { MC_COLORS } from "../../common/mcprotocol.js";

export function generateKickMessage(outboundConfig, playerName) {
  return {
    color: MC_COLORS.white,
    extra: [
      { bold: true, color: MC_COLORS.red, text: "ZB" },
      { bold: true, text: "Proxy" },
      { text: " - " },
      { bold: true, color: MC_COLORS.gold, text: "Connection Rejected\n" },
      { text: "Your connection request is refused by ZBProxy.\n" },
      { text: "Reason: " },
      { color: MC_COLORS.light_purple, text: "You don't have permission to access this service.\n" },
      { text: "Please contact the Administrators for help.\n\n" },
      {
        color: MC_COLORS.gray,
        text: `Timestamp: ${Date.now()} | Player Name: ${playerName} | Outbound: ${outboundConfig.Name}\n`,
      },
      { text: "GitHub: " },
      {
        color: MC_COLORS.aqua,
        underlined: true,
        text: "https://github.com/layou233/ZBProxy",
      },
    ],
  };
}

export function generatePlayerNumberLimitExceededMessage(outboundConfig, playerName) {
  return {
    color: MC_COLORS.white,
    extra: [
      { bold: true, color: MC_COLORS.red, text: "ZB" },
      { bold: true, text: "Proxy" },
      { text: " - " },
      { bold: true, color: MC_COLORS.gold, text: "Connection Rejected\n" },
      { text: "Your connection request is refused by ZBProxy.\n" },
      { text: "Reason: " },
      { color: MC_COLORS.light_purple, text: "Service online player number limitation exceeded.\n" },
      { text: "Please contact the Administrators for help.\n\n" },
      {
        color: MC_COLORS.gray,
        text: `Timestamp: ${Date.now()} | Player Name: ${playerName} | Outbound: ${outboundConfig.Name}\n`,
      },
      { text: "GitHub: " },
      {
        color: MC_COLORS.aqua,
        underlined: true,
        text: "https://github.com/layou233/ZBProxy",
      },
    ],
  };
}
