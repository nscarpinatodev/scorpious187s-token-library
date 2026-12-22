/**
 * Dependency-free leaf module: constants only, so any file can import it
 * without creating circular-import temporal-dead-zone issues.
 */

export const MODULE_ID = 'scorpious187s-token-library';
export const MODULE_TITLE = "Scorpious187's Token Library";

/** Modules we integrate with. */
export const LIB_ID = 'scorpious187s-lib';
export const TOKENIZER_ID = 'tokenizer-2';

/**
 * The library's icon, wherever it can be opened from. Not `fa-images`:
 * Tokenizer 2 puts that on the token HUD and the actor context menu too, so
 * the two buttons were indistinguishable side by side.
 */
export const LIBRARY_ICON = 'fas fa-swatchbook';

export const SETTINGS = Object.freeze({
  LIBRARY_PATH:   'libraryPath',
  LIBRARY_SOURCE: 'librarySource',
  RING_MODE:      'ringMode',
  FRAME_SRC:      'frameSrc',
  MASK_MODE:      'maskMode',
  RING_MASK:      'ringMask',
  SUBJECT_FIT:    'subjectFit',
  RING_SCALE:     'ringScale',
  RING_COLOR:     'ringColor',
  RING_BACKGROUND:'ringBackground',
  RING_EFFECTS:   'ringEffects',
  APPLY_PORTRAIT: 'applyPortrait',
  AUTO_APPLY:     'autoApply',
  AUTO_APPLY_LINKED: 'autoApplyLinked',
  EXPORT_SIZE:    'exportSize',
  EXPORT_FORMAT:  'exportFormat',
  THUMBNAIL_SIZE: 'thumbnailSize',
  DEBUG:          'debug',
});

/**
 * How a chosen image is turned into a rendered token.
 *
 * DYNAMIC sets ring.subject.texture explicitly, which is what puts the artwork
 * inside the ring band rather than over it — ring/apply.js has the full account
 * of why the blank-subject alternative looked right and was not. The artwork is
 * masked to a circle first, otherwise a square portrait spills outside the ring;
 * that is what RING_MASK is for. The cost is that native wildcards cannot vary a
 * dynamic ring, so DYNAMIC rolls per token in hooks/auto-apply.js instead.
 */
export const RING_MODES = Object.freeze({
  DYNAMIC: 'dynamic',
  FRAME:   'frame',
});

/**
 * How the subject artwork is clipped before a ring or frame is applied.
 *
 * CIRCLE is procedural, so it needs no asset and cannot 404 or be misread.
 * IMAGE uses a mask file, kept for shaped masks; the art survives wherever the
 * mask is opaque (see ring/compositor.js). NONE feeds the artwork through
 * untouched, for art that is already circular on transparency.
 */
export const MASK_MODES = Object.freeze({
  CIRCLE: 'circle',
  IMAGE:  'image',
  NONE:   'none',
});

/**
 * How much of the token a dynamic ring's subject is meant to fill.
 *
 * Foundry's own value — TokenRing.#defaultSubjectThickness in
 * client/canvas/placeables/tokens/ring.mjs. A subject drawn any larger reaches
 * the token's edge and covers the ring band instead of sitting inside it.
 * Tokenizer 2's dynamic-ring mask circle measures the same ~2/3.
 */
export const SUBJECT_THICKNESS = 0.6666666;

/**
 * How source artwork is framed into the square before it is clipped.
 *
 * This matters more than it sounds. Art is clipped to a circle covering two
 * thirds of the token, so fitting a tall full-body portrait whole means the
 * circle lands somewhere around the midriff. COVER_TOP fills the square and
 * keeps the top, which is where a portrait's face is — the right default for
 * character art. CONTAIN is only correct when the source is already framed as
 * a square bust.
 */
export const SUBJECT_FITS = Object.freeze({
  COVER_TOP: 'cover-top',
  COVER:     'cover',
  CONTAIN:   'contain',
});

/**
 * Bumped whenever the compositing maths changes, and folded into every variant
 * id. Output from an older version lands in a different directory rather than
 * being silently reused, so a fix actually reaches existing libraries.
 */
export const COMPOSITE_VERSION = 4;

/**
 * How a file is framed, as opposed to what it depicts.
 *
 * Art collections mix token art with the portrait and reference sheets it was
 * cut from, and both land in the same folder. Only the square token art belongs
 * in a randomisation pool — a 3:4 reference sheet dropped on the canvas reads as
 * a bug — so framing is a trait like any other, and the pools filter on it.
 *
 * Portraits are not wasted, though: an image paired with one applies it to the
 * actor's avatar (see library/framing.js).
 */
export const FRAMING_FACET = 'framing';

export const FRAMING = Object.freeze({
  TOKEN:    'token',
  PORTRAIT: 'portrait',
});

/** Actor/token flags on this module's namespace. */
export const FLAGS = Object.freeze({
  /** The GM's saved browser selection: {categoryId, facets, file|null, wildcard}. */
  SELECTION: 'selection',
  /** Set on tokens we auto-applied, so we never fight a later manual change. */
  AUTO_APPLIED: 'autoApplied',
  /**
   * The library image (decoded source path) a placed token was given.
   *
   * Two jobs. A copied or pasted token carries its flags along, so this is how
   * creation tells "a copy of a token that already has its art" from "a fresh
   * drop to roll for" — without it every paste re-rolled. And it is how
   * promoting a token finds the portrait paired with its art. Never set on a
   * prototype token: then every fresh drop would look like a copy.
   */
  IMAGE: 'image',
  /**
   * A one-off key on a token whose art could not be chosen synchronously at
   * creation, matching it to its pending entry in hooks/auto-apply.js. Removed
   * as soon as that entry is finished.
   */
  DEFERRED: 'deferred',
});

// ── Storage layout ───────────────────────────────────────────────────────────

export const STORAGE_SUBDIR = 'storage';

/** Default library root. Survives module updates thanks to persistentStorage. */
export const DEFAULT_ROOT = `modules/${MODULE_ID}/${STORAGE_SUBDIR}`;

export const DIRS = Object.freeze({
  /** Borderless subject art, one directory per category. */
  ART:    'art',
  /**
   * Processed variants: baked/<variantId>/<categoryId>/<file>. Derived and
   * disposable — frame composites, or dynamic-ring subject masking.
   */
  BAKED:  'baked',
  /** GM-supplied frame images. */
  FRAMES: 'frames',
});

export const MANIFEST_FILE = 'manifest.json';
export const MANIFEST_VERSION = 1;

/**
 * How deep the art tree is walked, by everything that walks it.
 *
 * Shared because the walkers have to agree: the scanner treats subfolders as
 * traits and so descends, and relocation has to carry that same tree across
 * intact. When only the scanner knew about nesting, moving a library copied
 * the top level and silently dropped everything below it.
 */
export const MAX_TREE_DEPTH = 6;

/**
 * Marker file written after a relocation copy so it can resume after a reload.
 * No leading dot: Foundry's web server answers 404 for dotfiles, so the marker
 * could be written but never read back.
 */
export const RELOCATE_STATE_FILE = 'relocate-state.json';

// ── Hooks we fire ────────────────────────────────────────────────────────────

/** Fired once the library index is built and queryable. */
export const HOOK_READY = `${MODULE_ID}.ready`;
/** Fired whenever the manifest changes (images, categories, or facets). */
export const HOOK_CHANGED = `${MODULE_ID}.changed`;
/**
 * Fired with (newPath, previousPath) when the GM moves the library root.
 * Settings cannot import the relocation code without a circular import, so the
 * setting announces the change and main.js decides what to do about it.
 */
export const HOOK_PATH_CHANGED = `${MODULE_ID}.libraryPathChanged`;

/** Socket message telling the other clients that the manifest was saved. */
export const SOCKET_MANIFEST_SAVED = 'manifestSaved';

// ── Art packs ────────────────────────────────────────────────────────────────

/**
 * A companion art module advertises itself with this flag block:
 *
 *   "flags": {
 *     "scorpious187s-token-library": { "artPack": true, "manifest": "manifest.json" }
 *   }
 *
 * Its manifest uses the same schema as the GM overlay, with `file` paths
 * relative to the pack's own module root. Packs are read-only; GM edits always
 * land in the overlay.
 */
export const ART_PACK_FLAG = 'artPack';
export const ART_PACK_MANIFEST_FLAG = 'manifest';

// ── Misc ─────────────────────────────────────────────────────────────────────

/** Every image type Foundry lets a user upload, so nothing importable is skipped by a scan or a move. */
export const IMAGE_EXTENSIONS = Object.freeze([
  'webp', 'png', 'jpg', 'jpeg', 'avif', 'svg', 'gif', 'apng', 'bmp', 'tiff',
]);

/** Uploads are one HTTP POST each; keep concurrency modest so the server copes. */
export const UPLOAD_CONCURRENCY = 4;
