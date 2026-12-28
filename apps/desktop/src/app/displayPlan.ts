import { pixelWidth } from "../styles/pixels";
import { COLUMNS } from "./meter";

/** Something the display says beside the branch: "to pull" and below it "3". */
export interface Reading {
  label: string;
  value: string;
  tone: "plain" | "pull" | "push" | "now" | "bad";
  /** Where it leads. */
  title?: string;
  run?: () => void;
}

/** Room between two parts of the display, in px. */
export const GAP = 30;
/** Squares of 6 px with 2 px between them. */
export const METER_WIDTH: number = COLUMNS * 8 - 2;
/** The least room for the branch and the repository above it. */
const LEAST_NAME = 132;
/** Values up to this many letters are written large. */
const LARGE = 4;
/** Letters of a label are narrower than those of the values. */
const LABEL_LETTER = 7.4;

export const isLarge = (value: string): boolean => value.length <= LARGE;

export function readingWidth({ label, value }: Reading): number {
  return Math.max(56, label.length * LABEL_LETTER, pixelWidth(value, isLarge(value) ? 2 : 1));
}

export interface DisplayPlan {
  /** Size of the letters of the branch. Small ones may take two lines. */
  letters: "large" | "small";
  /** Whether the meter fits beside it. */
  meter: boolean;
}

/** What of the display fits side by side. The branch comes first, then what there is to pull and push, then the meter. */
export function planDisplay(width: number, name: string, readings: readonly Reading[]): DisplayPlan {
  const rest: number = readings.reduce((left, reading) => left - GAP - readingWidth(reading), width);
  const lettersIn = (room: number): DisplayPlan["letters"] | null => {
    if (pixelWidth(name, 2) <= room) return "large";
    const perLine: number = Math.floor(room / pixelWidth("x", 1));
    return Array.from(name).length <= 2 * perLine ? "small" : null;
  };
  const besideMeter: number = rest - GAP - METER_WIDTH;
  const letters: DisplayPlan["letters"] | null = besideMeter < LEAST_NAME ? null : lettersIn(besideMeter);
  return letters !== null ? { letters, meter: true } : { letters: lettersIn(rest) ?? "small", meter: false };
}
