// Before version 1.0, significant feature or compatibility changes bump the minor version.
// Bug fixes bump the patch version.
const { FuzzySuggestModal, Notice, Plugin, PluginSettingTab, Setting, TFile, getIcon, getIconIds, setIcon, setTooltip } = require("obsidian");

const explorerRow = ".nav-file-title[data-path], .nav-folder-title[data-path]";
const markerClass = "dateisymbole-icon";
const variantButtonClass = "visual-file-tree-variant-toggle";
const variantChildClass = "visual-file-tree-variant-child";
const activeFolderGuideClass = "visual-file-tree-active-guide";
const levelAttribute = "data-file-tree-level";
const levelColorProperty = "--dateisymbole-level-color";
const iconLayoutFallback = `
:is(.nav-file-title-content, .nav-folder-title-content) > .${markerClass} {
    display: inline-flex;
    width: 1.05em;
    height: 1.05em;
    margin-inline-end: 0.4em;
    vertical-align: -0.13em;
    pointer-events: none;
}
`;
const defaultLevelCount = 9;
const documentIcon = { kind: "symbol", value: "file-text" };
const imageExtensions = new Set(["svg", "png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "ico"]);
const defaultVisibleExtensions = ["md", "pdf"];
const hexColorPattern = /^#[0-9a-f]{6}$/iu;
const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
const isMarkdown = file => file?.extension?.toLowerCase() === "md";

function normalizeExtension(value) {
    const extension = value.trim().replace(/^\./u, "").toLowerCase();
    return extension && !/[.\\/]/u.test(extension) ? extension : null;
}

function setLevel(element, depth, color) {
    if (!element) return;
    const level = String(depth % defaultLevelCount);
    if (element.getAttribute(levelAttribute) !== level) element.setAttribute(levelAttribute, level);

    const currentColor = element.style.getPropertyValue(levelColorProperty);
    if (color && color !== currentColor) element.style.setProperty(levelColorProperty, color);
    if (!color && currentColor) element.style.removeProperty(levelColorProperty);
}

function clearLevel(element) {
    element?.removeAttribute(levelAttribute);
    element?.style.removeProperty(levelColorProperty);
}

function defaultColorFor(element) {
    const { ownerDocument } = element;
    const styles = ownerDocument.defaultView.getComputedStyle(element);
    const color = styles.getPropertyValue("--file-tree-level-color").trim();
    if (hexColorPattern.test(color)) return color;

    const canvas = ownerDocument.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    const fallback = "#6baaa5";
    if (!context) return fallback;
    context.fillStyle = fallback;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return "#" + [red, green, blue].map(channel => channel.toString(16).padStart(2, "0")).join("");
}

module.exports = class ExplorerIcons extends Plugin {
    panes = new Map();
    iconLayouts = new Map();
    emojiMasks = new Map();
    renderedIcons = new WeakMap();
    folderIcons = new Map();
    visibleExtensions = new Set(defaultVisibleExtensions);
    levelCount = defaultLevelCount;
    levelColors = new Map();
    extensionIcons = new Map();
    settingsWrites = Promise.resolve();
    running = false;

    async onload() {
        this.running = true;
        await this.onExternalSettingsChange();
        if (!this.running) return;
        this.settingsTab = new FileTreeSettings(this.app, this);
        this.addSettingTab(this.settingsTab);
        const { workspace, metadataCache, vault } = this.app;
        workspace.onLayoutReady(() => {
            if (this.running) this.observeExplorers();
        });
        this.registerEvent(workspace.on("layout-change", () => this.observeExplorers()));
        this.registerEvent(workspace.on("file-open", file => {
            this.revealActiveVariant(file);
            this.queueAll();
        }));
        this.registerEvent(workspace.on("css-change", () => this.updateIconLayouts()));
        this.registerEvent(metadataCache.on("changed", () => this.queueAll()));
        this.registerEvent(metadataCache.on("resolved", () => this.queueAll()));
        this.registerEvent(vault.on("create", () => this.queueAll()));
        this.registerEvent(vault.on("rename", (file, oldPath) => this.onVaultRename(file, oldPath)));
        this.registerEvent(vault.on("delete", () => this.queueAll()));
    }

    async onExternalSettingsChange() {
        await this.settingsWrites;
        const data = await this.loadData();
        if (!this.running) return;
        this.folderIcons = new Map(Object.entries(data?.folderIcons ?? {}));
        const selected = data?.visibleExtensions;
        this.visibleExtensions = new Set(Array.isArray(selected)
            ? selected.filter(value => typeof value === "string").map(value => value.toLowerCase())
            : defaultVisibleExtensions);
        this.loadAppearance(data);
        this.refreshFileTypeFilters();
        this.queueAll();
        if (this.settingsTab?.containerEl.isConnected) this.settingsTab.display();
    }

    loadAppearance(data) {
        this.levelColors = new Map();
        for (const [key, color] of Object.entries(data?.levelColors ?? {})) {
            const depth = Number(key);
            if (Number.isSafeInteger(depth) && depth >= 0 && String(depth) === key &&
                typeof color === "string" && hexColorPattern.test(color)) {
                this.levelColors.set(depth, color);
            }
        }

        this.extensionIcons = new Map();
        for (const [key, rule] of Object.entries(data?.extensionIcons ?? {})) {
            const extension = normalizeExtension(key);
            if (!extension || typeof rule?.value !== "string" || !rule.value) continue;
            if (rule.kind === "symbol" || (rule.kind === "svg" && /\.svg$/iu.test(rule.value))) {
                this.extensionIcons.set(extension, rule);
            }
        }
    }

    onVaultRename(file, oldPath) {
        this.queueAll();
        const wasMoved = rule => rule?.kind === "svg" && typeof rule.value === "string" &&
            (rule.value === oldPath || rule.value.startsWith(oldPath + "/"));
        if (![...this.extensionIcons.values()].some(wasMoved)) return;

        return this.saveAppearance(data => {
            const icons = { ...data.extensionIcons };
            for (const [extension, rule] of Object.entries(icons)) {
                if (wasMoved(rule)) icons[extension] = { ...rule, value: file.path + rule.value.slice(oldPath.length) };
            }
            return { ...data, extensionIcons: icons };
        });
    }

    onunload() {
        this.running = false;
        for (const pane of this.panes.values()) this.removePane(pane);
        this.panes.clear();
        this.updateIconLayouts();
        this.emojiMasks.clear();
    }

    observeExplorers() {
        const views = new Map(this.app.workspace.getLeavesOfType("file-explorer")
            .filter(leaf => leaf.view.containerEl).map(leaf => [leaf.view.containerEl, leaf.view]));
        for (const [container, pane] of this.panes) {
            if (views.has(container)) continue;
            this.removePane(pane);
            this.panes.delete(container);
        }

        for (const [container, view] of views) {
            if (!this.panes.has(container)) {
                const window = container.ownerDocument.defaultView;
                const pane = { container, view, window, frame: null };
                pane.observer = new window.MutationObserver(() => this.queuePane(pane));
                pane.observer.observe(container, {
                    childList: true, subtree: true, attributes: true, attributeFilter: ["data-path"]
                });
                this.panes.set(container, pane);
            }
            const pane = this.panes.get(container);
            this.attachFileTypeFilter(pane, view);
            this.queuePane(pane);
        }
        this.updateIconLayouts();
    }

    updateIconLayouts() {
        const documents = new Set(Array.from(this.panes.keys(), container => container.ownerDocument));
        for (const [document, layout] of this.iconLayouts) {
            if (documents.has(document)) continue;
            layout.observer.disconnect();
            layout.fallback?.remove();
            this.iconLayouts.delete(document);
        }

        for (const document of documents) {
            let layout = this.iconLayouts.get(document);
            if (!layout) {
                layout = { fallback: null };
                const observer = new document.defaultView.MutationObserver(() => this.ensureIconLayout(document, layout));
                observer.observe(document.head, { childList: true, subtree: true });
                layout.observer = observer;
                this.iconLayouts.set(document, layout);
            }
            this.ensureIconLayout(document, layout);
        }
    }

    ensureIconLayout(document, layout) {
        const activeStyles = document.defaultView.getComputedStyle(document.documentElement);
        const { fallback } = layout;
        if (activeStyles.getPropertyValue("--dateisymbole-icon-size").trim()) {
            fallback?.remove();
            layout.fallback = null;
            return;
        }
        if (fallback?.isConnected && !fallback.sheet?.disabled) return;

        fallback?.remove();
        const style = document.createElement("style");
        style.className = "dateisymbole-icon-layout-fallback";
        style.textContent = iconLayoutFallback;
        document.head.append(style);
        layout.fallback = style;
    }

    removePane(pane) {
        pane.observer.disconnect();
        if (pane.frame !== null) pane.window.cancelAnimationFrame(pane.frame);
        pane.activeFolderGuide?.classList.remove(activeFolderGuideClass);
        this.removeFileTypeFilter(pane);
        for (const { selfEl, childrenEl } of Object.values(pane.view.fileItems ?? {})) {
            selfEl?.querySelector("." + markerClass)?.remove();
            selfEl?.querySelector(":scope > ." + variantButtonClass)?.remove();
            selfEl?.classList.remove(variantChildClass);
            clearLevel(selfEl);
            clearLevel(childrenEl);
        }
        for (const icon of pane.container.querySelectorAll("." + markerClass)) icon.remove();
        for (const element of pane.container.querySelectorAll("[" + levelAttribute + "]")) {
            clearLevel(element);
        }
    }

    attachFileTypeFilter(pane, view) {
        const tree = view.tree;
        const toolbar = pane.container.querySelector(".nav-buttons-container");
        const current = pane.fileFilter;
        if (current && current.tree === tree && current.button.parentElement === toolbar) return;
        this.removeFileTypeFilter(pane);
        if (!toolbar || typeof tree?.setSearchFilter !== "function") return;

        const button = toolbar.ownerDocument.createElement("button");
        button.type = "button";
        button.className = "clickable-icon nav-action-button dateisymbole-file-filter";
        button.setAttribute("aria-label", "Filter by file extension");
        button.setAttribute("aria-expanded", "false");
        setIcon(button, "list-filter");
        setTooltip(button, "Filter by file extension", { placement: "bottom" });
        toolbar.append(button);

        const panel = toolbar.ownerDocument.createElement("div");
        panel.className = "dateisymbole-extension-filter";
        panel.setAttribute("role", "group");
        panel.setAttribute("aria-label", "Visible file extensions");
        panel.hidden = true;
        if (view.leaf.id) {
            panel.id = "dateisymbole-extensions-" + view.leaf.id;
            button.setAttribute("aria-controls", panel.id);
        }
        toolbar.after(panel);

        const state = {
            pane,
            tree,
            button,
            panel,
            checkboxes: new Map(),
            searchFilter: tree.filter,
            nativeSetSearchFilter: tree.setSearchFilter,
            hadOwnMethod: Object.hasOwn(tree, "setSearchFilter"),
            variantByItem: new WeakMap(),
            expandedVariants: new Set()
        };
        if (typeof view.getSortedFolderItems === "function" && typeof view.requestSort === "function" &&
            typeof tree.applySearchFilter === "function") {
            state.nativeGetSortedFolderItems = view.getSortedFolderItems;
            state.hadOwnFolderItemsMethod = Object.hasOwn(view, "getSortedFolderItems");
            state.getSortedFolderItems = folder => this.groupFolderItems(state, folder);
            view.getSortedFolderItems = state.getSortedFolderItems;
        }
        // The name search and the extension filter share the native tree filter.
        state.setSearchFilter = searchFilter => {
            state.searchFilter = searchFilter;
            this.applyFileTypeFilter(state);
        };
        tree.setSearchFilter = state.setSearchFilter;
        pane.fileFilter = state;
        button.addEventListener("click", () => {
            if (panel.hidden) {
                this.showExtensionChoices(state);
            } else {
                this.closeExtensionChoices(state);
            }
        });
        panel.addEventListener("keydown", event => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            this.closeExtensionChoices(state);
            button.focus();
        });
        this.applyFileTypeFilter(state);
        if (state.getSortedFolderItems) view.requestSort();
    }

    removeFileTypeFilter(pane) {
        const state = pane.fileFilter;
        if (!state) return;
        state.panel.remove();
        state.button.remove();
        const tree = state.tree;
        if (tree.setSearchFilter === state.setSearchFilter) {
            if (state.hadOwnMethod) tree.setSearchFilter = state.nativeSetSearchFilter;
            else delete tree.setSearchFilter;
            state.nativeSetSearchFilter.call(tree, state.searchFilter);
        }
        const { view } = pane;
        if (state.getSortedFolderItems && view.getSortedFolderItems === state.getSortedFolderItems) {
            if (state.hadOwnFolderItemsMethod) view.getSortedFolderItems = state.nativeGetSortedFolderItems;
            else delete view.getSortedFolderItems;
            if (pane.container.isConnected) view.requestSort();
        }
        pane.fileFilter = null;
    }

    applyFileTypeFilter(state) {
        const { tree, searchFilter, nativeSetSearchFilter } = state;
        const { vault, viewRegistry } = this.app;
        const selected = this.visibleExtensions;
        const availableExtensions = new Set([...defaultVisibleExtensions, ...selected]);
        const svgPaths = new Set();
        const showUnsupported = vault.getConfig("showUnsupportedFiles");
        state.availableExtensions = availableExtensions;
        state.svgPaths = svgPaths;
        state.baseFilter = item => {
            const file = item.file;
            if (file instanceof TFile) {
                const extension = file.extension.toLowerCase();
                if (!availableExtensions.has(extension) &&
                    (showUnsupported || viewRegistry.isExtensionRegistered(file.extension))) {
                    availableExtensions.add(extension);
                }
                if (extension === "svg") svgPaths.add(file.path);
                if (!selected.has(extension)) return false;
            }
            return searchFilter ? searchFilter(item) : true;
        };
        nativeSetSearchFilter.call(tree, item => {
            const group = state.variantByItem.get(item);
            if (!group) return state.baseFilter(item);
            const variants = this.visibleFileVariants(state, group);
            return variants.includes(item) && (item === variants[0] || state.expandedVariants.has(group.key));
        });
        this.queuePane(state.pane);
    }

    groupFolderItems(state, folder) {
        const sortedItems = state.nativeGetSortedFolderItems.call(state.pane.view, folder);
        const depth = folder.path === "/" ? 0 : folder.path.split("/").length;
        this.levelCount = Math.max(this.levelCount, depth + (sortedItems.length ? 1 : 0));
        this.queuePane(state.pane);
        const filesByName = new Map();
        for (const item of sortedItems) {
            if (!(item.file instanceof TFile)) continue;
            state.variantByItem.delete(item);
            const basename = item.file.basename;
            const matches = filesByName.get(basename);
            if (matches) matches.push(item);
            else filesByName.set(basename, [item]);
        }

        let hasVariants = false;
        for (const [basename, items] of filesByName) {
            if (items.length < 2) continue;
            hasVariants = true;
            const first = items[0];
            const markdown = items.find(item => isMarkdown(item.file));
            const group = {
                key: folder.path + "/" + basename,
                first,
                items: markdown && markdown !== first ? [markdown, ...items.filter(item => item !== markdown)] : items
            };
            for (const item of items) state.variantByItem.set(item, group);
        }
        if (!hasVariants) return sortedItems;

        const groupedItems = [];
        for (const item of sortedItems) {
            const group = state.variantByItem.get(item);
            if (!group) groupedItems.push(item);
            else if (item === group.first) groupedItems.push(...group.items);
        }
        return groupedItems;
    }

    visibleFileVariants(state, group) {
        const showUnsupported = this.app.vault.getConfig("showUnsupportedFiles");
        if (group.baseFilter !== state.baseFilter || group.showUnsupported !== showUnsupported) {
            group.baseFilter = state.baseFilter;
            group.showUnsupported = showUnsupported;
            group.visible = group.items.filter(item => state.baseFilter(item) &&
                (typeof item.shouldDisplay !== "function" || item.shouldDisplay()));
        }
        return group.visible;
    }

    revealActiveVariant(file) {
        if (!file) return;
        for (const pane of this.panes.values()) {
            const { fileFilter: state, view } = pane;
            if (!state || !view.autoRevealFile) continue;
            const item = view.fileItems?.[file.path];
            const group = state.variantByItem.get(item);
            if (!group || state.expandedVariants.has(group.key)) continue;
            const variants = this.visibleFileVariants(state, group);
            if (variants[0] === item || !variants.includes(item)) continue;
            state.expandedVariants.add(group.key);
            state.tree.applySearchFilter();
            view.revealActiveFile?.();
            this.queuePane(pane);
        }
    }

    explorerSvgPaths() {
        for (const pane of this.panes.values()) {
            const state = pane.fileFilter;
            if (!state) continue;
            this.applyFileTypeFilter(state);
            return state.svgPaths;
        }
        return new Set();
    }

    showExtensionChoices(state) {
        const { panel, checkboxes } = state;
        this.applyFileTypeFilter(state);
        panel.replaceChildren();
        checkboxes.clear();
        for (const extension of [...state.availableExtensions].sort()) {
            const label = panel.createEl("label", { cls: "dateisymbole-extension-option" });
            const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
            label.createSpan({ text: extension ? "." + extension : "No extension" });
            checkboxes.set(extension, checkbox);
            checkbox.checked = this.visibleExtensions.has(extension);
            checkbox.addEventListener("change", () => {
                if (checkbox.checked) this.visibleExtensions.add(extension);
                else this.visibleExtensions.delete(extension);
                this.refreshFileTypeFilters();
                this.saveVisibleExtensions();
            });
        }
        panel.hidden = false;
        state.button.setAttribute("aria-expanded", "true");
    }

    closeExtensionChoices(state) {
        state.panel.hidden = true;
        state.button.setAttribute("aria-expanded", "false");
    }

    refreshFileTypeFilters() {
        for (const pane of this.panes.values()) {
            const state = pane.fileFilter;
            if (!state) continue;
            for (const [extension, checkbox] of state.checkboxes) {
                checkbox.checked = this.visibleExtensions.has(extension);
            }
            this.applyFileTypeFilter(state);
        }
    }

    saveVisibleExtensions() {
        const visibleExtensions = [...this.visibleExtensions].sort();
        return this.saveSettings(data => ({ ...data, visibleExtensions }));
    }

    saveSettings(update) {
        this.settingsWrites = this.settingsWrites.then(async () => {
            const data = (await this.loadData()) ?? {};
            const updated = update(data);
            await this.saveData(updated);
            return updated;
        }).catch(error => {
            console.error("Could not save Visual File Tree settings.", error);
            new Notice("Could not save Visual File Tree settings.");
            return null;
        });
        return this.settingsWrites;
    }

    async saveAppearance(update) {
        const data = await this.saveSettings(update);
        if (!data || !this.running) return false;
        this.loadAppearance(data);
        this.queueAll();
        return true;
    }

    setAppearanceSetting(setting, key, value) {
        return this.saveAppearance(data => {
            const entries = { ...data[setting] };
            if (value === null) delete entries[key];
            else entries[key] = value;
            return { ...data, [setting]: entries };
        });
    }

    queueAll() {
        for (const pane of this.panes.values()) this.queuePane(pane);
    }

    queuePane(pane) {
        if (pane.frame !== null) return;
        pane.frame = pane.window.requestAnimationFrame(() => {
            pane.frame = null;
            const state = pane.fileFilter;
            if (state) state.button.classList.toggle("is-active", [...state.availableExtensions]
                .some(extension => !this.visibleExtensions.has(extension)));
            for (const row of pane.container.querySelectorAll(explorerRow)) this.updateRow(pane, row);
            this.updateActiveFolderGuide(pane);
        });
    }

    updateActiveFolderGuide(pane) {
        const row = pane.container.querySelector(".nav-folder-children > .nav-file > .nav-file-title.is-active");
        const children = row?.parentElement.parentElement ?? null;
        if (pane.activeFolderGuide === children) return;
        pane.activeFolderGuide?.classList.remove(activeFolderGuideClass);
        children?.classList.add(activeFolderGuideClass);
        pane.activeFolderGuide = children;
    }

    iconFor(file) {
        if (!isMarkdown(file)) return null;
        const property = this.app.metadataCache.getFileCache(file)?.frontmatter?.icon;
        const first = Array.isArray(property) ? property[0] : property;
        const value = typeof first === "string" ? first.trim() : "";
        if (!value) return null;

        const link = /^!?\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]$/u.exec(value);
        if (link) {
            const image = this.app.metadataCache.getFirstLinkpathDest(link[1], file.path);
            if (!imageExtensions.has(image?.extension.toLowerCase())) return null;
            return { kind: "image", value: this.app.vault.getResourcePath(image) };
        }
        if (emoji.test(value)) return { kind: "emoji", value };
        return this.symbolIcon(value);
    }

    symbolIcon(value) {
        return typeof value === "string" && getIcon(value) ? { kind: "symbol", value } : null;
    }

    resolveIconRule(rule) {
        if (rule?.kind === "symbol") return this.symbolIcon(rule.value);
        if (rule?.kind !== "svg") return null;
        const svg = this.app.vault.getFileByPath(rule.value);
        return svg?.extension.toLowerCase() === "svg"
            ? { kind: "image", value: this.app.vault.getResourcePath(svg) }
            : null;
    }

    noteForPath(path, folderRow) {
        const { vault } = this.app;
        if (!folderRow) return vault.getFileByPath(path);

        const folder = vault.getFolderByPath(path);
        if (!folder) return null;
        const indexPath = folder === vault.getRoot() ? "__Index.md" : folder.path + "/__Index.md";
        const index = vault.getFileByPath(indexPath);
        return index?.name === "__Index.md" && index.parent === folder ? index : null;
    }

    folderIcon(path) {
        return this.iconFor(this.noteForPath(path, true)) ?? this.symbolIcon(this.folderIcons.get(path));
    }

    explorerIcon(path, folderRow) {
        if (folderRow) return this.folderIcon(path);
        const file = this.noteForPath(path, false);
        if (!file) return null;
        const extensionIcon = this.extensionIcons.get(file.extension.toLowerCase());
        if (!isMarkdown(file)) return this.resolveIconRule(extensionIcon);
        return this.iconFor(file) ?? this.folderIcon(file.parent.path) ?? this.resolveIconRule(extensionIcon) ?? documentIcon;
    }

    emojiMask(value, document) {
        if (this.emojiMasks.has(value)) return this.emojiMasks.get(value);
        const size = 96;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return null;

        context.font = '64px "Segoe UI Emoji", "Noto Color Emoji", "Apple Color Emoji", sans-serif';
        const metrics = context.measureText(value);
        const left = metrics.actualBoundingBoxLeft;
        const right = metrics.actualBoundingBoxRight;
        const ascent = metrics.actualBoundingBoxAscent;
        const descent = metrics.actualBoundingBoxDescent;
        const extent = Math.max(left + right, ascent + descent);
        if (!extent) return null;

        const scale = Math.min(1, (size - 4) / extent);
        context.translate(size / 2, size / 2);
        context.scale(scale, scale);
        context.fillText(value, (left - right) / 2, (ascent - descent) / 2);

        // Preserve the emoji's brightness differences in the monochrome mask.
        const image = context.getImageData(0, 0, size, size);
        const pixels = image.data;
        for (let i = 0; i < pixels.length; i += 4) {
            const luminance = (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255;
            pixels[i + 3] *= 1 - 0.6 * luminance;
        }
        context.putImageData(image, 0, 0);
        const mask = canvas.toDataURL();
        this.emojiMasks.set(value, mask);
        return mask;
    }

    renderIcon(element, icon) {
        element.replaceChildren();
        if (!icon) return;
        if (icon.kind === "symbol") {
            setIcon(element, icon.value);
            return;
        }

        const maskUrl = icon.kind === "emoji" ? this.emojiMask(icon.value, element.ownerDocument) : icon.value;
        if (!maskUrl) {
            setIcon(element, documentIcon.value);
            return;
        }
        const glyph = element.createSpan({ cls: "dateisymbole-mask" });
        glyph.style.maskImage = "url(" + JSON.stringify(maskUrl) + ")";
    }

    updateVariantRow(pane, row, item) {
        const state = pane.fileFilter;
        const group = state?.variantByItem.get(item);
        const variants = group ? this.visibleFileVariants(state, group) : [];
        const primary = variants.length > 1 && variants[0] === item;
        row.classList.toggle(variantChildClass, variants.length > 1 && !primary && variants.includes(item));
        let button = row.querySelector(":scope > ." + variantButtonClass);
        if (!primary) {
            button?.remove();
            return;
        }

        if (!button) {
            button = row.ownerDocument.createElement("button");
            button.type = "button";
            button.className = "clickable-icon " + variantButtonClass;
            setIcon(button, "chevron-right");
            for (const type of ["pointerdown", "mousedown", "dblclick"]) {
                button.addEventListener(type, event => event.stopPropagation());
            }
            button.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            });
            button.addEventListener("click", event => {
                event.stopPropagation();
                const current = pane.fileFilter;
                const rowItem = pane.view.fileItems?.[row.dataset.path];
                const rowGroup = current?.variantByItem.get(rowItem);
                if (!rowGroup) return;
                if (!current.expandedVariants.delete(rowGroup.key)) current.expandedVariants.add(rowGroup.key);
                current.tree.applySearchFilter();
                this.queuePane(pane);
            });
            row.prepend(button);
        }
        const expanded = state.expandedVariants.has(group.key);
        button.setAttribute("aria-expanded", String(expanded));
        button.setAttribute("aria-label", (expanded ? "Hide" : "Show") + " file variants for " + item.file.basename);
    }

    updateRow(pane, row) {
        const path = row.dataset.path;
        if (!path) return;
        const folderRow = row.classList.contains("nav-folder-title");
        const depth = path === "/" ? -1 : path.split("/").length - 1;
        const rowDepth = Math.max(0, depth);
        this.levelCount = Math.max(this.levelCount, rowDepth + 1);
        setLevel(row, rowDepth, this.levelColors.get(rowDepth));
        if (folderRow) {
            const children = row.parentElement?.querySelector(":scope > .nav-folder-children");
            setLevel(children, depth + 1, this.levelColors.get(depth + 1));
        } else {
            this.updateVariantRow(pane, row, pane.view.fileItems?.[path]);
        }

        const name = row.querySelector(":scope > .nav-file-title-content, :scope > .nav-folder-title-content");
        if (!name) return;
        const current = name.querySelector(":scope > ." + markerClass);
        const icon = this.explorerIcon(path, folderRow);
        if (!icon && folderRow) {
            current?.remove();
            return;
        }

        const key = icon ? icon.kind + ":" + icon.value : "";
        if (current && this.renderedIcons.get(current) === key) return;
        const mark = current ?? name.ownerDocument.createElement("span");
        mark.className = markerClass;
        mark.dataset.symbol = key;
        mark.setAttribute("aria-hidden", "true");
        this.renderIcon(mark, icon);

        this.renderedIcons.set(mark, key);
        if (!current) name.prepend(mark);
    }
};

class FileTreeSettings extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl, plugin } = this;
        containerEl.empty();
        new Setting(containerEl).setName("Level colors").setHeading();

        const depths = new Set(plugin.levelColors.keys());
        for (let depth = 0; depth < plugin.levelCount; depth++) depths.add(depth);
        for (const depth of [...depths].sort((a, b) => a - b)) this.addLevelColor(containerEl, depth);

        this.displayExtensionIcons(containerEl.createDiv());
    }

    addLevelColor(container, depth) {
        const { plugin } = this;
        const name = "Level " + (depth + 1);
        const setting = new Setting(container).setName(name);
        setLevel(setting.settingEl, depth);
        const defaultColor = defaultColorFor(setting.settingEl);
        const currentColor = () => plugin.levelColors.get(depth) ?? defaultColor;
        let picker;
        let hexInput;
        const showColor = value => {
            picker.setValue(value);
            hexInput.setValue(value);
            hexInput.inputEl.removeAttribute("aria-invalid");
        };
        const saveColor = async value => {
            showColor(value);
            if (!await plugin.setAppearanceSetting("levelColors", depth, value) && hexInput.getValue() === value) {
                showColor(currentColor());
            }
        };
        setting.addColorPicker(component => {
            picker = component.setValue(currentColor()).onChange(saveColor);
            setting.controlEl.querySelector('input[type="color"]')
                ?.setAttribute("aria-label", "Color for " + name.toLowerCase());
        });
        setting.addText(component => {
            hexInput = component.setValue(currentColor()).setPlaceholder("#6baaa5");
            component.inputEl.classList.add("visual-file-tree-color-value");
            component.inputEl.setAttribute("aria-label", "Hex color for " + name.toLowerCase());
            component.inputEl.spellcheck = false;
            component.onChange(async value => {
                if (hexColorPattern.test(value)) await saveColor(value);
                else component.inputEl.setAttribute("aria-invalid", "true");
            });
            component.inputEl.addEventListener("blur", () => {
                if (!hexColorPattern.test(component.getValue())) showColor(currentColor());
            });
        });
        setting.addExtraButton(button => button
            .setIcon("rotate-ccw")
            .setTooltip("Reset " + name.toLowerCase() + " color")
            .onClick(async () => {
                if (await plugin.setAppearanceSetting("levelColors", depth, null)) showColor(defaultColor);
            }));
    }

    displayExtensionIcons(container) {
        const { plugin } = this;
        container.empty();
        new Setting(container).setName("File type icons").setHeading();
        let input;
        new Setting(container)
            .setName("File extension")
            .setDesc("Choose an Obsidian icon or an SVG from this vault.")
            .addText(component => {
                input = component.setPlaceholder("pdf");
                component.inputEl.setAttribute("aria-label", "File extension");
            })
            .addButton(button => button.setButtonText("Choose icon").onClick(() => {
                const extension = normalizeExtension(input.getValue());
                if (!extension) {
                    new Notice("Enter a file extension, such as pdf.");
                    input.inputEl.focus();
                    return;
                }
                this.chooseIcon(container, extension);
            }));

        for (const [extension, rule] of [...plugin.extensionIcons].sort(([a], [b]) => a.localeCompare(b))) {
            const setting = new Setting(container).setName("." + extension).setDesc(rule.value);
            const preview = setting.controlEl.createSpan({
                cls: "visual-file-tree-icon-preview",
                attr: { "aria-hidden": "true" }
            });
            plugin.renderIcon(preview, plugin.resolveIconRule(rule));
            setting.addButton(button => button.setButtonText("Change icon")
                .onClick(() => this.chooseIcon(container, extension)));
            setting.addExtraButton(button => button.setIcon("rotate-ccw").setTooltip("Reset ." + extension + " icon")
                .onClick(async () => {
                    if (await plugin.setAppearanceSetting("extensionIcons", extension, null)) {
                        this.displayExtensionIcons(container);
                    }
                }));
        }
    }

    chooseIcon(container, extension) {
        new FileTypeIconPicker(this.app, this.plugin, async rule => {
            if (!this.plugin.resolveIconRule(rule)) {
                new Notice("The selected icon is unavailable.");
                return;
            }
            if (await this.plugin.setAppearanceSetting("extensionIcons", extension, rule)) {
                this.displayExtensionIcons(container);
            }
        }).open();
    }
}

class FileTypeIconPicker extends FuzzySuggestModal {
    constructor(app, plugin, onSelect) {
        super(app);
        this.plugin = plugin;
        this.onSelect = onSelect;
        this.svgPaths = plugin.explorerSvgPaths();
        this.choices = [
            ...getIconIds().map(value => ({ kind: "symbol", value })),
            ...Array.from(this.svgPaths, value => ({ kind: "svg", value }))
        ];
        this.setPlaceholder("Search icons or enter a vault SVG path");
    }

    getItems() {
        return this.typedSvg ? [...this.choices, this.typedSvg] : this.choices;
    }

    getSuggestions(query) {
        const name = query.trim();
        const { vault, metadataCache } = this.app;
        const file = /\.svg$/iu.test(name)
            ? vault.getFileByPath(name) ?? metadataCache.getFirstLinkpathDest(name, "")
            : null;
        this.typedSvg = file?.extension?.toLowerCase() === "svg" && !this.svgPaths.has(file.path)
            ? { kind: "svg", value: file.path }
            : null;
        return super.getSuggestions(name);
    }

    getItemText(rule) {
        return rule.value;
    }

    renderSuggestion(match, element) {
        super.renderSuggestion(match, element);
        element.addClass("visual-file-tree-icon-choice");
        const preview = element.createSpan({ cls: "visual-file-tree-icon-preview", attr: { "aria-hidden": "true" } });
        element.prepend(preview);
        this.plugin.renderIcon(preview, this.plugin.resolveIconRule(match.item));
    }

    onChooseItem(rule) {
        this.onSelect(rule);
    }
}
