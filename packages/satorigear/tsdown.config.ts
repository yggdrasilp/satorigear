import { parseAndWalk } from "oxc-walker";
import { RolldownMagicString } from "rolldown";
import { defineConfig } from "tsdown";

export default defineConfig({
  exports: true,
  dts: {
    tsc: {
      build: true,
    },
  },
  outputOptions: {
    comments: false,
  },
  plugins: [
    {
      // Cooks `String.raw` Unicode escape templates in `boundary.ts` into plain UTF-8 string literals
      // so source stays readable while saving ~500 B of raw bundle size (gzip stays roughly flat).
      name: "satorigear:cook-string-raw",
      transform: {
        filter: {
          id: /[\\/]boundary\.ts$/,
        },
        handler(code, id) {
          const ms = new RolldownMagicString(code);

          parseAndWalk(code, id, {
            enter(node) {
              if (
                node.type !== "TaggedTemplateExpression" ||
                code.slice(node.tag.start, node.tag.end) !== "String.raw" ||
                node.quasi.quasis.length !== 1
              ) {
                return;
              }

              const quasi = node.quasi.quasis[0];
              ms.overwrite(node.start, node.end, JSON.stringify(quasi.value.cooked ?? ""));
            },
          });

          return {
            code: ms.toString(),
            map: ms.generateMap(),
          };
        },
      },
    },
  ],
});
