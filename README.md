# Visual File Tree

Visual File Tree adds file variant groups, configurable level colors, file type icons, and extension filtering to Obsidian's file explorer. Each vault has its own settings.

## What it does

- Color the guide lines, expand arrows, and icons at each folder depth.
- Assign an Obsidian icon or an SVG from the vault to a file extension. For example, give every PDF the same custom icon.
- Show or hide individual extensions with the filter button in the file explorer toolbar.
- Keep file names aligned by reserving the icon's space on rows without an icon.

Markdown notes can define an `icon` property with an Obsidian icon name, an emoji, or a link to a vault image. An individual note icon takes precedence. A folder can define its icon in its `__Index.md` note. Markdown notes can inherit that folder icon.

## File variants

Files in the same folder that differ only by extension appear as one collapsed group. A visible Markdown note leads the group. The first visible file leads when Markdown is hidden or absent. Select the arrow to show the other formats allowed by the extension filter. Select the file name to open the file.

## Configuration

Open **Settings → Visual File Tree**.

1. Under **Level colors**, choose a color or enter a six-digit hex value. Use the reset button to restore the default for a level.
2. Under **File type icons**, enter an extension such as `pdf` and select **Choose icon**. Search for an Obsidian icon or enter the name or path of a vault SVG.
3. Use **Filter by file extension** in the file explorer toolbar to choose which file types are visible.

## Installation

Install [Visual File Tree from the Obsidian Community directory](https://community.obsidian.md/plugins/dateisymbole).

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/Vince42/obsidian-visual-file-tree/releases/latest).
2. Place the files in the vault's `.obsidian/plugins/dateisymbole/` folder.
3. Reload Obsidian and enable **Visual File Tree** under **Community plugins**.

The manifest declares Obsidian 1.10.0 as the minimum version.

## Build

Run `npm ci` followed by `npm run build`. The build checks `src/main.js` and writes the release file `main.js`.

## Release provenance

The [release workflow](.github/workflows/attest-release.yml) rebuilds `main.js` from the release tag, verifies the attached files, and generates GitHub artifact attestations.

## Privacy and license

The plugin works locally and makes no network requests. It uses file explorer entries to discover extensions and SVGs, and reads the note’s `icon` property to display note icons. Obsidian stores its preferences in the vault's configuration folder.

Visual File Tree is released under the [MIT License](LICENSE).
