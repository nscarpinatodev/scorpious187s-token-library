/**
 * Asking which tokens to promote, and what to call them.
 *
 * Every selected token gets its own name field, prefilled with what it is
 * called now — usually the base actor's name, which is exactly what is about to
 * stop being true. Recruiting a village is a batch job, so one dialog covers
 * the whole selection.
 */

import { promoteToken, canPromote } from '../actors/promote.js';
import { log } from '../logger.js';

const { DialogV2 } = foundry.applications.api;
const escape = (value) => Handlebars.escapeExpression(String(value ?? ''));

/**
 * The tokens a promotion should act on: everything selected on the canvas,
 * plus the one the HUD was opened on, keeping only those that can be promoted.
 * @param {TokenDocument|null} [hudToken]
 * @returns {TokenDocument[]}
 */
export function promotionTargets(hudToken = null) {
  const docs = new Set((canvas?.tokens?.controlled ?? []).map(token => token.document));
  if (hudToken) docs.add(hudToken);
  return [...docs].filter(canPromote);
}

/** @param {TokenDocument[]} tokens */
function content(tokens) {
  const folders = (game.folders?.filter(f => f.type === 'Actor') ?? [])
    .sort((a, b) => a.name.localeCompare(b.name));

  const rows = tokens.map((token, index) => `
    <div class="form-group">
      <label>${escape(token.baseActor?.name)}</label>
      <input type="text" name="names.${index}" value="${escape(token.name)}">
    </div>`).join('');

  const options = folders.map(f => `<option value="${escape(f.id)}">${escape(f.name)}</option>`).join('');

  return `
    ${game.i18n.localize('STL.Promote.Intro')}
    <fieldset>
      <legend>${escape(game.i18n.localize('STL.Promote.Names'))}</legend>
      ${rows}
    </fieldset>
    <div class="form-group">
      <label>${escape(game.i18n.localize('STL.Promote.Folder'))}</label>
      <select name="folder">
        <option value="">${escape(game.i18n.localize('STL.Promote.SameFolder'))}</option>
        ${options}
      </select>
    </div>`;
}

/**
 * Ask, then promote. Resolves to the actors created.
 * @param {TokenDocument[]} tokens
 * @returns {Promise<Actor[]>}
 */
export async function openPromoteDialog(tokens) {
  if (!tokens.length) {
    ui.notifications?.warn(game.i18n.localize('STL.Promote.NothingToPromote'));
    return [];
  }

  const form = await DialogV2.prompt({
    window: { title: 'STL.Promote.Title', icon: 'fas fa-user-plus' },
    position: { width: 460 },
    content: content(tokens),
    ok: {
      label: 'STL.Promote.Confirm',
      icon: 'fas fa-user-plus',
      callback: (_event, button) => foundry.utils.expandObject(
        new foundry.applications.ux.FormDataExtended(button.form).object,
      ),
    },
    rejectClose: false,
  });
  if (!form) return [];

  const created = [];
  for (const [index, token] of tokens.entries()) {
    try {
      created.push(await promoteToken(token, {
        name: form.names?.[index],
        // Blank means "wherever the original lives", which promoteToken decides.
        folder: form.folder || undefined,
      }));
    } catch (err) {
      log.error(`promoting "${token.name}" failed:`, err);
      ui.notifications?.error(game.i18n.format('STL.Promote.Failed', {
        name: token.name, error: err?.message ?? String(err),
      }));
    }
  }

  if (created.length) {
    ui.notifications?.info(game.i18n.format('STL.Promote.Done', { count: created.length }));
  }
  return created;
}
