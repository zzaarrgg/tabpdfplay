/**
 * Six bars of original music in the compact beat format (shared/src/beat.ts), used by
 * tests as an example score: 4/4, 2/4, 4/4, 2/4, 4/4, 4/4 at 105 BPM, with let ring, palm
 * mute, hammer-ons, a pull-off, ties, triplets, a dotted note, 32nds and chords.
 */
import type { WireSystem } from '@tabpdfplay/shared';

export const SAMPLE_BARS: WireSystem['bars'] = [
  {
    number: null,
    time: '4/4',
    tempo: 105,
    beats: [
      '0.1 8 LR 6:0',
      '0.2 8 LR 2:0 3:2 4:2',
      '0.3 8 3:2h',
      '0.4 4. 3:4',
      '0.75 8t3 5:0',
      '0.83 8t3 5:2',
      '0.91 8t3 4:0',
    ],
  },
  {
    number: null,
    time: '2/4',
    tempo: null,
    beats: ['0.3 8 PM 6:0', '0.5 8 PM 6:0', '0.7 4 6:3'],
  },
  {
    number: 3,
    time: '4/4',
    tempo: null,
    beats: [
      '0.1 8 LR 5:0',
      '0.2 8 LR 1:7h 2:8 3:7',
      '0.3 16 1:8',
      '0.35 16 1:10h',
      '0.4 16 1:8',
      '0.45 16 1:7',
      '0.55 4 2:8',
      '0.75 8 2:10',
      '0.85 8 2:8',
    ],
  },
  {
    number: null,
    time: '2/4',
    tempo: null,
    beats: ['0.2 16 2:10', '0.35 8. 2:8', '0.7 4 2:8t'],
  },
  {
    number: 5,
    time: '4/4',
    tempo: null,
    beats: [
      '0.05 16 3:9h',
      '0.1 16 3:11',
      '0.15 16 2:10',
      '0.2 16 4:9',
      '0.3 32 2:10h',
      '0.33 32 2:12h',
      '0.36 32 2:10h',
      '0.39 32 2:12',
      '0.45 8 2:10',
      '0.55 4 3:9',
      '0.8 4 4:7 3:9',
    ],
  },
  {
    number: null,
    time: '4/4',
    tempo: null,
    beats: ['0.1 4 LR 6:0 4:0', '0.3 4 LR 4:2 3:2 2:3', '0.5 4 4:2t 3:2t 2:3t', '0.75 4 R'],
  },
];
