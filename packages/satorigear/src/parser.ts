import type { Root } from "mdast";
import { BlockScanner } from "./block/scanner.ts";
import { type Document, DocumentImpl } from "./document.ts";
import { createProfile, type FeatureOptions } from "./profile/index.ts";
import type { SyntaxProfile } from "./profile/types.ts";

export interface ParserOptions {
  features?: FeatureOptions;
}

class Parser {
  /** @internal */
  profile: SyntaxProfile;
  // One-shot trees retain no syntax references, so parses can reuse the block workspace.
  #blockScanner: BlockScanner | undefined;

  constructor(options?: ParserOptions) {
    this.profile = createProfile(options?.features);
  }

  // Keep methods bound so callers can destructure or pass them as callbacks.
  parse = (source: string): Root => {
    this.#blockScanner ??= new BlockScanner(this.profile.block);
    return this.#blockScanner.parse(source, this.profile.inline);
  };
}

class DocumentParser extends Parser {
  createDocument = (source: string): Document => {
    return new DocumentImpl(source, this.profile);
  };
}

export const createParser = (options?: ParserOptions): Parser => new Parser(options);
/** Extends the basic parser with the ability to create incremental document instances. */
export const createDocumentParser = (options?: ParserOptions): DocumentParser => new DocumentParser(options);

export type { DocumentParser, Parser };
