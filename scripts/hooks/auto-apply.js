/**
 * Applying library art as tokens are created.
 *
 * Two distinct jobs share this hook:
 *
 *   1. Rolling a saved selection. When the GM's filter had no native wildcard
 *      equivalent, applyToActor() turned randomImg off and left the exact set
 *      on an actor flag — so every drop has to roll from that set here.
 *
 *   2. Auto-applying to unconfigured actors that happen to match a category.
 *      Only ever touches actors still on the default token artwork, so a
 *      deliberately-chosen portrait is never overwritten.
 *
 * preCreateToken must decide synchronously, which is why frame mode relies on
 * the warmed bake cache and falls back to a post-create fix-up on a miss.
 */

import { SETTINGS, MODULE_ID, FLAGS } from '../constants.js';
import { get } from '../settings.js';
import { isBuilt, randomImage } from '../library/index.js';
import { savedSelection, selectionPool, matchCategory } from '../library/matching.js';
import { ringFields, updateForImage } from '../ring/apply.js';
import { variantPathFor, hasVariantSync, currentVariant } from '../ring/bake.js';
import { encodePath } from '../storage/paths.js';
import { log } from '../logger.js';

/**
 * Applies that could not be resolved synchronously, finished on create.
 *
 * preCreateToken runs before the token has an id, so each deferred token is
 * tagged with a one-off key (FLAGS.DEFERRED) and the entry is looked up by it.
 * This used to be a FIFO per actor, which broke on a batch where only some
 * tokens deferred: the first token created took the entry, overwriting the art
 * it had already been given, and the token that actually deferred was left on
 * the prototype's art.
 * @type {Map<string, {image: object, source: 'selection'|'match'}>}
 */
const deferred = new Map();

export function registerAutoApply() {
  Hooks.on('preCreateToken', onPreCreateToken);
  Hooks.on('createToken', onCreateToken);
}

/**
 * True when the actor's prototype token is still on stock artwork — Foundry's,
 * or the per-type icon a system such as PF2e gives its new actors.
 */
function isDefaultArtwork(actor) {
  const src = actor.prototypeToken?.texture?.src;
  if (!src) return true;
  const defaults = new Set([
    CONST.DEFAULT_TOKEN,
    'icons/svg/mystery-man.svg',
    actor.constructor.getDefaultArtwork?.(actor._source)?.texture?.src,
  ].filter(Boolean));
  return defaults.has(src);
}

/**
 * Resolve the texture path for an image without awaiting.
 * @returns {string|null} null when the processed variant is not ready yet.
 */
function syncTexturePath(image) {
  const variant = currentVariant();
  if (!variant) return image.path;
  return hasVariantSync(image, variant) ? variantPathFor(image, variant) : null;
}

function onPreCreateToken(document, data, options, userId) {
  // Only the client that asked for the token can meaningfully change its source
  // data, and only a GM should be rewriting artwork.
  if (game.user.id !== userId || !game.user.isGM) return;
  if (!isBuilt()) return;

  // Selections and match rules live on the world actor. For an unlinked token
  // `document.actor` can be the synthetic delta-backed actor, which carries
  // neither, so prefer the base actor.
  const actor = document.baseActor ?? document.actor;
  if (!actor) return;
  if (arrivesWithArt(document, actor)) return;

  const choice = chooseImage(actor, document);
  if (!choice) return;

  // Encoded on the way into the document — see updateForImage().
  const src = encodePath(syncTexturePath(choice.image) ?? '') || null;
  if (!src) {
    // Processed variant not ready — finish asynchronously after create.
    const key = foundry.utils.randomID();
    deferred.set(key, { image: choice.image, source: choice.source });
    document.updateSource({ [`flags.${MODULE_ID}.${FLAGS.DEFERRED}`]: key });
    log.debug(`deferring frame-mode apply for "${actor.name}" (composite not baked)`);
    return;
  }

  const update = {
    'texture.src': src,
    ...ringFields(src),
    [`flags.${MODULE_ID}.${FLAGS.IMAGE}`]: choice.image.path,
  };
  if (choice.source === 'match') {
    update[`flags.${MODULE_ID}.${FLAGS.AUTO_APPLIED}`] = true;
  }
  document.updateSource(update);
  log.debug(`${choice.source === 'match' ? 'auto-applied' : 'rolled'} ${choice.image.filename} for "${actor.name}"`);
}

/**
 * True when a token being created already has its art: a copy, paste or
 * duplicate of a placed token, rather than a fresh drop from the actor.
 *
 * Pasting creates the token from the original's full data, so it reaches this
 * hook exactly like a drop — and used to be re-rolled, which made it
 * impossible to copy a token and keep its face.
 *
 * Two signals, because tokens placed before the IMAGE flag existed carry
 * nothing: our flag, or artwork that differs from what the prototype would
 * give. A fresh drop always arrives with the prototype's texture (randomImg
 * prototypes are left to Foundry anyway — see chooseImage).
 */
function arrivesWithArt(document, actor) {
  if (document.getFlag(MODULE_ID, FLAGS.IMAGE)) return true;
  if (document.getFlag(MODULE_ID, FLAGS.AUTO_APPLIED)) return true;
  const src = document.texture?.src;
  return !!src && src !== actor.prototypeToken?.texture?.src;
}

/**
 * Decide which library image, if any, this token should get.
 * @returns {{image: object, source: 'selection'|'match'}|null}
 */
function chooseImage(actor, document) {
  const saved = savedSelection(actor);

  if (saved) {
    // Foundry's own randomImg is already handling variation — stay out of it.
    if (actor.prototypeToken?.randomImg) return null;
    // A pinned single image is already on the prototype token.
    if (saved.file) return null;
    const pool = selectionPool(saved);
    return pool.length
      ? { image: pool[Math.floor(Math.random() * pool.length)], source: 'selection' }
      : null;
  }

  if (!get(SETTINGS.AUTO_APPLY)) return null;
  if (actor.prototypeToken?.randomImg) return null;
  if (document.actorLink && !get(SETTINGS.AUTO_APPLY_LINKED)) return null;
  if (!isDefaultArtwork(actor)) return null;

  const matched = matchCategory(actor);
  if (!matched) return null;

  const image = randomImage(matched.category.id);
  if (!image) return null;

  log.debug(`"${actor.name}" matched category "${matched.category.id}" via ${matched.reason}`);
  return { image, source: 'match' };
}

/**
 * An update that deletes one of this module's flags. v14 has an explicit
 * deletion operator; v13 uses the `-=` key prefix.
 * @param {string} flag
 * @returns {Record<string, unknown>}
 */
function flagDeletion(flag) {
  const ForcedDeletion = foundry.data?.operators?.ForcedDeletion;
  return ForcedDeletion
    ? { [`flags.${MODULE_ID}.${flag}`]: ForcedDeletion.create() }
    : { [`flags.${MODULE_ID}.-=${flag}`]: null };
}

/** Finish any apply that could not be resolved synchronously. */
async function onCreateToken(document, options, userId) {
  if (game.user.id !== userId || !game.user.isGM) return;

  const key = document.getFlag(MODULE_ID, FLAGS.DEFERRED);
  if (!key) return;
  const pending = deferred.get(key);
  deferred.delete(key);

  // The key has done its job either way; a copy of this token must not carry it.
  const update = flagDeletion(FLAGS.DEFERRED);
  try {
    // No entry: a paste of a token whose own finish never ran. Just tidy up.
    if (pending) {
      Object.assign(update, await updateForImage(pending.image));
      // Same marker the synchronous path sets, so a deferred auto-apply is still
      // recognised as ours and never fights a later manual change.
      if (pending.source === 'match') update[`flags.${MODULE_ID}.${FLAGS.AUTO_APPLIED}`] = true;
      update[`flags.${MODULE_ID}.${FLAGS.IMAGE}`] = pending.image.path;
    }
    await document.update(update);
    log.debug(`completed deferred apply for "${document.name}"`);
  } catch (err) {
    log.warn('deferred apply failed:', err?.message ?? err);
  }
}

/** Exposed for the browser's "reroll this token" action. */
export function rerollToken(tokenDocument) {
  const actor = tokenDocument?.baseActor ?? tokenDocument?.actor;
  if (!actor) return null;
  const saved = savedSelection(actor);
  if (!saved) return null;
  const pool = selectionPool(saved);
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}
