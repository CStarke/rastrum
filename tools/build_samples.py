"""Build browser-ready sample sets for Rastrum.

Sources:
  VSCO 2 Community Edition  (vendor/VSCO-2-CE + SFZ mappings in vendor/sfz)          CC0
  Sonatina Symphonic Orchestra (vendor/sso)                                           CC Sampling Plus 1.0

Reads each instrument's SFZ patches, converts the samples they use to Ogg Vorbis
(public/samples/<instrument>/s/...), balances levels, and writes one
manifest.json per instrument plus public/samples/index.json.

An articulation may stack several patches ("layers"), e.g. Violins I plays the
VSCO and Sonatina sections together for a fuller section sound.

Usage:  python tools/build_samples.py [instrument-id ...]
Re-running skips samples already converted.
"""

from __future__ import annotations

import json
import math
import re
import shutil
import struct
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from sfz import parse_sfz, to_region

ROOT = Path(__file__).resolve().parent.parent
VSCO_SFZ = ROOT / "vendor" / "sfz"
VSCO_LIB = ROOT / "vendor" / "VSCO-2-CE"
SSO = ROOT / "vendor" / "sso" / "Sonatina Symphonic Orchestra"
OUT = ROOT / "public" / "samples"


def V(name: str) -> tuple[str, str]:
    """A VSCO 2 CE patch (by SFZ file name)."""
    return ("vsco", name)


def S(path: str) -> tuple[str, str]:
    """A Sonatina patch (path under the library folder, without .sfz)."""
    return ("sso", path)


SN = "Strings - Notation/"
WN = "Woodwinds - Notation/"
BN = "Brass - Notation/"

# id, display name, family, {articulation: patch or [layered patches]}, options
INSTRUMENTS = [
    ("piccolo", "Piccolo", "woodwinds", {"sustain": V("PiccoloSus"), "staccato": V("PiccoloStac")}),
    ("flute", "Flute", "woodwinds", {"sustain": V("FluteSusVib"), "sustain-nv": V("FluteSusNV"), "staccato": V("FluteStac")}),
    ("oboe", "Oboe", "woodwinds", {"sustain": V("OboeSusVib"), "sustain-nv": V("OboeSusNV"), "staccato": V("OboeStac")}),
    ("cor-anglais", "Cor Anglais", "woodwinds", {"sustain": S(WN + "Cor Anglais Solo Sustain"), "staccato": S(WN + "Cor Anglais Solo Staccato")}),
    ("clarinet", "Clarinet in B\u266d", "woodwinds", {"sustain": V("ClarinetSus"), "staccato": V("ClarinetStac")}),
    ("bass-clarinet", "Bass Clarinet", "woodwinds", {"sustain": S(WN + "Bass Clarinet Solo Sustain"), "staccato": S(WN + "Bass Clarinet Solo Staccato")}),
    ("bassoon", "Bassoon", "woodwinds", {"sustain": V("BassoonVib"), "sustain-nv": V("BassoonSus"), "staccato": V("BassoonStac")}),
    ("contrabassoon", "Contrabassoon", "woodwinds", {"sustain": S(WN + "Contrabassoon Solo Sustain"), "staccato": S(WN + "Contrabassoon Solo Staccato")}),
    ("horn", "Horn in F", "brass", {"sustain": V("FHornSus"), "staccato": V("FHornStac"), "muted": V("FHornMute")}),
    ("trumpet", "Trumpet in B\u266d", "brass", {"sustain": V("TrumpetSus"), "sustain-vib": V("TrumpetSusVib"), "staccato": V("TrumpetStac"), "muted": V("TrumpetStraightMuteSus")}),
    ("trombone", "Trombone", "brass", {"sustain": V("TromboneSus"), "sustain-vib": V("TromboneVib"), "staccato": V("TromboneStac")}),
    ("bass-trombone", "Bass Trombone", "brass", {"sustain": S(BN + "Bass Trombone Solo Sustain"), "staccato": S(BN + "Bass Trombone Solo Staccato")}),
    ("tuba", "Tuba", "brass", {"sustain": V("TubaSus"), "staccato": V("TubaStac")}),
    ("timpani", "Timpani", "percussion", {"sustain": V("Timpani"), "tremolo": V("TimpaniRolls")}),
    ("percussion", "Percussion", "percussion", {"sustain": V("GM-StylePerc")}),
    ("glockenspiel", "Glockenspiel", "percussion", {"sustain": V("Glockenspiel")}),
    ("crotales", "Crotales", "percussion", {"sustain": S("Percussion/Crotales")}),
    ("xylophone", "Xylophone", "percussion", {"sustain": V("Xylophone")}),
    ("vibraphone", "Vibraphone", "percussion", {"sustain": S("Percussion/Vibraphone")}),
    ("marimba", "Marimba", "percussion", {"sustain": V("Marimba")}),
    ("tubular-bells", "Tubular Bells", "percussion", {"sustain": V("TubularBells")}),
    ("celesta", "Celesta", "keyboards", {"sustain": S("Percussion/Celeste")}),
    ("harp", "Harp", "keyboards", {"sustain": V("Harp")}),
    ("grand-piano", "Grand Piano", "keyboards", {"sustain": S("Grand Piano/Grand Piano")}),
    ("piano", "Upright Piano", "keyboards", {"sustain": V("UprightPiano")}),
    ("harpsichord", "Harpsichord", "keyboards", {"sustain": S("Harpsichord/Harpsichord 8'")}),
    ("choir", "Choir", "voices", {"sustain": S("Chorus - Notation/Mixed Chorus"), "large": S("Chorus - Notation/Large Chrous")}),
    ("violin-solo", "Solo Violin", "strings", {"sustain": V("SViolinVib"), "staccato": V("SViolinSpic"), "pizzicato": V("SViolinPizz"), "tremolo": V("SViolinTrem")}),
    ("violins", "Violins I", "strings", {
        "sustain": [V("ViolinEnsSusVib"), S(SN + "1st Violins Sustain")],
        "staccato": [V("ViolinEnsSpic"), S(SN + "1st Violins Staccato")],
        "pizzicato": [V("ViolinEnsPizz"), S(SN + "1st Violins Pizzicato")],
        "tremolo": [V("ViolinEnsTrem"), S(SN + "1st Violins Tremolo")],
    }),
    ("violins-2", "Violins II", "strings", {
        "sustain": S(SN + "2nd Violins Sustain"), "staccato": S(SN + "2nd Violins Staccato"),
        "pizzicato": S(SN + "2nd Violins Pizzicato"), "tremolo": S(SN + "2nd Violins Tremolo"),
    }),
    ("viola-solo", "Solo Viola", "strings", {"sustain": S(SN + "Viola Solo Sustain"), "staccato": S(SN + "Viola Solo Staccato"), "pizzicato": S(SN + "Viola Solo Pizzicato")}),
    ("violas", "Violas", "strings", {
        "sustain": [V("ViolaEnsSusVib"), S(SN + "Violas Sustain")],
        "staccato": [V("ViolaEnsSpic"), S(SN + "Violas Staccato")],
        "pizzicato": [V("ViolaEnsPizz"), S(SN + "Violas Pizzicato")],
        "tremolo": [V("ViolaEnsTrem"), S(SN + "Violas Tremolo")],
    }),
    ("cello-solo", "Solo Cello", "strings", {"sustain": S(SN + "Cello Solo Sustain"), "staccato": S(SN + "Cello Solo Staccato"), "pizzicato": S(SN + "Cello Solo Pizzicato")}),
    ("cellos", "Cellos", "strings", {"sustain": V("CelloEnsSusVib"), "staccato": V("CelloEnsSpic"), "pizzicato": V("CelloEnsPizz"), "tremolo": V("CelloEnsTrem")}),
    ("basses", "Contrabass", "strings", {"sustain": V("ContrabassSusVB"), "sustain-nv": V("ContrabassSusNV"), "staccato": V("ContrabassSpic"), "pizzicato": V("ContrabassPizz"), "tremolo": V("ContrabassTrem")}),
]

# Target loudness (RMS dBFS) of each instrument's loudest playing, so the
# orchestra balances like a real one: brass can cover woodwinds, etc.
TARGET_DB = {
    "piccolo": -21, "flute": -22, "oboe": -21, "cor-anglais": -21, "clarinet": -21, "bass-clarinet": -21,
    "bassoon": -21, "contrabassoon": -20,
    "horn": -17, "trumpet": -16, "trombone": -16, "bass-trombone": -16, "tuba": -17,
    "timpani": -14, "percussion": -15, "glockenspiel": -22, "crotales": -23, "xylophone": -20, "vibraphone": -21,
    "marimba": -22, "tubular-bells": -20,
    "celesta": -22, "harp": -21, "grand-piano": -19, "piano": -19, "harpsichord": -21, "choir": -19,
    "violin-solo": -21, "violins": -17, "violins-2": -18, "viola-solo": -21, "violas": -18,
    "cello-solo": -21, "cellos": -18, "basses": -19,
}
# Libraries whose dynamic layers were each recorded (or saved) at full level:
# each velocity band's volume (dB), by (lovel, hivel), so soft playing is soft.
# Sonatina's grand piano is peak-normalised throughout, so its pp was as loud as its ff.
BAND_VOLUME = {
    "grand-piano": {(1, 40): -15.0, (41, 67): -11.0, (68, 84): -7.0, (85, 100): -3.5, (101, 127): 0.0},
}
# The shortest release (seconds) a note may have when it's let go: some
# mappings set theirs with controllers we don't read, leaving a click.
MIN_RELEASE = {"grand-piano": 0.7}

SHORT_ARTICULATIONS = {"staccato", "pizzicato"}
PERCUSSIVE = {"timpani", "percussion", "glockenspiel", "crotales", "xylophone", "vibraphone", "marimba",
              "tubular-bells", "celesta", "harp", "grand-piano", "piano", "harpsichord"}

# Kits are balanced on their loudest core sounds (bass drum, snare, crash); the
# library's own levels set everything else relative to those.
REFERENCE_KEYS = {"percussion": {36, 38, 49}}

# Names for the percussion kit's keys (VSCO GM-StylePerc layout).
PERCUSSION_KEYS = {
    36: "Bass drum", 32: "Bass drum (rub 1)", 33: "Bass drum (rub 2)", 34: "Bass drum (rub 3)", 35: "Bass drum (rub 4)",
    38: "Snare drum", 40: "Snare drum (snares off)", 39: "Snare roll", 41: "Snare roll (snares off)", 37: "Snare (light taps)",
    49: "Crash cymbals", 51: "Suspended cymbal", 59: "Suspended cymbal (stick)",
    47: "Cymbal swell (short)", 48: "Cymbal swell (medium)", 50: "Cymbal swell (long)",
    101: "Bowed cymbal 1", 102: "Bowed cymbal 2", 103: "Bowed cymbal 3", 104: "Bowed cymbal 4",
    46: "Tam-tam", 42: "Tam-tam scrape",
    79: "Triangle", 78: "Triangle (muted)", 81: "Triangle 2", 80: "Triangle 2 (muted)",
    54: "Tambourine", 53: "Tambourine shake", 55: "Tambourine roll",
    82: "Sleigh bells", 83: "Bell tree 1", 84: "Bell tree 2", 85: "Bell tree 3", 86: "Bell tree 4",
    75: "Claves", 56: "Cowbell", 72: "Guiro", 69: "Ratchet (crank)", 70: "Ratchet (fast)", 71: "Ratchet (slow)",
    76: "Log drum (high)", 77: "Log drum (low)", 67: "Anvil", 68: "Brake drum",
    60: "Quinto (tap)", 61: "Quinto", 62: "Conga (tap)", 63: "Conga", 64: "Tumba (tap)", 65: "Tumba",
    94: "Metal ring", 88: "Effect",
}


def patch_regions(source: tuple[str, str]) -> list[dict]:
    kind, name = source
    if kind == "vsco":
        raw = parse_sfz(VSCO_SFZ / f"{name}.sfz")
        for r in raw:
            r["_dir"] = str(VSCO_LIB)  # VSCO sample paths are relative to the library root
    else:
        raw = parse_sfz(SSO / f"{name}.sfz")
    return [reg for reg in (to_region(r) for r in raw) if reg]


def sample_rate(path: Path) -> int:
    """Sample rate from a WAV or FLAC header (offsets and loop points are counted at this rate)."""
    with path.open("rb") as f:
        head = f.read(4096)
    if head[:4] == b"fLaC":
        # STREAMINFO: 20-bit sample rate after min/max block and frame sizes.
        return (struct.unpack(">I", head[18:22])[0] >> 12) & 0xFFFFF
    i = head.find(b"fmt ")
    if i >= 0:
        return struct.unpack("<I", head[i + 12:i + 16])[0]
    return 44100


def slug(source_root: Path, src: Path, prefix: str) -> str:
    rel = src.relative_to(source_root).with_suffix("")
    return f"s/{prefix}-" + re.sub(r"[^A-Za-z0-9_.-]+", "_", "_".join(rel.parts)) + ".ogg"


def encode(src: Path, dst: Path) -> str | None:
    if dst.exists() and dst.stat().st_size > 0:
        return None
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp.ogg")
    result = subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", str(src), "-c:a", "libvorbis", "-q:a", "6", str(tmp)],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        tmp.unlink(missing_ok=True)
        return f"{src}: {result.stderr.strip()}"
    tmp.replace(dst)
    return None


def rms_db(path: Path, start: float, length: float) -> float | None:
    result = subprocess.run(
        ["ffmpeg", "-v", "info", "-ss", f"{start:.3f}", "-t", str(length), "-i", str(path),
         "-af", "astats=measure_overall=RMS_level:measure_perchannel=none", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    found = re.findall(r"RMS level dB: (-?[\d.]+|-inf)", result.stderr)
    if not found or found[-1] == "-inf":
        return None
    return float(found[-1])


def layer_level(inst_id: str, art: str, regions: list[dict]) -> float | None:
    """Median loudness (dB) of a layer's loudest playing, including each region's own volume."""
    if inst_id in REFERENCE_KEYS:
        regions = [r for r in regions if r["lokey"] in REFERENCE_KEYS[inst_id]]
    loud = max(r["hivel"] for r in regions)
    top = sorted((r for r in regions if r["hivel"] == loud), key=lambda r: r["center"])
    # One region per group/key is enough; prefer the first group (stacked groups are quieter extras).
    seen, picks = set(), []
    for r in top:
        if (r["lokey"], r["seqPosition"] if "seqPosition" in r else 1) in seen:
            continue
        seen.add((r["lokey"], r.get("seqPosition", 1)))
        picks.append(r)
    step = max(1, len(picks) // 6)
    picks = picks[::step][:6]
    short = art in SHORT_ARTICULATIONS or inst_id in PERCUSSIVE
    length = 0.3 if short else 2.25

    def measure(r: dict) -> float | None:
        start = r.get("offset", 0) / r["rate"] + (0 if short else 0.25)
        return rms_db(OUT / inst_id / r["file"], start, length)

    with ThreadPoolExecutor(max_workers=6) as pool:
        levels = list(pool.map(measure, picks))
    measured = sorted(lv + r["volume"] for lv, r in zip(levels, picks) if lv is not None)
    return measured[len(measured) // 2] if measured else None


# How far a sustained sample's level may be evened out (dB either way).
EVEN_LIMIT = 12


def even_regions(inst_id: str, art: str, regions: list[dict]) -> float | None:
    """
    Even out a sustained layer note by note. The recordings weren't level-matched
    (VSCO's solo bass, for one, spans 22 dB from note to note), so slurred notes
    jumped in loudness and sounded re-bowed. Each sample's held level is brought
    to the median of its dynamic layer, through its region volume. Returns the
    largest change made.
    """
    if art in SHORT_ARTICULATIONS or inst_id in PERCUSSIVE or not regions:
        return None

    def measure(r: dict) -> float | None:
        start = r.get("offset", 0) / r["rate"] + 0.25
        return rms_db(OUT / inst_id / r["file"], start, 2.25)

    with ThreadPoolExecutor(max_workers=8) as pool:
        levels = list(pool.map(measure, regions))
    bands: dict[tuple, list[float]] = {}
    for r, lv in zip(regions, levels):
        if lv is not None:
            bands.setdefault((r["lovel"], r["hivel"], r.get("group", 0)), []).append(lv + r["volume"])
    biggest = 0.0
    for r, lv in zip(regions, levels):
        band = bands.get((r["lovel"], r["hivel"], r.get("group", 0)))
        if lv is None or not band or len(band) < 3:
            continue
        target = sorted(band)[len(band) // 2]
        change = max(-EVEN_LIMIT, min(EVEN_LIMIT, target - (lv + r["volume"])))
        r["volume"] = round(r["volume"] + change, 1)
        biggest = max(biggest, abs(change))
    return biggest


def sustain_range(manifest: dict) -> list[int]:
    """Lowest and highest MIDI key the sustain samples cover."""
    keys = [k for layer in manifest["articulations"]["sustain"]["layers"]
            for r in layer["regions"] for k in (r["lokey"], r["hikey"])]
    return [min(keys), max(keys)]


def main(selected: list[str]) -> int:
    jobs: dict[Path, Path] = {}
    index = []
    manifests = {}
    problems: list[str] = []
    rates: dict[Path, int] = {}

    for inst_id, name, family, arts in INSTRUMENTS:
        if selected and inst_id not in selected:
            index.append({"id": inst_id, "name": name, "family": family, "articulations": list(arts)})
            continue
        manifest: dict = {"id": inst_id, "name": name, "family": family, "articulations": {}}
        if inst_id == "percussion":
            manifest["kit"] = {str(k): v for k, v in sorted(PERCUSSION_KEYS.items())}
        manifests[inst_id] = manifest
        for art, sources in arts.items():
            layers = []
            for source in sources if isinstance(sources, list) else [sources]:
                root, prefix = (VSCO_LIB, "v") if source[0] == "vsco" else (SSO, "s")
                kept = []
                for reg in patch_regions(source):
                    src = Path(reg.pop("src"))
                    if not src.exists():
                        problems.append(f"missing sample: {src}")
                        continue
                    if src not in rates:
                        rates[src] = sample_rate(src)
                    band = BAND_VOLUME.get(inst_id, {}).get((reg["lovel"], reg["hivel"]))
                    if band is not None:
                        reg["volume"] = reg.get("volume", 0.0) + band
                    if inst_id in MIN_RELEASE:
                        reg["release"] = max(reg.get("release", 0.001), MIN_RELEASE[inst_id])
                    reg["file"] = slug(root, src, prefix)
                    reg["rate"] = rates[src]
                    jobs[src] = OUT / inst_id / reg["file"]
                    kept.append(reg)
                layers.append({"source": source[0], "regions": kept})
            manifest["articulations"][art] = {"layers": layers}
        index.append({"id": inst_id, "name": name, "family": family, "articulations": list(arts)})

    print(f"{len(jobs)} samples to check/convert")
    done = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        for err in pool.map(lambda j: encode(*j), jobs.items()):
            done += 1
            if err:
                problems.append(err)
            if done % 250 == 0:
                print(f"  {done}/{len(jobs)}", flush=True)

    print("balancing levels")
    for inst_id, manifest in manifests.items():
        gains = []
        for art, data in manifest["articulations"].items():
            layers = data["layers"]
            # Stacked layers share the target, so together they land on it.
            share = 10 * math.log10(len(layers))
            for layer in layers:
                evened = even_regions(inst_id, art, layer["regions"])
                if evened:
                    gains.append(f"{art} evened up to {evened:.0f} dB")
                level = layer_level(inst_id, art, layer["regions"])
                layer["gain"] = round(TARGET_DB[inst_id] - share - level, 1) if level is not None else 0.0
            gains.append(f"{art} " + "/".join(f"{l['gain']:+.1f}" for l in layers))
        print(f"  {inst_id:14} " + ", ".join(gains))
        (OUT / inst_id).mkdir(parents=True, exist_ok=True)
        (OUT / inst_id / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")))

    # Each instrument's playable range (its sustain samples), so the editor can refuse notes it can't play.
    for entry in index:
        manifest = manifests.get(entry["id"])
        path = OUT / entry["id"] / "manifest.json"
        if manifest is None and path.exists():
            manifest = json.loads(path.read_text())
        if manifest:
            entry["range"] = sustain_range(manifest)
    (OUT / "index.json").write_text(json.dumps({"instruments": index}, indent=1))
    for p in problems:
        print("WARN", p)
    print(f"done: {len(jobs)} samples, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
