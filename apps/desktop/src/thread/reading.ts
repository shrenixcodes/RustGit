/**
 * How far below the top of the window the line is that decides which file is
 * being read. Near the end it moves down, so that the last files, whose names
 * never come to the top, have their turn as well.
 *
 * `way` is how far the page can be scrolled, `name` the height of a name.
 */
export function readingLine(scrollTop: number, way: number, height: number, name: number): number {
  const ahead: number = way <= 0 ? 1 : Math.max(0, Math.min(1, (way - scrollTop) / Math.min(way, height)));
  return name + (1 - ahead) * Math.max(0, height - name);
}
