import type { Root, TopLevelContent } from "mdast";
import { BlockKind } from "../constants/block.ts";
import { Character } from "../constants/character.ts";
import { buildBlockNode, createBuildContext } from "../fragment/block.ts";
import { growInt32Array } from "../primitives.ts";
import { BlockLines, lineIndentOffset, tabWidthAt } from "./lines.ts";
import { type BlockTokenChange, BlockTokenStream } from "./tokens.ts";
import type { InlineProfile } from "../inline/profile.ts";
import type { SourceLocator, SourceSpan } from "../source-view.ts";
import type { BlockProfile } from "./profile.ts";

export interface BlockScanChange {
  newRecordEnd: number;
  offsetDelta: number;
  oldRecordEnd: number;
  rebuildStart: number;
  tokenChange: BlockTokenChange;
}

export interface SourceChange {
  changedSpan: SourceSpan;
  nextSource: string;
  offsetDelta: number;
}

// Node builders and inline resolvers use scan results without starting another block scan.
export type BlockStructure = Pick<BlockScanner, "builds" | "records" | "tokens">;
// Block rules scan nested containers without starting a document scan.
export type BlockScanContext = Pick<
  BlockScanner,
  "endsWithParagraphLeaf" | "retainLookahead" | "scanBlockLines" | "startsInterruptingBlock"
>;

type RootSequence = (TopLevelContent | number)[];

export class BlockScanner {
  // Document edits borrow and return a shared replacement buffer.
  static #replacement?: Pick<BlockScanner, "records" | "tokens">;

  #lines = new BlockLines();
  #lookaheadEnd = 0;
  #profile: BlockProfile;
  readonly records = new BlockRecords();
  readonly tokens = new BlockTokenStream();
  readonly builds: BlockProfile["builds"];
  readonly startsInterruptingBlock: BlockProfile["interrupt"];

  constructor(profile: BlockProfile) {
    this.#profile = profile;
    this.builds = profile.builds;
    this.startsInterruptingBlock = profile.interrupt;
  }

  endsWithParagraphLeaf(source: string, lines: BlockLines, index: number): boolean {
    if (lines.lazy(index)) {
      return true;
    }
    let contentLines = lines;
    let contentIndex = index;
    while (true) {
      const contentOffset = lineIndentOffset(source, contentLines, contentIndex);
      if (contentOffset < 0) {
        return false;
      }
      const unwrap = this.#profile.unwraps[source.charCodeAt(contentOffset)];
      const child = unwrap?.(source, contentLines, contentIndex, contentOffset);
      if (child) {
        contentLines = child;
        contentIndex = 0;
        continue;
      }
      return !this.startsInterruptingBlock(source, contentLines, contentIndex, contentOffset);
    }
  }

  retainLookahead(end: number): void {
    this.#lookaheadEnd = Math.max(this.#lookaheadEnd, end);
  }

  /** Scans direct blocks in a nested line view and optionally visits each block's line range. */
  scanBlockLines(
    source: string,
    lines: BlockLines,
    tokens: BlockTokenStream,
    visit?: (lineStart: number, lineEnd: number) => void,
  ): void {
    this.#scan(source, lines, tokens, visit);
  }

  parse(source: string, profile: InlineProfile): Root {
    const lines = this.#lines;
    source = lines.scan(source);
    try {
      const children: RootSequence = [];
      this.#scan(source, lines, this.tokens, children);
      const locator = lines.locator();
      const context = createBuildContext(source, this, profile, locator);

      let token = 0;
      for (let index = 0; index < children.length; index++) {
        const entry = children[index];
        if (typeof entry === "number") {
          lines.advanceToLine(entry);
          children[index] = buildBlockNode(token, context);
          token += this.tokens.nodeLength(token);
        }
      }

      return {
        type: "root",
        children: children as TopLevelContent[],
        position: {
          start: {
            line: 1,
            column: 1,
            offset: 0,
          },
          end: locator.locationEnd(),
        },
      };
    }
    finally {
      // Token metadata can retain source slices while the parser is idle.
      this.tokens.reset();
    }
  }

  scan(source: string): string {
    source = this.#lines.scan(source);
    this.records.length = 0;
    this.tokens.reset();
    this.#lookaheadEnd = 0;
    this.#scan(source, this.#lines, this.tokens, this.records);
    return source;
  }

  locator(startLine?: number): SourceLocator {
    return this.#lines.locator(startLine);
  }

  edit(change: SourceChange): BlockScanChange {
    const { changedSpan, nextSource, offsetDelta } = change;
    const lines = this.#lines;
    // Map the new damage end back to the old source with the total edit delta.
    const oldChangedEnd = changedSpan.end - offsetDelta;

    // 1. Locate a conservative block restart and update the physical lines around the edit.
    const records = this.records;
    const recordCount = records.length;
    const editedLine = lines.edit(nextSource, changedSpan.start, oldChangedEnd, offsetDelta);
    // A block ending at this row may have stopped after inspecting its contents.
    const stableBlockCount = records.findAffected(lines.start(editedLine));
    const hasRestart = stableBlockCount < recordCount;
    // An edit between dependency ranges can start scanning in the blank gap itself.
    const scanLineStart = hasRestart && records.start(stableBlockCount) <= changedSpan.start
      ? lines.indexAtOrAfter(records.start(stableBlockCount))
      : editedLine;
    const oldTokenStart = records.tokenStart(stableBlockCount);

    // 2. Rescan from that boundary until the unchanged suffix starts at a shared root block boundary.
    const replacement = BlockScanner.#replacement ?? {
      tokens: new BlockTokenStream(),
      records: new BlockRecords(),
    };
    BlockScanner.#replacement = void 0;
    try {
      const lookaheadEnd = stableBlockCount > 0 ? records.dependencyEnd(stableBlockCount - 1) : 0;
      let oldRecordEnd = recordCount;
      let candidate = stableBlockCount;
      replacement.records.length = 0;
      this.#lookaheadEnd = lookaheadEnd;
      this.#scan(nextSource, lines, replacement.tokens, replacement.records, scanLineStart, oldTokenStart, (start) => {
        if (start < changedSpan.end) {
          return false;
        }
        const oldStart = start - offsetDelta;
        // Moving a block across offset zero can change start-anchored block recognition.
        if (offsetDelta && (start === 0 || oldStart === 0)) {
          return false;
        }
        while (candidate < recordCount && records.start(candidate) < oldStart) {
          candidate++;
        }
        if (candidate >= recordCount || records.start(candidate) !== oldStart) {
          return false;
        }
        oldRecordEnd = candidate;
        return true;
      });

      // 3. Replace the rescanned token window, then map the narrowed token damage to record ranges.
      const tokenChange = this.tokens.replace(
        oldTokenStart,
        records.tokenStart(oldRecordEnd),
        replacement.tokens,
        changedSpan.start,
        oldChangedEnd,
        offsetDelta,
      );
      const tokenDelta = tokenChange.newEnd - tokenChange.oldEnd;
      // Record boundaries remain in old coordinates until suffix shifting below.
      const oldRecordStart = records.indexAt(tokenChange.oldStart);
      const changedOldEnd = tokenChange.oldEnd > records.tokenStart(oldRecordStart)
        ? records.indexAt(tokenChange.oldEnd - 1) + 1
        : oldRecordStart;
      let stableSuffix = oldRecordEnd - changedOldEnd;
      const suffixOldStart = stableSuffix > 0 ? records.start(changedOldEnd) : -1;
      const newRecordEnd = records.replace(stableBlockCount, oldRecordEnd, replacement.records, offsetDelta, tokenDelta);
      // A block whose leading whitespace was edited keeps its tokens but shifts columns on its first line.
      if (stableSuffix > 0 && suffixOldStart + offsetDelta !== records.start(newRecordEnd - stableSuffix)) {
        stableSuffix--;
      }

      return {
        newRecordEnd: newRecordEnd - stableSuffix,
        offsetDelta,
        oldRecordEnd: oldRecordEnd - stableSuffix,
        // A matching prefix block can still have looked ahead into the edit.
        rebuildStart: Math.min(oldRecordStart, records.findAffected(changedSpan.start + 1)),
        tokenChange,
      };
    }
    finally {
      replacement.tokens.reset();
      BlockScanner.#replacement = replacement;
    }
  }

  #scan(
    source: string,
    lines: BlockLines,
    tokens: BlockTokenStream,
    sink?: BlockRecords | RootSequence | ((lineStart: number, lineEnd: number) => void),
    index = 0,
    tokenOffset = 0,
    stopsBefore?: (start: number) => boolean,
  ): void {
    const { starts, fallback } = this.#profile;
    const physicallyContiguous = lines.physicallyContiguous();
    let records: BlockRecords | undefined;
    let sequence: RootSequence | undefined;
    let visit: ((lineStart: number, lineEnd: number) => void) | undefined;
    if (sink !== void 0) {
      if (typeof sink === "function") {
        visit = sink;
      }
      else if (Array.isArray(sink)) {
        sequence = sink;
      }
      else {
        records = sink;
      }
    }
    while (index < lines.length) {
      let start = lines.start(index);
      let lineEnd = lines.end(index);
      while (start === lineEnd) {
        if (++index === lines.length) {
          return;
        }
        start = lines.start(index);
        lineEnd = lines.end(index);
      }
      // Scan leading whitespace once to distinguish blank lines from block indent.
      let contentOffset = start;
      let columns = physicallyContiguous ? 0 : lines.prefixColumns(index);
      let code = Character.VirtualBlockIndent;
      while (contentOffset < lineEnd) {
        code = source.charCodeAt(contentOffset);
        if (code !== Character.Space && code !== Character.CharacterTabulation) {
          break;
        }
        columns += code === Character.CharacterTabulation && columns < 3 ? tabWidthAt(source, contentOffset) : 1;
        contentOffset++;
      }
      if (contentOffset === lineEnd) {
        index++;
        continue;
      }
      if (stopsBefore?.(start)) {
        return;
      }
      if (columns > 3) {
        contentOffset = -1;
        code = Character.VirtualBlockIndent;
      }
      const lineStart = index;
      const result = (
        starts[code + 1]?.(source, lines, tokens, index, contentOffset, this) ??
        fallback?.(source, lines, tokens, index, contentOffset, this)
      );
      if (result === void 0) {
        throw new Error("No block fallback");
      }
      let child: number | TopLevelContent = lineStart;
      if (typeof result === "number") {
        index = result;
      }
      else {
        index = result.nextLine;
        if (sequence) {
          const last = index - 1;
          const afterEnding = result.end > lines.end(last) && result.end === lines.next(last);
          result.node.position = {
            start: {
              line: lineStart + 1,
              column: result.start - start + 1,
              offset: result.start,
            },
            end: {
              line: last + (afterEnding ? 2 : 1),
              column: afterEnding ? 1 : result.end - lines.start(last) + 1,
              offset: result.end,
            },
          };
          if (result.definitionKey !== void 0) {
            tokens.addDefinition(result.definitionKey);
          }
          child = result.node;
        }
        else {
          tokens.push(BlockKind.DirectNode, result.start, result.end, result);
        }
      }
      if (sequence) {
        sequence.push(child);
      }
      else if (records) {
        records.push(start, Math.max(lines.next(index - 1), this.#lookaheadEnd), tokenOffset + tokens.length);
      }
      else if (visit) {
        visit(lineStart, index);
      }
    }
  }
}

const enum BlockRecordField {
  Start,
  // Each block carries forward the furthest offset it or any earlier block may depend on,
  // so these ends never decrease and binary search can find the first block an edit may affect.
  DependencyEnd,
  TokenEnd,
  Stride,
}

class BlockRecords {
  length = 0;
  #fields: Int32Array = new Int32Array();

  start(index: number): number {
    return this.#fields[index * BlockRecordField.Stride];
  }

  dependencyEnd(index: number): number {
    return this.#fields[index * BlockRecordField.Stride + BlockRecordField.DependencyEnd];
  }

  // The boundary after the last record is the end of the token stream.
  tokenStart(index: number): number {
    return index === 0 ? 0 : this.#fields[(index - 1) * BlockRecordField.Stride + BlockRecordField.TokenEnd];
  }

  push(start: number, dependencyEnd: number, tokenEnd: number): void {
    const field = this.length * BlockRecordField.Stride;
    const fields = this.#reserve(this.length + 1);
    fields[field] = start;
    fields[field + BlockRecordField.DependencyEnd] = dependencyEnd;
    fields[field + BlockRecordField.TokenEnd] = tokenEnd;
    this.length++;
  }

  findAffected(offset: number): number {
    let low = 0;
    let high = this.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.dependencyEnd(middle) < offset) {
        low = middle + 1;
      }
      else {
        high = middle;
      }
    }
    return low;
  }

  indexAt(token: number): number {
    let low = 0;
    let high = this.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#fields[middle * BlockRecordField.Stride + BlockRecordField.TokenEnd] <= token) {
        low = middle + 1;
      }
      else {
        high = middle;
      }
    }
    return low;
  }

  replace(
    start: number,
    oldEnd: number,
    replacement: BlockRecords,
    offsetDelta: number,
    tokenDelta: number,
  ): number {
    const newEnd = start + replacement.length;
    const length = this.length + newEnd - oldEnd;
    const fields = this.#reserve(length);
    const suffixField = newEnd * BlockRecordField.Stride;
    if (newEnd !== oldEnd && oldEnd < this.length) {
      fields.copyWithin(suffixField, oldEnd * BlockRecordField.Stride, this.length * BlockRecordField.Stride);
    }
    if (replacement.length > 0) {
      const inserted = replacement.#fields.subarray(0, replacement.length * BlockRecordField.Stride);
      fields.set(inserted, start * BlockRecordField.Stride);
    }
    this.length = length;
    if (offsetDelta !== 0 || tokenDelta !== 0) {
      const limit = length * BlockRecordField.Stride;
      for (let field = suffixField; field < limit; field += BlockRecordField.Stride) {
        fields[field] += offsetDelta;
        fields[field + BlockRecordField.DependencyEnd] += offsetDelta;
        fields[field + BlockRecordField.TokenEnd] += tokenDelta;
      }
    }
    // New records inherit the retained prefix's lookahead. Carry it into the suffix.
    if (newEnd > 0) {
      const end = this.dependencyEnd(newEnd - 1);
      for (let i = newEnd; i < length && this.dependencyEnd(i) < end; i++) {
        fields[i * BlockRecordField.Stride + BlockRecordField.DependencyEnd] = end;
      }
    }
    return newEnd;
  }

  #reserve(count: number): Int32Array {
    const required = count * BlockRecordField.Stride;
    if (required > this.#fields.length) {
      const used = this.length * BlockRecordField.Stride;
      this.#fields = growInt32Array(this.#fields, used, required, 16 * BlockRecordField.Stride);
    }
    return this.#fields;
  }
}
