"""A small SFZ reader: enough of the format for VSCO 2 CE and Sonatina.

parse_sfz() follows the format's inheritance (control > global > master >
group > region), expands #include and #define, and returns each region's
merged opcodes. to_region() turns those into the compact form the browser
engine plays.
"""

from __future__ import annotations

import math
import re
from pathlib import Path

NOTE_OFFSETS = {"c": 0, "d": 2, "e": 4, "f": 5, "g": 7, "a": 9, "b": 11}
OPCODE_RE = re.compile(r"([A-Za-z_0-9]+)=(.*?)(?=\s+[A-Za-z_0-9]+=|$)")
HEADER_RE = re.compile(r"<(\w+)>")
SCOPES = ["control", "global", "master", "group"]


def parse_key(value: str) -> int:
    """SFZ key: a MIDI number or a note name such as c#4 (c4 = 60)."""
    value = value.strip().lower()
    if re.fullmatch(r"-?\d+", value):
        return int(value)
    m = re.fullmatch(r"([a-g])([#b]?)(-?\d+)", value)
    if not m:
        raise ValueError(f"bad key {value!r}")
    n = NOTE_OFFSETS[m[1]] + (1 if m[2] == "#" else -1 if m[2] == "b" else 0)
    return n + (int(m[3]) + 1) * 12


def _expand(path: Path, base: Path, defines: dict[str, str], depth: int = 0) -> list[str]:
    """Lines of an SFZ file with #include expanded (relative to the top file) and $defines substituted."""
    if depth > 10:
        raise RecursionError(f"#include nested too deep at {path}")
    out: list[str] = []
    text = path.read_text(encoding="utf-8", errors="replace")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    for raw in text.splitlines():
        line = raw.split("//", 1)[0].strip()
        if not line:
            continue
        m = re.match(r'#define\s+(\$\w+)\s+(.*)', line)
        if m:
            defines[m[1]] = m[2].strip()
            continue
        # Longest names first, so $VIB_PITCH isn't clobbered by a shorter $VIB.
        for name in sorted(defines, key=len, reverse=True):
            line = line.replace(name, defines[name])
        m = re.match(r'#include\s+"([^"]+)"', line)
        if m:
            out.extend(_expand(base / m[1].replace("\\", "/"), base, defines, depth + 1))
            continue
        out.append(line)
    return out


def parse_sfz(path: Path) -> list[dict]:
    """Every region's merged opcodes, plus '_group' (index of its <group>) and '_dir' (base for sample paths)."""
    scopes: dict[str, dict] = {s: {} for s in SCOPES}
    regions: list[dict] = []
    current: dict | None = None
    header: str | None = None
    group_index = -1

    def flush():
        if header == "region" and current is not None:
            merged: dict = {}
            for s in SCOPES:
                merged.update(scopes[s])
            merged.update(current)
            merged["_group"] = group_index
            merged["_dir"] = str(path.parent)
            regions.append(merged)

    for line in _expand(path, path.parent, {}):
        pos = 0
        while pos < len(line):
            m = HEADER_RE.search(line, pos)
            chunk = line[pos:m.start()] if m else line[pos:]
            for key, value in OPCODE_RE.findall(chunk.strip()):
                if header == "region" and current is not None:
                    current[key] = value.strip()
                elif header in scopes:
                    scopes[header][key] = value.strip()
                elif header is None:
                    scopes["control"][key] = value.strip()
            if not m:
                break
            flush()
            header = m[1]
            pos = m.end()
            if header == "region":
                current = {}
                continue
            current = None
            if header in scopes:
                # A new scope resets itself and everything below it.
                for s in SCOPES[SCOPES.index(header):]:
                    scopes[s] = {}
                if header == "group":
                    group_index += 1
    flush()
    return regions


def _f(r: dict, key: str, default: float = 0.0) -> float:
    try:
        return float(r.get(key, default))
    except ValueError:
        return default


def to_region(r: dict, cc_defaults: dict[int, float] | None = None) -> dict | None:
    """Compact region for the engine, or None if it never plays in our use (release/legato triggers, silent at default controllers)."""
    if r.get("trigger", "attack") not in ("attack", "first"):
        return None
    cc = {21: 0.0, 1: 0.0, **(cc_defaults or {})}
    for key, value in r.items():
        m = re.fullmatch(r"set_(hd)?cc(\d+)", key)
        if m:
            cc[int(m[2])] = float(value) * (127 if m[1] else 1)

    # Regions gated on a controller (e.g. sustain-pedal resonance) only play if its default qualifies.
    for key, value in r.items():
        m = re.fullmatch(r"(lo|hi)cc(\d+)", key)
        if m:
            val = cc.get(int(m[2]), 0.0)
            if (m[1] == "lo" and val < float(value)) or (m[1] == "hi" and val > float(value)):
                return None

    # Controller crossfades: with no live controllers, use the default value.
    xf = 1.0
    for n, val in cc.items():
        if f"xfin_locc{n}" in r:
            lo, hi = _f(r, f"xfin_locc{n}"), _f(r, f"xfin_hicc{n}")
            xf *= 1.0 if val >= hi else 0.0 if val <= lo else (val - lo) / (hi - lo)
        if f"xfout_locc{n}" in r:
            lo, hi = _f(r, f"xfout_locc{n}"), _f(r, f"xfout_hicc{n}")
            xf *= 0.0 if val >= hi else 1.0 if val <= lo else (hi - val) / (hi - lo)
    if xf <= 0.001:
        return None

    if "key" in r:
        lo = hi = center = parse_key(r["key"])
    else:
        lo = parse_key(r.get("lokey", "0"))
        hi = parse_key(r.get("hikey", "127"))
        center = parse_key(r.get("pitch_keycenter", r.get("lokey", "60")))

    volume = _f(r, "volume") + _f(r, "group_volume") + _f(r, "master_volume")
    amplitude = _f(r, "amplitude", 100)
    if amplitude <= 0:
        return None
    volume += 20 * math.log10(amplitude / 100) + 20 * math.log10(xf)
    for n, val in cc.items():
        volume += _f(r, f"gain_cc{n}") * val / 127

    sample = (r.get("default_path", "") + r["sample"]).replace("\\", "/")
    out: dict = {
        "src": str((Path(r["_dir"]) / sample).resolve()),
        "group": r["_group"],
        "lokey": lo, "hikey": hi, "center": center,
        "lovel": int(_f(r, "lovel", 0)), "hivel": int(_f(r, "hivel", 127)),
        "volume": round(volume, 2),
        "tune": _f(r, "tune") + 100 * _f(r, "transpose"),
        "attack": _f(r, "ampeg_attack", 0.001),
        "release": _f(r, "ampeg_release", 0.001),
    }

    optional = {
        "hold": _f(r, "ampeg_hold"),
        "decay": _f(r, "ampeg_decay"),
        "vel2attack": _f(r, "ampeg_vel2attack"),
        "vel2decay": _f(r, "ampeg_vel2decay"),
        "offset": _f(r, "offset"),
        "offsetRandom": _f(r, "offset_random"),
        "delay": _f(r, "delay"),
        "delayRandom": _f(r, "delay_random"),
        "pan": _f(r, "pan"),
    }
    out.update({k: v for k, v in optional.items() if v})
    if "ampeg_sustain" in r:
        out["sustain"] = _f(r, "ampeg_sustain", 100) / 100
    veltrack = _f(r, "amp_veltrack", 100)
    for n, val in cc.items():
        veltrack += _f(r, f"amp_veltrack_oncc{n}") * val / 127
    if veltrack != 100:
        out["ampVeltrack"] = max(0.0, veltrack) / 100

    mode = r.get("loop_mode", "")
    if mode == "one_shot":
        out["oneShot"] = True
    if mode in ("loop_continuous", "loop_sustain") and "loop_start" in r and "loop_end" in r:
        out["loop"] = [int(_f(r, "loop_start")), int(_f(r, "loop_end"))]

    if "fil_type" in r or "cutoff" in r:
        out["filter"] = {
            "type": r.get("fil_type", "lpf_2p"),
            "cutoff": _f(r, "cutoff", 20000),
            "veltrack": _f(r, "fil_veltrack"),
            "keytrack": _f(r, "fil_keytrack"),
            "keycenter": parse_key(r.get("fil_keycenter", "60")),
        }

    depth = _f(r, "lfo01_pitch_oncc21") * cc[21] / 127
    if depth >= 1:
        out["vibrato"] = {
            "depth": round(depth, 1),
            "freq": _f(r, "lfo01_freq", 5) + _f(r, "lfo01_freq_oncc21") * cc[21] / 127,
            "delay": _f(r, "lfo01_delay"),
            "fade": _f(r, "lfo01_fade"),
        }

    if "seq_length" in r:
        out["seqLength"] = int(_f(r, "seq_length", 1))
        out["seqPosition"] = int(_f(r, "seq_position", 1))
    if "lorand" in r or "hirand" in r:
        out["lorand"] = _f(r, "lorand", 0)
        out["hirand"] = _f(r, "hirand", 1)
    for k in ("xfin_lovel", "xfin_hivel", "xfout_lovel", "xfout_hivel"):
        if k in r:
            out[k.replace("_", "").replace("lovel", "Lo").replace("hivel", "Hi")] = int(_f(r, k))
    return out
