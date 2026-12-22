import type { ExtraType, ScriptedDelivery } from './types.js';

interface RawDeliverySpec {
  runsOffBat?: number;
  extras?: number;
  extraType?: ExtraType;
  isWicket?: boolean;
  wicketType?: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  commentary: string;
}

function buildInningsDeliveries(
  innings: 1 | 2,
  specs: RawDeliverySpec[],
  startIndex: number,
): ScriptedDelivery[] {
  const deliveries: ScriptedDelivery[] = [];
  let legalCount = 0;

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const extraType = spec.extraType ?? null;
    const isLegal = extraType !== 'wide' && extraType !== 'noball';
    const over = Math.floor(legalCount / 6);
    const ballInOver = isLegal ? (legalCount % 6) + 1 : legalCount % 6;

    if (isLegal) {
      legalCount += 1;
    }

    deliveries.push({
      innings,
      deliveryIndex: startIndex + i,
      over,
      ballInOver,
      isLegal,
      runsOffBat: spec.runsOffBat ?? 0,
      extras: spec.extras ?? 0,
      extraType,
      isWicket: Boolean(spec.isWicket),
      wicketType: spec.isWicket ? (spec.wicketType ?? 'caught') : null,
      dismissedBatter: spec.isWicket ? spec.batter : null,
      batter: spec.batter,
      nonStriker: spec.nonStriker,
      bowler: spec.bowler,
      commentary: spec.commentary,
    });
  }

  return deliveries;
}

const INNINGS_1_SPECS: RawDeliverySpec[] = [
  // Over 1 (bowler: R. Siraj) — lively start with 1, 4, wide, dot, no-ball+1, wicket, 2
  { batter: 'R. Sharma', nonStriker: 'I. Kishan', bowler: 'R. Siraj', runsOffBat: 1, commentary: 'R. Sharma pushes into cover for a single to get MUM underway.' },
  { batter: 'I. Kishan', nonStriker: 'R. Sharma', bowler: 'R. Siraj', runsOffBat: 4, commentary: 'FOUR! I. Kishan slashes through backward point for a boundary.' },
  { batter: 'I. Kishan', nonStriker: 'R. Sharma', bowler: 'R. Siraj', extras: 1, extraType: 'wide', commentary: 'WIDE down leg side by R. Siraj; extra run added.' },
  { batter: 'I. Kishan', nonStriker: 'R. Sharma', bowler: 'R. Siraj', runsOffBat: 0, commentary: 'Good length dot ball outside off, defended back to R. Siraj.' },
  { batter: 'I. Kishan', nonStriker: 'R. Sharma', bowler: 'R. Siraj', runsOffBat: 1, extras: 1, extraType: 'noball', commentary: 'NO BALL! Overstep by R. Siraj; I. Kishan sneaks 1 run off the bat.' },
  { batter: 'R. Sharma', nonStriker: 'I. Kishan', bowler: 'R. Siraj', isWicket: true, wicketType: 'bowled', commentary: 'WICKET! Bowled! R. Siraj crashes into middle stump to dismiss R. Sharma.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'R. Siraj', runsOffBat: 2, commentary: 'S. Yadav clips neatly through square leg for 2.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'R. Siraj', runsOffBat: 0, commentary: 'Dot ball to finish the first over.' },

  // Over 2 (bowler: W. Hasaranga) — includes bye and six
  { batter: 'I. Kishan', nonStriker: 'S. Yadav', bowler: 'W. Hasaranga', runsOffBat: 1, commentary: 'I. Kishan works it to mid-wicket for 1.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'W. Hasaranga', runsOffBat: 6, commentary: 'SIX! S. Yadav sweeps cleanly over deep square leg!' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'W. Hasaranga', extras: 2, extraType: 'bye', commentary: 'Two BYES! Beats the keeper and they scamper through for 2.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'W. Hasaranga', runsOffBat: 4, commentary: 'FOUR! S. Yadav lifts inside out over extra cover.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'W. Hasaranga', runsOffBat: 1, commentary: 'Single tucked behind square by S. Yadav.' },
  { batter: 'I. Kishan', nonStriker: 'S. Yadav', bowler: 'W. Hasaranga', runsOffBat: 0, commentary: 'Sharp turn past the edge, dot ball.' },

  // Over 3 (bowler: J. Hazlewood) — death-style finish
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'J. Hazlewood', runsOffBat: 4, commentary: 'FOUR! S. Yadav pulls firmly to the mid-wicket rope.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'J. Hazlewood', extras: 1, extraType: 'wide', commentary: 'WIDE outside off from J. Hazlewood.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'J. Hazlewood', runsOffBat: 2, commentary: 'Hard running brings 2 runs to long-on.' },
  { batter: 'S. Yadav', nonStriker: 'I. Kishan', bowler: 'J. Hazlewood', isWicket: true, wicketType: 'caught', commentary: 'WICKET! S. Yadav holes out to long-off, caught cleanly!' },
  { batter: 'T. Varma', nonStriker: 'I. Kishan', bowler: 'J. Hazlewood', runsOffBat: 6, commentary: 'SIX! T. Varma launches the first ball straight down the ground!' },
  { batter: 'T. Varma', nonStriker: 'I. Kishan', bowler: 'J. Hazlewood', runsOffBat: 1, commentary: 'T. Varma guides to third man for 1.' },
  { batter: 'I. Kishan', nonStriker: 'T. Varma', bowler: 'J. Hazlewood', runsOffBat: 2, commentary: 'I. Kishan drives wide of cover for 2 to end innings 1.' },
];

const INNINGS_2_SPECS: RawDeliverySpec[] = [
  // Over 1 (bowler: J. Bumrah) — tight chase opener with wide & bye
  { batter: 'V. Kohli', nonStriker: 'F. du Plessis', bowler: 'J. Bumrah', runsOffBat: 0, commentary: 'V. Kohli defends a sharp yorker from J. Bumrah.' },
  { batter: 'V. Kohli', nonStriker: 'F. du Plessis', bowler: 'J. Bumrah', runsOffBat: 4, commentary: 'FOUR! Classic cover drive from V. Kohli races away.' },
  { batter: 'V. Kohli', nonStriker: 'F. du Plessis', bowler: 'J. Bumrah', runsOffBat: 1, commentary: 'V. Kohli turns it behind square for 1.' },
  { batter: 'F. du Plessis', nonStriker: 'V. Kohli', bowler: 'J. Bumrah', extras: 1, extraType: 'wide', commentary: 'WIDE off the tramline by J. Bumrah.' },
  { batter: 'F. du Plessis', nonStriker: 'V. Kohli', bowler: 'J. Bumrah', runsOffBat: 2, commentary: 'F. du Plessis punches into the gap at cover for 2.' },
  { batter: 'F. du Plessis', nonStriker: 'V. Kohli', bowler: 'J. Bumrah', extras: 1, extraType: 'bye', commentary: 'BYE! Missed slog, wicketkeeper fumbles, 1 extra run.' },
  { batter: 'V. Kohli', nonStriker: 'F. du Plessis', bowler: 'J. Bumrah', runsOffBat: 1, commentary: 'Quick single to mid-on keeps the strike ticking.' },

  // Over 2 (bowler: P. Chawla) — wicket, no-ball, six
  { batter: 'F. du Plessis', nonStriker: 'V. Kohli', bowler: 'P. Chawla', runsOffBat: 6, commentary: 'SIX! F. du Plessis charges P. Chawla and clears long-on!' },
  { batter: 'F. du Plessis', nonStriker: 'V. Kohli', bowler: 'P. Chawla', isWicket: true, wicketType: 'lbw', commentary: 'WICKET! Trapped LBW! P. Chawla gets F. du Plessis.' },
  { batter: 'G. Maxwell', nonStriker: 'V. Kohli', bowler: 'P. Chawla', runsOffBat: 4, commentary: 'FOUR! G. Maxwell reverse-sweeps straight past short third.' },
  { batter: 'G. Maxwell', nonStriker: 'V. Kohli', bowler: 'P. Chawla', runsOffBat: 0, extras: 1, extraType: 'noball', commentary: 'NO BALL! Overstep by P. Chawla, free hit coming up.' },
  { batter: 'G. Maxwell', nonStriker: 'V. Kohli', bowler: 'P. Chawla', runsOffBat: 4, commentary: 'FOUR! Free hit dispatched over mid-off by G. Maxwell!' },
  { batter: 'G. Maxwell', nonStriker: 'V. Kohli', bowler: 'P. Chawla', runsOffBat: 1, commentary: 'Driven to long-off for 1.' },
  { batter: 'V. Kohli', nonStriker: 'G. Maxwell', bowler: 'P. Chawla', runsOffBat: 2, commentary: 'V. Kohli tucks deep into the leg side for 2.' },

  // Over 3 (bowler: T. Boult) — dramatic final over
  { batter: 'G. Maxwell', nonStriker: 'V. Kohli', bowler: 'T. Boult', runsOffBat: 1, commentary: 'G. Maxwell cuts to deep point for 1.' },
  { batter: 'V. Kohli', nonStriker: 'G. Maxwell', bowler: 'T. Boult', runsOffBat: 4, commentary: 'FOUR! V. Kohli pulls behind square for a boundary!' },
  { batter: 'V. Kohli', nonStriker: 'G. Maxwell', bowler: 'T. Boult', runsOffBat: 0, commentary: 'Crucial dot ball nailed in the blockhole by T. Boult.' },
  { batter: 'V. Kohli', nonStriker: 'G. Maxwell', bowler: 'T. Boult', extras: 2, extraType: 'wide', commentary: 'Two runs from a wild WIDE down the leg side!' },
  { batter: 'V. Kohli', nonStriker: 'G. Maxwell', bowler: 'T. Boult', isWicket: true, wicketType: 'caught', commentary: 'WICKET! V. Kohli is caught at deep mid-wicket!' },
  { batter: 'D. Karthik', nonStriker: 'G. Maxwell', bowler: 'T. Boult', runsOffBat: 6, commentary: 'SIX! D. Karthik ramps it over fine leg!' },
  { batter: 'D. Karthik', nonStriker: 'G. Maxwell', bowler: 'T. Boult', runsOffBat: 2, commentary: 'D. Karthik punches through extra cover for 2 to finish the chase!' },
];

export const SCRIPTED_DEMO_OVERS_PER_INNINGS = 3;

export const SCRIPTED_DEMO_MATCH: ReadonlyArray<ScriptedDelivery> = (() => {
  const innings1 = buildInningsDeliveries(1, INNINGS_1_SPECS, 0);
  const innings2 = buildInningsDeliveries(2, INNINGS_2_SPECS, innings1.length);
  return [...innings1, ...innings2];
})();
