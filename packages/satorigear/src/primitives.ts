export const emptyArray: ReadonlyArray<any> = [];
export const emptySet: ReadonlySet<any> = new Set();

export function growInt32Array(current: Int32Array, used: number, required: number, initial: number): Int32Array {
  let capacity = Math.max(initial, current.length * 2);
  while (capacity < required) {
    capacity *= 2;
  }
  const next = new Int32Array(capacity);
  next.set(current.subarray(0, used));
  return next;
}

/**
 * Moves a dense suffix in place, copying in overlap-safe order.
 *
 * Avoid {@link Array.prototype.copyWithin}: on generic arrays, V8 runs a generic builtin loop
 * at a polymorphic call site, whereas directional loops inline into tight native code.
 */
export function shiftTail(items: unknown[], oldEnd: number, newEnd: number): void {
  const length = items.length;
  const delta = newEnd - oldEnd;
  if (delta > 0) {
    items.length = length + delta;
    for (let index = length - 1; index >= oldEnd; index--) {
      items[index + delta] = items[index];
    }
  }
  else if (delta < 0) {
    for (let index = oldEnd; index < length; index++) {
      items[index + delta] = items[index];
    }
    items.length = length + delta;
  }
}
