#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="$ROOT/washinera.log"
LOCK="$ROOT/data/watchdog.lock"

mkdir -p "$ROOT/data"
exec 9>"$LOCK"
if ! flock -n 9; then
  exit 0
fi

log_watchdog() {
  printf '[%s] watchdog: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >>"$LOG"
}

find_bot_pid() {
  local proc pid cwd cmd
  for proc in /proc/[0-9]*; do
    pid="${proc#/proc/}"
    [ "$pid" = "$$" ] && continue
    cwd="$(readlink "$proc/cwd" 2>/dev/null || true)"
    [ "$cwd" = "$ROOT" ] || continue
    cmd="$(tr '\0' ' ' <"$proc/cmdline" 2>/dev/null || true)"
    case "$cmd" in
      "node src/index.js "*) printf '%s\n' "$pid"; return 0 ;;
    esac
  done
  return 1
}

session_registered() {
  node -e '
    const fs = require("node:fs");
    try {
      const creds = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.exit(creds.registered ? 0 : 2);
    } catch {
      process.exit(2);
    }
  ' "$ROOT/auth/creds.json"
}

stop_bot() {
  local pid="$1" i
  kill "$pid" 2>/dev/null || return 0
  for i in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.25
  done
  kill -9 "$pid" 2>/dev/null || true
}

pid="$(find_bot_pid || true)"
if [ -n "$pid" ]; then
  last_open="$(grep -n 'terhubung ke WhatsApp' "$LOG" 2>/dev/null | tail -1 | cut -d: -f1)"
  last_close="$(grep -nE 'Koneksi terputus|Gagal menyambung ulang|Sesi keluar' "$LOG" 2>/dev/null | tail -1 | cut -d: -f1)"
  log_age=$(( $(date +%s) - $(stat -c %Y "$LOG" 2>/dev/null || date +%s) ))

  if [ -n "$last_close" ] && [ "${last_close:-0}" -gt "${last_open:-0}" ] && [ "$log_age" -gt 600 ]; then
    log_watchdog "proses $pid terputus lebih dari 10 menit, restart"
    stop_bot "$pid"
    pid=""
  else
    exit 0
  fi
fi

if [ ! -f "$ROOT/config.json" ]; then
  log_watchdog "config.json tidak ditemukan"
  exit 1
fi

if ! session_registered; then
  log_watchdog "sesi WhatsApp belum terdaftar atau sudah keluar, pairing manual diperlukan"
  exit 2
fi

chmod 600 "$ROOT/config.json" 2>/dev/null || true
chmod 700 "$ROOT/auth" 2>/dev/null || true

if [ ! -f "$ROOT/node_modules/@whiskeysockets/baileys/package.json" ] || [ ! -f "$ROOT/node_modules/sharp/package.json" ]; then
  log_watchdog "dependency belum lengkap, menjalankan npm ci"
  (cd "$ROOT" && npm ci --omit=dev >>"$LOG" 2>&1) || {
    log_watchdog "npm ci gagal"
    exit 1
  }
fi

if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG")" -gt 5242880 ]; then
  mv "$LOG" "$LOG.1"
fi

log_watchdog "memulai washinera dengan sesi tersimpan"
(cd "$ROOT" || exit 1; setsid nohup node src/index.js >>"$LOG" 2>&1 < /dev/null 9>&- & disown)
sleep 10

new_pid="$(find_bot_pid || true)"
if [ -z "$new_pid" ]; then
  log_watchdog "washinera gagal dimulai"
  exit 1
fi

log_watchdog "washinera berjalan dengan PID $new_pid"
exit 0
