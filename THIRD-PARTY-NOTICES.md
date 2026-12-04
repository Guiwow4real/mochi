# Third-party notices

Mochi is MIT licensed (see `LICENSE`). It redistributes the following third-party work.

## Fonts (bundled as woff2 in `src/assets/fonts/`)

| Family | Copyright | Licence |
| --- | --- | --- |
| IBM Plex Sans | © 2017 IBM Corp. | SIL Open Font License 1.1 |
| JetBrains Mono | © 2020 The JetBrains Mono Project Authors | SIL Open Font License 1.1 |

The full OFL text and both copyright lines are in `src/assets/fonts/OFL.txt`. The fonts are
redistributed unmodified (latin and latin-ext subsets).

## JavaScript dependencies (bundled into the frontend)

| Package | Licence | Obligation |
| --- | --- | --- |
| `highlight.js` | BSD-3-Clause | reproduce the copyright notice and licence text |
| `@material/material-color-utilities` | Apache-2.0 | include the licence and any NOTICE file |
| `marked` | MIT | include the copyright notice and permission notice |
| `preact` | MIT | same |
| `material` | MIT | same |

Each package's full licence text ships in `node_modules/<package>/LICENSE` after `npm install`;
copy them next to a release artefact if you distribute the bundle.

## Runtime dependencies (not redistributed)

The desktop shell talks to an `omp` binary that the user installs separately. It is not bundled.

## Rust crates

Licences for the Rust dependency tree are listed by `cargo license` / `cargo-deny`; all are
permissive (MIT / Apache-2.0 / BSD). None is vendored into this repository.
