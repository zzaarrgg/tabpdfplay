/**
 * Guitar tunings as MIDI note numbers, one per string, string 1 (the top line of the tab,
 * normally high e) first.
 */
export type Tuning = number[];

export const STANDARD_TUNING: Tuning = [64, 59, 55, 50, 45, 40];

export const TUNING_PRESETS: { name: string; tuning: Tuning }[] = [
  { name: 'Standard', tuning: STANDARD_TUNING },
  { name: 'Drop D', tuning: [64, 59, 55, 50, 45, 38] },
  { name: 'Half step down (E♭)', tuning: [63, 58, 54, 49, 44, 39] },
  { name: 'Whole step down (D)', tuning: [62, 57, 53, 48, 43, 38] },
  { name: 'Drop C', tuning: [62, 57, 53, 48, 43, 36] },
  { name: 'Open G', tuning: [62, 59, 55, 50, 43, 38] },
  { name: 'Open D', tuning: [62, 57, 54, 50, 45, 38] },
  { name: 'DADGAD', tuning: [62, 57, 55, 50, 45, 38] },
];

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

/** e.g. 64 -> "E4", 63 -> "E♭4". */
export function noteName(midi: number): string {
  return `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

/** Note letter without octave, e.g. 38 -> "D". */
export function pitchClass(midi: number): string {
  return NAMES[midi % 12];
}

/** Notes offered for one string: up to a 5th below and a 4th above standard. */
export function noteRange(string: number): number[] {
  const base = STANDARD_TUNING[string - 1];
  return Array.from({ length: 13 }, (_, i) => base - 7 + i);
}

/** Preset name for a tuning, or null if it's custom. */
export function presetName(tuning: Tuning): string | null {
  return TUNING_PRESETS.find((p) => p.tuning.every((n, i) => n === tuning[i]))?.name ?? null;
}

/** Short description, low string to high as guitarists say it, e.g. "D A D G B E". */
export function describeTuning(tuning: Tuning): string {
  return [...tuning].reverse().map(pitchClass).join(' ');
}

export function isValidTuning(t: unknown): t is Tuning {
  return Array.isArray(t) && t.length === 6 && t.every((n) => Number.isInteger(n) && n >= 20 && n <= 90);
}
