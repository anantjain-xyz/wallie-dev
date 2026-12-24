# Liquid Glass UI (third-party source)

Copied from [Liquid Glass UI](https://liquidglass.onemorethink.dev/docs) by
[bilalgursen](https://github.com/bilalgursen/liquid-glass), MIT licence. The kit is not on npm: its
documented installation is to copy the files into the project.

**Do not edit these files.** The look depends on the exact shader constants and spring values, so
ESLint, Prettier and knip skip this directory. To update, replace every file with the matching entry
from `https://liquidglass.onemorethink.dev/r/liquid-glass.json` (`files[].content`).

Only the drawing half is here: the WebGL2 engine, `GlassLayer`, `GlassLens` and `GlassCard`, none of
which has npm dependencies. The kit's ready-made controls also need the beta `@ui-sdk/*` packages;
Wallie's own primitives in `src/components/ui` keep their behaviour and put the glass on top.

Import nothing from here directly. Use `src/components/ui/button.tsx` and
`src/components/ui/glass.tsx`, which load the engine lazily and keep a CSS look without it.
