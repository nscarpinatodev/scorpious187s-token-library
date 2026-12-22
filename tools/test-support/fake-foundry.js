/**
 * Just enough of Foundry for the library code to run under Node: settings,
 * hooks, and a data folder with the real server's path rules — FilePicker
 * decodes the targets it is given and returns encoded paths.
 *
 * Import this before anything from scripts/.
 */

export const files = new Map();
const dirs = new Set();
export const settings = {};
export const sent = [];
const hooks = new Map();

const DEFAULTS = {
  libraryPath: 'lib', ringMode: 'dynamic', frameSrc: '', maskMode: 'circle', ringMask: '',
  subjectFit: 'cover-top', exportFormat: 'webp', exportSize: 512, applyPortrait: true,
  autoApply: true, autoApplyLinked: false, debug: false, ringScale: 1, ringColor: '',
  ringBackground: '', ringEffects: 'none',
};

const encode = path => path.split('/').map(encodeURIComponent).join('/');
const parent = path => path.slice(0, path.lastIndexOf('/'));

function makeDir(path) {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
}

/** Put a file in the data folder. Objects are written as JSON. */
export function put(path, contents = path) {
  makeDir(parent(path));
  files.set(path, typeof contents === 'string' ? contents : JSON.stringify(contents));
}

export const readManifest = (root = 'lib') => JSON.parse(files.get(`${root}/manifest.json`));

/** Empty the data folder and restore default settings. */
export function reset(overrides = {}) {
  files.clear();
  dirs.clear();
  sent.length = 0;
  Object.assign(settings, DEFAULTS, overrides);
}

class FilePicker {
  constructor(options) { this.options = options; }
  render() { this.options.callback(FilePicker.pick); }

  static async browse(_source, target) {
    const dir = decodeURIComponent(target);
    if (!dirs.has(dir)) throw new Error(`Directory ${dir} does not exist`);
    const children = set => [...set].filter(p => p.includes('/') && parent(p) === dir).map(encode);
    return { dirs: children(dirs), files: children(files.keys()) };
  }

  static async createDirectory(_source, target) {
    const dir = decodeURIComponent(target);
    if (dirs.has(dir)) throw new Error('EEXIST: file already exists');
    makeDir(dir);
  }

  static async upload(_source, target, file) {
    if (FilePicker.refuse?.(file.name)) return false;
    const path = `${decodeURIComponent(target)}/${file.name}`;
    put(path, await file.text());
    return { path: encode(path) };
  }
}
export { FilePicker };

/** A server error to answer the next requests with, or null for normal service. */
export const server = { status: null };

globalThis.fetch = async (url) => {
  const path = decodeURIComponent(new URL(url, 'http://localhost').pathname.slice(1));
  // Foundry's static file server never serves dotfiles.
  const found = files.has(path) && !path.split('/').some(part => part.startsWith('.'));
  const status = server.status ?? (found ? 200 : 404);
  return {
    ok: status === 200,
    status,
    json: async () => JSON.parse(files.get(path)),
    blob: async () => new Blob([files.get(path)]),
  };
};

globalThis.game = {
  user: { id: 'gm', isGM: true },
  modules: new Map(),
  settings: { get: (_module, key) => settings[key] },
  socket: { emit: (channel, message) => sent.push([channel, message]) },
  i18n: { localize: key => key, format: (key, data) => `${key} ${JSON.stringify(data)}` },
};
globalThis.Hooks = {
  on(name, fn) { hooks.set(name, [...(hooks.get(name) ?? []), fn]); return fn; },
  once(name, fn) { return this.on(name, fn); },
  off(name, fn) { hooks.set(name, (hooks.get(name) ?? []).filter(f => f !== fn)); },
  callAll(name, ...args) { for (const fn of hooks.get(name) ?? []) fn(...args); },
};
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
globalThis.CONST = { DEFAULT_TOKEN: 'icons/svg/mystery-man.svg' };
globalThis.CONFIG = {};

class ApplicationV2 {
  constructor(options = {}) { this.options = options; }
  renders = 0;
  render() { this.renders++; }
  close() { this.closed = true; }
}
/** Stand-ins for core's update operators, just enough to read what was sent. */
export class ForcedDeletion { static create() { return new this(); } }
export class ForcedReplacement {
  constructor(value) { this.value = value; }
  static create(value) { return new this(value); }
}

globalThis.foundry = {
  data: { operators: { ForcedDeletion, ForcedReplacement } },
  utils: {
    getRoute: path => `/${path}`,
    deepClone: value => structuredClone(value),
    expandObject: value => value,
    randomID: () => Math.random().toString(36).slice(2),
  },
  applications: {
    api: { ApplicationV2, HandlebarsApplicationMixin: Base => Base },
    apps: { FilePicker: { implementation: FilePicker } },
  },
};

reset();
