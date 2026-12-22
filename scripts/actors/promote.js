/**
 * Promoting placed tokens to actors of their own.
 *
 * An unlinked token is a variation on its base actor: a "Commoner" dropped ten
 * times is ten tokens over one actor, each holding only its differences in an
 * ActorDelta. That is right for a crowd and wrong the moment one of them
 * matters — recruited, named, followed home — because the token is the only
 * place that person exists. Delete it and they are gone.
 *
 * Core Foundry has no way out of that: a token cannot be dragged into the
 * Actors directory, and an actor sheet only drags its items and effects. So
 * this does it directly. The token's synthetic actor — base actor plus every
 * change the token picked up, damage and items included — becomes a new world
 * actor, the token's own look becomes that actor's prototype, and the placed
 * token is relinked to it so nothing on the scene moves or changes.
 */

import { MODULE_ID, FLAGS } from '../constants.js';
import { imageByPath, allImages } from '../library/index.js';
import { avatarUpdate } from '../ring/apply.js';
import { currentVariant, variantPathFor } from '../ring/bake.js';
import { basename, decodePath, encodePath, variantFilename } from '../storage/paths.js';
import { log } from '../logger.js';

/**
 * Token fields an actor's prototype can hold. Read off Foundry's own schema;
 * the fallback is the v14 list, for a build that does not expose it.
 */
function prototypeFields() {
  const fields = foundry.data?.PrototypeToken?.schema?.fields;
  if (fields) return Object.keys(fields);
  return [
    'name', 'displayName', 'actorLink', 'width', 'height', 'depth', 'texture', 'lockRotation',
    'rotation', 'alpha', 'disposition', 'displayBars', 'bar1', 'bar2', 'light', 'sight',
    'detectionModes', 'occludable', 'ring', 'turnMarker', 'movementAction', 'flags',
    'randomImg', 'appendNumber', 'prependAdjective',
  ];
}

/**
 * Whether a token can be promoted: it must be unlinked (a linked token already
 * is its actor) and still have the base actor its stats come from.
 * @param {TokenDocument} tokenDocument
 */
export function canPromote(tokenDocument) {
  return !!tokenDocument && !tokenDocument.actorLink && !!tokenDocument.baseActor && !!tokenDocument.actor;
}

/**
 * The library image a placed token is showing, or null.
 *
 * The IMAGE flag answers it, as long as the token still shows that image: the
 * flag stays behind when a GM sets other art by hand. Its processed file is
 * recognised by name, which holds whatever settings it was made under. Tokens
 * placed before that flag existed only have their texture, which is either the raw library art or a processed
 * variant of it; the variant is matched under the current settings, so it is
 * found unless the frame or mask has changed since.
 * @param {TokenDocument} tokenDocument
 */
export function libraryImageFor(tokenDocument) {
  const src = decodePath(tokenDocument.texture?.src ?? '');
  if (!src) return null;

  const flagged = imageByPath(tokenDocument.getFlag(MODULE_ID, FLAGS.IMAGE));
  if (flagged && ['webp', 'png'].some(ext => basename(src) === variantFilename(flagged.path, ext))) return flagged;

  const direct = imageByPath(src);
  if (direct) return direct;

  const variant = currentVariant();
  if (!variant) return null;
  return allImages().find(image => variantPathFor(image, variant) === src) ?? null;
}

/**
 * The avatar for a promoted actor: the portrait paired with the token's art
 * when there is one, else that art unprocessed — an actor sheet wants neither
 * the ring mask nor the frame — else simply what the token shows.
 */
function avatarFor(tokenDocument) {
  const image = libraryImageFor(tokenDocument);
  if (image) return avatarUpdate(image).img ?? encodePath(image.path);
  return tokenDocument.texture?.src || tokenDocument.actor.img;
}

/**
 * Turn one placed token into a world actor of its own.
 *
 * @param {TokenDocument} tokenDocument An unlinked token.
 * @param {object} [options]
 * @param {string} [options.name]   Name for the new actor; defaults to the token's.
 * @param {string|null} [options.folder] Actor folder id; defaults to the base actor's.
 * @returns {Promise<Actor>} The new actor, already linked to the token.
 */
export async function promoteToken(tokenDocument, { name, folder } = {}) {
  if (!canPromote(tokenDocument)) throw new Error(`${tokenDocument?.name ?? 'token'} is not an unlinked token`);

  const actorName = String(name ?? '').trim() || tokenDocument.name || tokenDocument.actor.name;

  // The synthetic actor already merges the base actor with the token's delta,
  // so this is the token's stats as they stand — damage, items, effects.
  const data = tokenDocument.actor.toObject();
  delete data._id;
  delete data._stats;
  data.name = actorName;
  data.folder = folder === undefined ? (tokenDocument.baseActor.folder?.id ?? null) : folder;
  data.img = avatarFor(tokenDocument);
  // A saved browser selection would re-roll this one person's face on every drop.
  if (data.flags?.[MODULE_ID]) delete data.flags[MODULE_ID][FLAGS.SELECTION];

  // The token's own look, so dragging the new actor out reproduces it.
  const source = tokenDocument.toObject();
  const prototype = Object.fromEntries(
    prototypeFields().filter(key => key in source).map(key => [key, source[key]]),
  );
  prototype.name = actorName;
  prototype.actorLink = true;
  prototype.randomImg = false;
  prototype.flags = foundry.utils.deepClone(prototype.flags ?? {});
  // Placed-token markers; on a prototype they would make every drop look like a copy.
  if (prototype.flags[MODULE_ID]) {
    delete prototype.flags[MODULE_ID][FLAGS.IMAGE];
    delete prototype.flags[MODULE_ID][FLAGS.AUTO_APPLIED];
  }
  data.prototypeToken = prototype;

  const actor = await Actor.implementation.create(data);
  if (!actor) throw new Error('actor creation was refused');

  // Relink in place: same position, same combatant, now backed by the new actor.
  await tokenDocument.update({ actorId: actor.id, actorLink: true, name: actorName });

  log.log(`promoted token "${tokenDocument.id}" to actor "${actor.name}" (${actor.id})`);
  return actor;
}
