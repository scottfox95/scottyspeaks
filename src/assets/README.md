# Assets

- `logo.svg` is the source of the ScottySpeaks app icon. The M1 icon is a placeholder until a designed one replaces it.
- `icon.icns` (macOS app icon) and `icon.png` (512 px, used by the window and page) are rendered from `logo.svg`:
  1. `qlmanage -t -s 1024 -o <dir> src/assets/logo.svg` renders a 1024 px PNG.
  2. `sips -z` makes the 16–1024 px sizes in an `icon.iconset` folder.
  3. `iconutil -c icns icon.iconset` builds the `.icns`.
- `iconTemplate@3x.png` is the monochrome menu-bar icon.
- `icon.ico` is unused: ScottySpeaks is macOS-only.
