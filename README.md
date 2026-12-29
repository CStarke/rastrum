# Quire

An orchestral notation app for writing music and hearing it played by real recorded instruments, with scores you can print. Quire runs in the browser and shares its look with Vellum: an old private library, kept quiet.

A *quire* is a gathering of folded manuscript sheets, the unit handwritten scores were bound in.

> **Status:** early. The sound engine and a sound-test page are working; the notation editor (staves, note entry, printing) is next.

---

## Getting started

Requirements: **Node.js** (v20+), **Python 3**, **ffmpeg** and **git**, all on your PATH.

```sh
npm install

# One-time: fetch the two sample libraries (~3.6 GB download in all)
git clone --depth 1 https://github.com/sgossner/VSCO-2-CE.git vendor/VSCO-2-CE
git clone --depth 1 https://github.com/peastman/sso.git vendor/sso
# VSCO's SFZ mapping files go in vendor/sfz/ (see "Samples" below)

# Convert the samples Quire uses for the browser (~260 MB output in public/samples/)
npm run samples

npm run dev        # then open http://localhost:5173
```

`npm run samples` skips files it has already converted, so re-running it is quick. Pass instrument ids to rebuild only those, for example `python tools/build_samples.py violins cellos`.

## What's there now

The sound-test page lets you:

- pick any of 35 instruments (see the list below);
- switch articulation (sustain, staccato, pizzicato, tremolo, muted, with or without vibrato) and dynamic (*pp* to *ff*);
- play notes from the on-screen keyboard or your computer keys (`A`–`K` white keys, `W E T Y U` black keys, `Z`/`X` octave down and up), or the percussion kit from labelled pads;
- play a short chorale for the full orchestra, to hear the sections balanced together in the hall;
- set the hall reverb and the master volume.

### Instruments

| Family | Instruments |
| --- | --- |
| Woodwinds | Piccolo, Flute, Oboe, Cor Anglais*, Clarinet in B♭, Bass Clarinet*, Bassoon, Contrabassoon* |
| Brass | Horn in F, Trumpet in B♭, Trombone, Bass Trombone*, Tuba |
| Percussion | Timpani, Percussion kit (bass drum, snare, cymbals, tam-tam, triangle, tambourine, sleigh bells, Latin percussion and more), Glockenspiel, Crotales*, Xylophone, Vibraphone*, Marimba, Tubular Bells |
| Keyboards | Celesta*, Harp, Grand Piano*, Upright Piano, Harpsichord* |
| Voices | Choir* (mixed, or large) |
| Strings | Solo Violin, Violins I†, Violins II*, Solo Viola*, Violas†, Solo Cello*, Cellos, Contrabass |

\* from Sonatina Symphonic Orchestra. † VSCO and Sonatina sections played together, for a fuller section sound. Everything else is VSCO 2.

## How playback works

Playback is built to sound like an orchestra, not General MIDI:

- **Real recordings.** Every note plays a recorded sample, chosen with the library authors' own key and velocity mappings.
- **Dynamic layers.** Sustained notes blend between the soft and loud recordings, so a *forte* sounds different from a loud *piano*, not just louder. Louder notes also get brighter.
- **Round-robins.** Repeated notes alternate between different takes, so they don't sound machine-gunned.
- **Articulations.** Staccato and pizzicato notes ring to their natural end, and sustained notes release naturally when they stop.
- **Layered sections.** Violins I and Violas play two different recorded sections at once, which sounds like one bigger section.
- **Faithful patches.** The engine follows the libraries' own SFZ instructions: envelopes, velocity-controlled filters, loop points, sample offsets, stacked groups and vibrato.
- **Seating and hall.** Each instrument is panned to its place on stage and sent to a generated concert-hall reverb; instruments further back get more of the hall.
- **Balance.** The build step measures every articulation's loudness and sets levels so the orchestra balances like a real one: brass can cover woodwinds, and so on.

## Samples

Quire uses two free sample libraries. VSCO 2 is the core; Sonatina adds instruments VSCO doesn't have and fills out the violin and viola sections.

**[VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE)** by Versilian Studios: recorded by Sam Gossner and Simon Dalzell, with sample cutting by Elan Hickler (Soundemote). It's released under **CC0** (public domain). The upright piano was sampled by Simon Dalzell of Ivy Audio.

**[Sonatina Symphonic Orchestra](https://github.com/peastman/sso)**, created by Mattias Westlund and developed further by Peter Eastman. It's released under the **[Creative Commons Sampling Plus 1.0](https://creativecommons.org/licenses/sampling+/1.0/)** license and was assembled from several free sources (including the University of Iowa and Philharmonia samples). Its grand piano is Akai's public-domain Steinway (the Splendid Grand Piano). Sonatina's patches load straight from `vendor/sso`; nothing extra is needed.

VSCO's repository's `master` branch holds only the WAV files. The note and velocity mappings are the `.sfz` files on its `SFZ` branch, which go in `vendor/sfz/`. One way to fetch them:

```sh
mkdir -p vendor/sfz
curl -s "https://api.github.com/repos/sgossner/VSCO-2-CE/git/trees/SFZ?recursive=1" \
  | python -c "import json,sys; [print(t['path']) for t in json.load(sys.stdin)['tree'] if t['path'].endswith('.sfz')]" \
  | tr -d '\r' \
  | while read -r f; do curl -sf -o "vendor/sfz/$f" "https://raw.githubusercontent.com/sgossner/VSCO-2-CE/SFZ/$f"; done
```

`vendor/` and `public/samples/` are git-ignored: they're large, and the build regenerates them.

## Project layout

| Path | What it is |
| --- | --- |
| `index.html`, `src/main.ts` | The sound-test page and its controls |
| `src/style.css` | The visual design, matching Vellum |
| `src/audio/engine.ts` | Playback engine: sample loading, sample choice, dynamic blending, round-robins, envelopes, stage seating |
| `src/audio/reverb.ts` | Generates the concert-hall impulse response |
| `src/demo.ts` | The orchestra demo chorale |
| `tools/build_samples.py` | The instrument list: which patches each instrument uses. Converts samples to Ogg Vorbis, balances levels, writes the manifests |
| `tools/sfz.py` | Reads SFZ patches (inheritance, `#include`, `#define`, envelopes, filters, loops, controller defaults) |
| `public/fonts/` | Zilla Slab and Josefin Slab (SIL Open Font License) |
| `public/samples/` | Built samples, one folder and `manifest.json` per instrument (generated) |
| `vendor/` | The downloaded sample library and SFZ files (not in git) |

## Design

Quire follows Vellum's design language (`../Vellum/lib/ui/theme/`); Vellum itself is never modified.

- **Colours:** background `#1A130E`, cards `#241B15` and `#2D221A`, hairlines `#46362A`, text `#EDE3D0`, `#B3A28C` and `#857562`, amber accent `#C8994F`.
- **Type:** Zilla Slab for text, Josefin Slab for titles and headings.
- **Details:** small gilt section headings with a fading rule; cards framed like bookplates, with a hairline edge and a thin gilt rule inside; flat 4px chips tinted amber when selected; brass filled buttons; groove sliders with brass knobs. No textures, gradients or bright boxes.

## Roadmap

1. **Notation:** a score with instrument staves, note entry by mouse and keyboard, playback from the score.
2. **Orchestral templates:** add and reorder instruments; transposing instruments shown at written pitch.
3. **Expression:** dynamics and hairpins, articulation marks, slurs, tempo and key and time signature changes, all driving playback.
4. **Output:** printing and PDF, part extraction, and MusicXML and MIDI import and export.
5. **Sound:** a smooth connected (legato) effect for slurred lines, looping for very long notes, and the libraries' remaining extras (EQ, the vibraphone's motor).

## Licenses

- Samples: VSCO 2 Community Edition, CC0. Sonatina Symphonic Orchestra, CC Sampling Plus 1.0: free to use in your own music, but less permissive than CC0, and its creator notes that a few very old source sounds have unknown origins. Check it before any commercial use.
- Fonts: Zilla Slab and Josefin Slab, SIL Open Font License (see `public/fonts/*/OFL.txt`).
