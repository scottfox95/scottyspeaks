// Sync only ever listens on, connects to, and answers private Tailscale
// addresses (100.64.0.0/10 on a tunnel interface). Never a public or Wi-Fi one.
const os = require("os");

function isTailnetAddress(address) {
  const match = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(address));
  if (!match) return false;
  const [a, b, c, d] = match.slice(1).map(Number);
  return a === 100 && b >= 64 && b <= 127 && c <= 255 && d <= 255;
}

function tailnetAddress(interfaces = os.networkInterfaces()) {
  for (const [name, entries] of Object.entries(interfaces))
    if (/^(utun|tailscale)/.test(name))
      for (const entry of entries || [])
        if (entry.family === "IPv4" && isTailnetAddress(entry.address)) return entry.address;
  return null;
}

module.exports = { isTailnetAddress, tailnetAddress };
