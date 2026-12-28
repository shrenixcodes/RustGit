/**
 * The letters of the display are drawn dot by dot, on a grid of 38 units in a
 * font of 1000 units per em. Only when a dot is a whole number of pixels of
 * the screen every dot is as large as the others, and has sharp edges. So the
 * size of these letters follows the scale of the screen and of the app.
 */
const DOTS_PER_EM: number = 1000 / 38;

/** Width of a letter in dots. */
const LETTER: number = 16;

/** Size of the letters in px, for dots that are about `wanted` px large; of two sizes that are as near, the smaller. */
export function pixelSize(wanted: 1 | 2, ratio: number): number {
  return (Math.max(1, Math.ceil(wanted * ratio - 0.5)) / ratio) * DOTS_PER_EM;
}

/** Width of `text` in px, in letters with dots of about `wanted` px. */
export function pixelWidth(text: string, wanted: 1 | 2, ratio: number = window.devicePixelRatio): number {
  return Array.from(text).length * LETTER * (pixelSize(wanted, ratio) / DOTS_PER_EM);
}

/** Sets the sizes for this screen, and again when the window moves to another one or the app is zoomed. */
export function followPixels(root: HTMLElement): () => void {
  let query: MediaQueryList | null = null;
  const apply = (): void => {
    const ratio: number = window.devicePixelRatio;
    root.style.setProperty("--rg-pixel", `${pixelSize(1, ratio).toFixed(4)}px`);
    root.style.setProperty("--rg-pixel-large", `${pixelSize(2, ratio).toFixed(4)}px`);
    query?.removeEventListener("change", apply);
    query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    query.addEventListener("change", apply);
  };
  apply();
  return () => query?.removeEventListener("change", apply);
}
