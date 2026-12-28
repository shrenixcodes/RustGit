/**
 * Motion that CSS cannot express (sliding rows to a place only the layout
 * knows) reads its timing here, so it follows the same tokens and settings.
 */
export type MotionToken = "fast" | "base";

/** The length of a motion token in ms, or 0 when nothing should move (reduced motion, no Web Animations). */
export function motionDuration(token: MotionToken, root: HTMLElement = document.documentElement): number {
  if (typeof root.animate !== "function") return 0;
  const setting: string | undefined = root.dataset.motion;
  if (setting === "reduce") return 0;
  if (setting !== "full" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  const value: string = getComputedStyle(root).getPropertyValue(`--rg-duration-${token}`).trim();
  return Number.parseFloat(value) * (value.endsWith("ms") ? 1 : 1000) || 0;
}

export function motionEasing(root: HTMLElement = document.documentElement): string {
  return getComputedStyle(root).getPropertyValue("--rg-ease-out").trim() || "ease-out";
}

/** A glide is cut into steps of this many ms, finer than any screen shows. */
const STEP_MS = 4;

/**
 * The curve of the app for things that glide, given how many px they have to
 * go: in every frame they stand on whole pixels of the screen. Between two
 * pixels a picture is blurred, and without a graphics card it takes twice as
 * long to draw.
 */
export function wholePixelEasing(duration: number): (distance: number) => string {
  const curve: string = motionEasing();
  if (!CSS.supports("animation-timing-function", "linear(0, 1)")) return () => curve;
  const clock: Animation = new Animation(new KeyframeEffect(null, null, { duration, easing: curve }));
  const steps: number = Math.ceil(duration / STEP_MS);
  /** The part of the way that is left at every step. */
  const left: number[] = Array.from({ length: steps }, (_, step) => {
    clock.currentTime = (step / steps) * duration;
    return 1 - (clock.effect?.getComputedTiming().progress ?? 1);
  });
  const easings: Map<number, string> = new Map();
  return (distance: number): string => {
    const pixels: number = Math.abs(distance) * window.devicePixelRatio;
    if (pixels === 0) return curve;
    let easing: string | undefined = easings.get(pixels);
    if (easing === undefined) {
      const places: string[] = left.map((part, step) => {
        const progress: number = 1 - Math.min(1, Math.round(part * pixels) / pixels);
        return `${+progress.toFixed(5)} ${+((step / steps) * 100).toFixed(2)}% ${+(((step + 1) / steps) * 100).toFixed(2)}%`;
      });
      easing = `linear(${places.join(", ")}, 1)`;
      easings.set(pixels, easing);
    }
    return easing;
  };
}

/** Changes theme or density in one frame: with transitions running, text and surfaces change at different times. */
export function withoutTransitions(root: HTMLElement, change: () => void): void {
  root.dataset.switching = "";
  change();
  // Reading a style applies the change while transitions are still off.
  void getComputedStyle(document.body).color;
  delete root.dataset.switching;
}
