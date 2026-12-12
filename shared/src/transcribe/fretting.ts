/**
 * Choosing a string and fret for every note heard. Most pitches can be played in
 * several places on the neck; this picks the fingering that is easiest to play overall:
 * small stretches within a chord, little hand movement between chords, low frets and
 * open strings where they fit. A Viterbi search over the whole piece finds the cheapest
 * path through the candidate fingerings of each chord.
 */

/** One string/fret position. Strings count from the top line: 1 = high e. */
export interface Position {
  string: number;
  fret: number;
}

export interface FretOptions {
  /** MIDI note per string, string 1 first. */
  tuning: number[];
  /** Highest fret used. */
  maxFret?: number;
  /** Candidate fingerings kept per chord. */
  beam?: number;
  /** Cost weights; DEFAULT_COSTS if absent. */
  costs?: Partial<FretCosts>;
}

/** Weights of what makes a fingering harder. */
export interface FretCosts {
  /** Per fret between a chord's lowest and highest fretted note. */
  stretch: number;
  /** Per fret of the hand's position (mean fretted fret): low positions are easier. */
  position: number;
  /** Per note above fret 12. */
  high: number;
  /** Per fret the hand moves between chords, and extra per fret beyond 4. */
  move: number;
  bigMove: number;
  /** A pitch played again on a different string. */
  changeString: number;
  /** Per open string (negative: prefer open strings). */
  open: number;
}

/**
 * Fitted on GuitarSet's true notes (eval/guitarset): the player's string for 69.5% of
 * notes (64.6% for players not used in fitting), from 65.9% (60.7%); and checked on a classical
 * fingerstyle transcription, which uses open strings and low positions far more (77%,
 * unchanged). Fitting GuitarSet alone avoided open strings and reached 72%, but fell to
 * 65% on the fingerstyle piece, so open strings and low positions keep their old weights.
 * A dearer hand move (1.2) scored the same but fingered an open-position arpeggio high up
 * the neck, ready for the melody after it, as players rarely would.
 */
export const DEFAULT_COSTS: FretCosts = {
  stretch: 1,
  position: 0.06,
  high: 1.6,
  move: 0.6,
  bigMove: 0,
  changeString: 4,
  open: 0,
};

/** A chord to finger: its pitches, and when it starts (seconds) for hand-movement costs. */
export interface ChordToFret {
  pitches: number[];
  time: number;
}

export interface Fingering {
  /** Position for each pitch of the chord, in the same order; null if it can't be played. */
  positions: (Position | null)[];
}

interface Candidate {
  positions: (Position | null)[];
  /** Mean fret of the fretted notes, or null if all open / none. */
  hand: number | null;
  cost: number;
}

const MAX_STRETCH = 4; // frets between lowest and highest fretted note of a chord
const WIDE_STRETCH = 7; // used only if nothing fits in MAX_STRETCH

/** All playable fingerings of `pitches` (one string each, within `stretch`). Pitches
 *  that fit nowhere get null. */
function fingerings(
  pitches: number[],
  tuning: number[],
  maxFret: number,
  stretch: number,
  allowDrop = false,
): (Position | null)[][] {
  const options = pitches.map((p) =>
    tuning
      .map((open, i) => ({ string: i + 1, fret: p - open }))
      .filter((pos) => pos.fret >= 0 && pos.fret <= maxFret),
  );
  const out: (Position | null)[][] = [];
  const used = new Set<number>();
  const chosen: (Position | null)[] = [];
  const walk = (i: number, lo: number, hi: number) => {
    if (out.length > 5000) return;
    if (i === pitches.length) {
      out.push([...chosen]);
      return;
    }
    if (!options[i].length) {
      chosen.push(null);
      walk(i + 1, lo, hi);
      chosen.pop();
      return;
    }
    for (const pos of options[i]) {
      if (used.has(pos.string)) continue;
      const nlo = pos.fret > 0 ? Math.min(lo, pos.fret) : lo;
      const nhi = pos.fret > 0 ? Math.max(hi, pos.fret) : hi;
      if (nhi - nlo > stretch) continue;
      used.add(pos.string);
      chosen.push(pos);
      walk(i + 1, nlo, nhi);
      chosen.pop();
      used.delete(pos.string);
    }
    if (allowDrop) {
      chosen.push(null);
      walk(i + 1, lo, hi);
      chosen.pop();
    }
  };
  walk(0, Infinity, -Infinity);
  return out;
}

function localCost(positions: (Position | null)[], k: FretCosts): Candidate {
  const placed = positions.filter((p): p is Position => p !== null);
  const fretted = placed.filter((p) => p.fret > 0).map((p) => p.fret);
  const hand = fretted.length ? fretted.reduce((a, b) => a + b, 0) / fretted.length : null;
  let cost = 0;
  if (fretted.length) {
    cost += (Math.max(...fretted) - Math.min(...fretted)) * k.stretch;
    cost += (hand ?? 0) * k.position;
    cost += fretted.filter((f) => f > 12).length * k.high;
  }
  cost += placed.filter((p) => p.fret === 0).length * k.open;
  // Notes left out because no string was free for them.
  cost += positions.filter((p) => p === null).length * 10;
  return { positions, hand, cost };
}

function moveCost(a: Candidate, b: Candidate, gap: number, pitchesA: number[], pitchesB: number[], k: FretCosts): number {
  let cost = 0;
  if (a.hand !== null && b.hand !== null) {
    const d = Math.abs(a.hand - b.hand);
    cost += d * k.move + Math.max(0, d - 4) * k.bigMove;
  }
  // The same pitch played again should stay on the same string.
  pitchesB.forEach((p, j) => {
    const i = pitchesA.indexOf(p);
    const pa = i >= 0 ? a.positions[i] : null;
    const pb = b.positions[j];
    if (pa && pb && pa.string !== pb.string) cost += k.changeString;
  });
  // A pause gives time to move.
  return gap > 1 ? cost * 0.5 : cost;
}

/**
 * Finger a sequence of chords. Returns one fingering per chord, plus how many notes
 * couldn't be placed (out of the guitar's range, or more notes than free strings).
 */
export function fretChords(chords: ChordToFret[], opts: FretOptions): { fingerings: Fingering[]; dropped: number } {
  const maxFret = opts.maxFret ?? 20;
  const beam = opts.beam ?? 30;
  const weights: FretCosts = { ...DEFAULT_COSTS, ...opts.costs };
  const layers: Candidate[][] = chords.map((c) => {
    // Easiest first: a normal hand stretch, then a wide one, then leaving notes out.
    let all = fingerings(c.pitches, opts.tuning, maxFret, MAX_STRETCH);
    if (!all.length) all = fingerings(c.pitches, opts.tuning, maxFret, WIDE_STRETCH);
    if (!all.length) all = fingerings(c.pitches, opts.tuning, maxFret, MAX_STRETCH, true);
    return all
      .map((p) => localCost(p, weights))
      .sort((x, y) => x.cost - y.cost)
      .slice(0, beam);
  });

  // Viterbi: best total cost to reach each candidate, and where it came from.
  const best: number[][] = [];
  const from: number[][] = [];
  layers.forEach((layer, i) => {
    if (i === 0) {
      best.push(layer.map((c) => c.cost));
      from.push(layer.map(() => -1));
      return;
    }
    const gap = chords[i].time - chords[i - 1].time;
    const prev = layers[i - 1];
    const b: number[] = [];
    const f: number[] = [];
    for (const c of layer) {
      let min = Infinity;
      let arg = 0;
      prev.forEach((p, k) => {
        const v = best[i - 1][k] + moveCost(p, c, gap, chords[i - 1].pitches, chords[i].pitches, weights);
        if (v < min) {
          min = v;
          arg = k;
        }
      });
      b.push(min + c.cost);
      f.push(arg);
    }
    best.push(b);
    from.push(f);
  });

  const out: Fingering[] = new Array(layers.length);
  if (layers.length) {
    let k = best[layers.length - 1].indexOf(Math.min(...best[layers.length - 1]));
    for (let i = layers.length - 1; i >= 0; i--) {
      out[i] = { positions: layers[i][k].positions };
      k = from[i][k];
    }
  }
  const dropped = out.reduce((n, f) => n + f.positions.filter((p) => p === null).length, 0);
  return { fingerings: out, dropped };
}
