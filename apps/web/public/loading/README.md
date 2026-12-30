# Flash Arcade play loader

The Web Play Shell reads `/loading/loader-config.json` on entry to `/play/:slug`.
The default `"placeholder"` option renders the built-in Flash Arcade broadcast.
The bolt and wordmark enter over the Arcade Floor’s halftone slash. The plate
uses the selected game’s name and cabinet number. Its three gold marks step
while the game starts, without implying a download percentage.

## Optional animation

Place a `.lottie`, Lottie `.json`, `.webm`, or `.mp4` file in this directory.
Set `type` and `src` in `loader-config.json`, then refresh the play page.

```json
{
  "type": "lottie",
  "src": "/loading/intro.lottie",
  "loop": true,
  "minDurationMs": 1500,
  "fallbackTimeoutMs": 12000,
  "background": "var(--ink)"
}
```

| Field | Default | Behavior |
| --- | --- | --- |
| `type` | `"placeholder"` | Built-in broadcast, `"lottie"` for a lazily loaded dotLottie player, or `"video"` for muted inline playback |
| `src` | `""` | Public path to the optional file, such as `/loading/intro.webm` |
| `loop` | `true` | Repeat the optional media while waiting |
| `minDurationMs` | `1500` | Minimum display time for each launch or reload |
| `fallbackTimeoutMs` | `12000` | Stop waiting for the game’s ready message after this time |
| `background` | `"var(--ink)"` | CSS background color. Match the shared ink token with `#0d0e12` for opaque video |

Use a transparent or ink background and keep important content near the center.
A short 1.5–3 second loop works well. For video, use H.264 MP4 or VP9 WebM.

The built-in broadcast stays visible while an override loads or if it fails.
Lottie uses the player’s bundled WebAssembly file on the Hub origin.
With reduced motion enabled, the shell shows the static plate for every type
and skips the animated exit.

## Timing

Each launch waits for the minimum duration **and** either a matching
`fa:ready` message from the game’s origin and slug or the fallback timeout.
The overlay then changes from `visible` to `fading` for a 240 ms diagonal
reveal. It unmounts when the phase reaches `hidden`.
