import { BlockKind, paddedLineFeed } from "../constants/block.ts";
import { emptyArray, emptySet, shiftTail } from "../primitives.ts";
import { SourceView } from "../source-view.ts";
import type { BlockScanChange, BlockStructure } from "../block/scanner.ts";
import type { DefinitionLookup } from "../block/tokens.ts";
import type { InlineProfile } from "./profile.ts";
import type { InlineTokenStream } from "./tokens.ts";

const definitionAny = Symbol();

export type ResolvedInlineRegion = SourceView & Readonly<
  Pick<InlineRegion, "tokenStart" | "tokens">
>;

export type InlineRegionLookup = Pick<InlineRegionState, "regionAt">;

class InlineRegion extends SourceView {
  tokenStart = 0;
  tokens: InlineTokenStream = emptyArray;
  rawTokens: InlineTokenStream = emptyArray;
  dependencies?: string | Set<string> | typeof definitionAny;

  depends(changes: ReadonlySet<string>): boolean {
    const dependencies = this.dependencies;
    if (dependencies === void 0) {
      return false;
    }
    if (typeof dependencies !== "object") {
      return dependencies === definitionAny || changes.has(dependencies);
    }
    for (const key of dependencies) {
      if (changes.has(key)) {
        return true;
      }
    }
    return false;
  }
}

export class InlineRegionState implements DefinitionLookup {
  // Inline regions resolve serially, so this instance tracks dependencies for the active region.
  #profile: InlineProfile;
  #structure: BlockStructure;
  // Packed in source (tokenStart) order so suffix shifts touch only live regions.
  #regions: InlineRegion[] = [];
  #cursor = 0;
  #resolving?: InlineRegion;

  constructor(profile: InlineProfile, structure: BlockStructure) {
    this.#profile = profile;
    this.#structure = structure;
  }

  regionAt(tokenStart: number): ResolvedInlineRegion | undefined {
    const regions = this.#regions;
    let index = this.#cursor;
    if (regions[index]?.tokenStart === tokenStart) {
      this.#cursor = index + 1;
      return regions[index];
    }
    index = this.#indexAt(tokenStart);
    const region = regions[index];
    if (region?.tokenStart !== tokenStart) {
      return;
    }
    this.#cursor = index + 1;
    return region;
  }

  hasDefinition(key: string): boolean {
    const region = this.#resolving!;
    const dependencies = region.dependencies;
    if (dependencies === void 0) {
      region.dependencies = key;
    }
    else if (typeof dependencies === "string") {
      if (dependencies !== key) {
        region.dependencies = new Set([dependencies, key]);
      }
    }
    else if (dependencies !== definitionAny) {
      dependencies.add(key);
    }
    return this.#structure.tokens.hasDefinition(key);
  }

  hasDefinitions(): boolean {
    const hasAny = this.#structure.tokens.hasDefinitions();
    if (!hasAny) {
      // Without keys to consult, any later definition can change a bracket candidate.
      this.#resolving!.dependencies = definitionAny;
    }
    return hasAny;
  }

  #indexAt(tokenStart: number): number {
    const regions = this.#regions;
    let low = 0;
    let high = regions.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (regions[middle].tokenStart < tokenStart) {
        low = middle + 1;
      }
      else {
        high = middle;
      }
    }
    return low;
  }

  #resolve(region: InlineRegion, rawTokens: InlineTokenStream): void {
    region.dependencies = void 0;
    this.#resolving = region;
    try {
      region.tokens = rawTokens.length
        ? this.#profile.resolve(region.text, rawTokens, this)
        : rawTokens;
      region.rawTokens = region.dependencies ? rawTokens : emptyArray;
    }
    finally {
      this.#resolving = void 0;
    }
  }

  update(source: string, change?: BlockScanChange): readonly number[] {
    const structure = this.#structure;
    const tokens = structure.tokens;
    const regions = this.#regions;
    const oldRecordStart = change?.oldRecordStart ?? 0;
    const newRecordEnd = change?.newRecordEnd ?? structure.records.length;
    const offsetDelta = change?.offsetDelta ?? 0;
    const tokenChange = change?.tokenChange;
    let oldStart = tokenChange?.oldStart ?? 0;
    const oldEnd = tokenChange?.oldEnd ?? 0;
    const newEnd = tokenChange?.newEnd ?? tokens.length;
    // A frame header with an empty span can match while its InlineChunk changed; step back to it.
    while (oldStart > 0 && tokens.kind(oldStart) === BlockKind.InlineChunk) {
      oldStart--;
    }
    const suffixTokenDelta = newEnd - oldEnd;
    const definitionMembershipChanges = tokenChange?.definitionMembershipChanges ?? emptySet;
    this.#cursor = 0;

    // 1. Locate replaced regions in [oldStart, oldEnd).
    const regionStart = change ? this.#indexAt(oldStart) : 0;
    let regionEnd = regionStart;
    while (regionEnd < regions.length && regions[regionEnd].tokenStart < oldEnd) {
      regionEnd++;
    }

    // 2. Tokenize and resolve only newly emitted inline frames in [oldStart, newEnd).
    let inserted: InlineRegion[] | undefined;
    for (let token = oldStart; token < newEnd; token++) {
      const nodeLength = tokens.nodeLength(token);
      if (nodeLength <= 1 || tokens.kind(token + 1) !== BlockKind.InlineChunk) {
        continue;
      }
      const region = new InlineRegion();
      region.reset(source, tokens, token, nodeLength);
      region.tokenStart = token;
      const hasPaddedLineFeed = tokens.value(token) === paddedLineFeed;
      const rawTokens = this.#profile.tokenize(
        region.text,
        hasPaddedLineFeed,
        hasPaddedLineFeed || change !== void 0 ? void 0 : region.mappings,
      );
      this.#resolve(region, rawTokens);
      if (change) {
        inserted?.push(region) ?? (
          inserted = [region]
        );
      }
      else {
        regions.push(region);
      }
      token += nodeLength - 1;
    }

    // 3. Splice inserted regions into place and shift surviving suffix regions.
    let newRegionEnd = regions.length;
    if (change) {
      const insertedLength = inserted?.length ?? 0;
      newRegionEnd = regionStart + insertedLength;
      shiftTail(regions, regionEnd, newRegionEnd);
      for (let index = 0; index < insertedLength; index++) {
        regions[regionStart + index] = inserted![index];
      }
      if (offsetDelta !== 0 || suffixTokenDelta !== 0) {
        for (let index = newRegionEnd; index < regions.length; index++) {
          const region = regions[index];
          if (suffixTokenDelta !== 0) {
            region.tokenStart += suffixTokenDelta;
          }
          if (offsetDelta !== 0) {
            region.shift(offsetDelta);
          }
        }
      }
    }

    // 4. Propagate changed definition visibility to surviving regions outside [oldStart, newEnd).
    let invalidatedBlocks: number[] | undefined;
    if (definitionMembershipChanges.size > 0) {
      const records = structure.records;
      let blockIndex = 0;
      let lastBlock = -1;
      for (let index = 0; index < regions.length; index++) {
        if (index === regionStart && regionStart < newRegionEnd) {
          index = newRegionEnd - 1;
          continue;
        }
        const region = regions[index];
        if (!region.depends(definitionMembershipChanges)) {
          continue;
        }
        const wasWildcard = region.dependencies === definitionAny;
        this.#resolve(region, region.rawTokens);
        if (!wasWildcard || region.depends(definitionMembershipChanges)) {
          while (blockIndex + 1 < records.length && records.tokenStart(blockIndex + 1) <= region.tokenStart) {
            blockIndex++;
          }
          if ((blockIndex < oldRecordStart || blockIndex >= newRecordEnd) && blockIndex !== lastBlock) {
            invalidatedBlocks ??= [];
            invalidatedBlocks.push(blockIndex);
            lastBlock = blockIndex;
          }
        }
      }
    }

    return invalidatedBlocks ?? emptyArray;
  }
}
