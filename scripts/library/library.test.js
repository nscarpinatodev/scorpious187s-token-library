import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  files, FilePicker, ForcedReplacement, settings, sent, server, put, reset, readManifest,
} from '../../tools/test-support/fake-foundry.js';

const index = await import('./index.js');
const matching = await import('./matching.js');
const bake = await import('../ring/bake.js');
const apply = await import('../ring/apply.js');
const { relocate, resumeInterruptedRelocation } = await import('../storage/relocate.js');
const { registerAutoApply } = await import('../hooks/auto-apply.js');
const { libraryImageFor } = await import('../actors/promote.js');

const names = categoryId => index.images(categoryId).map(i => i.filename);
const guard = (...images) => ({
  facets: [{ id: 'race', label: 'Race', values: ['elf'] }],
  categories: [{ id: 'guard', label: 'Town Guard', images }],
});

/** An actor whose flags and prototype can be read back. */
function fakeActor(name, { src = 'icons/svg/mystery-man.svg', type } = {}) {
  const flags = {};
  const actor = {
    id: name, name, flags, updates: [], _source: { type },
    prototypeToken: { texture: { src }, randomImg: false },
    getFlag: (_module, key) => flags[key],
    unsetFlag: async (_module, key) => { delete flags[key]; },
    // Flag replacements land in `flags`, as core would apply them; the rest is recorded.
    update: async data => {
      const rest = {};
      for (const [path, value] of Object.entries(data)) {
        if (value instanceof ForcedReplacement) flags[path.split('.').pop()] = value.value;
        else rest[path] = value;
      }
      if (Object.keys(rest).length) actor.updates.push(rest);
    },
  };
  return actor;
}

beforeEach(() => { reset(); server.status = null; FilePicker.refuse = null; bake.invalidateCache(); globalThis.canvas = undefined; });

test('an unreadable manifest is never saved over', async () => {
  put('lib/art/guard/a.png');
  put('lib/manifest.json', '{"categories": [],}');
  await index.build();
  assert.deepEqual(names('guard'), ['a.png'], 'the library still shows what the scan finds');
  await assert.rejects(index.setImageFacets('guard', ['lib/art/guard/a.png'], { race: ['elf'] }), /ManifestUnreadable/);
  assert.equal(files.get('lib/manifest.json'), '{"categories": [],}');

  put('lib/manifest.json', guard());
  server.status = 500;
  await assert.rejects(index.setImageFacets('guard', ['lib/art/guard/a.png'], { race: ['elf'] }), /ManifestUnreadable/);
  assert.deepEqual(readManifest(), guard());
});

test('a missing manifest is an empty library, and can be saved', async () => {
  put('lib/art/guard/a.png');
  await index.build();
  await index.setImageFacets('guard', ['lib/art/guard/a.png'], { race: ['elf'] });
  assert.deepEqual(readManifest().categories[0].images[0].facets, { race: ['elf'] });
});

test('a removed category stays removed, and comes back with its tags', async () => {
  put('lib/art/guard/a.png');
  put('lib/manifest.json', guard({ file: 'art/guard/a.png', facets: { race: ['elf'] } }));
  await index.build();
  await index.commit((draft) => { index.ensureOverlayCategory(draft, 'guard').removed = true; });
  assert.equal(index.category('guard'), null);

  await index.commit((draft) => { index.ensureOverlayCategory(draft, 'guard'); });
  assert.deepEqual(index.images('guard')[0].facets, { race: ['elf'] });
});

test('an edit keeps what another GM saved in the meantime', async () => {
  put('lib/art/guard/a.png');
  put('lib/art/guard/b.png');
  await index.build();
  put('lib/manifest.json', guard({ file: 'art/guard/a.png', facets: { race: ['elf'] } }));

  await index.setImageFacets('guard', ['lib/art/guard/b.png'], { race: ['orc'] });
  const facets = Object.fromEntries(readManifest().categories[0].images.map(i => [i.file, i.facets]));
  assert.deepEqual(facets, { 'art/guard/a.png': { race: ['elf'] }, 'art/guard/b.png': { race: ['orc'] } });
  assert.equal(sent.length, 1, 'other clients are told to rebuild');
});

test('saving traits writes only what changed in the window', () => {
  const before = [
    { id: 'race', label: 'Race', values: ['elf', 'orc'] },
    { id: 'mood', label: 'Mood', values: ['grim'] },
  ];
  const manifest = {
    facets: [
      { id: 'race', label: 'Ancestry', values: ['elf', 'orc', 'tiefling'] },
      { id: 'mood', label: 'Mood', values: ['grim'] },
      { id: 'faction', label: 'Faction', values: ['empire'] },
    ],
  };
  index.applyTraitEdits(manifest, before, [
    { id: 'race', label: 'Race', values: ['elf', 'dwarf'], isNew: false },
    { id: 'age', label: '', values: ['old'], isNew: true },
  ]);
  assert.deepEqual(manifest.facets, [
    { id: 'race', label: 'Ancestry', values: ['elf', 'tiefling', 'dwarf'] },
    { id: 'faction', label: 'Faction', values: ['empire'] },
    { id: 'age', label: 'age', values: ['old'] },
  ]);
});

test('an encoded library folder setting matches the files on disk', async () => {
  settings.libraryPath = 'my%20art';
  put('my art/art/guard/a.png');
  put('my art/manifest.json', guard({ file: 'art/guard/a.png', facets: { race: ['elf'] } }));
  await index.build();
  const [image, ...rest] = index.images('guard');
  assert.equal(rest.length, 0);
  put(bake.variantPathFor(image));
  assert.deepEqual(await bake.pendingBakes([image]), []);
});

test('tags reach an image linked from elsewhere in the library', async () => {
  put('lib/art/bandit/b.png');
  put('lib/manifest.json', guard({ file: 'lib/art/bandit/b.png', external: true }));
  await index.build();
  await index.setImageFacets('guard', ['lib/art/bandit/b.png'], { race: ['elf'] });
  assert.deepEqual(index.images('guard')[0].facets, { race: ['elf'] });
});

test('"Bandit Captain" is a bandit', async () => {
  put('lib/art/bandit/a.png');
  put('lib/art/captain/a.png');
  await index.build();
  assert.equal(matching.matchCategory({ name: 'Bandit Captain' }).category.id, 'bandit');
  assert.equal(matching.matchCategory({ name: 'Old Captain' }).category.id, 'captain');
});

test('moving the library carries #, gif and hand-picked selections across', async () => {
  settings.libraryPath = 'old';
  for (const name of ['guard #1.png', 'b.gif', 'c.png']) put(`old/art/guard/${name}`);
  await index.build();
  const actor = fakeActor('Guard');
  const picked = ['old/art/guard/guard #1.png', 'old/art/guard/b.gif'];
  await matching.saveSelection(actor, { categoryId: 'guard', files: picked });

  settings.libraryPath = 'new';
  const result = await relocate('old');
  assert.equal(result.failed.length, 0);
  await index.build();
  assert.deepEqual(names('guard'), ['b.gif', 'c.png', 'guard #1.png']);
  assert.deepEqual(
    matching.selectionPool(matching.savedSelection(actor)).map(i => i.path),
    ['new/art/guard/b.gif', 'new/art/guard/guard #1.png'],
  );
});

test('an unfinished move can be read back and offered again', async () => {
  settings.libraryPath = 'new';
  put('old/art/guard/a.png');
  FilePicker.refuse = name => name === 'a.png';
  await relocate('old');
  let asked = false;
  globalThis.foundry.applications.api.DialogV2 = { confirm: async () => { asked = true; return false; } };
  await resumeInterruptedRelocation();
  assert.equal(asked, true);
});

test('size, and the full frame and mask path, each get their own processed folder', () => {
  const id = overrides => { Object.assign(settings, overrides); return bake.currentVariant().id; };
  const ids = [
    id({ ringMode: 'frame', frameSrc: 'brass/ring.png' }),
    id({ frameSrc: 'silver/ring.png' }),
    id({ exportSize: 1024 }),
    id({ maskMode: 'image', ringMask: 'a/mask.png' }),
    id({ ringMask: 'b/mask.png' }),
  ];
  assert.equal(new Set(ids).size, ids.length);
});

test('a wildcard is only used when the folder holds exactly the selection', async () => {
  Object.assign(settings, { ringMode: 'frame', frameSrc: 'ring.png' });
  put('lib/manifest.json', { facets: [{ id: 'race', values: ['elf', 'dwarf'] }] });
  put('lib/art/guard/elf/a.png');
  put('lib/art/guard/dwarf/b.png');
  await index.build();
  for (const image of index.images('guard')) put(bake.variantPathFor(image));

  const actor = fakeActor('Guard');
  const elves = { categoryId: 'guard', facets: { race: ['elf'] } };
  await apply.applyToActor(actor, elves);
  assert.equal(actor.updates[0]['prototypeToken.randomImg'], false);

  files.delete(bake.variantPathFor(index.images('guard', { race: ['dwarf'] })[0]));
  await apply.applyToActor(actor, elves);
  assert.equal(actor.updates[1]['prototypeToken.randomImg'], true);
});

test('applying to an actor updates its linked tokens too', async () => {
  settings.maskMode = 'none';
  put('lib/art/guard/a.png');
  await index.build();
  const actor = fakeActor('Hero');
  const updated = [];
  const scene = { updateEmbeddedDocuments: async (_type, updates) => { updated.push(...updates); return updates; } };
  scene.tokens = [{ id: 't1', actorLink: true, actorId: 'Hero', parent: scene }];
  globalThis.canvas = { scene };
  const result = await apply.applyToActor(actor, { categoryId: 'guard' });
  assert.equal(result.touched, 1);
  assert.equal(updated[0]['texture.src'], 'lib/art/guard/a.png');
});

test('auto-apply recognises a system\'s own default icon', async () => {
  settings.maskMode = 'none';
  put('lib/art/bandit/a.png');
  await index.build();
  registerAutoApply();

  class SystemActor {
    static getDefaultArtwork(source) { return { texture: { src: `systems/pf2e/${source.type}.svg` } }; }
  }
  const drop = (src) => {
    const actor = Object.assign(new SystemActor(), fakeActor('Bandit', { src, type: 'npc' }));
    const updates = [];
    Hooks.callAll('preCreateToken', {
      baseActor: actor, texture: { src }, getFlag() {}, updateSource: u => updates.push(u),
    }, {}, {}, 'gm');
    return updates;
  };
  assert.equal(drop('systems/pf2e/npc.svg')[0]?.['texture.src'], 'lib/art/bandit/a.png');
  assert.equal(drop('my/portrait.png').length, 0, 'chosen art is left alone');
});

test('a token\'s library flag is ignored once its art was changed by hand', async () => {
  put('lib/art/guard/a.png');
  await index.build();
  const [image] = index.images('guard');
  const token = src => ({ texture: { src }, getFlag: () => image.path });
  const processed = bake.variantPathFor(image);
  settings.exportSize = 1024;
  assert.equal(libraryImageFor(token(processed)), image, 'processed under other settings');
  assert.equal(libraryImageFor(token('custom/face.png')), null);
});
