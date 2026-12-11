import type { TopLevelContent } from "mdast";
import { BlockKind } from "../constants/block.ts";
import type { BlockNodeBuilder } from "../fragment/block.ts";
import type { SyntaxFeature } from "../profile/types.ts";
import type { SourceSpan } from "../source-view.ts";
import type { BlockLines } from "./lines.ts";
import type { BlockScanContext } from "./scanner.ts";
import type { BlockTokenStream } from "./tokens.ts";

// A block rule can return a leaf node with source offsets for its final position.
export interface DirectNode extends SourceSpan {
  node: Exclude<TopLevelContent, { children: unknown }>;
  nextLine: number;
  definitionKey?: string;
}

export type BlockStart = (
  source: string,
  lines: BlockLines,
  tokens: BlockTokenStream,
  start: number,
  contentOffset: number,
  context: BlockScanContext,
) => number | DirectNode | undefined;

type BlockInterrupt = (
  source: string,
  lines: BlockLines,
  index: number,
  contentOffset: number,
) => boolean;

type BlockUnwrap = (
  source: string,
  lines: BlockLines,
  index: number,
  contentOffset: number,
) => BlockLines | undefined;

export interface BlockStartRegistration {
  codes: readonly number[];
  // Strip this container's prefix to check whether its content can continue a paragraph.
  unwrap?: BlockUnwrap;
  interrupt?: BlockInterrupt;
  start: BlockStart;
}

interface BlockBuildRegistration {
  token: BlockKind | readonly BlockKind[];
  build: BlockNodeBuilder;
}

interface BlockDecoratorRegistration {
  token: BlockKind | readonly BlockKind[];
  decorate: (build: BlockNodeBuilder) => BlockNodeBuilder;
}

export interface BlockFeature {
  builds?: readonly BlockBuildRegistration[];
  decorators?: readonly BlockDecoratorRegistration[];
  fallbacks?: readonly BlockStart[];
  starts?: readonly BlockStartRegistration[];
}

export interface BlockProfile {
  builds: readonly (BlockNodeBuilder | undefined)[];
  starts: readonly (BlockStart | undefined)[];
  unwraps: readonly (BlockUnwrap | undefined)[];
  fallback: BlockStart | undefined;
  interrupt: BlockInterrupt;
}

function prependStart(start: BlockStart, next: BlockStart | undefined): BlockStart {
  return next
    ? (source, lines, tokens, index, offset, context) => (
      start(source, lines, tokens, index, offset, context) ?? next(source, lines, tokens, index, offset, context)
    )
    : start;
}

function prependUnwrap(unwrap: BlockUnwrap, next: BlockUnwrap | undefined): BlockUnwrap {
  return next
    ? (source, lines, index, offset) => (
      unwrap(source, lines, index, offset) ?? next(source, lines, index, offset)
    )
    : unwrap;
}

function prependInterrupt(interrupt: BlockInterrupt, next: BlockInterrupt | undefined): BlockInterrupt {
  return next
    ? (source, lines, index, offset) => (
      interrupt(source, lines, index, offset) || next(source, lines, index, offset)
    )
    : interrupt;
}

export function createBlockProfile(features: readonly SyntaxFeature[]): BlockProfile {
  const builds: (BlockNodeBuilder | undefined)[] = [];
  const decorators: BlockDecoratorRegistration[] = [];
  let fallback: BlockStart | undefined;
  const interrupts: (BlockInterrupt | undefined)[] = [];
  const unwraps: (BlockUnwrap | undefined)[] = [];
  const starts: (BlockStart | undefined)[] = [void 0];

  builds[BlockKind.DirectNode] = (token, context) => {
    const tokens = context.structure.tokens;
    const node = tokens.node(token)!;
    node.position = context.locator.positionAt(tokens.start(token), tokens.end(token));
    return node;
  };

  for (const { block } of features) {
    if (block?.builds) {
      for (const registration of block.builds) {
        const token = registration.token;
        const tokens = typeof token === "number" ? [token] : token;
        for (const token of tokens) {
          builds[token] = registration.build;
        }
      }
    }
    if (block?.decorators) {
      decorators.push(...block.decorators);
    }
  }

  // Prepending in reverse registration order preserves rule priority.
  for (let i = features.length - 1; i >= 0; i--) {
    const feature = features[i].block;
    if (feature?.fallbacks) {
      for (let i = feature.fallbacks.length - 1; i >= 0; i--) {
        fallback = prependStart(feature.fallbacks[i], fallback);
      }
    }
    if (feature?.starts) {
      for (let j = feature.starts.length - 1; j >= 0; j--) {
        const registration = feature.starts[j];
        for (const code of registration.codes) {
          starts[code + 1] = prependStart(registration.start, starts[code + 1]);
          if (registration.unwrap) {
            unwraps[code] = prependUnwrap(registration.unwrap, unwraps[code]);
          }
          if (registration.interrupt) {
            interrupts[code] = prependInterrupt(registration.interrupt, interrupts[code]);
          }
        }
      }
    }
  }

  for (const registration of decorators) {
    const token = registration.token;
    const tokens = typeof token === "number" ? [token] : token;
    for (const token of tokens) {
      const build = builds[token];
      if (!build) {
        throw new Error(`Cannot decorate unknown block token ${token}`);
      }
      builds[token] = registration.decorate(build);
    }
  }

  // Spread materializes missing codes as undefined in the dispatch tables.
  const chains = [...interrupts];
  return {
    builds,
    starts: [...starts],
    unwraps: [...unwraps],
    fallback,
    interrupt: (source, lines, index, offset) => (
      offset >= 0 && chains[source.charCodeAt(offset)]?.(source, lines, index, offset) || false
    ),
  };
}
