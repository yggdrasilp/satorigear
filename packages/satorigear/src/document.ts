import type { Root } from "mdast";
import { type BlockScanChange, BlockScanner, type SourceChange } from "./block/scanner.ts";
import { buildBlockNode, createBuildContext } from "./fragment/block.ts";
import { InlineRegionState } from "./inline/region.ts";
import { emptyArray, shiftTail } from "./primitives.ts";
import type { SyntaxProfile } from "./profile/types.ts";
import type { SourcePosition, SourceSpan } from "./source-view.ts";

export interface TextEdit extends SourceSpan {
  text: string;
}

export interface BlockChange {
  /** Root child index where the contiguous replacement begins. */
  start: number;
  /** Number of previous root children replaced starting at {@link start}. */
  removed: number;
  /** Number of new root children inserted starting at {@link start}. */
  inserted: number;
  /** Sorted root child indexes outside `[start, start + inserted)` rebuilt in place for definition changes. */
  updated: readonly number[];
}

export interface DocumentChange {
  /** Edited character range in the new source. */
  changedSpan: SourceSpan;
  /** Root block changes applied to {@link Document.tree}. */
  blockChange: BlockChange;
}

export interface Document {
  /** Normalized document source with literal NUL (U+0000) replaced by U+FFFD. */
  readonly source: string;
  /** The document-owned tree. Edits mutate this value; callers must not morph it. */
  readonly tree: Root;

  edit: (edits: readonly TextEdit[]) => DocumentChange;
}

function shiftPositions(
  nodes: readonly object[],
  start: number,
  end: number,
  offsetDelta: number,
  lineDelta: number,
): void {
  for (let index = start; index < end; index++) {
    const { position, children } = nodes[index] as {
      children?: object[];
      position: SourcePosition;
    };
    position.start.offset += offsetDelta;
    position.start.line += lineDelta;
    position.end.offset += offsetDelta;
    position.end.line += lineDelta;
    if (children) {
      shiftPositions(children, 0, children.length, offsetDelta, lineDelta);
    }
  }
}

export class DocumentImpl implements Document {
  #blockScanner: BlockScanner;
  #profile: SyntaxProfile;
  #source: string;
  #regionState: InlineRegionState;
  #tree: Root = { type: "root", children: [] };

  constructor(source: string, profile: SyntaxProfile) {
    this.#profile = profile;
    this.#blockScanner = new BlockScanner(profile.block);
    this.#source = this.#blockScanner.scan(source);
    this.#regionState = new InlineRegionState(profile.inline, this.#blockScanner);
    this.#updateTree(this.#regionState.update(this.#source));
  }

  get source(): string {
    return this.#source;
  }

  get tree(): Root {
    return this.#tree;
  }

  edit(edits: readonly TextEdit[]): DocumentChange {
    if (edits.length === 0) {
      return {
        changedSpan: { start: 0, end: 0 },
        blockChange: {
          start: 0,
          removed: 0,
          inserted: 0,
          updated: emptyArray,
        },
      };
    }
    const sourceChange = this.#applyEdits(edits);
    const scannedChange = this.#blockScanner.edit(sourceChange);
    const invalidatedBlocks = this.#regionState.update(sourceChange.nextSource, scannedChange);
    this.#source = sourceChange.nextSource;

    return {
      changedSpan: sourceChange.changedSpan,
      blockChange: this.#updateTree(invalidatedBlocks, scannedChange, sourceChange.changedSpan.start),
    };
  }

  #applyEdits(edits: readonly TextEdit[]): SourceChange {
    const source = this.#source;
    const parts: string[] = [];
    let cursor = 0;
    let delta = 0;
    for (const edit of edits) {
      if (edit.start < 0 || edit.end < edit.start || edit.end > source.length) {
        throw new RangeError(`Markdown edit [${edit.start}, ${edit.end}) is outside the document`);
      }
      if (edit.start < cursor) {
        throw new RangeError("Markdown edits must be sorted and must not overlap");
      }
      const text = edit.text.replaceAll("\0", "\uFFFD");
      parts.push(source.slice(cursor, edit.start), text);
      delta += edit.text.length - (edit.end - edit.start);
      cursor = edit.end;
    }
    parts.push(source.slice(cursor));
    return {
      changedSpan: { start: edits[0].start, end: cursor + delta },
      nextSource: parts.join(""),
      offsetDelta: delta,
    };
  }

  #updateTree(
    invalidatedBlocks: readonly number[],
    change?: BlockScanChange,
    damageStart = 0,
  ): BlockChange {
    const records = this.#blockScanner.records;
    const root = this.#tree;
    const children = root.children;

    // 1. Compute rebuild bounds and seed the locator at the earliest touched block.
    // A rescanned prefix keeps its tree only when its source and lookahead end before the edit.
    const rebuildStart = change
      ? Math.min(change.oldRecordStart, records.findAffected(damageStart + 1))
      : 0;
    const firstChild = Math.min(rebuildStart, invalidatedBlocks[0] ?? rebuildStart);
    const startLine = children[firstChild - 1]?.position?.end.line ?? 1;
    const locator = this.#blockScanner.locator(startLine - 1);
    const context = createBuildContext(
      this.#source,
      this.#blockScanner,
      this.#profile.inline,
      locator,
      this.#regionState,
    );
    const oldRebuildEnd = change?.oldRecordEnd ?? 0;
    const newRebuildEnd = change?.newRecordEnd ?? records.length;
    const suffixOffsetDelta = change?.offsetDelta ?? 0;

    // 2. Shift surviving suffix children, then rebuild prefix invalidations and the edited range.
    shiftTail(children, oldRebuildEnd, newRebuildEnd);
    let invalidatedIndex = 0;
    let skippedOverlap = false;
    while (
      invalidatedIndex < invalidatedBlocks.length &&
      invalidatedBlocks[invalidatedIndex] < newRebuildEnd
    ) {
      const index = invalidatedBlocks[invalidatedIndex++];
      if (index < rebuildStart) {
        children[index] = buildBlockNode(records.tokenStart(index), context);
      }
      else {
        skippedOverlap = true;
      }
    }
    for (let index = rebuildStart; index < newRebuildEnd; index++) {
      children[index] = buildBlockNode(records.tokenStart(index), context);
    }

    // 3. Shift surviving suffix positions and rebuild suffix invalidations in order.
    const end = locator.locationEnd();
    // Retained suffixes share a physical line start, so columns stay fixed and lines shift with EOF.
    const lineDelta = root.position ? end.line - root.position.end.line : 0;
    const shifted = suffixOffsetDelta !== 0 || lineDelta !== 0;
    let retainedStart = newRebuildEnd;
    while (invalidatedIndex < invalidatedBlocks.length) {
      const index = invalidatedBlocks[invalidatedIndex++];
      if (retainedStart < index && shifted) {
        shiftPositions(children, retainedStart, index, suffixOffsetDelta, lineDelta);
      }
      children[index] = buildBlockNode(records.tokenStart(index), context);
      retainedStart = index + 1;
    }
    if (retainedStart < children.length && shifted) {
      shiftPositions(children, retainedStart, children.length, suffixOffsetDelta, lineDelta);
    }

    // 4. Update root position and return the core splice with non-overlapping remote updates.
    root.position = {
      start: {
        line: 1,
        column: 1,
        offset: 0,
      },
      end,
    };

    return {
      start: rebuildStart,
      removed: oldRebuildEnd - rebuildStart,
      inserted: newRebuildEnd - rebuildStart,
      updated: skippedOverlap
        ? invalidatedBlocks.filter((index) => index < rebuildStart || index >= newRebuildEnd)
        : invalidatedBlocks,
    };
  }
}
