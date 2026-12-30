# LibriVox for Sonos

Browse and play [LibriVox](https://librivox.org)'s free public domain audiobooks from the Sonos app, on your own
speakers. You run your own private copy on Cloudflare.

**Unofficial.** Not affiliated with or endorsed by LibriVox, the Internet Archive or Sonos.

## What you get

- **Continue Listening:** pick up at the chapter and minute where you stopped
- **Browse** by popularity, new releases, genre, author or language
- **Search** by book or author
- Over 22,000 recordings, streamed straight from the Internet Archive

## Set it up

You need the current Sonos app (S2), a Cloudflare account and a Sonos developer account.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/yoav-steinberg/librivox-sonos)

1. Press the button. For `TOKEN`, make up 16 random letters and digits, and keep them private.
2. Open `https://<your worker address>/<your TOKEN>`. You should see three green ticks.
3. Follow [the setup guide](docs/SETUP.md) from step 3 to register the service with Sonos.

No button, or prefer to paste the code in by hand? [The setup guide](docs/SETUP.md) covers that from step 1.

## Good to know

- **One home per copy.** Everyone who uses a copy shares one saved place per book.
- **Sonos could remove it.** This uses Sonos's developer sandbox, which is meant for testing. In August 2026
  [one user reported](https://en.community.sonos.com/controllers-music-services-228995/self-hosted-navidrome-integration-pulled-after-working-only-plex-supported-6934629)
  that their private service stopped appearing after about a week.
- **Your address is your password.** Anyone who has the full address can use your copy and see your check page.
- **What it stores:** in your own Cloudflare database, the books you opened and where you stopped. Nothing else.

## How it works

```
Sonos app and speakers -> Sonos cloud -> your Worker -> archive.org catalog
Sonos speaker <- audio, directly from archive.org
```

`worker.js` is the whole service: one file, no runtime dependencies. It speaks the Sonos Music API (SMAPI 1.1) and
saves progress from Sonos's `timePlayed` reports in a D1 database.

## Development

```
npm install
npm test
```

The tests run the service in Cloudflare's runtime against a stand-in for archive.org. To also check every answer
against Sonos's schema, get the Sonos WSDL and run `cd test && python3 validate.py <path to Sonos.wsdl>` (needs `lxml`).

## Thanks

To LibriVox's volunteer readers and the Internet Archive. If you enjoy the books, consider
[reading for LibriVox](https://librivox.org/pages/volunteer-for-librivox/) or
[supporting the Archive](https://archive.org/donate). The [Bonob](https://github.com/simojenki/bonob) and
[ARD Sounds for Sonos](https://github.com/bertique/ard_sounds_sonos) projects documented much of how Sonos's portal works.

## License

[MIT](LICENSE) for this code. LibriVox recordings are in the public domain in the USA; check the rules where you live.
