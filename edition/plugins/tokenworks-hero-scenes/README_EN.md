# tokenworks-hero-scenes

[中文](README.md)

Background animation for the New Session home, replacing the official DSH whale breach. Each time the New Session home opens, a random USTC scene plays after 1.5 seconds (never the same one twice in a row), and clicking a blank area plays another: the home headline blurs away while it plays; as the picture starts to fade, the scene's slogan emerges where the headline was (tracking in from wide, overlapping the fading picture) and stays there until you leave the home or the next scene plays.

The original headline (the university motto) is the fallback: nothing plays, and the headline stays, when the system asks for reduced motion, the computer reports less than 8 GB of memory, or playback fails or is too slow even at the coarse grain; after a failure it does not try again in that run.

## Scenes

| Scene | Status | What happens | Slogan |
| --- | --- | --- | --- |
| Hefei Light Source · Eye of Light | Shipped | The pupil (the storage ring) is the subject, seen from the front at a downward angle like the facility aerial rendering. Ignite: a pulse runs down the linac into the ring and draws it alight on its first lap while the hall blooms outward. Converge: particles spiral in along five arms, faster as they near and denser toward the end. Open: as the last arrive the pupil flares, a wave of light rolls out, its innermost crest settles into the eyelids and beamlines unfold like a slowly turning iris | 追光者，逐日人 (Chase the light, pursue the sun) |
| Cherry Blossoms · Tokens in Bloom | Shipped | One flower at the centre is the subject, and every petal is a token. Bloom: two branches reach in from the top corners and blossom from base to tip. Dance: the wind rises, petals leave the branches and spiral in the same direction toward the centre, sparse then dense, slow then fast, while the bud there grows. Become: as the last petal arrives the bud bursts into a five-petal blossom and a ring of petals sweeps outward; after a beat its five petals turn, one by one like generated tokens, into the five blocks of the TokenWorks mark, the letter T | 词元成花，It Works / Tokens in bloom. It Works. |
| Micius · Entangled Across a Thousand Miles | Shipped | The satellite is the subject, composed after the cover of Science, 16 June 2017: the satellite above with its wings slanting up to the right, the curved Earth below. Orbit: the Milky Way and the Earth's limb light up and the satellite glides in with folded wings. Acquire: the solar wings unfold segment by segment, beacons from two ground stations find the satellite, its telescopes turn to them, and the entangled source brightens as the beacon pulses quicken. Distribute: at lock the source flares and two beams reach both stations at once; photon pairs then leave together and arrive together, and both stations blink in step | 千里纠缠，星地同心 / Entangled across a thousand miles, space and ground as one |
| Hanhai Nebula | Shipped | Named after the USTC BBS; the "vast sea" is a sea of stars, so the whole frame is the cosmos. Expanse: stars come out of the dark until they fill the frame. Gather: stars from every side spiral the same way toward the centre, more and faster, into a ball that spins faster and faster. Nebula: as the last one arrives the ball flares and unfurls into a spiral (two arms winding more than a full turn over a faint starry disc, brightest at the core) while the remaining stars keep twinkling | 承瀚海之辽阔，比星云之光华 / Vast as the sea of stars, bright as the nebula |
| Jiuzhang · Photonic Quantum Computer | Shipped | The interferometer at the centre of the optical table is the subject, seen from above at an angle like the lab photographs: two slanted rows of sources left and right, five detector panels fanned out behind with a hundred channels in all. Power up: the breadboard holes appear, pump light walks down both rows, the panels rise. Interfere: photons fire into the interferometer faster and faster while its mesh lights up from both ends. Sample: when the mesh is full the interferometer flares, photons race down the fibres, a set of channels lights up, then set after set, settling on one | 二百秒，六亿年 / 200 seconds, 600 million years (provisional) |

Only scenes listed in `SCENES` (`src/scenes.js`) ship and take part in random playback; `DRAFT_SCENES` appear in the preview page only. Each scene names its fill (`fills`): halftone dots, text clipped to the scene, or both alternating; all five shipped scenes use dots only. Text wrapped in braces inside a slogan can be shown in the accent colour (no scene uses it at present). New scenes follow the [scene production standard](SCENE-GUIDE.md) (Chinese).

## How it works

- Occupies the official `conversation.hero.frame` slot with a pointer-transparent canvas.
- Size (`LAYOUT` and `sceneBox()` in `src/engine.js`): 60% of the home width, at least 480 px in narrow windows, no wider than the home is tall, at most 760 px; height follows 192:108, centred on the headline (43% down). A typical workbench home (about 1000×750) gets a 600×338 scene.
- Appearance: the ink leans toward the current skin's accent colour; layer opacity is 0.26 in light and 0.36 in dark appearance. Scenes are told which one is active: in dark the ink is light (dark pupil, bright highlights), in light the ink is ink (the pupil is the densest area, highlights are left blank) so it never looks like a negative.
- Grain: dots start on a fine grid (288×162) and drop to the coarse one (192×108, the official cost) after 5 consecutive frames slower than 22 ms.
- Like the official layer it ignores clicks on controls, the composer card and text selections, and never plays under "reduce motion".
- `src/stage.js` marks the phase (`data-tw-hero-phase`: `playing` or `slogan`) on the layer; CSS hides the official headline in both, found as `[class$="_stack"] > [class$="_headline"]` (HeroShell in 0.2.2-rc.3, unchanged in rc.5). **Recheck this structure when upgrading DSH**; without it the scene still plays but the headline stays and no slogan is shown.
- The slot stacks every registration, so `edition/desktop/distribution-policy.json` disables the official `ui-brand-official` entry, overriding saved preferences.
- Scenes are drawn live into a 192×108 mask each frame (green = opacity, red = dot radius); there are no image assets. The player is adapted from the official PixelWhale in `@deepseek-ai/dsh-client-ui-brand-official` (MIT).
- No network, no file access, no settings; the host half is empty.

## Development

`npm test` draws every scene end to end. `lib/client.js` is not committed: `tools/build/build-campus.mjs` bundles `src/client.js` with tsdown. To tune scenes, run `node preview/serve.mjs` (localhost only, no caching) in the plugin directory and open `http://127.0.0.1:8793/preview/`; it uses the same `stage.js` as the app. The page switches appearance and skins and has a freeze slider that holds any frame; `inspect('light-source', [0.3, 0.5])` in the console enlarges mask frames.
