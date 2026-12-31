/** Formats a count with a singular/plural noun and English locale grouping. */
export function pluralizeFiles(count: number, noun: string = "file"): string {
  return count === 1 ? `1 ${noun}` : `${count.toLocaleString("en")} ${noun}s`;
}
