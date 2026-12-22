/**
 * Resolving what the library should show — or apply — for a given actor.
 *
 * Precedence, in order:
 *   1. an explicit selection the GM saved from the browser (an actor flag);
 *   2. a category whose match rules fit the actor;
 *   3. nothing — the actor is left alone.
 *
 * Category matching is deliberately system-agnostic: name aliases first,
 * because they are the GM's own words, and creature type only as a last resort
 * through the lib's per-system resolver.
 */

import { MODULE_ID, FLAGS } from '../constants.js';
import { resolveCreatureType } from '../integrations/lib.js';
import {
  category, categories, images, imageByPath, randomImage, relativise, tokenCount,
} from './index.js';
import { slugify, join, root } from '../storage/paths.js';

/**
 * @typedef {object} Selection
 * @property {string} categoryId
 * @property {Record<string, string[]>} facets  Facet filter; empty means "any".
 * @property {string|null} file  A pinned single image path, or null for random.
 * @property {string[]|null} files  An explicit set of image paths to roll from,
 *           hand-picked in the browser, or null to roll from the facet filter.
 */

/** A saved image reference as a full path under the current library root. */
function resolveSaved(file) {
  const inLibrary = join(root(), file);
  return imageByPath(inLibrary) ? inLibrary : file;
}

/** Read the GM's saved selection off an actor, if any, with full image paths. */
export function savedSelection(actor) {
  const raw = actor?.getFlag?.(MODULE_ID, FLAGS.SELECTION);
  if (!raw?.categoryId) return null;
  return {
    categoryId: raw.categoryId,
    facets: raw.facets ?? {},
    file: raw.file ? resolveSaved(raw.file) : null,
    files: Array.isArray(raw.files) && raw.files.length ? raw.files.map(resolveSaved) : null,
  };
}

/**
 * The images a selection rolls from.
 *
 * Hand-picked files win over the facet filter — they are what the GM actually
 * chose. If every one of them has since left the library, fall back to the
 * filter, the same way a missing pinned file does.
 *
 * @param {Selection|null} selection
 * @returns {object[]}
 */
export function selectionPool(selection) {
  if (!selection?.categoryId) return [];
  if (selection.files?.length) {
    const chosen = new Set(selection.files);
    const picked = images(selection.categoryId).filter(image => chosen.has(image.path));
    if (picked.length) return picked;
  }
  return images(selection.categoryId, selection.facets ?? {});
}

/**
 * Persist a selection on an actor. Pass null to clear it.
 *
 * The flag is replaced, never merged. setFlag() is a recursive update, so
 * writing `facets: {race: [...]}` over a saved `{race, gender}` kept gender —
 * a filter the GM had cleared went on restricting every future drop.
 *
 * Image paths are stored relative to the library root, so a selection survives
 * the library being moved.
 */
export async function saveSelection(actor, selection) {
  if (!selection) return actor.unsetFlag(MODULE_ID, FLAGS.SELECTION);
  const value = {
    categoryId: selection.categoryId,
    facets: selection.facets ?? {},
    file: selection.file ? relativise(selection.file).file : null,
    files: selection.files?.length ? selection.files.map(path => relativise(path).file) : null,
  };

  // v14 has an explicit replace operator; v13 gets the same result in two steps.
  const ForcedReplacement = foundry.data?.operators?.ForcedReplacement;
  if (ForcedReplacement) {
    return actor.update({ [`flags.${MODULE_ID}.${FLAGS.SELECTION}`]: ForcedReplacement.create(value) });
  }
  if (actor.getFlag(MODULE_ID, FLAGS.SELECTION)) await actor.unsetFlag(MODULE_ID, FLAGS.SELECTION);
  return actor.setFlag(MODULE_ID, FLAGS.SELECTION, value);
}

/** Word tokens of a name, lowercased. */
function nameTokens(name) {
  return String(name ?? '').toLowerCase().split(/[^a-z0-9]+/i).filter(Boolean);
}

/**
 * Find the category that best fits an actor.
 *
 * Scoring keeps the strongest signal first. Among names that contain an alias
 * the earliest word wins, so "Bandit Captain" resolves to `bandit` rather than
 * `captain`; at the same word the longer alias does.
 *
 * @param {Actor} actor
 * @returns {{category: object, score: number, reason: string}|null}
 */
export function matchCategory(actor) {
  if (!actor) return null;
  const name = String(actor.name ?? '');
  const normalized = slugify(name);
  const tokens = new Set(nameTokens(name));

  let best = null;
  const consider = (cat, score, reason) => {
    if (!best || score > best.score) best = { category: cat, score, reason };
  };

  for (const cat of categories()) {
    if (!tokenCount(cat)) continue;

    const aliases = [...new Set([cat.id, slugify(cat.label), ...cat.match.names.map(slugify)])]
      .filter(Boolean);

    for (const alias of aliases) {
      if (alias === normalized) {
        consider(cat, 100 + alias.length, `exact name "${alias}"`);
        continue;
      }
      // Whole-word containment: "bandit-captain" contains "bandit".
      const at = `-${normalized}-`.indexOf(`-${alias}-`);
      if (at !== -1) {
        const wordsBefore = `-${normalized}-`.slice(0, at).split('-').length - 1;
        consider(cat, 90 - Math.min(wordsBefore, 20) + Math.min(alias.length, 99) / 100, `name contains "${alias}"`);
        continue;
      }
      // Multi-word aliases still need to appear contiguously.
      if (alias.includes('-') && normalized.includes(alias)) {
        consider(cat, 50 + alias.length, `name contains "${alias}"`);
        continue;
      }
      if (tokens.has(alias)) {
        consider(cat, 40 + alias.length, `name token "${alias}"`);
      }
    }
  }

  if (best) return best;

  // Last resort: creature type, via the lib's per-system resolver.
  const creatureType = slugify(resolveCreatureType(actor) ?? '');
  if (creatureType) {
    for (const cat of categories()) {
      if (!tokenCount(cat)) continue;
      if (cat.match.creatureTypes.map(slugify).includes(creatureType)) {
        consider(cat, 10, `creature type "${creatureType}"`);
      }
    }
  }

  return best;
}

/**
 * Resolve what should actually be applied to a token for this actor.
 *
 * @param {Actor} actor
 * @returns {{image: object, selection: Selection, source: 'selection'|'match'}|null}
 */
export function resolveForActor(actor) {
  const saved = savedSelection(actor);
  if (saved && category(saved.categoryId)) {
    // A pinned file wins outright; otherwise pick from the saved set.
    if (saved.file) {
      const pinned = images(saved.categoryId).find(i => i.path === saved.file);
      if (pinned) return { image: pinned, selection: saved, source: 'selection' };
    }
    const pool = selectionPool(saved);
    if (pool.length) {
      return { image: pool[Math.floor(Math.random() * pool.length)], selection: saved, source: 'selection' };
    }
  }

  const matched = matchCategory(actor);
  if (!matched) return null;

  const image = randomImage(matched.category.id);
  if (!image) return null;

  return {
    image,
    selection: { categoryId: matched.category.id, facets: {}, file: null, files: null },
    source: 'match',
  };
}
