import type { Node, RootContent, TopLevelContent } from "mdast";
import { emptyArray } from "../primitives.ts";
import { type SourceLocator, SourceView } from "../source-view.ts";
import type { BlockStructure } from "../block/scanner.ts";
import type { InlineProfile } from "../inline/profile.ts";
import type { InlineRegionLookup } from "../inline/region.ts";
import type { InlineBuildContext } from "./inline.ts";

// Core owns build traversal; profiles supply every syntax-specific node builder.
export type BlockNodeBuilder<T extends object = Node> = (tokenStart: number, context: BlockBuildContext) => T;

export interface BlockBuildContext extends InlineBuildContext {
  regions: InlineRegionLookup | undefined;
  structure: BlockStructure;
  source: string;
}

export function createBuildContext(
  source: string,
  structure: BlockStructure,
  profile: InlineProfile,
  locator: SourceLocator,
  regions?: InlineRegionLookup,
): BlockBuildContext {
  return {
    source,
    structure,
    profile,
    locator,
    regions,
    tokens: emptyArray,
    tokenIndex: 0,
    tableCell: false,
    view: new SourceView(),
  };
}

export function buildBlockNode<T extends object = TopLevelContent>(
  tokenStart: number,
  context: BlockBuildContext,
): T {
  const kind = context.structure.tokens.kind(tokenStart);
  return context.structure.builds[kind]!(tokenStart, context) as T;
}

export function buildBlockChildren<T extends object = RootContent>(
  tokenStart: number,
  context: BlockBuildContext,
): T[] {
  const builds = context.structure.builds;
  const tokens = context.structure.tokens;
  const tokenEnd = tokenStart + tokens.nodeLength(tokenStart) - 1;
  // Avoid the capacity allocation overhead of push() on a single child node.
  let children: T[] | undefined;
  for (let next = tokenStart + 1; next < tokenEnd;) {
    const child = next;
    const build = builds[tokens.kind(child)];
    // Compute next before build() so V8 can reuse the array address and length loaded for kind().
    next += tokens.nodeLength(child);
    if (build) {
      const node = build(child, context) as T;
      if (children) {
        children.push(node);
      }
      else {
        children = [node];
      }
    }
  }
  return children ?? [];
}
