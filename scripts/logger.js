/**
 * Module logger: scorpious187s-lib's makeLogger, so the whole family formats
 * output the same way. Debug and trace output follow this module's "debug"
 * setting and stay silent before it is registered.
 */

import { MODULE_ID } from './constants.js';
import { makeLogger } from './integrations/lib.js';

export const log = makeLogger(MODULE_ID);
