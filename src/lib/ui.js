"use strict";

function wrapLine(line, width = 30) {
  const plain = line.replace(/\*/g, "");
  if (plain.length <= width || plain.includes("https://")) return [line];
  const words = line.split(" ");
  const rows = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.replace(/\*/g, "").length > width && current) {
      rows.push(current);
      current = word;
    } else current = next;
  }
  if (current) rows.push(current);
  return rows;
}

function card(title, lines = [], footer = "") {
  const body = lines.flatMap((line) => wrapLine(String(line))).map((line) => {
    if (!line) return "┃";
    if (line.startsWith("§ ")) return `┣━ ${line.slice(2)}`;
    return `┃ ${line}`;
  });
  return [
    `┏━ *${title}*`,
    ...body,
    ...(footer ? wrapLine(footer).map((line, i) => i ? `┃ ${line}` : `┗━ ${line}`) : ["┗━━━━━━━━━━"]),
  ].join("\n");
}

function xpBar(value, max, width = 6) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const filled = Math.round(ratio * width);
  return `${"▰".repeat(filled)}${"▱".repeat(width - filled)}`;
}

function section(icon, title) {
  return `${icon} *${title}*`;
}

function row(label, value) {
  return `${label}: *${value}*`;
}

function formatNumber(value) {
  return new Intl.NumberFormat("id-ID").format(Number(value) || 0);
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const rest = seconds % 60;

  if (days) return `${days} hari ${hours} jam`;
  if (hours) return `${hours} jam ${minutes} menit`;
  if (minutes) return `${minutes} menit ${rest} detik`;
  return `${rest} detik`;
}

module.exports = {
  card,
  section,
  row,
  formatNumber,
  formatDuration,
  xpBar,
};
