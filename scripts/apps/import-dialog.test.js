import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  files, FilePicker, put, reset, readManifest,
} from '../../tools/test-support/fake-foundry.js';

const index = await import('../library/index.js');
const { ImportDialog } = await import('./import-dialog.js');

const { actions, form } = ImportDialog.DEFAULT_OPTIONS;
const submit = dialog => form.handler.call(dialog, null, null, { object: {} });

/** A dialog for "guard" with these files picked from disk. */
function dialogWith(...picked) {
  const dialog = new ImportDialog({ categoryId: 'guard' });
  globalThis.document = {
    createElement: () => ({ addEventListener(_type, fn) { this.change = fn; }, files: picked, click() { this.change(); } }),
  };
  actions.pickFiles.call(dialog);
  return dialog;
}
const png = (name, contents) => new File([contents], name, { type: 'image/png' });

beforeEach(async () => {
  reset();
  FilePicker.refuse = null;
  put('lib/art/guard/a.png', 'original');
  put('lib/manifest.json', { categories: [{ id: 'guard', images: [{ file: 'art/guard/a.png' }] }] });
  await index.build();
});

test('a different picture with a taken name is stored beside the original', async () => {
  await submit(dialogWith(png('a.png', 'different')));
  assert.equal(files.get('lib/art/guard/a.png'), 'original');
  assert.equal(files.get('lib/art/guard/a-2.png'), 'different');
  assert.equal(index.images('guard').length, 2);
});

test('adding a removed image again brings it back', async () => {
  await index.removeImages('guard', ['lib/art/guard/a.png']);
  assert.equal(index.images('guard').length, 0);
  await submit(dialogWith(png('a.png', 'original')));
  assert.deepEqual(index.images('guard').map(i => i.filename), ['a.png']);
});

test('linking art from inside the library keeps its real relative path', async () => {
  put('lib/art/guard/elf/x.png');
  put('lib/art/bandit/b.png');
  const dialog = new ImportDialog({ categoryId: 'guard' });
  for (const path of ['lib/art/guard/elf/x.png', 'lib/art/bandit/b.png']) {
    FilePicker.pick = path;
    await actions.browseData.call(dialog);
  }
  await submit(dialog);
  assert.deepEqual(
    readManifest().categories[0].images.map(i => [i.file, i.external]),
    [['art/guard/a.png', false], ['art/guard/elf/x.png', false], ['art/bandit/b.png', false]],
  );
});

test('a failed save gives the button back and keeps the queue', async () => {
  const dialog = dialogWith(png('new.png', 'new'));
  FilePicker.refuse = name => name === 'manifest.json';
  await assert.rejects(submit(dialog), /SaveFailed/);
  const context = await dialog._prepareContext();
  assert.equal(context.busy, false);
  assert.equal(context.queue.length, 1);
  assert.equal(dialog.renders, 3, 'picked, started, failed');
});
