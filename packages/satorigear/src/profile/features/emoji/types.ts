import type { Literal } from "mdast";

export interface Emoji extends Literal {
  type: "emoji";
  value: string;
}

declare module "mdast" {
  interface PhrasingContentMap {
    emoji: Emoji;
  }

  interface RootContentMap {
    emoji: Emoji;
  }
}
