/**
 * The shared library (scorpious187s-lib), a required dependency.
 *
 * Everything this module takes from the library comes through this one file,
 * so the cross-module path lives in a single place. The path is relative on
 * purpose: an absolute '/modules/...' import breaks under a route prefix.
 *
 * The library's public file loads outside Foundry too, so the Node tests can
 * import files that depend on it as long as the library is checked out next
 * to this module (as it is in Foundry's modules folder).
 */

import { dialogs } from '../../../scorpious187s-lib/scripts/api.js';

export * from '../../../scorpious187s-lib/scripts/api.js';

/**
 * Yes/no confirmation through the library's shared helper, so the family's
 * dialogs look alike.
 * @returns {Promise<boolean>}
 */
export const confirmDialog = (title, content) => dialogs.confirm(title, content);
