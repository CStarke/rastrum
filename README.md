# Rastrum

An orchestral notation app for writing music and hearing it played by real recorded instruments, with scores you can print. Rastrum runs in the browser and shares its look with Vellum: an old private library, kept quiet.

A *rastrum* is the five-nibbed pen once used to rule staff lines onto blank paper, before music paper came printed.

> **Status:** early. You can write a score, hear it played, and print it. MusicXML import and export are still to come.

---

## Getting started

Requirements: **Node.js** (v20+), **Python 3**, **ffmpeg** and **git**, all on your PATH.

```sh
npm install

# One-time: fetch the two sample libraries (~3.6 GB download in all)
git clone --depth 1 https://github.com/sgossner/VSCO-2-CE.git vendor/VSCO-2-CE
git clone --depth 1 https://github.com/peastman/sso.git vendor/sso
# VSCO's SFZ mapping files go in vendor/sfz/ (see "Samples" below)

# Convert the samples Rastrum uses for the browser (~260 MB output in public/samples/)
npm run samples

npm run dev        # then open http://localhost:5173
```

`npm run samples` skips files it has already converted, so re-running it is quick. Pass instrument ids to rebuild only those, for example `python tools/build_samples.py violins cellos`.

The converted samples in `public/samples/` are committed, so a fresh clone plays straight away: `npm install` and `npm run dev` are enough. You only need the sample libraries to change or rebuild them.

### Publishing

Every push to `main` builds Rastrum and publishes it to GitHub Pages at **https://cstarke.github.io/rastrum/** (see `.github/workflows/pages.yml`). In the repository's **Settings → Pages**, **Source** must be set to **GitHub Actions**. To try the published build locally, run `npm run build`, then `npx vite preview` and open http://localhost:4173/rastrum/.

## What's there now

### Score

The **Score** tab is the notation editor. The **☰** menu at the left of the toolbar holds the file commands (new, open, save, print), undo and redo, the instruments, and the view options; next to it, the **pencil** turns note input on and off. Hover over any tool to see its name and shortcut.

- **New scores** from a template (full orchestra, chamber orchestra, string orchestra, string quartet, wind quintet, piano, or empty) with a title, composer, key, time signature, tempo and length. Add, remove and rename instruments at any time; they stay in orchestral score order.
- **Engraving** with [VexFlow](https://www.vexflow.com/) and the Bravura music font: brackets for each section, braces for keyboards and harp, beams grouped by the beat, accidentals following the key signature and bar, ties across barlines and systems, and whole-bar rests.
- **Transposing instruments** (clarinets, horn, trumpet, cor anglais, piccolo, contrabass and so on) are shown at written pitch, with their own key signatures. **Concert pitch** shows everything as it sounds.
- **Marks that play:** dynamics, staccato, tenuto, accent and marcato, and the techniques *pizz.*, *arco*, *trem.*, *ord.*, *con sord.* and *senza sord.* all change the playback: pizzicato and tremolo use those samples, and the mute uses the muted brass. *Motor on* and *motor off* run the vibraphone's motor, a gentle pulse in its sound.
- **Selecting and editing many notes at once.** `Shift`+click or `Shift`+arrows select a range across bars and staves (`Ctrl`+click a whole bar, `Ctrl`+`A` everything). Selected notes are coloured, as one selected note is, on a soft tint. Transpose it, clear it, mark it (articulations, a dynamic at its start, one slur or hairpin across it), halve or double its note values, or copy, cut and paste it, into any instrument: notes stay at the same sounding pitch, and any outside the new instrument's range show in red. The clipboard lasts between scores.
- **Triplets** of any value from a whole note down to a sixteenth (three of the next shorter value in its time), with the 3 on the stem side and a bracket when the notes aren't beamed. Inside a triplet you can write longer values too, such as a quarter and an eighth in an eighth triplet. They play in exact time.
- **Slurs play legato.** Under a slur, strings, winds, brass and choir change note without a new attack, the way Sonatina's legato patches do it: the next note starts past its attack and fades in while the one before fades out under it. A pitch slurred to the same pitch carries on, as if tied. Pianos, harp and percussion just hold their notes on.
- **Hairpins** (crescendo and diminuendo) move smoothly to the next dynamic, or two steps on if there isn't one, and the volume changes even within a note that's held. *sfz* and *fp* swell and drop as a player would, not just the first note.
- **Long notes don't run out.** A note held longer than its recording carries on by crossfading back into it. Each recording is measured when it loads, and the loop stays inside its first long stretch free of bow changes or breaths, before the player lets go, with its two ends at matching levels. The loop's start is nudged so its waveform lines up with the end's, and the crossfade (up to 1.2 s) is shaped to how alike the two ends are, so it neither swells nor dips.
- **Changes of key, time signature and tempo** at any bar (**Ctrl+K**, or *Key, time and tempo* in the menu). A new key gets a double barline and naturals cancelling the old one; a new time signature re-bars the music up to the next one; tempo changes are marked over the score and played. In the scrolling layout, the pinned key signature follows the key at the left edge.
- **Instrument ranges.** You can only write notes an instrument can play (and that Rastrum has samples for): a note out of range is refused, and the status bar gives the range, at sounding and written pitch. Notes already out of range (say, from an older file) are shown in red.
- **Playback** from the selected bar, with a cursor that follows the music. Only the samples the passage needs are loaded.
- **Rolled chords** (arpeggios), with the wavy line before the chord: its notes come in one after another from the lowest, about 50 ms apart (quicker on short chords), and end together.
- **Sustain pedal** for the piano, celesta and vibraphone, drawn as "Ped." and a line under the staff. Notes let go while it's down ring on, dying away as the instrument does, until it comes up; a key struck again stops its own string first. Piano, celesta, harpsichord and vibraphone notes held past their recording fade out naturally rather than loop.
- **Percussion** on a five-line staff, with a sound picker (snare, bass drum, cymbals, triangle, tam-tam and more). A cymbal swell builds for as long as its note and climaxes where the note ends, then rings on: Rastrum picks the short, medium or long recorded swell that fits the note, and starts it partway through its build, or a little late, so the climax lands on time.
- **Saving:** every change is kept in the browser automatically. **Save** and **Open** read and write `.rstr` files (plain JSON).
- **Two layouts.** *Scroll* (the default) puts the whole piece on one long line that scrolls sideways and fills the window, with instrument names, clefs and key signatures pinned at the left and a bar number on every bar; the mouse wheel moves along the music. *Page view* breaks it into systems down the page.
- **Paper or dark.** Show the music in ink on cream paper, or in light ink straight on the dark background (**Dark background** in the menu). **Fullscreen** is in the menu too.
- **Printing** always uses pages, in black on white, with pages breaking cleanly between systems.

Note input works like MuseScore:

| Key | Does |
| --- | --- |
| `N` | Start or stop note input (starts at the selection) |
| `A`–`G` | Write that note (in the key, in the octave nearest the last note that the instrument can play); with a note selected outside input mode, changes its pitch |
| `Shift`+`A`–`G` | Add the note above to the chord. The new note stays selected on its own, so `↑` `↓` (and `Ctrl`+`↑` `↓` for an octave) move just it. Clicking one note of a chord selects it on its own too, for moving, an accidental or `Delete` |
| `Alt`+`A`–`G`, `Alt`+`Ctrl`+`A`–`G` | Write that note below, or above, the note before (when the nearest one isn't the one you want) |
| `Alt`+`Shift`+`A`–`G`, `Alt`+`Ctrl`+`Shift`+`A`–`G` | Add that note to the chord below, or above, the chord note selected on its own (or else the chord's lowest or highest note). The new note is selected on its own, like with `Shift`+`A`–`G` |
| `2` `3` `4` `5` `6` `7` | 32nd, 16th, eighth, quarter, half, whole (outside input mode, changes the selected note) |
| `.` | Dot |
| `0` | Rest |
| `T` | Tie (in input mode, adds a tied copy of the last note) |
| `S` | Slur: on a selected note, adds one to the next note (on the note after a slur, extends it; on a slurred note, removes it). While writing, the notes you write next are slurred until you press `S` again |
| `<` `>` | Crescendo, diminuendo: the same way as slurs |
| `P` | Sustain pedal (piano, celesta, vibraphone): on a selected note, pedals it (on the note after a pedal, extends it; on a pedalled note, removes it); on a selection, one pedal across it. While writing, the notes you write next are pedalled until you press `P` again; press it twice to change pedal, drawn as a notch |
| `Alt`+`3` | Triplet: while writing, of the chosen value at the cursor (write its three notes, and the value you had comes back); on a selected note, turns it into a triplet. `Delete` on a triplet that's all rests removes it |
| `↑` `↓` | Up or down a semitone (`Ctrl` for an octave; on percussion, changes the sound) |
| `←` `→` | Previous or next note |
| `Alt`+`←` `→` | Start of the next bar; start of this bar, then the one before |
| `Shift`+`←` `→` `↑` `↓` | Select a range: a note at a time, or a staff above or below (`Ctrl`+`Shift`+`←` `→`: a bar at a time). `Shift`+click selects to there, `Ctrl`+click a whole bar |
| `Ctrl`+`C`, `Ctrl`+`X`, `Ctrl`+`V` | Copy, cut, paste (at the selected note, over what's there; music from several staves fills as many staves from there down) |
| `Ctrl`+`A` | Select everything |
| `Ctrl`+wheel, `Ctrl`+`=` `-`, `Ctrl`+`0` | Zoom the music in or out (toward the mouse), or back to 100% |
| `Q` `W` | Halve or double the note values in the selection (in input mode, the value you write with) |
| `Alt`+`↑` `↓` | Staff above or below |
| `Shift`+`S` `N` `V` `O` | Staccato, tenuto, accent, marcato |
| `R` | Rolled chord (arpeggio): the selected chord, or every chord selected, is drawn with a wavy line and played quickly from the bottom up. Again to stop rolling it |
| `Delete` | Turn the selected note, or everything selected, into rests (one note of a chord, selected on its own, is taken out of the chord) |
| `Space` | Play from the selected bar, or stop |
| `Ctrl`+`Z`, `Ctrl`+`Y` | Undo, redo |
| `Ctrl`+`S`, `Ctrl`+`O`, `Ctrl`+`P` | Save, open, print |
| `Ctrl`+`B`, `Ctrl`+`Delete` | Add a bar at the end, delete the selected bar |
| `Ctrl`+`K` | Key, time signature and tempo from the selected bar |
| `Esc` | Leave input mode, or clear the selection |

With a range selected, `↑` `↓`, the accidentals, articulations, `S`, `<` `>`, `Ctrl`+`K` and `Space` all work on the whole range.

Clicking works too: click a note to select it (and hear it), or in input mode click a line or space to write a note there.

### Sounds

The **Sounds** tab lets you:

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
- **Dynamic layers.** Each note plays the recording made at its dynamic, so a *forte* sounds different from a loud *piano*, not just louder, and its loudness follows the written dynamic exactly. Two takes are never played together (they drift in and out of phase, so a held note swells and dips as if re-bowed). Louder notes also get brighter.
- **Round-robins.** Repeated notes alternate between different takes, so they don't sound machine-gunned.
- **Articulations.** Staccato and pizzicato notes ring to their natural end, and sustained notes release naturally when they stop.
- **Phrasing.** Slurred notes join without a new attack, hairpins shape the volume through held notes, and notes longer than their recording carry on seamlessly (see the Score section above).
- **Layered sections.** Violins I and Violas play two different recorded sections at once, which sounds like one bigger section.
- **Faithful patches.** The engine follows the libraries' own SFZ instructions: envelopes, velocity-controlled filters, loop points, sample offsets, stacked groups and vibrato.
- **Seating and hall.** Each instrument is panned to its place on stage and sent to a generated concert-hall reverb; instruments further back get more of the hall.
- **Balance.** The build step measures every articulation's loudness and sets levels so the orchestra balances like a real one: brass can cover woodwinds, and so on. It also evens out each held note against the others in its dynamic layer, since the recordings weren't level-matched (the solo bass varied by 22 dB from note to note), so a line doesn't jump in loudness from one note to the next.

## Samples

Rastrum uses two free sample libraries. VSCO 2 is the core; Sonatina adds instruments VSCO doesn't have and fills out the violin and viola sections.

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
| `index.html`, `src/main.ts` | The page, and the Sounds tab's controls |
| `src/score/model.ts` | The score: parts, staves, measures and notes; durations and pitch spelling |
| `src/score/instruments.ts` | Each instrument's clefs, transposition, names and score order; templates; the percussion staff layout |
| `src/score/edit.ts` | Editing: writing notes over rests and across barlines, ties, slurs, hairpins, marks, key, time and tempo changes, transposition, undo |
| `src/score/render.ts` | Engraving with VexFlow: system breaks, spacing, brackets, ties, slurs, hairpins, key and time changes, marks. Only redraws systems that changed |
| `src/score/playback.ts` | Turns the score into timed notes: the tempo map, ties, dynamics and hairpins, legato, accents, staccato, pizzicato, tremolo, mutes |
| `src/score/editor.ts` | The Score tab: selection, note input, toolbar, dialogs, files, playback cursor |
| `src/audio/shared.ts` | The single audio engine both tabs use |
| `src/style.css` | The visual design, matching Vellum |
| `src/audio/engine.ts` | Playback engine: sample loading, sample choice, dynamic layers, round-robins, envelopes, legato joins, sustaining long notes, stage seating |
| `src/audio/reverb.ts` | Generates the concert-hall impulse response |
| `src/demo.ts` | The orchestra demo chorale |
| `tools/build_samples.py` | The instrument list: which patches each instrument uses. Converts samples to Ogg Vorbis, balances levels, writes the manifests |
| `tools/sfz.py` | Reads SFZ patches (inheritance, `#include`, `#define`, envelopes, filters, loops, controller defaults) |
| `public/fonts/` | Zilla Slab and Josefin Slab (SIL Open Font License) |
| `public/samples/` | Built samples, one folder and `manifest.json` per instrument (generated) |
| `vendor/` | The downloaded sample library and SFZ files (not in git) |

## Design

Rastrum follows Vellum's design language (`../Vellum/lib/ui/theme/`); Vellum itself is never modified.

- **Colours:** background `#1A130E`, cards `#241B15` and `#2D221A`, hairlines `#46362A`, text `#EDE3D0`, `#B3A28C` and `#857562`, amber accent `#C8994F`.
- **Type:** Zilla Slab for text, Josefin Slab for titles and headings.
- **Details:** small gilt section headings with a fading rule; cards framed like bookplates, with a hairline edge and a thin gilt rule inside; flat 4px chips tinted amber when selected; brass filled buttons; groove sliders with brass knobs. No textures, gradients or bright boxes.

## Roadmap

1. **Editing:** a second voice on a staff, other tuplets (duplets, quintuplets), dragging a box to select.
2. **Expression:** gradual tempo changes (*rit.*, *accel.*), and courtesy key and time signatures at the end of a line.
3. **Output:** page layout with page numbers, part extraction, and MusicXML and MIDI import and export.

## Licenses

- Samples: VSCO 2 Community Edition, CC0. Sonatina Symphonic Orchestra, CC Sampling Plus 1.0: free to use in your own music, but less permissive than CC0, and its creator notes that a few very old source sounds have unknown origins. Check it before any commercial use.
- Fonts: Zilla Slab and Josefin Slab, SIL Open Font License (see `public/fonts/*/OFL.txt`). Bravura (bundled with VexFlow), SIL Open Font License.
- Notation: VexFlow, MIT.
