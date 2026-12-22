/**
 * The token library browser.
 *
 * Category list on the left, trait filter chips and a thumbnail grid on the
 * right. This is the primary way art gets applied; the auto-apply hook only
 * covers actors nobody has configured here.
 *
 * The grid renders in pages because a single category can legitimately hold
 * hundreds of images, and putting all of them in the DOM at once makes the
 * window crawl.
 *
 * Thumbnails are multi-select: one selection drives both "pin this exact image"
 * and "tag these images with a trait", which is the only practical way to make
 * bulk-imported art filterable when its filenames say nothing useful.
 */

import { MODULE_ID, RING_MODES, SETTINGS, LIBRARY_ICON, HOOK_CHANGED } from '../constants.js';
import { get } from '../settings.js';
import {
  categories, category, facets as allFacets, facetsFor, images as libraryImages,
  imageCount, isBuilt, build, setImageFacets, removeImages, restoreRemoved, seedDefaults,
  tokenCount,
} from '../library/index.js';
import { confirmDialog } from '../integrations/lib.js';
import { openOnce } from './shared.js';
import { encodePath } from '../storage/paths.js';
import { savedSelection } from '../library/matching.js';
import { applyToActor, applyToTokens, ringMode, resolveActorTarget } from '../ring/apply.js';
import { pendingBakes, currentVariant, needsProcessing } from '../ring/bake.js';
import { log } from '../logger.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** How many thumbnails to add each time the grid grows. */
const PAGE_SIZE = 120;

export class TokenLibraryBrowser extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: 'stl-browser',
    classes: ['stl', 'stl-window', 'stl-browser'],
    window: { title: 'STL.Browser.Title', icon: LIBRARY_ICON, resizable: true },
    position: { width: 1120, height: 780 },
    actions: {
      selectCategory:  TokenLibraryBrowser.#onSelectCategory,
      toggleFacet:     TokenLibraryBrowser.#onToggleFacet,
      clearFilters:    TokenLibraryBrowser.#onClearFilters,
      selectImage:     TokenLibraryBrowser.#onSelectImage,
      selectAll:       TokenLibraryBrowser.#onSelectAll,
      clearSelection:  TokenLibraryBrowser.#onClearSelection,
      toggleTagValue:  TokenLibraryBrowser.#onToggleTagValue,
      applyTags:       TokenLibraryBrowser.#onApplyTags,
      resetTags:       TokenLibraryBrowser.#onResetTags,
      removeImages:    TokenLibraryBrowser.#onRemoveImages,
      restoreRemoved:  TokenLibraryBrowser.#onRestoreRemoved,
      applyToTokens:   TokenLibraryBrowser.#onApplyToTokens,
      applyToActor:    TokenLibraryBrowser.#onApplyToActor,
      loadMore:        TokenLibraryBrowser.#onLoadMore,
      bakeSet:         TokenLibraryBrowser.#onBakeSet,
      addImages:       TokenLibraryBrowser.#onAddImages,
      addCategory:     TokenLibraryBrowser.#onAddCategory,
      editCategory:    TokenLibraryBrowser.#onEditCategory,
      editTraits:      TokenLibraryBrowser.#onEditTraits,
      refresh:         TokenLibraryBrowser.#onRefresh,
      seedDefaults:    TokenLibraryBrowser.#onSeedDefaults,
      toggleEmpty:     TokenLibraryBrowser.#onToggleEmpty,
    },
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/browser.hbs`, scrollable: ['.stl-grid', '.stl-categories'] },
  };

  /** @param {object} [options] @param {Actor} [options.actor] Pre-target an actor. */
  constructor(options = {}) {
    super(options);
    this.actor = options.actor ?? null;
  }

  /** @type {string|null} */
  #categoryId = null;
  /** @type {Record<string, string[]>} */
  #filter = {};
  /** @type {Set<string>} Selected image paths. */
  #selection = new Set();
  /**
   * Pending trait edits, keyed by trait id. A trait only appears here once the
   * GM has clicked one of its chips — untouched traits are left exactly as they
   * are, so tagging Race never disturbs Gender.
   * @type {Map<string, Set<string>>}
   */
  #tagDraft = new Map();
  /** Hide categories with no art — useful once the starter set is seeded. */
  #hideEmpty = false;
  #visible = PAGE_SIZE;
  /** Hooks held while the window is open: [name, id]. */
  #hooks = [];

  get categoryId() {
    if (this.#categoryId && category(this.#categoryId)) return this.#categoryId;
    this.#categoryId = this.#initialCategory();
    return this.#categoryId;
  }

  /** Open on the targeted actor's saved category when it has one. */
  #initialCategory() {
    if (this.actor) {
      const { worldActor } = resolveActorTarget(this.actor);
      const saved = savedSelection(worldActor);
      if (saved && category(saved.categoryId)) {
        this.#filter = foundry.utils.deepClone(saved.facets ?? {});
        if (saved.file) this.#selection = new Set([saved.file]);
        else if (saved.files) this.#selection = new Set(saved.files);
        return saved.categoryId;
      }
    }
    return categories()[0]?.id ?? null;
  }

  /** What "Apply to Actor" writes to: the targeted actor, else the first selected token's. */
  get targetActor() {
    return this.actor ?? canvas?.tokens?.controlled?.[0]?.actor ?? null;
  }

  /** The images the current category + filter select. */
  get matches() {
    return this.categoryId ? libraryImages(this.categoryId, this.#filter) : [];
  }

  async _prepareContext() {
    if (!isBuilt()) await build();

    const active = this.categoryId ? category(this.categoryId) : null;
    const matches = this.matches;
    const shown = matches.slice(0, this.#visible);
    const mode = ringMode();
    const variant = currentVariant();
    const untagged = active
      ? this.matches.filter(i => !Object.keys(i.facets).length).length
      : 0;

    return {
      isGM: game.user.isGM,
      targetName: this.targetActor?.name ?? '',
      totalImages: imageCount(),
      thumbSize: Number(get(SETTINGS.THUMBNAIL_SIZE)) || 256,
      emptyCount: categories().filter(c => !tokenCount(c)).length,
      hideEmpty: this.#hideEmpty,
      categories: categories()
        .filter(c => !this.#hideEmpty || tokenCount(c) || c.id === this.categoryId)
        .map(c => ({
        id: c.id,
        label: c.label,
        count: tokenCount(c),
        active: c.id === this.categoryId,
        readOnly: c.readOnly,
      })),
      category: active,
      untagged,
      facets: facetsFor(this.categoryId).map(f => ({
        id: f.id,
        label: f.label,
        values: f.values.map(value => ({
          value,
          selected: (this.#filter[f.id] ?? []).includes(value),
        })),
      })),
      hasFilter: Object.values(this.#filter).some(v => v?.length),
      images: shown.map(image => ({
        // `path` stays decoded — it is the identity key the selection and the
        // library compare against. `src` is the encoded form for the <img>.
        path: image.path,
        src: encodePath(image.path),
        filename: image.filename,
        tooltip: describeImage(image),
        selected: this.#selection.has(image.path),
        readOnly: image.readOnly,
        untagged: !Object.keys(image.facets).length,
        hasPortrait: !!image.portrait,
      })),
      matchCount: matches.length,
      shownCount: shown.length,
      hasMore: matches.length > shown.length,
      selectedCount: this.#selection.size,
      removedCount: active?.removed?.length ?? 0,
      // The tag panel offers every trait defined anywhere, not just the ones
      // already present here — otherwise a category of untagged art could never
      // get its first trait.
      tagFacets: this.#tagPanelContext(),
      hasTagFacets: allFacets().length > 0,
      tagsTouched: this.#tagDraft.size > 0,
      mode,
      modeLabel: game.i18n.localize(
        mode === RING_MODES.FRAME ? 'STL.Settings.RingModeFrame' : 'STL.Settings.RingModeDynamic',
      ),
      variantLabel: variant?.label ?? '',
      needsProcessing: needsProcessing(),
      needsFrame: mode === RING_MODES.FRAME && !variant,
      selectedTokens: canvas?.tokens?.controlled?.length ?? 0,
    };
  }

  /**
   * Trait rows for the tag panel.
   *
   * A trait the GM has not touched shows the values the selected images already
   * share, so the panel reads as "what these images are" rather than starting
   * blank. Those values are shown but not staged: only touched traits are
   * written on apply.
   */
  #tagPanelContext() {
    const selected = this.matches.filter(image => this.#selection.has(image.path));

    return allFacets().map(facet => {
      const touched = this.#tagDraft.has(facet.id);
      const staged = this.#tagDraft.get(facet.id);

      // Values held by every selected image, when nothing has been staged yet.
      const common = selected.length
        ? (selected[0].facets[facet.id] ?? []).filter(value =>
            selected.every(image => (image.facets[facet.id] ?? []).includes(value)))
        : [];

      return {
        id: facet.id,
        label: facet.label,
        touched,
        values: facet.values.map(value => ({
          value,
          selected: touched ? staged.has(value) : common.includes(value),
        })),
      };
    });
  }

  /** Drive the grid's track size from the setting. */
  _onRender(context, options) {
    super._onRender?.(context, options);
    this.element.style.setProperty('--stl-thumb-size', `${context.thumbSize}px`);
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender?.(context, options);
    const listen = (name, fn) => this.#hooks.push([name, Hooks.on(name, fn)]);
    listen('controlToken', () => this.#showTokenSelection());
    // Covers edits made elsewhere, including by another GM.
    listen(HOOK_CHANGED, () => this.render());
  }

  _onClose(options) {
    super._onClose?.(options);
    for (const [name, id] of this.#hooks.splice(0)) Hooks.off(name, id);
  }

  /** Bring the apply buttons in line with the canvas without redrawing the grid. */
  #showTokenSelection() {
    const count = canvas?.tokens?.controlled?.length ?? 0;
    const button = this.element?.querySelector('[data-action="applyToTokens"]');
    if (!button) return;
    button.disabled = !count;
    button.querySelector('.stl-token-count').textContent = count;
    this.element.querySelector('.stl-target-name').textContent = this.targetActor?.name ?? '';
  }

  /** Move to another category, leaving behind everything chosen in this one. */
  #switchCategory(categoryId) {
    this.#categoryId = categoryId;
    this.#filter = {};
    this.#selection.clear();
    this.#tagDraft.clear();
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  static #onSelectCategory(event, target) {
    this.#switchCategory(target.dataset.categoryId);
    this.#visible = PAGE_SIZE;
    this.render();
  }

  static #onToggleFacet(event, target) {
    const { facetId, value } = target.dataset;
    const current = new Set(this.#filter[facetId] ?? []);
    if (current.has(value)) current.delete(value);
    else current.add(value);
    if (current.size) this.#filter[facetId] = [...current];
    else delete this.#filter[facetId];
    this.#visible = PAGE_SIZE;
    this.#pruneSelection();
    this.render();
  }

  static #onClearFilters() {
    this.#filter = {};
    this.#visible = PAGE_SIZE;
    this.#pruneSelection();
    this.render();
  }

  /**
   * Drop selected images the filter now hides.
   *
   * Tagging and removal act on the selection, so anything selected but no
   * longer visible would be changed without the GM being able to see it.
   */
  #pruneSelection() {
    const visible = new Set(this.matches.map(image => image.path));
    const kept = [...this.#selection].filter(path => visible.has(path));
    if (kept.length === this.#selection.size) return;
    this.#selection = new Set(kept);
    // Staged values were seeded from the old selection's shared tags.
    this.#tagDraft.clear();
  }

  static #onSelectImage(event, target) {
    const path = target.dataset.path;
    // Plain click selects just this one; ctrl/shift extends, for bulk tagging.
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      if (this.#selection.has(path)) this.#selection.delete(path);
      else this.#selection.add(path);
    } else if (this.#selection.size === 1 && this.#selection.has(path)) {
      this.#selection.clear();
    } else {
      this.#selection = new Set([path]);
    }
    this.#tagDraft.clear();
    this.render();
  }

  static #onSelectAll() {
    this.#selection = new Set(this.matches.map(i => i.path));
    this.#tagDraft.clear();
    this.render();
  }

  static #onClearSelection() {
    this.#selection.clear();
    this.#tagDraft.clear();
    this.render();
  }

  /**
   * Stage a trait value. The first click on a trait promotes it from "leave
   * alone" to "edit", seeded with whatever the selection already shares, so
   * toggling one value does not silently drop the others.
   */
  static #onToggleTagValue(event, target) {
    const { facetId, value } = target.dataset;

    if (!this.#tagDraft.has(facetId)) {
      const selected = this.matches.filter(image => this.#selection.has(image.path));
      const common = selected.length
        ? (selected[0].facets[facetId] ?? []).filter(v =>
            selected.every(image => (image.facets[facetId] ?? []).includes(v)))
        : [];
      this.#tagDraft.set(facetId, new Set(common));
    }

    const staged = this.#tagDraft.get(facetId);
    if (staged.has(value)) staged.delete(value);
    else staged.add(value);
    this.render();
  }

  /** Write the staged trait values onto the selected images. */
  static async #onApplyTags() {
    if (!this.#selection.size) return;
    if (!this.#tagDraft.size) {
      ui.notifications?.warn(game.i18n.localize('STL.Tag.NothingChosen'));
      return;
    }

    // Only touched traits are sent; an emptied trait is cleared.
    const assignments = Object.fromEntries(
      [...this.#tagDraft].map(([facetId, values]) => [facetId, [...values]]),
    );

    const paths = [...this.#selection];
    const result = await reportFailure(setImageFacets(this.categoryId, paths, assignments));
    if (!result) return;
    this.#tagDraft.clear();
    if (result.tagged) {
      ui.notifications?.info(game.i18n.format('STL.Tag.Applied', { count: result.tagged }));
    }
    if (result.skipped) {
      ui.notifications?.warn(game.i18n.format('STL.Tag.SkippedReadOnly', { count: result.skipped }));
    }
    log.log(`tagged ${result.tagged} image(s) in "${this.categoryId}"`);
    this.render();
  }

  /** Discard staged trait edits without touching the images. */
  static #onResetTags() {
    this.#tagDraft.clear();
    this.render();
  }

  /**
   * Remove the selected images from the library.
   *
   * Deliberately explicit that the files survive: Foundry gives modules no way
   * to delete them, and a GM who expects otherwise would go looking for freed
   * disk space that never appears.
   */
  static async #onRemoveImages() {
    if (!this.#selection.size) return;
    const paths = [...this.#selection];

    const confirmed = await confirmDialog(
      game.i18n.localize('STL.Remove.Title'),
      game.i18n.format('STL.Remove.Message', { count: paths.length }),
    );
    if (!confirmed) return;

    if (!await reportFailure(removeImages(this.categoryId, paths).then(() => true))) return;
    this.#selection.clear();
    ui.notifications?.info(game.i18n.format('STL.Remove.Done', { count: paths.length }));
    this.render();
  }

  static async #onRestoreRemoved() {
    await reportFailure(restoreRemoved(this.categoryId));
    this.render();
  }

  static #onLoadMore() {
    this.#visible += PAGE_SIZE;
    this.render();
  }

  static async #onApplyToTokens() {
    const controlled = canvas?.tokens?.controlled ?? [];
    if (!controlled.length) {
      ui.notifications?.warn(game.i18n.localize('STL.Warn.NoTokensSelected'));
      return;
    }
    const pool = this.#applyPool();
    if (!pool.length) {
      ui.notifications?.warn(game.i18n.localize('STL.Warn.EmptySelection'));
      return;
    }

    await applyToTokens(
      controlled.map(t => t.document),
      pool[0],
      { varyPerToken: pool.length > 1, pool },
    );
    ui.notifications?.info(game.i18n.format('STL.Info.AppliedToTokens', { count: controlled.length }));
  }

  static async #onApplyToActor() {
    const actor = this.targetActor;
    if (!actor) {
      ui.notifications?.warn(game.i18n.localize('STL.Warn.NoActor'));
      return;
    }

    const result = await applyToActor(actor, {
      categoryId: this.categoryId,
      facets: this.#filter,
      file: this.#pinnedFile(),
      files: this.#chosenFiles(),
    });
    if (!result) return;

    const { worldActor } = resolveActorTarget(actor);
    const message = result.touched
      ? game.i18n.format('STL.Info.AppliedToActorAndTokens', { name: worldActor.name, count: result.touched })
      : result.portrait
        ? game.i18n.format('STL.Info.AppliedToActorWithPortrait', { name: worldActor.name })
        : game.i18n.format('STL.Info.AppliedToActor', { name: worldActor.name });
    ui.notifications?.info(message);
    this.render();
  }

  /** Exactly one selected image means "pin this". */
  #pinnedFile() {
    return this.#selection.size === 1 ? [...this.#selection][0] : null;
  }

  /**
   * Several selected images mean "roll from exactly these".
   *
   * When the selection is the whole filtered set, the filter already says the
   * same thing, so save that instead: it can become a native wildcard, and it
   * keeps covering art added to the category later.
   */
  #chosenFiles() {
    if (this.#selection.size < 2) return null;
    const matches = this.matches;
    const isWholeSet = matches.length === this.#selection.size
      && matches.every(image => this.#selection.has(image.path));
    return isWholeSet ? null : [...this.#selection];
  }

  /** What a token apply should draw from: the explicit selection, else the filter. */
  #applyPool() {
    if (this.#selection.size) {
      const chosen = new Set(this.#selection);
      return this.matches.filter(i => chosen.has(i.path));
    }
    return this.matches;
  }

  static async #onBakeSet() {
    const { BakeProgress } = await import('./bake-progress.js');
    const pool = this.matches;
    if (!pool.length) {
      ui.notifications?.warn(game.i18n.localize('STL.Warn.EmptySelection'));
      return;
    }
    if (!needsProcessing()) {
      ui.notifications?.info(game.i18n.localize('STL.Info.NoProcessingNeeded'));
      return;
    }
    const pending = await pendingBakes(pool);
    if (!pending.length) {
      ui.notifications?.info(game.i18n.localize('STL.Info.AlreadyBaked'));
      return;
    }
    // The progress window drives the run itself; refresh once it closes so the
    // "Process Set" state reflects reality.
    Hooks.once('closeBakeProgress', () => this.render());
    new BakeProgress({ images: pool }).render(true);
  }

  static async #onAddImages() {
    const { ImportDialog } = await import('./import-dialog.js');
    openOnce(ImportDialog, {
      id: `stl-import-${this.categoryId}`, categoryId: this.categoryId, browser: this,
    });
  }

  static async #onAddCategory() {
    const { CategoryEditor } = await import('./category-editor.js');
    openOnce(CategoryEditor, { id: CategoryEditor.idFor(null), browser: this });
  }

  static async #onEditCategory() {
    const { CategoryEditor } = await import('./category-editor.js');
    openOnce(CategoryEditor, {
      id: CategoryEditor.idFor(this.categoryId), categoryId: this.categoryId, browser: this,
    });
  }

  /** The world's trait vocabulary, edited on its own terms rather than a category's. */
  static async #onEditTraits() {
    const { TraitEditor } = await import('./trait-editor.js');
    openOnce(TraitEditor, { browser: this });
  }

  static async #onRefresh() {
    await build();
    this.render();
  }

  /** Merge the shipped D&D/Pathfinder starter categories and traits. */
  static async #onSeedDefaults() {
    const added = await reportFailure(seedDefaults());
    if (!added) return;
    ui.notifications?.info(game.i18n.format('STL.Browser.SeededDefaults', added));
    this.render();
  }

  static #onToggleEmpty() {
    this.#hideEmpty = !this.#hideEmpty;
    this.render();
  }

  /** Called by the editors once they have committed a change. */
  async refresh(categoryId = null) {
    const next = categoryId ?? this.#categoryId;
    // Also when the current one has just been removed.
    if (next !== this.#categoryId || !category(next)) this.#switchCategory(next);
    this.#visible = PAGE_SIZE;
    this.render();
  }
}

/**
 * Await a library write, turning a failure into a notification.
 *
 * Action handlers are not awaited by Foundry, so a throw from one — a manifest
 * that could not be saved — would otherwise only surface as an unhandled
 * rejection in the console.
 * @returns {Promise<any|null>} The result, or null when it failed.
 */
async function reportFailure(promise) {
  try {
    return await promise;
  } catch (err) {
    ui.notifications?.error(err?.message ?? String(err));
    log.error(err);
    return null;
  }
}

/** Human-readable trait summary for a thumbnail tooltip. */
function describeImage(image) {
  const parts = Object.values(image.facets).flat();
  return parts.length ? `${image.filename}\n${parts.join(' · ')}` : image.filename;
}

// ── Opening ──────────────────────────────────────────────────────────────────

/** @type {TokenLibraryBrowser|null} */
let instance = null;
/** Guards against a second open landing while the first render is still async. */
let opening = false;

export function openBrowser(options = {}) {
  if (instance?.rendered) {
    instance.actor = options.actor ?? null;
    instance.render(true);
    return instance;
  }
  // Two apps sharing one DOM id detach each other's element mid-render, which
  // surfaces as a null parentElement inside _updatePosition.
  if (opening) return instance;

  opening = true;
  instance = new TokenLibraryBrowser(options);
  Promise.resolve(instance.render(true)).finally(() => { opening = false; });
  log.debug('browser opened');
  return instance;
}
