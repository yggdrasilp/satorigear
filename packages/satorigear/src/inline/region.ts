import { BlockKind } from "../constants/block.ts";
import { emptyArray, emptySet, shiftTail } from "../primitives.ts";
import { SourceView } from "../source-view.ts";
import type { BlockScanChange, BlockStructure } from "../block/scanner.ts";
import type { DefinitionLookup } from "../block/tokens.ts";
import type { InlineProfile } from "./profile.ts";
import type { InlineTokenStream } from "./tokens.ts";

const definitionAny = Symbol();

type DependencyKey = string | typeof definitionAny;

export type ResolvedInlineRegion = SourceView & Readonly<
  Pick<InlineRegion, "tokenStart" | "tokens">
>;

export type InlineRegionLookup = Pick<InlineRegionState, "regionAt">;

class InlineRegion extends SourceView {
  tokenStart = 0;
  tokens: InlineTokenStream = emptyArray;
  rawTokens: InlineTokenStream = emptyArray;
  dependencies?: DependencyKey | Set<string>;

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
  // Inline regions resolve serially, so this instance tracks dependencies directly into #dependents.
  #profile: InlineProfile;
  #structure: BlockStructure;
  // Packed in source (tokenStart) order so suffix shifts touch only live regions.
  #regions: InlineRegion[] = [];
  #dependents = new Map<DependencyKey, Set<InlineRegion>>();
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
    this.#trackDependency(key);
    return this.#structure.tokens.hasDefinition(key);
  }

  hasDefinitions(): boolean {
    const hasAny = this.#structure.tokens.hasDefinitions();
    if (!hasAny) {
      // Without keys to consult, any later definition can change a bracket candidate.
      this.#trackDependency(definitionAny);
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

  #trackDependency(key: DependencyKey): void {
    const region = this.#resolving!;
    const dependencies = region.dependencies;
    if (dependencies === void 0) {
      region.dependencies = key;
    }
    else if (dependencies === definitionAny || key === definitionAny || dependencies === key) {
      return;
    }
    else if (typeof dependencies === "object") {
      if (dependencies.has(key)) {
        return;
      }
      dependencies.add(key);
    }
    else {
      region.dependencies = new Set([dependencies, key]);
    }
    let set = this.#dependents.get(key);
    if (!set) {
      this.#dependents.set(key, set = new Set());
    }
    set.add(region);
  }

  #detach(region: InlineRegion): void {
    const dependencies = region.dependencies;
    if (dependencies === void 0) {
      return;
    }
    region.dependencies = void 0;
    if (typeof dependencies === "object") {
      for (const key of dependencies) {
        this.#removeDependent(key, region);
      }
      return;
    }
    this.#removeDependent(dependencies, region);
  }

  #removeDependent(key: DependencyKey, region: InlineRegion): void {
    const set = this.#dependents.get(key);
    if (set) {
      set.delete(region);
      if (set.size === 0) {
        this.#dependents.delete(key);
      }
    }
  }

  #resolve(region: InlineRegion, rawTokens: InlineTokenStream): void {
    this.#detach(region);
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
    while (
      oldStart > 0 && (
        tokens.kind(oldStart) === BlockKind.InlineChunk ||
        tokens.kind(oldStart) === BlockKind.PaddedInlineChunk
      )
    ) {
      oldStart--;
    }
    const suffixTokenDelta = newEnd - oldEnd;
    const definitionMembershipChanges = tokenChange?.definitionMembershipChanges ?? emptySet;
    this.#cursor = 0;

    // 1. Detach replaced regions in [oldStart, oldEnd).
    const regionStart = change ? this.#indexAt(oldStart) : 0;
    let regionEnd = regionStart;
    while (regionEnd < regions.length && regions[regionEnd].tokenStart < oldEnd) {
      this.#detach(regions[regionEnd++]);
    }

    // 2. Tokenize and resolve only newly emitted inline frames in [oldStart, newEnd).
    let inserted: InlineRegion[] | undefined;
    for (let token = oldStart; token < newEnd; token++) {
      const nodeLength = tokens.nodeLength(token);
      const chunkKind = nodeLength > 1 ? tokens.kind(token + 1) : BlockKind.None;
      if (chunkKind !== BlockKind.InlineChunk && chunkKind !== BlockKind.PaddedInlineChunk) {
        continue;
      }
      const region = new InlineRegion();
      region.reset(source, tokens, token, nodeLength);
      region.tokenStart = token;
      const hasPaddedLineFeed = chunkKind === BlockKind.PaddedInlineChunk;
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
      if (offsetDelta || suffixTokenDelta) {
        for (let index = newRegionEnd; index < regions.length; index++) {
          const region = regions[index];
          if (suffixTokenDelta) {
            region.tokenStart += suffixTokenDelta;
          }
          if (offsetDelta) {
            region.shift(offsetDelta);
          }
        }
      }
    }

    // 4. Propagate changed definition visibility to surviving dependents outside [oldStart, newEnd).
    let invalidatedBlocks: Set<number> | undefined;
    if (definitionMembershipChanges.size) {
      const dependents = this.#dependents;
      const wildcard = dependents.get(definitionAny);
      let candidates = wildcard ? new Set(wildcard) : void 0;
      for (const key of definitionMembershipChanges) {
        const set = dependents.get(key);
        if (set) {
          candidates ??= new Set();
          for (const region of set) {
            candidates.add(region);
          }
        }
      }
      if (candidates) {
        const records = structure.records;
        for (const region of candidates) {
          if (region.tokenStart >= oldStart && region.tokenStart < newEnd) {
            continue;
          }
          const wasWildcard = region.dependencies === definitionAny;
          this.#resolve(region, region.rawTokens);
          if (!wasWildcard || region.depends(definitionMembershipChanges)) {
            const blockIndex = records.indexAt(region.tokenStart);
            if (blockIndex < oldRecordStart || blockIndex >= newRecordEnd) {
              invalidatedBlocks ??= new Set();
              invalidatedBlocks.add(blockIndex);
            }
          }
        }
      }
    }

    return invalidatedBlocks ? [...invalidatedBlocks].sort((a, b) => a - b) : emptyArray;
  }
}
