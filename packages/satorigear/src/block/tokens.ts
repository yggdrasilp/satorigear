import { BlockKind, BlockRole } from "../constants/block.ts";
import { emptySet, growInt32Array, shiftTail } from "../primitives.ts";
import type { DirectNode } from "./profile.ts";

const enum BlockTokenField {
  Kind,
  Start,
  End,
  Length,
  Stride,
}

const enum BlockTokenCapacity {
  Initial = 16,
}

interface BlockTokenMeta {
  node?: DirectNode["node"];
  definitionKey?: string;
  value?: unknown;
}

export interface BlockTokenChange {
  // Keys whose membership changed in this replacement.
  definitionMembershipChanges: ReadonlySet<string>;
  newEnd: number;
  oldEnd: number;
  oldStart: number;
}

export interface DefinitionLookup {
  hasDefinition: (key: string) => boolean;
  hasDefinitions: () => boolean;
}

/** Entries sorted by their starting token, read in order while building a tree. */
export class BlockTokenIndex<I, O extends { tokenStart: number } = I & { tokenStart: number }> {
  readonly entries: O[] = [];
  #next = 0;

  indexAt(token: number): number {
    const entries = this.entries;
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (entries[middle].tokenStart < token) {
        low = middle + 1;
      }
      else {
        high = middle;
      }
    }
    return low;
  }

  at(token: number): O | undefined {
    const entries = this.entries;
    let index = this.#next;
    if (entries[index]?.tokenStart !== token) {
      index = this.indexAt(token);
      if (entries[index]?.tokenStart !== token) {
        return;
      }
    }
    this.#next = index + 1;
    return entries[index];
  }
}

export class BlockTokenStream implements DefinitionLookup {
  #definitionCounts: Map<string, number> | undefined;
  #fieldLength = 0;
  #fields: Int32Array = new Int32Array();
  #meta = new BlockTokenIndex<BlockTokenMeta>();
  #opens: number[] = [];

  reset(): void {
    this.#definitionCounts = void 0;
    if (this.#meta.entries.length) {
      this.#meta.entries.length = 0;
    }
    this.#fieldLength = 0;
    // Completed scans already emptied the stack; only a partial scan needs clearing.
    if (this.#opens.length) {
      this.#opens.length = 0;
    }
  }

  get length(): number {
    return this.#fieldLength / BlockTokenField.Stride;
  }

  /** Appends a token and derives its structural role from its kind. */
  push(kind: BlockKind, start: number, end: number, meta?: BlockTokenMeta): void {
    const field = this.#fieldLength;
    const fields = this.#reserve(field + BlockTokenField.Stride);
    fields[field | BlockTokenField.Kind] = kind;
    fields[field | BlockTokenField.Start] = start;
    fields[field | BlockTokenField.End] = end;
    fields[field | BlockTokenField.Length] = 1;
    this.#fieldLength += BlockTokenField.Stride;
    if (kind >= BlockRole.Open && kind < BlockRole.Leaf) {
      this.#indexToken(field, kind);
    }
    if (meta) {
      this.#meta.entries.push({
        tokenStart: field / BlockTokenField.Stride,
        node: meta.node,
        definitionKey: meta.definitionKey,
        value: meta.value,
      });
      const definitionKey = meta.definitionKey;
      if (definitionKey !== void 0) {
        this.addDefinition(definitionKey);
      }
    }
  }

  pushInlineFrame(kind: BlockKind, start: number, end: number, contentStart: number, contentEnd: number): void {
    this.closeInlineFrame(this.openInlineFrame(), kind, start, end, contentStart, contentEnd);
  }

  /** Reserve the frame header while its source ranges are being scanned. */
  openInlineFrame(): number {
    const index = this.length;
    this.#fieldLength += BlockTokenField.Stride;
    return index;
  }

  closeInlineFrame(
    index: number,
    kind: BlockKind,
    start: number,
    end: number,
    contentStart: number,
    contentEnd: number,
  ): void {
    const field = index * BlockTokenField.Stride;
    const content = this.#fieldLength;
    const fields = this.#reserve(content + BlockTokenField.Stride);
    fields[field | BlockTokenField.Kind] = kind;
    fields[field | BlockTokenField.Start] = start;
    fields[field | BlockTokenField.End] = end;
    fields[field | BlockTokenField.Length] = this.length - index + 1;
    fields[content | BlockTokenField.Kind] = contentStart < contentEnd ? BlockKind.InlineChunk : BlockKind.None;
    fields[content | BlockTokenField.Start] = contentStart;
    fields[content | BlockTokenField.End] = contentEnd;
    fields[content | BlockTokenField.Length] = 1;
    this.#fieldLength += BlockTokenField.Stride;
  }

  /** Indexes an open or closing structural token. */
  #indexToken(field: number, kind: number): void {
    if (kind < BlockRole.Close) {
      this.#opens.push(field);
    }
    else {
      const open = this.#opens.pop()!;
      this.#fields[open | BlockTokenField.Length] = (field - open) / BlockTokenField.Stride + 1;
    }
  }

  replace(
    start: number,
    end: number,
    replacement: BlockTokenStream,
    damageStart: number,
    damageEnd: number,
    sourceDelta: number,
  ): BlockTokenChange {
    const previousLength = this.length;
    const replacedLength = end - start;
    const replacementLength = replacement.length;

    // 1. Narrow the reported damage to the tokens that actually changed.
    const overlapLength = Math.min(replacedLength, replacementLength);
    let stablePrefixLength = 0;
    while (
      stablePrefixLength < overlapLength &&
      this.#matchesAfterShift(
        start + stablePrefixLength,
        replacement,
        stablePrefixLength,
        0,
        damageStart,
        damageEnd,
      )
    ) {
      stablePrefixLength++;
    }
    let stableSuffixLength = 0;
    while (
      stableSuffixLength < overlapLength - stablePrefixLength &&
      this.#matchesAfterShift(
        end - 1 - stableSuffixLength,
        replacement,
        replacementLength - 1 - stableSuffixLength,
        sourceDelta,
        damageStart,
        damageEnd,
      )
    ) {
      stableSuffixLength++;
    }
    const oldStart = start + stablePrefixLength;
    const oldEnd = end - stableSuffixLength;
    const newEnd = start + replacementLength - stableSuffixLength;
    // Stable prefix and suffix keys matched above, so only the narrowed ranges can change membership.
    let membershipChanges: Set<string> | undefined;
    const removedEnd = this.#meta.indexAt(oldEnd);
    for (let index = this.#meta.indexAt(oldStart); index < removedEnd; index++) {
      const key = this.#meta.entries[index].definitionKey;
      if (key !== void 0 && this.#updateDefinitionCount(key, -1)) {
        membershipChanges ??= new Set();
        membershipChanges.add(key);
      }
    }
    const addedEnd = replacement.#meta.indexAt(replacementLength - stableSuffixLength);
    for (let index = replacement.#meta.indexAt(stablePrefixLength); index < addedEnd; index++) {
      const key = replacement.#meta.entries[index].definitionKey;
      if (key !== void 0 && this.#updateDefinitionCount(key, 1) && !membershipChanges?.delete(key)) {
        membershipChanges ??= new Set();
        membershipChanges.add(key);
      }
    }
    const change: BlockTokenChange = {
      definitionMembershipChanges: membershipChanges ?? emptySet,
      newEnd,
      oldEnd,
      oldStart,
    };

    // 2. Replace packed fields in place, keeping prefix tokens ending at or before the edit intact
    // so retained subtrees and token metadata keep sharing the same DirectNode instances.
    let preservedPrefix = 0;
    while (
      preservedPrefix < stablePrefixLength &&
      this.nodeLength(start + preservedPrefix) === replacement.nodeLength(preservedPrefix) &&
      this.end(start + preservedPrefix) <= damageStart
    ) {
      preservedPrefix++;
    }
    const writeStart = start + preservedPrefix;
    const indexDelta = replacementLength - replacedLength;
    const newSuffixStart = start + replacementLength;
    const fieldLength = this.#fieldLength + indexDelta * BlockTokenField.Stride;
    const fields = this.#reserve(fieldLength);
    if (indexDelta !== 0 && end < previousLength) {
      fields.copyWithin(newSuffixStart * BlockTokenField.Stride, end * BlockTokenField.Stride, this.#fieldLength);
    }
    fields.set(
      replacement.#fields.subarray(preservedPrefix * BlockTokenField.Stride, replacement.#fieldLength),
      writeStart * BlockTokenField.Stride,
    );
    this.#fieldLength = fieldLength;

    // 3. Splice packed metadata entries and shift surviving suffix token indices.
    const entries = this.#meta.entries;
    const incoming = replacement.#meta.entries;
    const first = this.#meta.indexAt(writeStart);
    const readStart = replacement.#meta.indexAt(preservedPrefix);
    const newMetaEnd = first + incoming.length - readStart;
    shiftTail(entries, this.#meta.indexAt(end), newMetaEnd);
    for (let read = readStart, write = first; read < incoming.length; read++, write++) {
      const entry = incoming[read];
      entry.tokenStart += start;
      entries[write] = entry;
    }
    if (indexDelta !== 0) {
      for (let index = newMetaEnd; index < entries.length; index++) {
        entries[index].tokenStart += indexDelta;
      }
    }

    // All coordinates stay absolute, so the retained suffix moves once with this edit.
    if (sourceDelta !== 0 && newSuffixStart < this.length) {
      const suffixFieldStart = newSuffixStart * BlockTokenField.Stride;
      for (let field = suffixFieldStart; field < fieldLength; field += BlockTokenField.Stride) {
        fields[field | BlockTokenField.Start] += sourceDelta;
        fields[field | BlockTokenField.End] += sourceDelta;
      }
    }
    return change;
  }

  #reserve(length: number): Int32Array {
    if (length > this.#fields.length) {
      const initial = BlockTokenCapacity.Initial * BlockTokenField.Stride;
      this.#fields = growInt32Array(this.#fields, this.#fieldLength, length, initial);
    }
    return this.#fields;
  }

  #matchesAfterShift(
    index: number,
    next: BlockTokenStream,
    nextIndex: number,
    delta: number,
    damageStart: number,
    damageEnd: number,
  ): boolean {
    const start = this.start(index);
    const end = this.end(index);
    const nextStart = next.start(nextIndex);
    const nextEnd = next.end(nextIndex);
    if (
      this.kind(index) !== next.kind(nextIndex) ||
      start + delta !== nextStart ||
      end + delta !== nextEnd
    ) {
      return false;
    }
    const metadata = this.#meta.at(index);
    const nextMetadata = next.#meta.at(nextIndex);
    if (
      metadata !== nextMetadata && (
        metadata?.definitionKey !== nextMetadata?.definitionKey ||
        metadata?.value !== nextMetadata?.value
      )
    ) {
      return false;
    }
    return start === end || end <= damageStart || start >= damageEnd;
  }

  kind(index: number): BlockKind {
    return this.#fields[index * BlockTokenField.Stride] as BlockKind;
  }

  setKind(index: number, kind: BlockKind): void {
    this.#fields[index * BlockTokenField.Stride] = kind;
  }

  start(index: number): number {
    return this.#fields[index * BlockTokenField.Stride | BlockTokenField.Start];
  }

  setStart(index: number, start: number): void {
    this.#fields[index * BlockTokenField.Stride | BlockTokenField.Start] = start;
  }

  end(index: number): number {
    return this.#fields[index * BlockTokenField.Stride | BlockTokenField.End];
  }

  nodeLength(index: number): number {
    return this.#fields[index * BlockTokenField.Stride | BlockTokenField.Length];
  }

  node(index: number): DirectNode["node"] | undefined {
    return this.#meta.at(index)?.node;
  }

  value<T>(index: number): T | undefined {
    return this.#meta.at(index)?.value as T | undefined;
  }

  addDefinition(key: string): void {
    this.#updateDefinitionCount(key, 1);
  }

  hasDefinition(key: string): boolean {
    return this.#definitionCounts?.has(key) === true;
  }

  hasDefinitions(): boolean {
    return !!this.#definitionCounts?.size;
  }

  /** Returns whether the key crossed the membership boundary. */
  #updateDefinitionCount(key: string, delta: number): boolean {
    const counts = this.#definitionCounts ??= new Map();
    const previousCount = counts.get(key) ?? 0;
    const nextCount = previousCount + delta;
    if (nextCount === 0) {
      counts.delete(key);
    }
    else {
      counts.set(key, nextCount);
    }
    return previousCount === 0 || nextCount === 0;
  }
}
