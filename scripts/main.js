/**
 * Scorpious187's Token Library — entry point.
 * Foundry VTT v13/v14.
 *
 * Follows the family's init/ready shape. The library's code is imported
 * through integrations/lib.js.
 */

import {
  MODULE_ID, LIB_ID, SETTINGS, HOOK_PATH_CHANGED, LIBRARY_ICON, SOCKET_MANIFEST_SAVED,
} from './constants.js';
import { registerSettings, noteCurrentPath } from './settings.js';
import {
  build, categories, category, imageCount, announceReady, isBuilt, seedDefaults,
} from './library/index.js';
import { matchCategory, savedSelection } from './library/matching.js';
import { applyToActor, applyToTokens, ringMode } from './ring/apply.js';
import { warmCache, invalidateCache, needsProcessing } from './ring/bake.js';
import { ensureLibraryTree, resumeInterruptedRelocation, runWithProgress } from './storage/relocate.js';
import { browseImages } from './storage/files.js';
import { framesDir, source, normalizeRoot } from './storage/paths.js';
import { registerAutoApply } from './hooks/auto-apply.js';
import { openBrowser, TokenLibraryBrowser } from './apps/browser.js';
import { CategoryEditor } from './apps/category-editor.js';
import { TraitEditor } from './apps/trait-editor.js';
import { ImportDialog } from './apps/import-dialog.js';
import { openPromoteDialog, promotionTargets } from './apps/promote-dialog.js';
import { canPromote, promoteToken } from './actors/promote.js';
import { registerFrameSource, available as tokenizerAvailable } from './integrations/tokenizer2.js';
import {
  registerHelpers, registerTheming, preloadTemplates, addTokenHudButton, makeSocketRouter,
} from './integrations/lib.js';
import { log } from './logger.js';

/** Punch theme values through Foundry's high-specificity window chrome. */
const INLINE_THEME_TARGETS = [
  ['.stl-window',   'var(--stl-bg-secondary)', 'var(--stl-text-primary)'],
  ['.stl-sidebar',  'var(--stl-bg-primary)',   null],
  ['.stl-main',     'var(--stl-bg-secondary)', null],
];

let libMissing = false;

/**
 * Whether the module is in a state where its entry points should do anything.
 *
 * The hooks below are registered at module scope, so they fire even on the init
 * path that bailed out for a missing lib — and every one of them leads to the
 * browser, which reads settings that were never registered. Foundry normally
 * refuses to enable us without the lib, so this is a backstop rather than a
 * routine path.
 */
function operational() {
  return !libMissing && game.user?.isGM === true;
}

// ── Init ─────────────────────────────────────────────────────────────────────

Hooks.once('init', () => {
  if (!game.modules.get(LIB_ID)?.active) {
    libMissing = true;
    Hooks.once('ready', () => ui.notifications.error(
      `${MODULE_ID} requires the "Scorpious187's Module Library" (${LIB_ID}) module. `
      + 'Please install and enable it.'));
    return;
  }

  registerSettings();
  registerHelpers('stl');

  registerTheming({
    moduleId: MODULE_ID,
    prefix: '--stl-',
    windowClass: 'stl-window',
    inlineTargets: INLINE_THEME_TARGETS,
  });

  registerAutoApply();
  log.log('Initialized');
});

// ── Ready ────────────────────────────────────────────────────────────────────

Hooks.once('ready', async () => {
  if (libMissing) return;

  await preloadTemplates(MODULE_ID, [
    'browser.hbs', 'category-editor.hbs', 'trait-editor.hbs', 'import-dialog.hbs',
    'bake-progress.hbs',
  ]);

  noteCurrentPath();

  // Another GM saved the manifest: rebuild, so this client is not showing (or
  // editing) an outdated library.
  makeSocketRouter(MODULE_ID, {
    any: {
      [SOCKET_MANIFEST_SAVED]: (payload, senderId) => {
        if (!game.user.isGM || !game.users.get(senderId)?.isGM) return;
        build().catch(err => log.error('rebuilding after a remote edit failed:', err));
      },
    },
  });

  if (game.user.isGM) await ensureLibraryTree();

  await build();

  // preCreateToken has to answer "is the processed file there?" synchronously,
  // so pre-list the variant directories now. Both modes can need this: frame
  // mode composites, dynamic mode masks the subject to the ring's circle.
  if (needsProcessing()) {
    await warmCache(categories().map(c => c.id));
  }

  // Offer the library's frames inside Tokenizer's own picker, so the GM sees
  // one set of frames wherever they are working.
  if (tokenizerAvailable()) {
    registerFrameSource(MODULE_ID, game.i18n.localize('STL.Frames.SectionLabel'), async () => {
      const files = await browseImages(source(), framesDir());
      return files.map(src => ({ src, label: src.split('/').pop().replace(/\.\w+$/, '') }));
    });
  } else {
    log.warn('Tokenizer 2 is unavailable — frame baking and the import round-trip are disabled');
  }

  registerTokenHudButton();
  announceReady();

  game.modules.get(MODULE_ID).api = Object.freeze({
    openBrowser,
    TokenLibraryBrowser,
    CategoryEditor,
    TraitEditor,
    ImportDialog,
    library: { build, categories, category, imageCount, isBuilt, seedDefaults },
    matching: { matchCategory, savedSelection },
    apply: { applyToActor, applyToTokens, ringMode },
    actors: { promoteToken, canPromote, openPromoteDialog },
    storage: { ensureLibraryTree, relocate: runWithProgress },
  });

  // Not awaited: the prompt waits on the GM, and startup should not. The
  // library already works from whatever reached the new root; a finished
  // resume just needs a rebuild to pick up the rest.
  if (game.user.isGM) {
    resumeInterruptedRelocation()
      .then(async (copied) => {
        if (!copied) return;
        invalidateCache();
        await build();
      })
      .catch(err => log.error('resuming the library move failed:', err));
  }

  log.log(`Ready — ${categories().length} categories, ${imageCount()} images`);
});

// ── Reacting to settings changes ─────────────────────────────────────────────

/** Moving the library root means physically copying its contents. */
Hooks.on(HOOK_PATH_CHANGED, async (newPath, previousPath) => {
  // A blank setting means the default folder, so compare resolved roots.
  if (!game.user.isGM || previousPath === null) return;
  const from = normalizeRoot(previousPath);
  const to = normalizeRoot(newPath);
  if (from === to) return;
  log.log(`library root changed: ${from} → ${to}`);
  await runWithProgress(from);
  invalidateCache();
  await build();
});

/** A different frame, mask, mode, size, or format changes which variant files apply. */
Hooks.on('updateSetting', async (setting) => {
  if (!setting?.key?.startsWith(`${MODULE_ID}.`)) return;
  const key = setting.key.split('.').slice(1).join('.');
  const relevant = [
    SETTINGS.FRAME_SRC, SETTINGS.MASK_MODE, SETTINGS.RING_MASK, SETTINGS.SUBJECT_FIT,
    SETTINGS.RING_MODE, SETTINGS.EXPORT_FORMAT, SETTINGS.EXPORT_SIZE,
  ];
  if (!relevant.includes(key)) return;

  invalidateCache();
  if (needsProcessing() && isBuilt()) {
    await warmCache(categories().map(c => c.id));
  }
});

// ── Entry points ─────────────────────────────────────────────────────────────

/** Token layer control, so the browser is reachable without a token selected. */
Hooks.on('getSceneControlButtons', (controls) => {
  if (!operational()) return;

  // Only onChange. SceneControls#onChange invokes onChange *and* the deprecated
  // onClick for the same activation, so registering both opens the browser
  // twice — two apps sharing one DOM id, the second detaching the first's
  // element and blowing up _updatePosition.
  const tool = {
    name: 'stl-browser',
    title: 'STL.Browser.Title',
    icon: LIBRARY_ICON,
    button: true,
    visible: true,
    order: 100,
    onChange: () => openBrowser(),
  };

  // v13 reshaped controls from an array into a record of control groups.
  if (Array.isArray(controls)) {
    controls.find(c => c.name === 'token' || c.name === 'tokens')?.tools.push(tool);
  } else if (controls.tokens) {
    controls.tokens.tools[tool.name] = tool;
  }
});

/** Header control on ApplicationV2 actor sheets (v13+). */
Hooks.on('getHeaderControlsApplicationV2', (app, controls) => {
  const actor = app?.document;
  if (!actor || actor.documentName !== 'Actor' || !operational()) return;
  controls.push({
    icon: LIBRARY_ICON,
    label: 'STL.Browser.OpenForActor',
    action: 'stlOpenBrowser',
    onClick: () => openBrowser({ actor }),
  });
});

/** Header button on legacy Application actor sheets. */
Hooks.on('getActorSheetHeaderButtons', (sheet, buttons) => {
  const actor = sheet.actor ?? sheet.document;
  if (!actor || !operational()) return;
  buttons.unshift({
    label: game.i18n.localize('STL.Browser.OpenForActor'),
    class: 'stl-open-browser',
    icon: LIBRARY_ICON,
    onclick: () => openBrowser({ actor }),
  });
});

/** Token HUD button, using the lib's version-normalised injector. */
function registerTokenHudButton() {
  addTokenHudButton({
    cssClass: 'stl-hud-library',
    icon: LIBRARY_ICON,
    tooltip: game.i18n.localize('STL.Browser.OpenForActor'),
    condition: () => operational(),
    onClick: (actor) => openBrowser({ actor }),
  });

  // Only on unlinked tokens: a linked one already is its own actor.
  addTokenHudButton({
    cssClass: 'stl-hud-promote',
    icon: 'fas fa-user-plus',
    tooltip: game.i18n.localize('STL.Promote.Button'),
    condition: (actor, hud) => operational() && canPromote(hud?.object?.document),
    onClick: (actor, hud) => openPromoteDialog(promotionTargets(hud?.object?.document ?? null)),
  });
}

/** Actor directory context menu. */
function addActorContext(options) {
  options.push({
    name: game.i18n.localize('STL.Browser.OpenForActor'),
    icon: `<i class="${LIBRARY_ICON}"></i>`,
    condition: () => operational(),
    callback: (li) => {
      const el = li?.dataset ? li : (li?.[0] ?? li?.currentTarget ?? null);
      const id = el?.dataset?.documentId ?? el?.dataset?.entryId
        ?? el?.closest?.('[data-entry-id],[data-document-id]')?.dataset?.entryId;
      const actor = id ? game.actors.get(id) : null;
      if (actor) openBrowser({ actor });
    },
  });
}
Hooks.on('getActorDirectoryEntryContext', (html, options) => addActorContext(options));
Hooks.on('getActorContextOptions', (directory, options) => addActorContext(options));
