// Module resolve hook for the tests (see register.mjs).
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

export async function resolve(specifier, context, next) {
  let spec = specifier;
  if (spec.startsWith('@/')) spec = pathToFileURL(SRC + spec.slice(2)).href;
  else if (spec.startsWith('.') && context.parentURL) spec = new URL(spec, context.parentURL).href;
  if (spec.startsWith('file:') && !/\.[cm]?js$/.test(spec)) {
    const path = fileURLToPath(spec);
    if (existsSync(`${path}.js`)) spec = pathToFileURL(`${path}.js`).href;
  }
  return next(spec, context);
}
