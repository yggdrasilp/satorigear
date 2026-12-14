import { createInlineResolver, type InlineResolver, type InlineResolverOptions } from "../profile/resolve.ts";
import { createInlineTokenizer, type InlineScanRule, type InlineTokenizer } from "./tokenizer.ts";
import type { InlineKind } from "../constants/inline.ts";
import type {
  InlineBuilder,
  InlineLeafBuilder,
  InlinePairBuilder,
  InlineTextBuilder,
  InlineTokenDecorator,
} from "../fragment/inline.ts";
import type { SyntaxFeature } from "../profile/types.ts";
import type { DelimiterConfig } from "./delimiter.ts";

export type InlineBuildRule =
  | {
    kind: "decorate";
    token: InlineKind;
    apply: InlineTokenDecorator;
  }
  | {
    kind: "leaf";
    token: InlineKind;
    build: InlineLeafBuilder;
  }
  | {
    kind: "pair";
    token: InlineKind;
    build: InlinePairBuilder;
  }
  | {
    kind: "text";
    token: InlineKind;
    build: InlineTextBuilder;
  };

export interface InlineFeature {
  /** Participate in resolved delimiter pairing. */
  delimiters?: readonly DelimiterConfig[];
  /** Recognize source ranges and append raw inline tokens. */
  scans?: readonly InlineScanRule[];
  /** Build semantic nodes from the resolved token stream. */
  builds?: readonly InlineBuildRule[];
}

export interface InlineProfile {
  builds: readonly (InlineBuilder | undefined)[];
  resolve: InlineResolver;
  tokenize: InlineTokenizer;
}

export function createInlineProfile(
  features: readonly SyntaxFeature[],
  resolverOptions: InlineResolverOptions,
): InlineProfile {
  const delimiters: DelimiterConfig[] = [];
  const scanRules: InlineScanRule[] = [];
  const builds: (InlineBuilder | undefined)[] = [];

  for (const { inline } of features) {
    if (inline?.delimiters) {
      for (const config of inline.delimiters) {
        delimiters[config.token] = config;
      }
    }
    if (inline?.scans) {
      scanRules.push(...inline.scans);
    }
    if (inline?.builds) {
      for (const rule of inline.builds) {
        builds[rule.token] = rule.kind === "decorate" ? rule.apply : rule.build;
      }
    }
  }

  // Spread materializes missing entries as undefined in the dispatch tables.
  return {
    builds: [...builds],
    resolve: createInlineResolver(resolverOptions, [...delimiters]),
    tokenize: createInlineTokenizer(scanRules, resolverOptions.breaks),
  };
}
