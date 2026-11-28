/** Runs a task over a long list a few items at a time, keeping the order. */
export async function mapInBatches<T, R>(
  items: T[],
  size: number,
  task: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(...(await Promise.all(items.slice(start, start + size).map((item, i) => task(item, start + i)))));
  }
  return out;
}
