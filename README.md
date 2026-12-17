# washinera

Bot WhatsApp dengan RPG Pokémon, Maker, dan downloader media sosial.

## Fitur

- RPG Pokémon: hunt, fieldwork, gym, league, dex, box, team, battle, evolve, sell, mart, trade, daily, leaderboard, slots
- Maker: stiker gambar, video bersuara, dan teks
- Downloader TikTok, YouTube, Instagram, Facebook, X, dan Pinterest
- Database SQLite lokal
- Perintah owner dan public

## Menjalankan

Butuh Node.js 22.5 atau lebih baru, `ffmpeg`, dan `yt-dlp` untuk downloader YouTube.

```bash
git clone https://github.com/senshiner/washinera.git
cd washinera
npm install
cp config.example.json config.json
npm start
```

Isi `config.json` dengan nomor bot dan nomor owner. Kosongkan nomor bot untuk masuk memakai QR, atau isi nomornya untuk memakai kode pairing.

Folder `auth/`, `data/`, dan file `config.json` jangan diunggah ke GitHub.

> [!WARNING]
> washinera tidak berafiliasi dengan WhatsApp atau Meta. Bot ini memakai jalur koneksi tidak resmi, jadi akun yang dipakai berisiko dibatasi atau diblokir. Gunakan nomor cadangan.
